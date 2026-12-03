import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { UsageLedger, defaultLedgerFile, dayKey } from '../plugins/codex-token-meter/src/ledger.js';
import { startWeb } from '../plugins/codex-token-meter/src/web.js';
import { emptyUsage } from '../plugins/codex-token-meter/src/threads.js';
import { estimateCost, loadPricing } from '../plugins/codex-token-meter/src/pricing.js';

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'atm-ledger-'));
const usage = (input, output, extra = {}) => ({ ...emptyUsage(), input, output, total: input + output, ...extra });
const localDate = (year, month, day) => new Date(year, month, day, 12).getTime();

function fakeStore(providerId = 'codex') {
  const store = new EventEmitter();
  store.providerId = providerId;
  store.threads = new Map();
  store.pricing = loadPricing({});
  return store;
}

function addThread(store, id, { byModel = {}, acus = null, updatedAt = Date.now() } = {}) {
  const thread = { id, byModel, acus, updatedAt };
  store.threads.set(id, thread);
  return thread;
}

async function closeServer(server) {
  await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

test('observe accumulates growing per-model counters without double counting', (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const now = localDate(2026, 5, 10);
  const ledger = new UsageLedger({ file: path.join(dir, 'history.json'), now: () => now });
  const store = fakeStore();
  const thread = addThread(store, 'thread-1', { byModel: { 'gpt-5': usage(100, 20) }, updatedAt: now });

  assert.equal(ledger.observe(store), true);
  thread.byModel['gpt-5'] = usage(150, 40);
  assert.equal(ledger.observe(store), true);
  assert.equal(ledger.observe(store), false);
  const result = ledger.query({ days: 1, pricing: store.pricing });
  assert.deepEqual(result.days[0].byProvider.codex.usage, usage(150, 40));
});

test('observe handles Hub stores and keeps provider totals separate', (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const now = localDate(2026, 5, 10);
  const codex = fakeStore('codex');
  const claude = fakeStore('claude');
  addThread(codex, 'shared-id', { byModel: { 'gpt-5': usage(100, 20) }, updatedAt: now });
  addThread(claude, 'shared-id', { byModel: { 'gpt-5': usage(50, 10) }, updatedAt: now });
  const hub = { stores: { codex, claude }, pricing: codex.pricing };
  const ledger = new UsageLedger({ file: path.join(dir, 'history.json'), now: () => now });

  assert.equal(ledger.observe(hub), true);
  const result = ledger.query({ days: 1, pricing: hub.pricing });
  assert.equal(result.byProvider.codex.usage.total, 120);
  assert.equal(result.byProvider.claude.usage.total, 60);
  assert.equal(result.byModel[0].usage.total, 180);
  assert.equal(Object.keys(ledger.seen).length, 2);
});

test('a restarted ledger recognizes the same cumulative counters', (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'history.json');
  const now = localDate(2026, 5, 10);
  const store = fakeStore();
  addThread(store, 'thread-1', { byModel: { 'gpt-5': usage(1000, 200) }, updatedAt: now });
  const first = new UsageLedger({ file, now: () => now });
  first.load();
  first.observe(store);
  first.save();

  const restarted = new UsageLedger({ file, now: () => now }).load();
  assert.equal(restarted.observe(fakeStoreWithThread('codex', store.threads.get('thread-1'), store.pricing)), false);
  assert.equal(restarted.query({ days: 1, pricing: store.pricing }).today.usage.total, 1200);
});

function fakeStoreWithThread(providerId, thread, pricing) {
  const store = fakeStore(providerId);
  store.pricing = pricing;
  store.threads.set(thread.id, { ...thread, byModel: structuredClone(thread.byModel) });
  return store;
}

test('a lower cumulative total after a counter reset is counted as fresh usage', (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const now = localDate(2026, 5, 10);
  const ledger = new UsageLedger({ file: path.join(dir, 'history.json'), now: () => now });
  const store = fakeStore();
  const thread = addThread(store, 'thread-reset', { byModel: { 'gpt-5': usage(1000, 200) }, updatedAt: now });
  ledger.observe(store);
  thread.byModel['gpt-5'] = usage(500, 100);
  ledger.observe(store);
  assert.equal(ledger.query({ days: 1, pricing: store.pricing }).today.usage.total, 1800);
});

test('day attribution is local and query periods are zero-filled and ordered', (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const now = localDate(2026, 0, 3);
  const ledger = new UsageLedger({ file: path.join(dir, 'history.json'), now: () => now });
  const store = fakeStore();
  addThread(store, 'dec-30', { byModel: { 'gpt-5': usage(4, 0) }, updatedAt: localDate(2025, 11, 30) });
  addThread(store, 'jan-1', { byModel: { 'gpt-5': usage(1, 0) }, updatedAt: localDate(2026, 0, 1) });
  addThread(store, 'jan-2', { byModel: { 'gpt-5': usage(2, 0) }, updatedAt: localDate(2026, 0, 2) });
  addThread(store, 'jan-3', { byModel: { 'gpt-5': usage(3, 0) }, updatedAt: now });
  ledger.observe(store);

  const result = ledger.query({ days: 5, pricing: store.pricing });
  assert.equal(dayKey(now), '2026-01-03');
  assert.equal(result.since, '2025-12-30');
  assert.equal(result.today.usage.total, 3);
  assert.equal(result.week.usage.total, 10);
  assert.equal(result.month.usage.total, 6);
  assert.deepEqual(result.days.map((day) => day.date), ['2025-12-30', '2025-12-31', '2026-01-01', '2026-01-02', '2026-01-03']);
  assert.deepEqual(result.days[1].usage, emptyUsage());
  assert.equal(result.days[1].cost, null);
  assert.equal(result.days[1].acus, null);
});

test('ACU deltas accumulate across observations', (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const now = localDate(2026, 5, 10);
  const ledger = new UsageLedger({ file: path.join(dir, 'history.json'), now: () => now });
  const store = fakeStore('devin-cloud');
  const thread = addThread(store, 'devin-1', { acus: 1, updatedAt: now });
  ledger.observe(store);
  thread.acus = 2.5;
  ledger.observe(store);
  assert.equal(ledger.query({ days: 1, pricing: store.pricing }).today.acus, 2.5);
});

test('costs use the pricing table and unknown models stay unpriced', (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const now = localDate(2026, 5, 10);
  const ledger = new UsageLedger({ file: path.join(dir, 'history.json'), now: () => now });
  const store = fakeStore();
  addThread(store, 'priced', { byModel: { 'gpt-5': usage(1_000_000, 0) }, updatedAt: now });
  addThread(store, 'unpriced', { byModel: { 'future-model': usage(1_000_000, 0) }, updatedAt: now });
  ledger.observe(store);
  const result = ledger.query({ days: 1, pricing: store.pricing });
  const models = Object.fromEntries(result.byModel.map((model) => [model.model, model]));
  assert.equal(models['gpt-5'].cost, estimateCost(usage(1_000_000, 0), 'gpt-5', store.pricing.table).cost);
  assert.equal(models['gpt-5'].priced, true);
  assert.equal(models['future-model'].cost, null);
  assert.equal(models['future-model'].priced, false);

  const unknownLedger = new UsageLedger({ file: path.join(dir, 'unknown.json'), now: () => now });
  const unknownStore = fakeStore();
  addThread(unknownStore, 'unpriced-only', { byModel: { 'future-model': usage(1_000_000, 0) }, updatedAt: now });
  unknownLedger.observe(unknownStore);
  assert.equal(unknownLedger.query({ days: 1, pricing: unknownStore.pricing }).today.cost, null);
});

test('save prunes old day buckets and stale seen entries', (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const now = localDate(2026, 5, 10);
  const file = path.join(dir, 'history.json');
  const ledger = new UsageLedger({ file, retentionDays: 3, now: () => now });
  ledger.days = { '2026-06-05': { codex: { models: {}, acus: 0 } }, '2026-06-09': { codex: { models: {}, acus: 0 } } };
  ledger.seen = { old: { at: now - 4 * 86400 * 1000, byModel: {}, acus: null }, recent: { at: now, byModel: {}, acus: null } };
  ledger.dirty = true;
  ledger.save();
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(Object.keys(data.days), ['2026-06-09']);
  assert.deepEqual(Object.keys(data.seen), ['recent']);
});

test('saved history files are owner-readable only', { skip: process.platform === 'win32' }, (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'private', 'history.json');
  const ledger = new UsageLedger({ file });
  ledger.dirty = true;
  ledger.save();
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test('load renames corrupt files and starts empty without throwing', (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'history.json');
  fs.writeFileSync(file, '{broken json');
  const ledger = new UsageLedger({ file });
  assert.doesNotThrow(() => ledger.load());
  assert.deepEqual(ledger.days, {});
  assert.deepEqual(ledger.seen, {});
  assert.ok(fs.readdirSync(dir).some((name) => name.startsWith('history.json.corrupt-')));

  const wrongVersion = path.join(dir, 'wrong-version.json');
  fs.writeFileSync(wrongVersion, JSON.stringify({ version: 2, days: {}, seen: {} }));
  assert.doesNotThrow(() => new UsageLedger({ file: wrongVersion }).load());
  assert.ok(fs.readdirSync(dir).some((name) => name.startsWith('wrong-version.json.corrupt-')));
});

test('attach debounces change events and detach saves the final delta', async (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'history.json');
  const now = localDate(2026, 5, 10);
  const ledger = new UsageLedger({ file, now: () => now });
  const store = fakeStore();
  const thread = addThread(store, 'attached', { byModel: { 'gpt-5': usage(10, 0) }, updatedAt: now });
  const detach = ledger.attach(store, { debounceMs: 10 });
  thread.byModel['gpt-5'] = usage(20, 0);
  store.emit('change');
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).days['2026-06-10'].codex.models['gpt-5'].total, 20);

  thread.byModel['gpt-5'] = usage(30, 0);
  detach();
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).days['2026-06-10'].codex.models['gpt-5'].total, 30);
});

test('process exit flushes pending history before releasing the lock', (t) => {
  const dir = tempDir();
  let detach;
  t.after(() => {
    detach?.();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const file = path.join(dir, 'history.json');
  const now = localDate(2026, 5, 10);
  const ledger = new UsageLedger({ file, now: () => now });
  const store = fakeStore();
  const thread = addThread(store, 'exit-flush', { byModel: { 'gpt-5': usage(10, 0) }, updatedAt: now });
  let saves = 0;
  const save = ledger.save.bind(ledger);
  ledger.save = () => {
    saves++;
    return save();
  };
  detach = ledger.attach(store, { debounceMs: 10000 });
  const initialSaves = saves;
  thread.byModel['gpt-5'] = usage(20, 0);
  store.emit('change');

  ledger.exitListener();
  ledger.detach();
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).days['2026-06-10'].codex.models['gpt-5'].total, 20);
  assert.equal(fs.existsSync(`${file}.lock`), false);
  assert.equal(saves, initialSaves + 1);
  assert.equal(ledger.exitListener, null);
});

test('history save failures warn once and keep attached usage in memory', async (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const blocker = path.join(dir, 'notadir');
  fs.writeFileSync(blocker, 'not a directory');
  const now = localDate(2026, 5, 10);
  const ledger = new UsageLedger({ file: path.join(blocker, 'history.json'), now: () => now });
  const store = fakeStore();
  const thread = addThread(store, 'unwritable', { byModel: { 'gpt-5': usage(10, 0) }, updatedAt: now });
  const warnings = [];
  const originalError = console.error;
  console.error = (message) => warnings.push(message);
  let detach;
  try {
    assert.doesNotThrow(() => {
      detach = ledger.attach(store, { debounceMs: 10 });
    });
    thread.byModel['gpt-5'] = usage(20, 0);
    assert.doesNotThrow(() => store.emit('change'));
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(ledger.query({ days: 1, pricing: store.pricing }).today.usage.total, 20);
    assert.equal(warnings.length, 1);
    assert.ok(warnings[0].includes(`历史记录写入失败: ${ledger.file}:`));
    assert.doesNotThrow(() => detach());
    assert.equal(warnings.length, 1);
  } finally {
    detach?.();
    console.error = originalError;
  }
});

test('a failed final save preserves dirty history across reattach', (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const historyDir = path.join(dir, 'history');
  const movedDir = path.join(dir, 'history-saved');
  fs.mkdirSync(historyDir);
  const file = path.join(historyDir, 'history.json');
  const now = localDate(2026, 5, 10);
  const seedLedger = new UsageLedger({ file, now: () => now });
  const seedStore = fakeStore();
  addThread(seedStore, 'seed', { byModel: { 'gpt-5': usage(10, 0) }, updatedAt: now });
  const detachSeed = seedLedger.attach(seedStore);
  detachSeed();

  const ledger = new UsageLedger({ file, now: () => now }).load();
  assert.notEqual(ledger.loadedMtimeMs, null);
  const storeA = fakeStore();
  const threadA = addThread(storeA, 'first', { byModel: { 'gpt-5': usage(10, 0) }, updatedAt: now });
  const originalError = console.error;
  console.error = () => {};
  let detach;
  try {
    detach = ledger.attach(storeA, { debounceMs: 10000 });
    assert.equal(ledger.loadedMtimeMs, ledger.fileMtimeMs());
    threadA.byModel['gpt-5'] = usage(20, 0);
    storeA.emit('change');
    fs.renameSync(historyDir, movedDir);
    fs.writeFileSync(historyDir, 'not a directory');
    detach();
    assert.equal(ledger.dirty, true);

    const storeB = fakeStore();
    addThread(storeB, 'second', { byModel: { 'gpt-5': usage(5, 0) }, updatedAt: now });
    detach = ledger.attach(storeB, { debounceMs: 10000 });
    assert.equal(ledger.query({ days: 1, pricing: storeB.pricing }).today.usage.total, 35);
  } finally {
    detach?.();
    console.error = originalError;
  }
});

test('a successful save updates loaded mtime and reattach skips reload', (t) => {
  const dir = tempDir();
  let detach;
  t.after(() => {
    detach?.();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const file = path.join(dir, 'history.json');
  const now = localDate(2026, 5, 10);
  const ledger = new UsageLedger({ file, now: () => now });
  let loads = 0;
  const load = ledger.load.bind(ledger);
  ledger.load = () => {
    loads++;
    return load();
  };
  const store = fakeStore();
  addThread(store, 'normal-save', { byModel: { 'gpt-5': usage(10, 0) }, updatedAt: now });

  detach = ledger.attach(store);
  const savedMtime = ledger.loadedMtimeMs;
  assert.equal(savedMtime, ledger.fileMtimeMs());
  detach();
  detach = ledger.attach(store);
  assert.equal(loads, 0);
  assert.equal(ledger.loadedMtimeMs, savedMtime);
});

test('a second ledger is read-only and reloads after the writer saves', (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'history.json');
  const now = localDate(2026, 5, 10);
  const writer = new UsageLedger({ file, now: () => now });
  const store = fakeStore();
  const thread = addThread(store, 'shared', { byModel: { 'gpt-5': usage(10, 0) }, updatedAt: now });
  const detachWriter = writer.attach(store);

  const reader = new UsageLedger({ file, now: () => now }).load();
  const detachReader = reader.attach(fakeStore());
  assert.equal(reader.readOnly, true);

  thread.byModel['gpt-5'] = usage(20, 0);
  writer.observe(store);
  writer.save();
  const stat = fs.statSync(file);
  fs.utimesSync(file, stat.atime, new Date(stat.mtimeMs + 2000));
  assert.equal(reader.query({ days: 1, pricing: store.pricing }).today.usage.total, 20);

  detachReader();
  detachWriter();
  assert.equal(fs.existsSync(`${file}.lock`), false);
});

test('a writer reloads the final history before taking over the lock', async (t) => {
  const dir = tempDir();
  let detachA;
  let detachB;
  t.after(() => {
    detachB?.();
    detachA?.();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const file = path.join(dir, 'history.json');
  const now = localDate(2026, 5, 10);
  const ledgerA = new UsageLedger({ file, now: () => now });
  const storeA = fakeStore();
  const threadA = addThread(storeA, 'handoff', { byModel: { 'gpt-5': usage(10, 0) }, updatedAt: now });
  detachA = ledgerA.attach(storeA);

  const ledgerB = new UsageLedger({ file, now: () => now }).load();
  threadA.byModel['gpt-5'] = usage(20, 0);
  storeA.emit('change');
  detachA();
  const stat = fs.statSync(file);
  fs.utimesSync(file, stat.atime, new Date(stat.mtimeMs + 2000));

  const storeB = fakeStore();
  const threadB = addThread(storeB, 'handoff', { byModel: { 'gpt-5': usage(20, 0) }, updatedAt: now });
  detachB = ledgerB.attach(storeB, { debounceMs: 10 });
  assert.equal(ledgerB.query({ days: 1, pricing: storeB.pricing }).today.usage.total, 20);

  threadB.byModel['gpt-5'] = usage(30, 0);
  storeB.emit('change');
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).days['2026-06-10'].codex.models['gpt-5'].total, 30);
});

test('a dead writer lock is replaced', (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'history.json');
  const lock = `${file}.lock`;
  const deadPid = Number(execFileSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }));
  assert.throws(() => process.kill(deadPid, 0), { code: 'ESRCH' });
  fs.writeFileSync(lock, `${deadPid}\n`);

  const ledger = new UsageLedger({ file });
  const detach = ledger.attach(fakeStore());
  assert.equal(ledger.readOnly, false);
  assert.equal(Number(fs.readFileSync(lock, 'utf8').trim()), process.pid);
  detach();
  assert.equal(fs.existsSync(lock), false);
});

test('read-only loads leave corrupt files in place', (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'history.json');
  fs.writeFileSync(file, '{broken json');
  const ledger = new UsageLedger({ file });
  ledger.readOnly = true;
  assert.doesNotThrow(() => ledger.load());
  assert.equal(fs.existsSync(file), true);
  assert.equal(fs.readdirSync(dir).some((name) => name.includes('.corrupt-')), false);
});

test('web history endpoint is disabled without a ledger and omits CORS headers', async (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = fakeStore();
  const disabledServer = await startWeb(store, { port: 0 });
  t.after(() => closeServer(disabledServer));
  const disabledResponse = await fetch(`http://127.0.0.1:${disabledServer.address().port}/api/history`, { headers: { origin: 'https://example.test' } });
  assert.equal(disabledResponse.status, 200);
  assert.deepEqual(await disabledResponse.json(), { enabled: false });
  assert.equal(disabledResponse.headers.has('access-control-allow-origin'), false);

  addThread(store, 'api-thread', { byModel: { 'gpt-5': usage(100, 25) }, updatedAt: Date.now() });
  const ledger = new UsageLedger({ file: path.join(dir, 'history.json') });
  ledger.observe(store);
  const enabledServer = await startWeb(store, { port: 0, ledger });
  t.after(() => closeServer(enabledServer));
  const response = await fetch(`http://127.0.0.1:${enabledServer.address().port}/api/history?days=2`, { headers: { origin: 'https://example.test' } });
  const body = await response.json();
  assert.equal(body.enabled, true);
  assert.deepEqual(Object.keys(body).sort(), ['byModel', 'byProvider', 'currency', 'days', 'enabled', 'generatedAt', 'month', 'pricingDate', 'since', 'today', 'week']);
  assert.equal(body.days.length, 2);
  assert.deepEqual(Object.keys(body.today), ['usage', 'cost', 'acus']);
  assert.equal(body.days[1].byProvider.codex.usage.total, 125);
  assert.equal(response.headers.has('access-control-allow-origin'), false);
});

test('defaultLedgerFile accepts the configured history path', () => {
  assert.equal(defaultLedgerFile({ AGENT_TOKEN_METER_HISTORY: '/tmp/custom-history.json' }), '/tmp/custom-history.json');
});
