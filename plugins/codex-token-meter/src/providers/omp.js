// omp (CLI agent, `omp` binary) writes one JSONL transcript per session under
// ~/.omp/agent/sessions/<project-slug>/<timestamp>_<sessionId>.jsonl.
// Main-turn usage is nested in message records (message.usage, assistant role);
// auxiliary calls (title/recap/composer-prediction/job-*) are separate
// model_usage records. Usage shape: input excludes cacheRead/cacheWrite
// (Anthropic-style); totalTokens = input + cacheRead + cacheWrite + output.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ThreadStore, newThread, tailJsonl, walkFiles } from '../threads.js';

const ACTIVE_MS = 90 * 1000;

export function ompRoots(env = process.env) {
  if (env.OMP_DATA_DIR) return env.OMP_DATA_DIR.split(',').map((d) => path.resolve(d.trim())).filter(Boolean);
  const home = os.homedir();
  return [path.join(home, '.omp', 'agent', 'sessions')];
}

/** omp usage excludes cache tokens from input; fold them in (input includes cached, like Codex). */
export function normalizeOmpUsage(u = {}) {
  const fresh = u.input || 0;
  const read = u.cacheRead || 0;
  const write = u.cacheWrite || 0;
  const output = u.output || 0;
  const input = fresh + read + write;
  return { input, cached: read, cacheWrite: write, output, reasoning: 0, total: input + output };
}

export class OmpStore extends ThreadStore {
  constructor({ roots = ompRoots(), sinceHours = 24, pollMs = 700, scanMs = 3000, pricingFile, pricing } = {}) {
    super({ sinceHours, pricingFile, pricing, providerId: 'omp' });
    this.roots_ = roots;
    this.pollMs = pollMs;
    this.scanMs = scanMs;
    this.files = new Map();
    this.seen = new Set();
  }

  start() {
    this.loadOnce();
    this.timers.push(setInterval(() => this.scan(), this.scanMs));
    this.timers.push(setInterval(() => this.poll(), this.pollMs));
    return this;
  }

  loadOnce() {
    this.scan();
    this.poll();
    return this;
  }

  scan() {
    const cutoff = Date.now() - this.sinceMs;
    const found = [];
    for (const root of this.roots_) found.push(...walkFiles(root, /\.jsonl$/, { maxDepth: 2, minMtime: cutoff }));
    found.sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
    for (const p of found) {
      const base = path.basename(p);
      if (base === 'changes.jsonl' || /\/(?:blobs|local)\//.test(p)) continue;
      if (!this.files.has(p)) this.files.set(p, { offset: 0, buf: '' });
    }
    const live = new Set(found);
    let pruned = false;
    for (const p of [...this.files.keys()]) if (!live.has(p)) this.files.delete(p);
    for (const [id, t] of this.threads) {
      if (t.file && !this.files.has(t.file)) {
        this.threads.delete(id);
        pruned = true;
      }
    }
    if (pruned) this.bump();
  }

  threadFor(file) {
    // Layout: <project>/<ts>_<sessionId>.jsonl is a main session; transcripts
    // inside the sibling directory <ts>_<sessionId>/<Name>.jsonl are sub-agents
    // omp spawned from it (their .md sibling is the sub-agent's task report).
    const dir = path.basename(path.dirname(file));
    const sub = dir.match(/^\d{4}-\d{2}-\d{2}T[\d-]+Z_([0-9a-f-]{36})$/);
    const base = path.basename(file, '.jsonl');
    const id = sub ? `${sub[1]}/${base}` : base.replace(/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d+Z_/, '') || base;
    let t = this.threads.get(id);
    if (!t) {
      t = newThread(id, file);
      t.sessionId = id;
      t.source = { kind: 'cli' };
      if (sub) {
        t.parentId = sub[1];
        t.depth = 1;
        t.role = 'sub-agent';
        t.nickname = base;
        t.source = { kind: 'subagent', subKind: 'spawned' };
        if (!this.threads.has(sub[1])) {
          const p = newThread(sub[1], null);
          p.sessionId = sub[1];
          p.source = { kind: 'cli' };
          p.startedAt = t.startedAt;
          this.threads.set(sub[1], p);
        }
      }
      this.threads.set(id, t);
    }
    if (!sub && !t.file) t.file = file; // backfill a placeholder parent with its real file
    return t;
  }

  ingestLine(file, st, line) {
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      return false;
    }
    if (!rec || typeof rec !== 'object') return false;
    const ts = Date.parse(rec.timestamp) || Date.now();
    const t = this.threadFor(file);
    if (rec.type === 'session') {
      t.sessionId = rec.id || t.sessionId;
      t.cwd = rec.cwd || null;
      t.startedAt = t.startedAt || ts;
      return true;
    }
    if (rec.type === 'title' || rec.type === 'title_change') {
      if (rec.title) {
        t.title = rec.title;
        t.nickname = t.title;
        return true;
      }
      return false;
    }
    if (rec.type === 'model_change' && rec.model) {
      t.model = String(rec.model).split('/').pop();
      return true;
    }
    if (rec.type === 'message') {
      const msg = rec.message || {};
      if (msg.model) t.model = msg.model;
      t.updatedAt = Math.max(t.updatedAt || 0, ts);
      if (!t.startedAt) t.startedAt = ts;
      if (msg.role === 'user') {
        t.status = 'running';
        return true;
      }
      t.status = Date.now() - (t.updatedAt || 0) < ACTIVE_MS ? 'running' : 'done';
      if (!msg.usage || typeof msg.usage.input !== 'number') return true;
      const key = rec.id ? `msg:${rec.id}` : null;
      if (key) {
        if (this.seen.has(key)) return true;
        this.seen.add(key);
      }
      const usage = normalizeOmpUsage(msg.usage);
      if (!usage.total) return true;
      t.lastContextTokens = usage.input;
      this.applyDelta(t, usage, ts, msg.model || t.model);
      return true;
    }
    if (rec.type === 'model_usage') {
      // Auxiliary calls (title/recap/composer-prediction/job-*): real token
      // consumption, counted under the same session.
      if (!rec.usage || typeof rec.usage.input !== 'number') return false;
      const key = rec.id ? `mu:${rec.id}` : null;
      if (key) {
        if (this.seen.has(key)) return true;
        this.seen.add(key);
      }
      const usage = normalizeOmpUsage(rec.usage);
      if (!usage.total) return true;
      if (rec.model) t.model = rec.model;
      t.updatedAt = Math.max(t.updatedAt || 0, ts);
      this.applyDelta(t, usage, ts, rec.model || t.model);
      return true;
    }
    return false;
  }

  poll() {
    const changed = tailJsonl(this.files, (p, st, line) => this.ingestLine(p, st, line));
    let flipped = false;
    for (const t of this.threads.values()) {
      const want = Date.now() - (t.updatedAt || 0) < ACTIVE_MS ? 'running' : 'done';
      if (t.status !== want && t.updatedAt) {
        t.status = want;
        flipped = true;
      }
    }
    if (changed || flipped) this.bump();
    return changed || flipped;
  }
}
