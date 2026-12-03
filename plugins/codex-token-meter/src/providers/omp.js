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
    found.sort();
    for (const p of found) {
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
    const base = path.basename(file, '.jsonl');
    const id = base.replace(/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d+Z_/, '') || base;
    let t = this.threads.get(id);
    if (!t) {
      t = newThread(id, file);
      t.sessionId = id;
      t.source = { kind: 'cli' };
      this.threads.set(id, t);
    }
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
