import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RolloutStore } from '../plugins/codex-token-meter/src/store.js';
import { ClaudeStore } from '../plugins/codex-token-meter/src/providers/claude.js';

const now = Date.now();
const session = (id, status, extra = {}) => ({
  id, status, provider: 'codex', title: '检查结果', cwd: '/one/project', model: 'sample',
  startedAt: now - 5000, updatedAt: now, lastActive: now, children: [], ...extra,
});

async function setup(t) {
  const source = new URL('../desktop/tasks.mjs', import.meta.url);
  assert.ok(fs.existsSync(source), 'desktop needs a task center backed by the monitored sessions');
  const { TaskCenter } = await import(source);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-tasks-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'workbench-tasks.json');
  const reopen = () => new TaskCenter(file);
  return { file, reopen, center: reopen() };
}

test('one task per real root, including child activity and tokens but not a second copy of the session', async (t) => {
  const { center, file } = await setup(t);
  const store = new RolloutStore({ codexHome: fileURLToPath(new URL('./fixtures/', import.meta.url)), sinceHours: 1e7 });
  const roots = store.loadOnce().roots();
  const [task, ...rest] = center.list(roots, now);
  assert.equal(rest.length, 0);
  assert.equal(task.key, `codex:${roots[0].id}`);
  assert.equal(task.agents, 2);
  assert.equal(task.tokens, roots[0].subtreeUsage.total);
  assert.equal(task.model, roots[0].model);
  assert.equal(task.state, 'recent', 'a completed turn is not a delivery');
  assert.ok(task.usage.length);
  assert.equal(fs.existsSync(file), false, 'viewing tasks must not save private snapshots');
});

test('subagents are not actionable when the parent falls outside the scan window', async (t) => {
  const { center, file } = await setup(t);
  const store = new RolloutStore({ codexHome: fileURLToPath(new URL('./fixtures/', import.meta.url)), sinceHours: 1e7 });
  const [parent] = store.loadOnce().roots();
  store.threads.delete(parent.id);
  const orphans = store.roots();
  assert.equal(orphans[0].source, 'subagent:thread_spawn');
  const roots = [...orphans, session('bare', 'running', { source: 'subagent' }),
    session('linked', 'done', { parentId: 'missing' }), session('main', 'done', { source: 'cli', depth: 1 })];
  assert.deepEqual(center.list(roots).map(task => task.id), ['main']);
  assert.throws(() => center.change(roots, { key: `codex:${orphans[0].id}`, revision: 0, action: 'review' }), /变化/);
  assert.equal(fs.existsSync(file), false);
});

test('replaying undated Claude metadata preserves the last real activity and cumulative usage', async (t) => {
  const { center, file } = await setup(t);
  const dir = path.dirname(file);
  const project = path.join(dir, 'projects', 'example');
  fs.mkdirSync(project, { recursive: true });
  const transcript = path.join(project, 'old.jsonl');
  const old = now - 3600000;
  const line = record => JSON.stringify({ sessionId: 'old', ...record }) + '\n';
  fs.writeFileSync(transcript, [
    { type: 'custom-title', customTitle: 'Earlier session' },
    { type: 'user', timestamp: new Date(old).toISOString() },
    { type: 'cost-state', modelUsage: { sample: { inputTokens: 100, outputTokens: 10 } } },
  ].map(line).join(''));
  const store = new ClaudeStore({ roots: [dir] }).loadOnce();
  const [task] = center.list(store.roots(), now);
  assert.equal(task.state, 'recent', 'reloading the meter is not a new turn');
  assert.equal(task.startedAt, old);
  assert.equal(task.lastActive, old);
  assert.equal(task.tokens, 110);
  fs.appendFileSync(transcript, line({ type: 'user', timestamp: new Date(now).toISOString() }));
  assert.equal(store.poll(), true);
  assert.equal(center.list(store.roots(), now)[0].state, 'run');
});

test('explicit waits and failures need attention; only recent activity counts as running', async (t) => {
  const { center } = await setup(t);
  const rows = [session('a', 'running'), session('b', 'idle'), session('c', 'waiting'),
    session('d', 'error'), session('e', 'aborted'), session('f', 'running', { updatedAt: now - 300001 }),
    session('g', 'done', { children: [session('sub', 'running', { requests: 4 })] }),
    session('h', 'running', { children: [session('sub', 'waiting')] })];
  const tasks = center.list(rows, now);
  assert.deepEqual(tasks.map(x => x.state), ['run', 'recent', 'wait', 'wait', 'wait', 'recent', 'run', 'wait']);
  assert.equal(tasks[5].signal, 'stale');
  assert.equal(tasks[6].requests, 4);
  assert.equal(tasks[7].signal, 'waiting');
  assert.equal(center.list(rows, now + 300001)[0].state, 'recent');
});

test('nested failures need attention with priority waiting > error > aborted > fresh running', async (t) => {
  const { center } = await setup(t);
  const nested = status => session('child', 'done', { children: [session('leaf', status)] });
  const tasks = center.list([
    session('a', 'done', { children: [nested('error')] }),
    session('b', 'done', { children: [nested('aborted')] }),
    session('c', 'running', { children: [nested('aborted')] }),
    session('d', 'aborted', { children: [nested('error')] }),
    session('e', 'error', { children: [nested('aborted')] }),
    session('f', 'error', { children: [nested('waiting'), session('other', 'running')] }),
  ], now);
  assert.deepEqual(tasks.map(x => [x.state, x.signal]), [
    ['wait', 'error'], ['wait', 'aborted'], ['wait', 'aborted'],
    ['wait', 'error'], ['wait', 'error'], ['wait', 'waiting'],
  ]);
});

const change = (center, roots, { key, revision, lastActive, sourceRevision }, action, note) => center.change(roots, {
  key, revision, lastActive, sourceRevision, action, note,
});

test('legacy child decisions stay private on disk and never apply to the parent', async (t) => {
  const { center, file, reopen } = await setup(t);
  const old = [session('leaf', 'done')];
  change(center, old, center.list(old)[0], 'review');
  change(center, old, center.list(old)[0], 'accept');
  const [record] = JSON.parse(fs.readFileSync(file, 'utf8')).records;
  const [saved] = center.list([]);
  const orphan = session('leaf', 'done', { source: 'subagent:thread_spawn' });
  assert.deepEqual(center.list([orphan]), []);
  const branch = session('branch', 'done', { source: 'subagent', children: old });
  assert.deepEqual(center.list([branch]), []);

  const roots = [session('main', 'done', { children: [branch] }), session('leaf', 'done', { provider: 'claude' })];
  const next = reopen();
  const rows = next.list(roots);
  assert.deepEqual(rows.map(task => [task.key, task.state]), [['codex:main', 'recent'], ['claude:leaf', 'recent']]);
  assert.equal(rows[0].agents, 2);
  assert.deepEqual(rows[0].events, []);
  assert.throws(() => change(next, roots, saved, 'undo'), /变化/);
  change(next, roots, rows[0], 'review');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).records.find(r => r.session.key === saved.key), record);
});

test('manual review is private, scoped to the provider, and survives a restart beyond the scan window', async (t) => {
  const { center, file, reopen } = await setup(t);
  const roots = [session('same', 'done', { url: 'never-save', file: 'never-save', history: [[now, 7]] }),
    session('same', 'done', { provider: 'claude', cwd: '/two/project' })];
  const [first] = center.list(roots);
  assert.equal(typeof center.change, 'function');
  change(center, roots, first, 'review');
  assert.deepEqual(center.list(roots).map(x => x.state), ['review', 'recent']);
  const [saved] = reopen().list([]);
  assert.equal(saved.key, first.key);
  assert.equal(saved.state, 'review');
  assert.equal(saved.signal, 'offline');
  assert.equal(saved.cwd, first.cwd);
  assert.equal(saved.events[0].action, 'review');
  assert.equal(saved.revision, 1);
  assert.equal(roots[0].status, 'done');
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /never-save|history|usage|claude/);
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const [fresh] = reopen().list([session('same', 'running', { model: 'new' })]);
  assert.equal(fresh.model, 'new');
  assert.equal(fresh.signal, 'running');
  assert.equal(fresh.state, 'review');
});

test('a return needs feedback, does not start the agent, and can be reviewed and accepted later', async (t) => {
  const { center, reopen } = await setup(t);
  const roots = [session('a', 'done')];
  const apply = (action, note) => change(center, roots, center.list(roots)[0], action, note);
  apply('review');
  for (const note of ['  ', undefined, true, 'a'.repeat(1001)]) assert.throws(() => apply('reject', note), /意见/);
  apply('reject', '  补测试 <script>\n再复查  ');
  const [sentBack] = reopen().list(roots);
  assert.equal(sentBack.feedback, '补测试 <script>\n再复查');
  assert.equal(sentBack.state, 'wait');
  assert.equal(sentBack.signal, 'done');
  apply('review');
  apply('accept');
  const [saved] = reopen().list([]);
  assert.equal(saved.state, 'done');
  assert.equal(saved.action, 'accept');
  assert.equal(saved.feedback, sentBack.feedback);
  assert.deepEqual(saved.events.map(e => e.action), ['review', 'reject', 'review', 'accept']);
});

test('manual attention and archive are independent of acceptance; restore follows the live agent', async (t) => {
  const { center, reopen } = await setup(t);
  const roots = [session('a', 'running')];
  const apply = action => change(center, roots, center.list(roots)[0], action);
  apply('wait');
  assert.equal(center.list(roots)[0].state, 'wait');
  apply('archive');
  assert.equal(reopen().list([])[0].action, 'archive');
  assert.equal(reopen().list([])[0].state, 'done');
  assert.throws(() => apply('review'), /不支持/);
  apply('restore');
  assert.equal(reopen().list(roots)[0].state, 'run');
});

test('undo works after restart, affects only one task and preserves the local timeline', async (t) => {
  const { center, reopen } = await setup(t);
  const roots = [session('a', 'done'), session('b', 'done')];
  change(center, roots, center.list(roots)[0], 'review');
  change(center, roots, center.list(roots)[0], 'reject', 'revise');
  change(center, roots, center.list(roots)[1], 'archive');
  const second = reopen();
  change(second, roots, second.list(roots)[0], 'undo');
  const [back, other] = reopen().list(roots);
  assert.equal(back.state, 'review');
  assert.equal(back.feedback, '');
  assert.equal(other.state, 'done');
  assert.equal(back.events.at(-1).action, 'undo');
  assert.equal(back.canUndo, true);
  change(second, roots, back, 'undo');
  const [cleared] = reopen().list(roots);
  assert.equal(cleared.state, 'recent');
  assert.equal(cleared.canUndo, false);
  assert.throws(() => change(second, roots, cleared, 'undo'), /不支持/);
});

test('unknown tasks, invalid actions, stale dialogs and repeated writes are rejected', async (t) => {
  const { center } = await setup(t);
  const roots = [session('__proto__', 'idle')];
  const [first] = center.list(roots);
  assert.throws(() => change(center, [], first, 'archive'), /变化/);
  for (const action of ['accept', 'reject', 'restore', 'constructor', 'launch', {}]) {
    assert.throws(() => change(center, roots, first, action), /不支持/);
  }
  change(center, roots, first, 'review');
  assert.throws(() => change(center, roots, first, 'archive'), /变化/);
  const [review] = center.list(roots);
  roots[0].lastActive += 1;
  assert.throws(() => change(center, roots, review, 'accept'), /变化/);
  assert.equal(center.list(roots)[0].state, 'review');
});

test('a new undated Claude turn invalidates open decisions for that task only', async (t) => {
  const { center, file } = await setup(t);
  const roots = ['a', 'b'].map(id => session(id, 'done', { provider: 'claude', activityRevision: 2, prompt: 'never-save' }));
  const [first] = center.list(roots);
  change(center, roots, first, 'review');
  const [review] = center.list(roots);
  assert.equal(review.sourceRevision, first.sourceRevision);
  roots[0].activityRevision++;
  const [fresh] = center.list(roots);
  assert.equal(fresh.revision, 1);
  assert.equal(fresh.lastActive, review.lastActive);
  for (const action of ['accept', 'reject']) {
    assert.throws(() => change(center, roots, review, action, 'revise'), /变化/);
  }
  assert.throws(() => change(center, roots, { ...fresh, sourceRevision: undefined }, 'accept'), /变化/);
  roots[1].activityRevision++;
  change(center, roots, fresh, 'accept');
  assert.equal(center.list(roots)[0].state, 'done');
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /never-save|activityRevision|sourceRevision/);
});

test('renaming a Claude session without a timestamp invalidates an open confirmation', async (t) => {
  const { center, file } = await setup(t);
  const store = new ClaudeStore({ roots: [] });
  const st = { info: { sessionId: 'review' } };
  const rename = customTitle => store.ingestLine('fixture', st, JSON.stringify({ type: 'custom-title', customTitle }));
  rename('Original');
  change(center, store.roots(), center.list(store.roots())[0], 'review');
  const [pending] = center.list(store.roots());
  const saved = fs.readFileSync(file);
  rename('Renamed');
  const [current] = center.list(store.roots());
  assert.equal(current.title, 'Renamed');
  assert.equal(current.lastActive, pending.lastActive);
  for (const action of ['accept', 'reject']) {
    assert.throws(() => change(center, store.roots(), pending, action, 'revise'), /变化/);
  }
  assert.deepEqual(fs.readFileSync(file), saved);
  rename('Renamed');
  change(center, store.roots(), current, 'accept');
  assert.equal(center.list(store.roots())[0].action, 'accept');
});

test('undated project, model and usage changes invalidate review even without a turn counter', async (t) => {
  const { center } = await setup(t);
  const root = session('a', 'done', { provider: 'claude', startedAt: 0, updatedAt: 0, lastActive: 0,
    usage: { input: 2, total: 3 }, subtreeUsage: { total: 3 } });
  change(center, [root], center.list([root])[0], 'review');
  const [review] = center.list([root]);
  for (const update of [{ cwd: '/two/project' }, { model: 'new' }, { usage: { input: 1, total: 3 } }, { subtreeUsage: { total: 4 } }, { requests: 1 }]) {
    assert.throws(() => change(center, [{ ...root, ...update }], review, 'accept'), /变化/);
  }
  change(center, [{ ...root, usage: { total: 3, input: 2 } }], review, 'accept');
});

test('a change deep in the tree invalidates review even when the aggregate signal is unchanged', async (t) => {
  const { center } = await setup(t);
  const tree = update => {
    const child = session('sub', 'done', { children: [session('leaf', 'done', update)] });
    return [session('main', 'waiting', { children: [child] })];
  };
  change(center, tree(), center.list(tree())[0], 'review');
  const [review] = center.list(tree());
  const updates = [{ status: 'error' }, { updatedAt: now - 1 }, { activityRevision: 1 }, { model: 'new' }, { usage: { total: 1 } }];
  for (const update of updates) {
    const roots = tree(update);
    assert.equal(center.list(roots)[0].signal, review.signal);
    assert.throws(() => change(center, roots, review, 'reject', 'revise'), /变化/);
  }
});

test('a decision cannot cross between a live session and its offline snapshot', async (t) => {
  const { center, reopen } = await setup(t);
  const roots = [session('a', 'done')];
  change(center, roots, center.list(roots)[0], 'review');
  const [live] = center.list(roots);
  const next = reopen();
  const [offline] = next.list([]);
  assert.equal(live.lastActive, offline.lastActive);
  assert.equal(live.revision, offline.revision);
  assert.throws(() => change(next, [], live, 'accept'), /变化/);
  assert.throws(() => change(next, roots, offline, 'reject', 'revise'), /变化/);
  assert.throws(() => change(next, [], { ...offline, sourceRevision: undefined }, 'accept'), /变化/);
  change(next, [], offline, 'accept');
  assert.equal(reopen().list(roots)[0].action, 'accept');
});

test('bad local data is never overwritten and a failed write cannot advance the in-memory state', async (t) => {
  const { center, reopen, file } = await setup(t);
  const roots = [session('a', 'idle')];
  fs.mkdirSync(file);
  assert.throws(() => change(center, roots, center.list(roots)[0], 'archive'), /保存失败/);
  assert.equal(center.list(roots)[0].state, 'recent');
  fs.rmdirSync(file);
  change(center, roots, center.list(roots)[0], 'review');
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  const record = saved.records[0];
  for (const data of ['{', '{"version":2,"records":[]}', JSON.stringify({ version: 1, records: [record, record] }),
    JSON.stringify({ version: 1, records: [{ ...record, events: [{ action: 'other', at: now }] }] })]) {
    fs.writeFileSync(file, data);
    assert.throws(reopen, /损坏/);
    assert.equal(fs.readFileSync(file, 'utf8'), data);
  }
});
