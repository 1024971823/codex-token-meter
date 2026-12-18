// Agent Token Meter desktop app: runs the multi-provider hub + local dashboard
// in the main process and shows it in a main window, an always-on-top mini
// window and a tray menu. Everything stays on 127.0.0.1.
import { app, BrowserWindow, WebContentsView, Menu, Tray, dialog, ipcMain, nativeImage, nativeTheme, safeStorage, shell } from 'electron';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { TaskCenter } from './tasks.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const METER = app.isPackaged ? path.join(process.resourcesPath, 'meter') : path.join(HERE, '..', 'plugins', 'codex-token-meter');
const load = (rel) => import(pathToFileURL(path.join(METER, rel)).href);
const SMOKE = process.argv.includes('--smoke');

const { Hub, PROVIDER_IDS, PROVIDER_META } = await load('src/hub.js');
const { startWeb } = await load('src/web.js');
const { useSqlJs } = await load('src/sqlite.js');
const { UsageLedger } = await load('src/ledger.js');
const { Workbench } = await load('src/workbench.js');
const localURL = name => pathToFileURL(path.join(HERE, `${name}.html`)).href;
const PAGES = ['dashboard', 'tasks', 'workbench', 'settings'];
const HEADER_HEIGHT = 54; // shell.html; the rest of the window belongs to the active view.
try {
  useSqlJs(createRequire(import.meta.url)('sql.js'));
} catch {}

const DEFAULTS = { providers: [...PROVIDER_IDS], sinceHours: 24, port: 4399, miniOnTop: true, devin: { orgId: '', baseUrl: '' }, devinKey: null };
const configFile = () => path.join(app.getPath('userData'), 'config.json');

function readConfig() {
  try {
    const cfg = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(configFile(), 'utf8')) };
    // Migration: the persisted provider list is a frozen snapshot from first run,
    // so newly introduced providers (e.g. omp) never appear. There is no UI to
    // remove providers, so a missing id means "didn't exist yet", not "removed" —
    // union the persisted list with everything currently known.
    if (Array.isArray(cfg.providers)) {
      cfg.providers = PROVIDER_IDS.filter((id) => cfg.providers.includes(id) || !cfg.providersSealed);
    }
    return cfg;
  } catch {
    return { ...DEFAULTS };
  }
}

function writeConfig(cfg) {
  fs.mkdirSync(path.dirname(configFile()), { recursive: true });
  fs.writeFileSync(configFile(), JSON.stringify(cfg, null, 2), { mode: 0o600 });
}

// The Devin API key is only persisted encrypted with the OS keychain (safeStorage).
// Without one it is kept in memory for this run and never written to disk.
let sessionDevinKey = null;

function encodeKey(key) {
  if (!key) return null;
  if (safeStorage.isEncryptionAvailable()) return { enc: safeStorage.encryptString(key).toString('base64') };
  sessionDevinKey = key;
  return null;
}

function decodeKey(stored) {
  if (stored?.enc) {
    try {
      return safeStorage.decryptString(Buffer.from(stored.enc, 'base64'));
    } catch {
      return null;
    }
  }
  return sessionDevinKey || process.env.DEVIN_API_KEY || null;
}

let config;
let hub;
let ledger;
let server;
let baseUrl;
let mainWin = null;
let miniWin = null;
const views = new Map();
const loads = new WeakMap();
let activePage = 'dashboard';
let front = null; // The requested page may still be loading behind this view.
let transition = null;
let theme = nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
let workbench;
let workbenchContext;
let tasks;
let taskRevision = 0;
let tray = null;
let quitting = false;

function createHub() {
  taskRevision++; // Settings can replace the hub with one at the same version.
  ledger?.detach();
  const h = new Hub({
    providers: config.providers.filter((id) => PROVIDER_IDS.includes(id)),
    sinceHours: config.sinceHours,
    devin: { apiKey: decodeKey(config.devinKey), orgId: config.devin?.orgId || undefined, baseUrl: config.devin?.baseUrl || undefined },
  });
  h.start();
  ledger?.attach(h);
  return h;
}

/** Re-points the running web server at a new hub (the server reads the store passed at start). */
async function restartServer() {
  if (server) {
    const old = server;
    await new Promise((r) => {
      old.close(() => r());
      old.closeAllConnections?.();
    });
  }
  for (const port of [config.port, 0]) {
    try {
      server = await startWeb(hub, { port, host: '127.0.0.1', ledger });
      break;
    } catch (e) {
      if (e.code !== 'EADDRINUSE') throw e;
    }
  }
  baseUrl = `http://127.0.0.1:${server.address().port}`;
}

const webPrefs = (preload = 'preload.cjs') => ({ preload: path.join(HERE, preload), contextIsolation: true, nodeIntegration: false, sandbox: true });

function routeLinks(win, external = false) {
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (external && /^https?:\/\//.test(url) && new URL(url).origin !== baseUrl) shell.openExternal(url);
    return { action: 'deny' };
  });
}

function layoutPage() {
  const [width, height] = mainWin.getContentSize();
  const bounds = { x: 0, y: HEADER_HEIGHT, width, height: Math.max(0, height - HEADER_HEIGHT) };
  for (const view of views.values()) {
    if (view.getVisible() || view === views.get(activePage)) view.setBounds(bounds);
  }
}

function notifyPage() {
  if (!mainWin || mainWin.webContents.isLoadingMainFrame()) return;
  const failed = !!loads.get(views.get(activePage))?.failed;
  mainWin.webContents.send('hub:page', activePage, failed);
}

// A new request supersedes older ones (e.g. a settings change during startup).
// Remember failures so the next click really reloads instead of reusing Chromium's error page.
function loadSurface(surface, url) {
  const load = { failed: false };
  loads.set(surface, load);
  const contents = surface.webContents;
  load.ready = contents.loadURL(url).catch(() => {
    if (loads.get(surface) !== load || contents.isDestroyed()) return;
    load.failed = true;
    if (surface === views.get(activePage)) {
      finishTransition();
      for (const view of views.values()) view.setVisible(false);
      front = null;
      notifyPage();
    } else if (surface === mainWin || surface === miniWin) {
      console.error('无法加载窗口，请重新打开。');
    }
  });
  // A settings save may replace the dashboard load while we are preparing it.
  if (transition?.to === surface) {
    finishTransition();
    switchPage(views.get(activePage));
  }
  return load.ready;
}

// Fade the old live view over an already painted destination. No screenshots
// or page data cross renderer boundaries. A root image keeps the body's
// background inside the animation instead of on Chromium's opaque canvas.
const PAGE_FADE = `
  html, dialog[open], dialog[open]::backdrop { pointer-events: none !important }
  html { background-image: linear-gradient(transparent, transparent) }
  @media (prefers-reduced-motion: no-preference) {
    @keyframes hub-out { from { opacity: 1 } to { opacity: 0 } }
    html, dialog[open], dialog[open]::backdrop {
      animation: hub-out 180ms cubic-bezier(.25,.1,.25,1) both paused !important;
    }
  }`;

// Two frames refresh a retained page after layout changes. For a cold page
// the compositor can still lag behind rAF, especially with no fade to cover it.
const PAGE_PAINT = `new Promise(resolve => {
  const deadline = performance.now() + 400;
  const painted = () => {
    if (performance.getEntriesByName('first-contentful-paint').length || performance.now() >= deadline) resolve();
    else requestAnimationFrame(painted);
  };
  requestAnimationFrame(() => requestAnimationFrame(painted));
})`;

function finishTransition() {
  if (!transition) return;
  const { outgoing, to, style, timer } = transition;
  transition = null;
  clearTimeout(timer);
  if (to.webContents && !to.webContents.isDestroyed()) {
    // Electron ignores the renderer's hidden notification while throttling is off.
    to.webContents.setBackgroundThrottling(true);
    if (to !== front) to.setVisible(false);
  }
  style.then(key => {
    if (key && !outgoing.isDestroyed()) return outgoing.removeInsertedCSS(key);
  }).catch(() => {});
}

function present(view) {
  mainWin.contentView.addChildView(view);
  view.setVisible(true);
  if (front && front !== view) front.setVisible(false);
  front = view;
  if (view === views.get(activePage)) view.webContents.focus();
}

async function switchPage(view, animate = true) {
  // Discard superseded loads immediately. Once a fade starts, let it finish
  // without snapping and go straight to the last tab requested in that time.
  if (animate && (transition?.fading || transition?.to === view)) return;
  const load = loads.get(view);
  finishTransition();
  if (view === front) { view.webContents.focus(); return; }
  if (!front || !animate) return present(view);
  const outgoing = front.webContents;
  const contents = view.webContents;
  mainWin.webContents.focus();
  const style = outgoing.insertCSS(PAGE_FADE).catch(() => null);
  const next = transition = { outgoing, to: view, style };
  await load.ready;
  if (next !== transition || load.failed || contents.isDestroyed()) return;
  // Covered WebContentsViews normally suspend animation frames. Only lift
  // throttling while prepainting; never show the cached frame of a hidden tab.
  contents.setBackgroundThrottling(false);
  view.setVisible(true);
  const done = () => {
    if (next !== transition) return;
    present(view);
    finishTransition();
    const latest = views.get(activePage);
    if (latest !== view) switchPage(latest);
  };
  next.timer = setTimeout(done, 600); // Hidden or minimized during the handoff.
  await Promise.all([style, contents.executeJavaScriptInIsolatedWorld(1001, [{ code: PAGE_PAINT }]).catch(() => {})]);
  if (next !== transition) return;
  if (!mainWin.isVisible() || outgoing.isDestroyed()) return done();
  next.fading = true;
  await outgoing.executeJavaScriptInIsolatedWorld(1001, [{ code: `
    Promise.all(document.getAnimations().filter(a => a.animationName === 'hub-out').map(a => {
      a.play();
      return a.finished.then(() => {});
    }))` }]).catch(() => {});
  done();
}

function createMain() {
  const win = new BrowserWindow({ width: 1320, height: 840, minWidth: 720, minHeight: 480, title: 'Agent Hub', backgroundColor: '#eaeef0', icon: path.join(HERE, 'build', 'icon.png'), show: false, webPreferences: webPrefs() });
  mainWin = win;
  if (!SMOKE) win.once('ready-to-show', () => win.show());
  win.setMenuBarVisibility(false);
  routeLinks(win);
  win.on('resize', layoutPage);
  // isLoadingMainFrame() can still be true at did-finish-load.
  win.webContents.on('did-stop-loading', notifyPage);
  loadSurface(win, localURL('shell'));
  win.on('close', (e) => {
    if (!quitting && tray) {
      e.preventDefault();
      finishTransition();
      views.get('settings')?.webContents.send('hub:leave');
      win.hide();
    }
  });
  win.on('closed', () => {
    finishTransition();
    front = null;
    for (const view of views.values()) {
      if (!view.webContents.isDestroyed()) view.webContents.close();
    }
    views.clear();
    mainWin = null;
  });
}

// Keep each page's state and sandbox, but give all pages one native window.
function openPage(page, reload = false) {
  if (!PAGES.includes(page)) throw new Error('未知页面。');
  const first = !mainWin;
  if (first) createMain();
  else if (loads.get(mainWin)?.failed || mainWin.webContents.isCrashed()) loadSurface(mainWin, localURL('shell'));
  let view = views.get(page);
  if (!view) {
    const preload = page === 'tasks' || page === 'workbench' ? `${page}-preload.cjs` : 'preload.cjs';
    // A never-shown host has no composited surface for child-view screenshots.
    view = new WebContentsView({ webPreferences: { ...webPrefs(preload), offscreen: SMOKE, focusOnNavigation: false } });
    routeLinks(view, page === 'dashboard');
    view.setVisible(false);
    view.setBackgroundColor('#00000000');
    view.webContents.on('did-finish-load', () => view.webContents.send('hub:theme', theme));
    views.set(page, view);
    mainWin.contentView.addChildView(view, 0);
    reload = true;
  }
  if (activePage === 'settings' && page !== activePage) views.get('settings')?.webContents.send('hub:leave');
  activePage = page;
  layoutPage();
  if (reload || loads.get(view)?.failed || view.webContents.isCrashed()) {
    loadSurface(view, page === 'dashboard' ? `${baseUrl}/` : localURL(page));
  }
  const animate = !SMOKE && mainWin.isVisible() && !mainWin.isMinimized();
  if (!first && !SMOKE) {
    if (mainWin.isMinimized()) mainWin.restore();
    if (!mainWin.isVisible()) mainWin.show();
    if (!mainWin.isFocused()) mainWin.focus();
  }
  switchPage(view, animate);
  notifyPage();
  return view;
}

function openMini() {
  if (miniWin && !miniWin.isDestroyed()) {
    if (loads.get(miniWin)?.failed || miniWin.webContents.isCrashed()) loadSurface(miniWin, `${baseUrl}/mini`);
    miniWin.show();
    miniWin.focus();
    return miniWin;
  }
  miniWin = new BrowserWindow({ width: 360, height: 520, minWidth: 280, minHeight: 240, title: 'Agent Token Meter · Mini', backgroundColor: nativeTheme.shouldUseDarkColors ? '#0e1619' : '#eef2f3', alwaysOnTop: config.miniOnTop, skipTaskbar: false, maximizable: false, fullscreenable: false, show: false, webPreferences: webPrefs() });
  if (!SMOKE) miniWin.once('ready-to-show', () => miniWin.show());
  miniWin.setMenuBarVisibility(false);
  if (config.miniOnTop) miniWin.setAlwaysOnTop(true, 'floating');
  routeLinks(miniWin, true);
  loadSurface(miniWin, `${baseUrl}/mini`);
  miniWin.on('closed', () => (miniWin = null));
  return miniWin;
}

function buildTray() {
  const img = nativeImage.createFromPath(path.join(HERE, 'build', 'tray.png'));
  if (process.platform === 'darwin') img.setTemplateImage(true);
  tray = new Tray(img);
  tray.setToolTip('Agent Token Meter');
  const refresh = () => {
    const snap = hub.snapshot({ limit: 1 });
    const t = snap.totals;
    const fmt = (n) => (n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n || 0));
    tray.setToolTip(`Agent Token Meter — ${fmt(t.all.total)} tokens${t.cost != null ? ` · ~$${t.cost.toFixed(2)}` : ''}${t.acus != null ? ` · ${Math.round(t.acus * 100) / 100} ACU` : ''}`);
    const providers = snap.providers.map((p) => ({ label: `${p.name}: ${p.state}${p.sessions ? ` (${p.sessions})` : ''}`, enabled: false }));
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: '打开仪表盘', click: () => openPage('dashboard') },
        { label: 'Agent Hub · 任务中心', click: () => openPage('tasks') },
        { label: 'Agent Hub · 模型与新会话', click: () => openPage('workbench') },
        { label: '悬浮小窗', click: openMini },
        { label: '小窗置顶', type: 'checkbox', checked: config.miniOnTop, click: (i) => setMiniOnTop(i.checked) },
        { type: 'separator' },
        ...providers,
        { type: 'separator' },
        { label: '设置', click: () => openPage('settings') },
        // Electron's login-item API is macOS/Windows only, and a portable .exe is re-extracted on every run.
        ...(process.platform !== 'linux' && !process.env.PORTABLE_EXECUTABLE_FILE
          ? [{ label: '开机自动启动', type: 'checkbox', checked: app.getLoginItemSettings().openAtLogin, click: (i) => app.setLoginItemSettings({ openAtLogin: i.checked }) }]
          : []),
        { type: 'separator' },
        { label: '退出', click: () => app.quit() },
      ]),
    );
  };
  refresh();
  let pending = null;
  hub.on('change', () => {
    if (!pending) pending = setTimeout(() => ((pending = null), refresh()), 1500);
  });
  tray.on('click', () => { if (process.platform !== 'darwin') openPage(activePage); });
}

function setMiniOnTop(on) {
  config.miniOnTop = on;
  writeConfig(config);
  if (miniWin && !miniWin.isDestroyed()) miniWin.setAlwaysOnTop(on, 'floating');
  return on;
}

// A shared top-level window does not make its views interchangeable IPC senders.
function requirePage(event, page) {
  const surface = page === 'shell' ? mainWin : page === 'mini' ? miniWin : views.get(page);
  const contents = surface?.webContents;
  const url = page === 'dashboard' ? `${baseUrl}/` : page === 'mini' ? `${baseUrl}/mini` : localURL(page);
  if (!contents || contents.isDestroyed() || event.sender !== contents ||
      event.senderFrame !== contents.mainFrame || event.senderFrame?.url !== url) {
    throw new Error('此页面不能操作工作台。');
  }
}

function pageHandler(page, channel, handler) {
  ipcMain.handle(channel, (event, ...args) => {
    requirePage(event, page);
    return handler(...args);
  });
}

pageHandler('mini', 'atm:always-on-top', on => setMiniOnTop(!!on));
pageHandler('mini', 'atm:is-always-on-top', () => miniWin.isAlwaysOnTop());
pageHandler('shell', 'atm:open-mini', () => void openMini());
pageHandler('shell', 'hub:navigate', page => void openPage(page));
pageHandler('shell', 'hub:theme', mode => {
  theme = mode === 'dark' ? 'dark' : 'light';
  for (const view of views.values()) {
    if (!view.webContents.isLoadingMainFrame()) view.webContents.send('hub:theme', theme);
  }
});

// A session supplies display context only, never a launch target or directory.
pageHandler('dashboard', 'atm:open-workbench', (id, sessionId) => {
  if (!PROVIDER_IDS.includes(id) || !PROVIDER_META[id].tool || workbench?.starting) return;
  const current = hub.stores[id]?.threads.get(sessionId)?.model;
  workbenchContext = { id, current: typeof current === 'string' ? current : null };
  openPage('workbench', true);
});

function taskHandler(action, handler) {
  pageHandler('tasks', `tasks:${action}`, (...args) => {
    try {
      return { value: handler(...args) };
    } catch (error) {
      return { error: error.code ? '任务中心不可用，请检查本机目录权限。' : error.message };
    }
  });
}

// Only build a new tree on changes or when a running signal can age out.
function taskSnapshot(previous, roots) {
  const version = `${taskRevision}:${hub.version}:${Math.floor(Date.now() / 15000)}`;
  if (previous === version) return null;
  tasks ??= new TaskCenter(path.join(app.getPath('userData'), 'workbench-tasks.json'));
  return {
    version, rows: tasks.list(roots || hub.roots()),
    providers: Object.fromEntries(PROVIDER_IDS.map(id => [id, PROVIDER_META[id].name])),
  };
}
taskHandler('read', previous => taskSnapshot(previous));
taskHandler('change', request => {
  if (!tasks || !request) throw new Error('请先刷新任务列表。');
  const roots = hub.roots();
  tasks.change(roots, request);
  taskRevision++;
  return taskSnapshot(null, roots);
});
taskHandler('dashboard', () => void openPage('dashboard'));

function workbenchHandler(action, handler) {
  pageHandler('workbench', `workbench:${action}`, async (...args) => {
    try {
      workbench ??= new Workbench({ file: path.join(app.getPath('userData'), 'workbench-models.json') });
      return { value: await handler(...args) };
    } catch (error) {
      return { error: error.code ? '系统操作失败，请检查安装与目录权限。' : error.message };
    }
  });
}

workbenchHandler('init', () => ({ tools: workbench.tools(), ...workbenchContext }));
workbenchHandler('catalog', (id) => workbench.catalog(id));
workbenchHandler('select', (id, model) => workbench.select(id, model));
workbenchHandler('start', (id, model) => workbench.start(id, model, async () => {
  const parent = mainWin;
  const { canceled, filePaths } = await dialog.showOpenDialog(parent, {
    title: `选择项目目录 · ${PROVIDER_META[id].name}`, buttonLabel: '在此新建会话', properties: ['openDirectory'],
  });
  return canceled || parent.isDestroyed() ? null : filePaths[0];
}));
pageHandler('settings', 'atm:provider-status', () => hub.snapshot({ limit: 0 }).providers);
pageHandler('settings', 'atm:get-settings', () => ({
  providers: config.providers,
  all: PROVIDER_IDS.map((id) => ({ id, ...PROVIDER_META[id] })),
  sinceHours: config.sinceHours,
  devinOrgId: config.devin?.orgId || '',
  devinBaseUrl: config.devin?.baseUrl || '',
  devinKeySet: !!decodeKey(config.devinKey),
  devinKeyFromEnv: !config.devinKey && !sessionDevinKey && !!process.env.DEVIN_API_KEY,
  devinKeySessionOnly: !config.devinKey && !!sessionDevinKey,
  keyEncrypted: safeStorage.isEncryptionAvailable(),
  url: baseUrl,
  configFile: configFile(),
}));
pageHandler('settings', 'atm:save-settings', async s => {
  const next = { ...config, devin: { ...config.devin } };
  if (Array.isArray(s.providers)) next.providers = s.providers.filter((id) => PROVIDER_IDS.includes(id));
  if (Number(s.sinceHours) > 0) next.sinceHours = Number(s.sinceHours);
  if (typeof s.devinOrgId === 'string') next.devin.orgId = s.devinOrgId.trim();
  if (typeof s.devinBaseUrl === 'string') next.devin.baseUrl = s.devinBaseUrl.trim();
  if (s.clearDevinKey) {
    next.devinKey = null;
    sessionDevinKey = null;
  }
  else if (typeof s.devinKey === 'string' && s.devinKey.trim()) next.devinKey = encodeKey(s.devinKey.trim());
  config = next;
  writeConfig(config);
  const old = hub;
  hub = createHub();
  old.stop();
  await restartServer();
  const dashboard = views.get('dashboard');
  await Promise.all([
    dashboard && loadSurface(dashboard, `${baseUrl}/`),
    miniWin && loadSurface(miniWin, `${baseUrl}/mini`),
  ]);
  if (tray) {
    tray.destroy();
    buildTray();
  }
  if (hub.stores['devin-cloud']) await hub.stores['devin-cloud'].refresh();
  await hub.detect();
  return hub.snapshot({ limit: 0 }).providers;
});

function openFromArgs(argv) {
  const page = argv.includes('--tasks') ? 'tasks' : argv.includes('--workbench') ? 'workbench' : 'dashboard';
  openPage(page);
  if (argv.includes('--mini')) openMini();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let startupArgs = process.argv;
  app.on('second-instance', (_event, argv) => {
    if (SMOKE || argv.includes('--smoke')) return;
    if (!tray) startupArgs = argv;
    else openFromArgs(argv);
  });
  app.on('before-quit', () => {
    quitting = true;
    ledger?.detach();
  });
  app.on('window-all-closed', () => {
    if (!tray) app.quit();
  });
  app.on('activate', () => { if (tray) openPage(activePage); });
  app.whenReady().then(async () => {
    config = readConfig();
    ledger = new UsageLedger({ file: path.join(app.getPath('userData'), 'history.json') });
    ledger.load();
    hub = createHub();
    await restartServer();
    if (SMOKE) return smoke().catch(error => {
      console.error('Desktop diagnostics failed:', error.message);
      app.exit(1);
    });
    buildTray();
    openFromArgs(startupArgs);
  });
}

// Capture each view before switching. Never open the private task page in diagnostics.
async function smoke() {
  const out = process.env.ATM_SMOKE_DIR || app.getPath('temp');
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  await hub.detect();
  await wait(Number(process.env.ATM_SMOKE_WAIT || 4000));
  const shots = [];
  const ready = {
    dashboard: `!!state && !document.getElementById('boot')`,
    mini: `!!state && !!document.querySelector('#body > *')`,
    settings: `!!document.querySelector('#providers input')`,
  };
  for (const name of ['dashboard', 'mini', 'settings']) {
    const timeout = setTimeout(() => {
      console.error(`Desktop diagnostics timed out: ${name}`);
      app.exit(1);
    }, 15000);
    const win = name === 'mini' ? openMini() : openPage(name);
    for (const surface of [mainWin, win]) {
      const load = loads.get(surface);
      await load.ready;
      if (load.failed) throw new Error(`无法加载诊断页面：${name}`);
    }
    while (!await win.webContents.executeJavaScript(ready[name])) await wait(100);
    await wait(150);
    const file = path.join(out, `atm-${name}.png`);
    const image = (await win.webContents.capturePage()).toPNG();
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temp, image, { mode: 0o600, flag: 'wx' });
      fs.renameSync(temp, file);
    } finally {
      fs.rmSync(temp, { force: true });
    }
    shots.push(file);
    clearTimeout(timeout);
  }
  await hub.detect();
  console.log(JSON.stringify({ url: baseUrl, providers: hub.snapshot({ limit: 0 }).providers.map((p) => [p.id, p.state, p.sessions]), screenshots: shots }));
  quitting = true;
  ledger?.detach();
  app.exit(0);
}
