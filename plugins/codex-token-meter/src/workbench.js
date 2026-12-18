// Desktop only. Model choices come from the running CLI, not prices or usage logs.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { findBinaries, TOOLS } from './detect.js';

// Don't use the Antigravity IDE binary or map Devin Cloud to a local CLI.
const CLI = {
  codex: { bin: 'codex', args: ['debug', 'models'] },
  claude: {
    bin: 'claude',
    args: ['--print', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      '--no-session-persistence', '--safe-mode', '--strict-mcp-config', '--tools', ''],
    // SDK handshake only. No user message, model turn or resumed conversation.
    input: JSON.stringify({ type: 'control_request', request_id: 'list-models', request: { subtype: 'initialize', hooks: {} } }) + '\n',
  },
  antigravity: { bin: 'agy', args: ['models'] },
  'devin-local': { bin: 'devin', args: ['models', 'list', '--format', 'json', '--process-model', 'in-process'] },
  omp: { bin: 'omp', args: ['models', '--json', '--no-extensions'] },
};

function definition(id) {
  if (typeof id !== 'string' || !Object.hasOwn(CLI, id)) throw new Error('不支持此工具。');
  return CLI[id];
}

// The CLI itself and its interpreter (e.g. /usr/bin/env node) must use the
// same absolute search path even when the child runs in a selected project.
function cliPath() {
  const dirs = (process.env.PATH || '').split(path.delimiter).filter((p) => path.isAbsolute(p));
  if (process.platform === 'darwin') dirs.push('/opt/homebrew/bin', '/usr/local/bin');
  // An empty PATH would still search the working directory on POSIX.
  return dirs.join(path.delimiter) || (process.platform === 'win32' ? path.dirname(process.execPath) : '/usr/bin:/bin');
}

function childEnv() {
  const env = { ...process.env };
  if (process.platform === 'win32') {
    // Node passes only the first case-insensitive match to a Windows child.
    for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key];
  }
  env.PATH = cliPath();
  return env;
}

function executable(bin) {
  const [file] = findBinaries([bin], { PATH: cliPath(), PATHEXT: '.EXE' });
  if (!file || !path.isAbsolute(file)) return null;
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return file;
  } catch { return null; }
}

const validModel = (id) => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_./:@+\[\]-]{0,255}$/.test(id);

export function parseModels(tool, text) {
  const models = new Map();
  const add = (id, label) => {
    if (!validModel(id) || models.has(id)) return;
    const name = typeof label === 'string' ? label.trim().slice(0, 160) : '';
    models.set(id, { id, label: name || id });
  };
  switch (tool) {
    case 'codex':
      for (const m of JSON.parse(text).models) {
        if (m?.visibility === 'list') add(m.slug, m.display_name);
      }
      break;
    case 'claude': {
      // Only the reply to our initialization request describes the CLI picker.
      const reply = text.trim().split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line))
        .find((r) => r.type === 'control_response' && r.response?.request_id === 'list-models');
      if (reply?.response.subtype !== 'success') throw new Error('未收到 Claude Code 模型目录。');
      for (const m of reply.response.response.models) {
        if (m?.value !== 'default') add(m?.value, m?.displayName);
      }
      break;
    }
    case 'antigravity':
      for (const line of text.split(/\r?\n/)) {
        const [id, label] = line.split('\t');
        if (label) add(id, label);
      }
      break;
    case 'devin-local':
      for (const m of JSON.parse(text).families) add(m?.slug, m?.family_label);
      break;
    case 'omp':
      for (const m of JSON.parse(text).models) {
        if (m?.kind === 'chat') add(m.selector, m.name);
      }
      break;
    default: throw new Error('不支持此工具。');
  }
  return [...models.values()];
}

function queryModels(id, file, cwd) {
  const { args, input } = definition(id);
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, {
      cwd, windowsHide: true, timeout: 15000, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024,
      env: { ...childEnv(), NO_COLOR: '1', TERM: 'dumb' },
    }, (err, stdout, stderr) => {
      // No raw CLI output or configuration data crosses the renderer boundary.
      if (err) {
        if (err.killed) return reject(new Error('读取模型超时，请检查网络后刷新。'));
        if (/not logged in|unauthorized|not authenticated|sign in|log in/i.test(stderr)) {
          return reject(new Error('此 CLI 尚未登录，请在终端登录后刷新。'));
        }
        return reject(new Error('读取模型失败，请检查 CLI 版本、账号与网络后刷新。'));
      }
      try { resolve(parseModels(id, stdout)); }
      catch { reject(new Error('此版本返回的模型目录无法识别，请检查 CLI 版本。')); }
    });
    child.stdin?.on('error', () => {}); // A CLI that exits early can close stdin before the handshake.
    child.stdin?.end(input);
  });
}

// Standalone Codex binaries may have no companion daemon package. Older
// versions don't recognize the switch, so check the same binary we launch.
function codexSupportsNoDaemon(file) {
  return new Promise((resolve) => {
    execFile(file, ['--help'], { cwd: os.homedir(), env: childEnv(), timeout: 3000, windowsHide: true }, (err, stdout) => {
      resolve(!err && /^\s*--no-daemon(?:\s|$)/m.test(stdout));
    });
  });
}

export class Workbench {
  constructor({ file, resolve = executable, query = queryModels, supportsNoDaemon = codexSupportsNoDaemon }) {
    this.file = file;
    this.resolve = resolve;
    this.query = query;
    this.supportsNoDaemon = supportsNoDaemon;
    this.catalogs = new Map();
    this.pendingCatalogs = new Map();
    this.preferences = {};
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const id of Object.keys(CLI)) if (validModel(saved?.[id])) this.preferences[id] = saved[id];
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error('工作台模型偏好文件损坏或不可读，无法载入。');
    }
  }

  tools() {
    return Object.entries(CLI).map(([id, { bin }]) => ({
      id, bin, name: TOOLS[id === 'devin-local' ? 'devin' : id].name,
      installed: !!this.resolve(bin), selected: this.preferences[id] ?? null,
    }));
  }

  binary(id) {
    const { bin } = definition(id);
    const file = this.resolve(bin);
    if (!file) throw new Error(`未找到可执行的 ${bin}，请检查安装和 PATH。`);
    return file;
  }

  async catalog(id) {
    definition(id);
    // Only coalesce in-flight picker requests. Project checks in prepare()
    // must always use their own working directory and a fresh query.
    if (this.pendingCatalogs.has(id)) return this.pendingCatalogs.get(id);
    this.catalogs.delete(id);
    const request = Promise.resolve(this.query(id, this.binary(id), os.homedir()))
      .then((models) => {
        this.catalogs.set(id, new Set(models.map((m) => m.id)));
        return models;
      })
      .finally(() => this.pendingCatalogs.delete(id));
    this.pendingCatalogs.set(id, request);
    return request;
  }

  select(id, model) {
    definition(id);
    if (model !== null && (!validModel(model) || !this.catalogs.get(id)?.has(model))) {
      throw new Error('请选择当前工具提供的模型。');
    }
    const next = { ...this.preferences };
    if (model === null) delete next[id];
    else next[id] = model;
    const temp = `${this.file}.${randomUUID()}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(temp, JSON.stringify(next, null, 2), { mode: 0o600, flag: 'wx' });
      fs.renameSync(temp, this.file);
    } catch {
      try { fs.unlinkSync(temp); } catch {}
      throw new Error('模型偏好保存失败，请检查工作台目录的写入权限。');
    }
    this.preferences = next;
    return model;
  }

  async prepare(id, expected, cwd) {
    const file = this.binary(id);
    const model = this.preferences[id] ?? null;
    if (model !== expected) throw new Error('模型选择已更改，请重新确认。');
    if (!path.isAbsolute(cwd) || !fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error('项目目录不可用，请重新选择。');
    }
    // Project-level settings and account access can differ from the last picker load.
    if (model && !(await this.query(id, file, cwd)).some((m) => m.id === model)) {
      throw new Error('所选模型在该项目中已不可用，请刷新后改选或恢复默认。');
    }
    const args = model ? ['--model', model] : [];
    if (id === 'codex' && await this.supportsNoDaemon(file)) args.push('--no-daemon');
    if (id === 'omp') args.push('--session-id', randomUUID()); // Don't let autoResume reuse an old session.
    if ((this.preferences[id] ?? null) !== model) throw new Error('模型选择已更改，请重新确认。');
    return { file, args, cwd };
  }

  async start(id, expected, chooseDirectory, open = openTerminal) {
    if (this.starting) throw new Error('正在新建会话，请勿重复操作。');
    this.binary(id);
    this.starting = true;
    try {
      const cwd = await chooseDirectory();
      if (!cwd) return false;
      await open(await this.prepare(id, expected, cwd));
      return true;
    } finally {
      this.starting = false;
    }
  }
}

// Pass argv separately. Terminal.app requires AppleScript; all data is passed as
// parameters and quoted *by* AppleScript, never interpolated into the script.
export function terminalCommand({ file, args, cwd }, platform = process.platform, find = executable) {
  if (platform === 'darwin') {
    const script = `on run argv
      set lineText to "cd " & quoted form of (item 1 of argv) & " && exec"
      repeat with part in rest of argv
        set lineText to lineText & " " & quoted form of (contents of part)
      end repeat
      tell application "Terminal"
        do script lineText
        activate
      end tell
    end run`;
    // Terminal.app starts its own login shell; it doesn't inherit osascript's environment.
    return { file: '/usr/bin/osascript', args: ['-e', script, cwd, '/usr/bin/env', `PATH=${cliPath()}`, file, ...args] };
  }
  if (platform === 'win32') {
    const wt = find('wt');
    if (!wt) throw new Error('需要 Windows Terminal 终端 (wt.exe)。');
    if (/[;\r\n]/.test(cwd + file)) throw new Error('Windows Terminal 不支持路径中的分号或换行。');
    return { file: wt, args: ['-w', 'new', 'new-tab', '-d', cwd, file, ...args] };
  }
  for (const [bin, prefix] of [
    ['xdg-terminal-exec', [`--dir=${cwd}`, '--']], ['gnome-terminal', ['--working-directory', cwd, '--']],
    ['x-terminal-emulator', ['-e']], ['konsole', ['--workdir', cwd, '-e']], ['xterm', ['-e']],
  ]) {
    const terminal = find(bin);
    if (terminal) return { file: terminal, args: [...prefix, file, ...args] };
  }
  throw new Error('未找到可用终端，请安装系统终端后重试。');
}

function openTerminal(session) {
  const { file, args } = terminalCommand(session);
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd: session.cwd, env: childEnv(), shell: false, detached: true, stdio: 'ignore' });
    // Some launchers exit immediately; others live as long as the terminal.
    const timer = setTimeout(resolve, 800);
    const finish = (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error('终端未能启动，请检查终端安装与系统权限。'));
    };
    child.once('error', () => finish(1));
    child.once('exit', finish);
    child.unref();
  });
}
