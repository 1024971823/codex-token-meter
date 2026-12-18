// The task center observes the same root sessions as the meter. It never writes to a provider.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const text = (s) => typeof s === 'string' ? s : '';
const number = (n) => Number.isFinite(n) && n >= 0 ? n : 0;
const usageCounts = (u) => [u?.input, u?.cached, u?.cacheWrite, u?.output, u?.reasoning, u?.total];

// A last-seen "running" is not a heartbeat. Some providers never close a turn.
const ACTIVE_MS = 5 * 60 * 1000;
function describe(root, now, descendants) {
  let agents = 0, requests = 0;
  let waiting = false, error = false, aborted = false, running = false;
  const activity = createHash('sha256');
  function visit(node) {
    // Renames, project changes and undated turns can leave lastActive unchanged.
    activity.update(JSON.stringify([
      node.provider, node.id, node.children.length, node.activityRevision, node.model, node.status,
      text(node.title), text(node.cwd),
      node.startedAt, node.updatedAt, node.lastActive, node.requests, node.acus, node.subtreeAcus,
      usageCounts(node.usage), usageCounts(node.subtreeUsage),
    ]));
    requests += number(node.requests);
    if (node.status === 'waiting') waiting = true;
    if (node.status === 'error') error = true;
    if (node.status === 'aborted') aborted = true;
    if (node.status === 'running' && Math.abs(now - number(node.updatedAt)) <= ACTIVE_MS) running = true;
    for (const child of node.children) {
      descendants.add(`${child.provider || root.provider}:${child.id}`);
      agents++;
      visit(child);
    }
  }
  visit(root);
  let signal = 'idle', state = 'recent';
  if (waiting || error || aborted) {
    signal = waiting ? 'waiting' : error ? 'error' : 'aborted';
    state = 'wait';
  } else if (running) {
    signal = 'running';
    state = 'run';
  } else if (root.status === 'running') signal = 'stale';
  else if (root.status === 'done') signal = 'done';
  return {
    key: `${root.provider}:${root.id}`, provider: root.provider, id: root.id,
    title: text(root.title).slice(0, 160), cwd: text(root.cwd), model: text(root.model),
    startedAt: number(root.startedAt), lastActive: number(root.lastActive),
    agents, requests, tokens: number(root.subtreeUsage?.total), acus: Number.isFinite(root.subtreeAcus) ? root.subtreeAcus : null,
    usage: (root.history || []).slice(-8).map(([ts, total]) => [number(ts), number(total)]),
    signal, state, sourceRevision: activity.digest('hex'),
  };
}

const states = { wait: 'wait', review: 'review', reject: 'wait', accept: 'done', archive: 'done' };

function validRecord({ session: s, events }) {
  if (!s || !text(s.provider) || !text(s.id) || s.key !== `${s.provider}:${s.id}` ||
      ![s.title, s.cwd, s.model].every(x => typeof x === 'string') ||
      ![s.startedAt, s.lastActive, s.agents, s.requests, s.tokens, s.acus ?? 0].every(Number.isFinite)) return false;
  return Array.isArray(events) && events.length > 0 && events.every(e =>
    Number.isFinite(e.at) && typeof e.action === 'string' &&
    (Object.hasOwn(states, e.action) || e.action === 'undo' || e.action === 'restore') &&
    (e.action !== 'reject' || (text(e.note).trim() && e.note.length <= 1000)));
}

// Replay only local decisions. Undo must never rewind the agent's actual progress.
function withDecisions(session, events) {
  const stack = [];
  for (const event of events) {
    if (event.action === 'undo') stack.pop();
    else stack.push(event);
  }
  const action = stack.at(-1)?.action || null;
  const state = states[action] || session.state;
  const feedback = stack.reverse().find(event => event.action === 'reject')?.note || '';
  return { ...session, state, action, feedback, events, canUndo: !!stack.length, revision: events.length };
}

function allowed(task, action) {
  if (action === 'undo') return task.canUndo;
  if (action === 'restore') return !!states[task.action];
  if (task.state === 'done') return false;
  if (action === 'review') return task.state !== 'review';
  if (action === 'wait') return task.state !== 'wait';
  if (action === 'accept' || action === 'reject') return task.state === 'review';
  return action === 'archive';
}

export class TaskCenter {
  constructor(file) {
    this.file = file;
    this.records = new Map();
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (data.version !== 1 || !Array.isArray(data.records)) throw new Error();
      for (const record of data.records) {
        if (!validRecord(record) || this.records.has(record.session.key)) throw new Error();
        this.records.set(record.session.key, record);
      }
    } catch (err) {
      if (err.code !== 'ENOENT') throw new Error('本机任务记录损坏或无法读取，未覆盖原文件。');
    }
  }

  list(roots, now = Date.now()) {
    const sessions = new Map(), descendants = new Set();
    for (const root of roots) {
      if (!text(root.id) || !text(root.provider)) continue;
      const view = describe(root, now, descendants);
      // A child can be a scan root while its parent is outside the window.
      if (root.parentId || /^subagent(:|$)/.test(text(root.source))) descendants.add(view.key);
      else sessions.set(view.key, view);
    }
    // Retain manually managed tasks even if their source rolls out of the scan window.
    for (const [key, { session }] of this.records) {
      if (!sessions.has(key)) sessions.set(key, {
        ...session, usage: [], signal: 'offline', state: 'recent', sourceRevision: `offline:${key}`,
      });
    }
    // Hide old child decisions without deleting them or transferring them to a parent.
    for (const key of descendants) sessions.delete(key);
    return Array.from(sessions.values(), session => withDecisions(session, this.records.get(session.key)?.events || []));
  }

  change(roots, { key, revision, lastActive: seen, sourceRevision, action, note }) {
    const task = this.list(roots).find(row => row.key === key);
    const decision = action === 'accept' || action === 'reject';
    if (!task || task.revision !== revision ||
        (decision && (task.lastActive !== seen || task.sourceRevision !== sourceRevision))) {
      throw new Error('任务已变化，请刷新后重试。');
    }
    if (!allowed(task, action)) throw new Error('当前任务不支持此操作。');
    const event = { action, at: Date.now() };
    if (action === 'reject') {
      if (!text(note).trim() || note.length > 1000) throw new Error('请填写修改意见，最多 1000 字。');
      event.note = note.trim();
    }
    const { provider, id, title, cwd, model, startedAt, lastActive, agents, requests, tokens, acus } = task;
    const session = { key, provider, id, title, cwd, model, startedAt, lastActive, agents, requests, tokens, acus };
    const next = new Map(this.records);
    next.set(key, { session, events: [...task.events, event] });
    const temp = `${this.file}.${randomUUID()}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(temp, JSON.stringify({ version: 1, records: [...next.values()] }), { flag: 'wx', mode: 0o600 });
      fs.renameSync(temp, this.file);
    } catch {
      try { fs.unlinkSync(temp); } catch {}
      throw new Error('任务保存失败，请检查本机目录写入权限。');
    }
    this.records = next;
  }
}
