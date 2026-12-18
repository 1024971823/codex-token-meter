import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Workbench, parseModels, terminalCommand } from '../plugins/codex-token-meter/src/workbench.js';

test('Codex uses its CLI catalog, hiding unlisted, repeated and unsafe IDs', () => {
  const models = [
    { slug: 'local-1', display_name: 'Local model', visibility: 'list' },
    { slug: 'local-1', visibility: 'list' },
    { slug: 'hidden-2', visibility: 'hide' },
    { slug: 'not-listed', visibility: 'none' },
    { slug: '--resume', visibility: 'list' },
    { slug: 'bad\narg', visibility: 'list' },
    { slug: 'bad;arg', visibility: 'list' },
    { slug: '__proto__', visibility: 'list' },
    null,
  ];
  assert.deepEqual(parseModels('codex', JSON.stringify({ models })), [{ id: 'local-1', label: 'Local model' }]);
  assert.throws(() => parseModels('devin-cloud', '{}'));
  assert.throws(() => parseModels('toString', '{}'));
});

test('Claude uses only the SDK initialization reply, preserving aliases, not the resolved IDs', () => {
  const reply = (request_id) => JSON.stringify({ type: 'control_response', response: {
    request_id, subtype: 'success', response: { models: [
      { value: 'default' }, { value: request_id === 'list-models' ? 'opus' : 'other', displayName: 'Mapped', resolvedModel: 'another-id' },
      { value: 'sonnet', displayName: 'Mapped' },
    ] },
  } });
  assert.deepEqual(parseModels('claude', [reply('other'), reply('list-models'), ''].join('\n')), [
    { id: 'opus', label: 'Mapped' }, { id: 'sonnet', label: 'Mapped' },
  ]);
  assert.throws(() => parseModels('claude', reply('other')));
});

test('Antigravity reads tab-separated aliases, not arbitrary log messages', () => {
  assert.deepEqual(parseModels('antigravity', 'Available models:\r\nalpha-high\tAlpha (High)\r\nmore info\n'), [
    { id: 'alpha-high', label: 'Alpha (High)' },
  ]);
});

test('omp keeps distinct provider selectors and does not mix non-chat models', () => {
  assert.deepEqual(parseModels('omp', JSON.stringify({ models: [
    { kind: 'chat', selector: 'a/alpha', name: 'Alpha' },
    { kind: 'chat', selector: 'b/alpha', name: 'Alpha' },
    { kind: 'embedding', selector: 'b/vec' },
  ] })), [{ id: 'a/alpha', label: 'Alpha' }, { id: 'b/alpha', label: 'Alpha' }]);
});

test('local Devin selects CLI family slugs only, not cloud model tiers', () => {
  assert.deepEqual(parseModels('devin-local', JSON.stringify({ families: [{ slug: 'beta', family_label: 'Beta' }] })), [
    { id: 'beta', label: 'Beta' },
  ]);
});

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub 测试 '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'workbench-models.json');
  const catalogs = { codex: [{ id: 'alpha' }], antigravity: [{ id: 'beta' }], omp: [{ id: 'dev/alpha' }] };
  const create = (query = async (id) => catalogs[id] || [], supportsNoDaemon = () => false) => new Workbench({
    file, resolve: (bin) => bin === 'devin' ? null : path.join(dir, bin), query, supportsNoDaemon,
  });
  return { dir, create, catalogs, file };
}

test('each CLI remembers its own selected model on every fresh launch, including after restart', async (t) => {
  const { dir, create, file } = setup(t);
  const w = create();
  await w.catalog('codex');
  await w.catalog('antigravity');
  w.select('codex', 'alpha');
  w.select('antigravity', 'beta');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { codex: 'alpha', antigravity: 'beta' });
  const next = create();
  for (const tool of [w, next]) {
    assert.deepEqual(await tool.prepare('codex', 'alpha', dir), { file: path.join(dir, 'codex'), args: ['--model', 'alpha'], cwd: dir });
    assert.deepEqual(await tool.prepare('antigravity', 'beta', dir), { file: path.join(dir, 'agy'), args: ['--model', 'beta'], cwd: dir });
  }
  next.select('codex', null);
  assert.deepEqual((await create().prepare('codex', null, dir)).args, []);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { antigravity: 'beta' });
});

test('Codex can run without a daemon package only when the installed CLI supports it', async (t) => {
  const { create, dir } = setup(t);
  const w = create(undefined, async (file) => {
    assert.equal(file, path.join(dir, 'codex'));
    return true;
  });
  await w.catalog('codex');
  w.select('codex', 'alpha');
  assert.deepEqual((await w.prepare('codex', 'alpha', dir)).args, ['--model', 'alpha', '--no-daemon']);
  assert.deepEqual((await create().prepare('codex', 'alpha', dir)).args, ['--model', 'alpha']);
  w.select('codex', null);
  assert.deepEqual((await w.prepare('codex', null, dir)).args, ['--no-daemon']);
  assert.deepEqual((await w.prepare('claude', null, dir)).args, []);
});

test('CLI queries, capability checks and terminal launches inherit only absolute PATH entries',
  { skip: process.platform !== 'linux' }, async (t) => {
    const { dir, file } = setup(t);
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    const log = path.join(bin, 'paths');
    const record = `#!/bin/sh
printf '%s\\n' "$PATH" >> "\${0%/*}/paths"
`;
    const cli = path.join(bin, 'codex');
    fs.writeFileSync(cli, record + `printf '%s\\n' '{"models":[{"slug":"alpha","visibility":"list"}]}'\n`, { mode: 0o700 });
    fs.writeFileSync(path.join(bin, 'xdg-terminal-exec'), record, { mode: 0o700 });
    const original = process.env.PATH;
    t.after(() => { if (original === undefined) delete process.env.PATH; else process.env.PATH = original; });
    const mixed = `.:${bin}::relative/bin:..:`;
    process.env.PATH = mixed;
    const w = new Workbench({ file });
    await w.catalog('codex');
    w.select('codex', 'alpha');
    await w.start('codex', 'alpha', () => dir);
    assert.equal(process.env.PATH, mixed);
    assert.deepEqual(fs.readFileSync(log, 'utf8').split('\n'), [bin, bin, bin, bin, '']);

    // Empty PATH itself means the current directory on POSIX.
    process.env.PATH = '.::relative';
    await new Workbench({ file, resolve: () => cli }).catalog('codex');
    assert.ok(fs.readFileSync(log, 'utf8').split('\n')[4].split(':').every(path.isAbsolute));
  });

test('rejects mismatched, retired and missing CLI choices without silently switching models', async (t) => {
  const { create, dir, catalogs } = setup(t);
  const w = create();
  assert.throws(() => w.select('codex', 'alpha'));
  await w.catalog('codex');
  await w.catalog('antigravity');
  for (const model of ['beta', '--option', false, { id: 'alpha' }]) assert.throws(() => w.select('codex', model));
  for (const id of ['devin-local', 'devin-cloud', '__proto__', 'constructor', ['codex']]) await assert.rejects(w.catalog(id));
  w.select('codex', 'alpha');
  await assert.rejects(w.prepare('codex', null, dir));
  await assert.rejects(w.prepare('codex', 'alpha', 'relative'));
  catalogs.codex = [{ id: 'other' }];
  await assert.rejects(w.prepare('codex', 'alpha', dir), /不可用/);
  assert.equal(w.tools().find((t) => t.id === 'codex').selected, 'alpha');
  assert.ok(!w.tools().some((t) => t.id === 'devin-cloud'));
});

test('simultaneous picker requests share a single query per CLI but the next refresh replaces old choices', async (t) => {
  const { create } = setup(t);
  const pending = [];
  const w = create((id) => new Promise((resolve) => pending.push({ id, resolve })));
  const requests = Array.from({ length: 12 }, () => w.catalog('codex'));
  const other = w.catalog('claude');
  assert.deepEqual(pending.map((p) => p.id), ['codex', 'claude']);
  pending[1].resolve([{ id: 'opus' }]);
  await other;
  pending[0].resolve([{ id: 'stale' }]);
  for (const models of await Promise.all(requests)) assert.deepEqual(models, [{ id: 'stale' }]);
  const refresh = w.catalog('codex');
  assert.throws(() => w.select('codex', 'stale'));
  pending[2].resolve([{ id: 'fresh' }]);
  await refresh;
  assert.throws(() => w.select('codex', 'stale'));
  assert.equal(w.select('codex', 'fresh'), 'fresh');
  assert.equal(w.select('claude', 'opus'), 'opus');
});

test('a failed shared lookup invalidates old choices and releases the next retry', async (t) => {
  const { create } = setup(t);
  let calls = 0;
  const w = create(async () => {
    if (++calls === 2) throw new Error('unavailable');
    return [{ id: 'alpha' }];
  });
  await w.catalog('codex');
  await Promise.all([assert.rejects(w.catalog('codex'), /unavailable/), assert.rejects(w.catalog('codex'), /unavailable/)]);
  assert.throws(() => w.select('codex', 'alpha'));
  await w.catalog('codex');
  assert.equal(calls, 3);
  assert.equal(w.select('codex', 'alpha'), 'alpha');
});

test('failed writes never change the choice in memory or launch with an unsaved model', async (t) => {
  const { create, file } = setup(t);
  const w = create();
  await w.catalog('codex');
  fs.mkdirSync(file);
  assert.throws(() => w.select('codex', 'alpha'), /保存失败/);
  assert.equal(w.tools().find((t) => t.id === 'codex').selected, null);
});

test('omp receives a fresh session ID even with auto-resume enabled', async (t) => {
  const { create, dir } = setup(t);
  const w = create();
  await w.catalog('omp');
  w.select('omp', 'dev/alpha');
  const start = () => w.prepare('omp', 'dev/alpha', dir);
  const first = (await start()).args;
  assert.deepEqual(first.slice(0, 3), ['--model', 'dev/alpha', '--session-id']);
  assert.match(first[3], /^[a-f0-9-]{36}$/);
  assert.notEqual((await start()).args[3], first[3]);
});

test('a canceled folder chooser never starts a session; one confirmation opens one terminal', async (t) => {
  const { create, dir } = setup(t);
  const w = create();
  const opened = [];
  const start = (pick) => w.start('codex', 'alpha', pick, (cmd) => opened.push(cmd));
  await w.catalog('codex');
  w.select('codex', 'alpha');
  assert.equal(await start(() => null), false);
  assert.equal(opened.length, 0);
  let confirm;
  const pending = start(() => new Promise((resolve) => { confirm = resolve; }));
  await assert.rejects(start(() => dir), /正在/);
  confirm(dir);
  assert.equal(await pending, true);
  assert.deepEqual(opened, [{ file: path.join(dir, 'codex'), args: ['--model', 'alpha'], cwd: dir }]);
});

test('terminal launch keeps directory and model as data, including spaces and shell metacharacters', () => {
  const command = { file: '/opt/my cli/codex', args: ['--model', 'org/name:tag'], cwd: "/work/中文 & it's $(pwd)" };
  const build = (platform, find) => terminalCommand(command, platform, find);
  const linux = build('linux', (bin) => `/usr/bin/${bin}`);
  assert.equal(linux.file, '/usr/bin/xdg-terminal-exec');
  assert.deepEqual(linux.args, ['--dir=' + command.cwd, '--', command.file, ...command.args]);
  assert.throws(() => build('linux', () => null), /终端/);
  const mac = build('darwin');
  assert.equal(mac.file, '/usr/bin/osascript');
  assert.ok(!mac.args[1].includes(command.cwd));
  assert.deepEqual(mac.args.slice(2, 4), [command.cwd, '/usr/bin/env']);
  assert.ok(mac.args[4].startsWith('PATH='));
  assert.deepEqual(mac.args.slice(-3), [command.file, ...command.args]);
  const win = build('win32', () => 'wt.exe');
  assert.equal(win.file, 'wt.exe');
  assert.deepEqual(win.args.slice(-3), [command.file, ...command.args]);
});
