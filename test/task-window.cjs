// Opt-in Linux regression: xvfb-run -a node test/task-window.cjs (after npm ci in desktop/).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { setTimeout: wait } = require('node:timers/promises');

if (!process.versions.electron) {
  assert.equal(process.platform, 'linux');
  const tmp = require('node:os').tmpdir();
  const home = fs.mkdtempSync(path.join(tmp, 'hub-window-'));
  const electron = require('node:module').createRequire(path.resolve(__dirname, '../desktop/package.json'))('electron');
  try {
    function launch(...args) {
      const child = require('node:child_process').spawnSync(electron, [
        '--ozone-platform=x11', '--disable-gpu', `--user-data-dir=${home}/app`, ...args,
      ], { timeout: 45000, stdio: 'inherit', env: {
        HOME: home, PATH: '/usr/bin:/bin', TMPDIR: tmp, LANG: 'C.UTF-8', TASK_TEST_HOME: home,
        ATM_SMOKE_DIR: home, ATM_SMOKE_WAIT: '100',
        // GTK needs a display for the app's native tray, even in tests.
        DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY,
      } });
      if (child.error) throw child.error;
      assert.equal(child.status, 0, 'Electron regression failed');
    }
    launch(__filename);
    assert.ok(fs.existsSync(path.join(home, 'app', 'workbench-tasks.json')));
    const old = path.join(home, 'atm-mini.png');
    fs.writeFileSync(old, 'old diagnostic');
    fs.chmodSync(old, 0o644);
    const original = path.join(home, 'unrelated.png');
    fs.writeFileSync(original, 'untouched');
    fs.symlinkSync(original, path.join(home, 'atm-settings.png'));
    launch(path.resolve(__dirname, '../desktop'), '--smoke');
    assert.equal(fs.readFileSync(original, 'utf8'), 'untouched', 'diagnostics must not follow an old output symlink');
    const images = ['dashboard', 'mini', 'settings'].map(page => {
      const file = path.join(home, `atm-${page}.png`);
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
      return fs.readFileSync(file);
    });
    assert.ok(images.every(image => image.length > 1000));
    assert.ok(!images[0].equals(images[2]), 'dashboard and settings must capture distinct pages');
    assert.equal(fs.existsSync(path.join(home, 'atm-tasks.png')), false, 'diagnostics must not export private task notes');
    console.log('PASS diagnostic screenshots exclude the private task window');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
} else {
  const { app, BrowserWindow, ipcMain } = require('electron');
  run(app, BrowserWindow, ipcMain).then(() => app.exit(0), error => { console.error(error); app.exit(1); });
}

async function run(app, BrowserWindow, ipcMain) {
  const home = process.env.TASK_TEST_HOME;
  assert.ok(home && home === process.env.HOME && app.getPath('userData') === path.join(home, 'app'));
  const dir = path.join(home, '.codex', 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  const line = (type, payload) => JSON.stringify({ timestamp: new Date().toISOString(), type, payload }) + '\n';
  function rollout(id, cwd, label, status) {
    const file = path.join(dir, `rollout-${id}.jsonl`);
    fs.writeFileSync(file, line('session_meta', { id, cwd }) +
      line('response_item', { type: 'message', role: 'user', content: label }) +
      line('turn_context', { model: 'test-model' }) + line('event_msg', { type: status }));
    return file;
  }
  const file = rollout('alpha', '/one/lib', '检查接口 <img src=x>', 'turn_started');
  rollout('beta', '/two/lib', '批量导出', 'task_complete');
  const handlers = new Map(), errors = [], created = [];
  app.on('browser-window-created', (_, win) => created.push(win.id));
  const handle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (name, fn) => { handlers.set(name, fn); handle(name, fn); };
  app.on('web-contents-created', (_, contents) => contents.on('console-message', msg => {
    if (msg.level === 'error') errors.push(msg.message);
  }));
  await import(pathToFileURL(path.join(__dirname, '../desktop/main.mjs')));
  await app.whenReady();
  async function until(fn, description) {
    for (let i = 0; i < 140; i++) {
      const value = await fn();
      if (value) return value;
      await wait(60);
    }
    throw new Error(`Timed out: ${description}; ${errors.join('; ')}`);
  }
  const windowAt = re => until(() => BrowserWindow.getAllWindows().find(w => re.test(w.webContents.getURL())), String(re));
  const main = await windowAt(/\/shell\.html$/);
  const shell = expr => main.webContents.executeJavaScript(expr, true);
  const activeView = re => until(() => {
    const views = main.contentView.children.filter(view => view.getVisible());
    if (views.length !== 1 || !re.test(views[0].webContents.getURL())) return false;
    assert.deepEqual(created, [main.id], 'switching pages must not create a second window');
    return views[0];
  }, `active page: ${re}`);
  const navigate = async (page, re) => {
    await shell(`document.querySelector('[data-page="${page}"]').click()`);
    const view = await activeView(re);
    await until(() => shell(`document.querySelector('[aria-current=page]')?.dataset.page === '${page}'`), `active tab: ${page}`);
    return view;
  };
  const dashURL = /^http:\/\/127\.0\.0\.1:\d+\/$/;
  const tasksURL = /\/tasks\.html$/;
  const dash = await activeView(dashURL);
  const dashboard = expr => dash.webContents.executeJavaScript(expr, true);
  await until(() => dashboard(`!!document.querySelector('#appTitle') && !document.querySelector('#boot')`), 'dashboard ready');
  assert.equal(await shell('document.title'), 'Agent Hub · Token 仪表盘', 'initial view must select its tab without a second click');
  assert.equal(await shell(`document.querySelector('.brand span').textContent`), 'Agent Hub');
  const mark = `svg => [svg.getAttribute('viewBox'), ...Array.from(svg.querySelectorAll('path'), p => p.getAttribute('d'))]`;
  assert.deepEqual(await shell(`(${mark})(document.querySelector('.brand svg'))`),
    await dashboard(`(${mark})(document.querySelector('#brand .rl-mark'))`), 'keep the Rhine Lab mark after the boot screen closes');
  assert.equal(await shell(`document.querySelector('[aria-current=page]')?.dataset.page`), 'dashboard');
  assert.equal(await shell('typeof window.hub.navigate'), 'function');
  assert.equal(await dashboard('typeof window.atm.saveSettings'), 'undefined');
  assert.equal(await dashboard('typeof window.tasks'), 'undefined');
  assert.equal(await dashboard('typeof window.hub'), 'undefined');
  async function checkControls(window, evaluate, size, selectors) {
    window.setContentSize(...size);
    await wait(180);
    const missed = await evaluate(`(${function (selectors) {
      return selectors.filter(selector => ![...document.querySelectorAll(selector)].some(el => {
        const rect = el.getBoundingClientRect();
        return rect.width && el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
      }));
    }})(${JSON.stringify(selectors)})`);
    assert.deepEqual(missed, [], `buttons obscured at ${size.join('×')}: ${missed.join(', ')}`);
  }
  for (const size of [[720, 480], [861, 480], [1280, 820]]) {
    await checkControls(main, shell, size, ['#openDashboard','#openTasks','#openWorkbench','#openSettings','#openMini','#theme']);
    await checkControls(main, dashboard, size, ['[data-view=history]', '[data-view=sessions]']);
    const bounds = dash.getBounds();
    assert.equal(bounds.y, await shell(`document.querySelector('header').getBoundingClientRect().bottom`));
    assert.deepEqual([bounds.width, bounds.y + bounds.height], main.getContentSize());
  }
  // The second click can arrive before the first view-transition callback.
  await dashboard(`document.querySelector('[data-view=models]').click(); document.querySelector('[data-view=overview]').click()`);
  await dashboard(`document.getElementById('views').activeViewTransition?.finished`);
  assert.ok(await dashboard(`!!document.querySelector('#v-overview.on')`), 'the last dashboard click wins, even when returning immediately');
  await dashboard(`document.querySelector('[data-view=history]').click()`);
  await until(() => dashboard(`!!document.querySelector('#v-history.on [data-histcsv]')`), 'history toolbar ready');
  assert.ok(await dashboard(`(() => {
    const csv = document.querySelector('[data-histcsv]');
    const range = document.querySelector('.hseg').getBoundingClientRect();
    const button = csv.getBoundingClientRect();
    return button.left > range.right && Math.abs(button.top - range.top) < 1 && button.height === range.height &&
      getComputedStyle(csv).borderRadius === getComputedStyle(document.getElementById('theme')).borderRadius;
  })()`), 'CSV uses the dashboard button style and lines up with the history range');
  // A cold page must not replace the painted dashboard with an empty native surface.
  const request = main.webContents.session.webRequest;
  let resumeTasks;
  request.onBeforeRequest({ urls: ['file:///*tasks.html'] }, (_info, callback) => { resumeTasks = callback; });
  await shell(`document.querySelector('#openTasks').click()`);
  await until(() => resumeTasks, 'held cold task request');
  assert.ok(dash.getVisible(), 'keep the previous page on screen while the destination loads');
  assert.equal(main.contentView.children.filter(view => view.getVisible()).length, 1);
  assert.equal(await dashboard(`getComputedStyle(document.querySelector('[data-view=models]')).pointerEvents`), 'none', 'the departing page cannot take stray clicks');
  await navigate('dashboard', dashURL);
  resumeTasks({});
  request.onBeforeRequest(null);
  await until(() => main.contentView.children.some(view => tasksURL.test(view.webContents.getURL()) && !view.webContents.isLoadingMainFrame()), 'cancelled destination finished loading');
  assert.equal(await activeView(dashURL), dash, 'a superseded load must never take over');
  await until(() => dashboard(`getComputedStyle(document.querySelector('[data-view=models]')).pointerEvents === 'auto'`), 'restored input after cancellation');
  const motion = await shell(`!matchMedia('(prefers-reduced-motion: reduce)').matches`);
  const readyTasks = main.contentView.children.find(view => tasksURL.test(view.webContents.getURL()));
  await shell(`document.querySelector('#openTasks').click()`);
  if (motion) {
    await until(() => readyTasks.getVisible() && dash.getVisible(), 'both live pages overlap for the transition');
    await until(() => dashboard(`document.documentElement.getAnimations().some(a => a.playState === 'running')`), 'outgoing page fades over the incoming page');
  }
  const win = await activeView(tasksURL);
  assert.equal(win, readyTasks);
  assert.equal(await win.webContents.executeJavaScript('getComputedStyle(document.documentElement).opacity'), '1');
  assert.ok(await win.webContents.executeJavaScript(`performance.getEntriesByName('first-contentful-paint').length`), 'first paint before handoff, even with reduced motion');
  const evaluate = expr => win.webContents.executeJavaScript(expr, true);
  const shown = selector => until(() => evaluate(`!!document.querySelector(${JSON.stringify(selector)})?.getClientRects().length`), selector);
  const click = async selector => { await shown(selector); await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`); };
  const count = () => evaluate(`document.querySelectorAll('#queue .task').length`);
  await shown('[data-task="codex:alpha"]');
  assert.equal(await count(), 2);
  assert.equal(await evaluate('typeof window.workbench'), 'undefined');
  assert.equal(await evaluate('typeof window.atm'), 'undefined');
  assert.equal(await evaluate('document.images.length'), 0);
  for (const size of [[720, 480], [760, 520], [1120, 480], [1320, 840]]) {
    await checkControls(main, evaluate, size, ['#search', '.tools [data-act=activity]', '[data-scope=done]']);
  }
  for (const channel of ['tasks:read', 'tasks:change', 'workbench:init', 'atm:get-settings', 'atm:save-settings', 'hub:navigate']) {
    const fn = handlers.get(channel);
    assert.equal(typeof fn, 'function');
    await assert.rejects(async () => fn({ sender: dash.webContents, senderFrame: dash.webContents.mainFrame }), /不能操作/);
    await assert.rejects(async () => fn({ sender: win.webContents, senderFrame: dash.webContents.mainFrame }), /不能操作/);
  }
  await click('[data-project="/two/lib"]');
  assert.equal(await count(), 1);
  await shown('[data-task="codex:beta"]');
  assert.equal(await navigate('dashboard', dashURL), dash);
  assert.ok(await dashboard(`!!document.querySelector('#v-history.on') && !document.querySelector('#boot')`));
  assert.equal(await navigate('tasks', tasksURL), win);
  assert.equal(await count(), 1);
  assert.ok(await evaluate(`!!document.querySelector('[data-project="/two/lib"][aria-pressed=true]')`));
  await click('[data-project=""]');
  await click('[data-scope=run]');
  await shown('[data-task="codex:alpha"]');
  fs.appendFileSync(file, line('event_msg', { type: 'turn_complete' }));
  await until(async () => (await count()) === 0, 'a live turn ended');
  await click('[data-scope=recent]');
  await click('[data-task="codex:alpha"]');
  await click('[data-act=review]');
  await shown('[data-act=reject]');
  await click('[data-act=reject]');
  await click('[data-act=confirm-reject]');
  assert.ok(await evaluate(`document.querySelector('#reasonError').textContent.trim()`));
  await evaluate(`document.querySelector('#reason').value='请补充用例 <img src=x>'`);
  const models = await navigate('workbench', /\/workbench\.html$/);
  await until(() => models.webContents.executeJavaScript(`!!document.querySelector('#tools button')`), 'model picker');
  assert.equal(await models.webContents.executeJavaScript('typeof window.tasks'), 'undefined');
  // Fail one actual page request. Re-selecting its tab must recover without creating a window.
  request.onBeforeRequest({ urls: ['file:///*settings.html'] }, (_info, callback) => callback({ cancel: true }));
  await shell(`document.querySelector('#openSettings').click()`);
  await until(() => shell(`!!document.querySelector('#loadError:not([hidden])')`), 'in-place page error');
  request.onBeforeRequest(null);
  const settings = await navigate('settings', /\/settings\.html$/);
  assert.equal(await shell(`document.getElementById('loadError').hidden`), true);
  await until(() => settings.webContents.executeJavaScript(`!!document.querySelector('#providers input')`), 'settings');
  assert.equal(await settings.webContents.executeJavaScript('typeof window.workbench'), 'undefined');
  await shell(`document.querySelector('#theme').click()`);
  const theme = await shell('document.documentElement.dataset.theme');
  for (const view of [dash, win, models, settings]) {
    await until(() => view.webContents.executeJavaScript(`document.documentElement.dataset.theme === '${theme}'`), 'shared theme');
  }
  assert.equal(await navigate('tasks', tasksURL), win);
  assert.equal(await evaluate(`document.querySelector('dialog[open] #reason').value`), '请补充用例 <img src=x>');
  await click('[data-act=confirm-reject]');
  await shown('#detail .feedback');
  assert.equal(await evaluate(`document.images.length`), 0);
  win.webContents.reload();
  await shown('#detail .feedback');
  await click('[data-act=review]');
  await click('[data-act=accept]');
  await click('[data-act=confirm-accept]');
  await shown('#toast [data-act=undo]');
  await click('#toast [data-act=undo]');
  await shown('#detail[data-state=review]');
  await click('[data-act=archive]');
  await shown('[data-scope=done] .count:not(.zero)');
  await click('[data-scope=done]');
  await click('[data-act=timeline]');
  assert.match(await evaluate(`document.querySelector('#detail').innerText`), /请补充用例/);
  await click('.tools [data-act=activity]');
  await shown('dialog [data-jump="codex:beta"]');
  await click('dialog [data-jump="codex:beta"]');
  await shown('[data-task="codex:beta"][aria-pressed=true]');
  assert.equal(fs.readFileSync(file, 'utf8').includes('请补充用例'), false);
  assert.equal(fs.existsSync(path.join(home, 'app', 'workbench-models.json')), false);
  assert.equal(await navigate('dashboard', dashURL), dash);
  await dashboard(`document.querySelector('[data-view=sessions]').click()`);
  await until(() => dashboard(`!!document.querySelector('#v-sessions.on [data-sid="alpha"]')`), 'sessions selected');
  await dashboard(`document.querySelector('[data-sid="alpha"]').click(); document.querySelector('[data-workbench-session="alpha"]').click()`);
  assert.equal(await activeView(/\/workbench\.html$/), models);
  await until(() => models.webContents.executeJavaScript(`document.getElementById('currentModel')?.textContent === 'test-model'`), 'model context');
  assert.equal(await navigate('settings', /\/settings\.html$/), settings);
  await settings.webContents.executeJavaScript(`document.getElementById('save').click()`);
  await until(() => settings.webContents.executeJavaScript(`document.getElementById('msg').textContent === '已保存'`), 'save in place');
  assert.equal(await activeView(/\/settings\.html$/), settings);
  await until(() => settings.webContents.executeJavaScript(`document.visibilityState === 'visible' && document.hasFocus()`), 'settings retains focus after dashboard reload');
  for (const page of ['tasks', 'workbench', 'dashboard', 'settings', 'tasks']) {
    await shell(`document.querySelector('[data-page=${page}]').click()`);
    await wait(25); // interrupt the prepaint of an already loaded view
  }
  await until(() => shell(`document.querySelector('[aria-current=page]')?.dataset.page === 'tasks'`), 'rapid tab selection');
  assert.equal(await activeView(tasksURL), win);
  for (const view of [dash, win, models, settings]) {
    assert.equal(view.webContents.getBackgroundThrottling(), true, 'restore throttling after navigation');
    await until(() => view.webContents.executeJavaScript(`document.hidden === ${view !== win}`), 'only the selected page may remain active');
  }
  assert.equal(await navigate('tasks', tasksURL), win);
  await until(() => evaluate(`document.visibilityState === 'visible' && document.hasFocus()`), 'task keyboard focus');
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: '/' });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode: '/' });
  await until(() => evaluate(`document.activeElement.id==='search'`), 'task keyboard search after switching back');
  main.close();
  await until(() => !main.isVisible(), 'close to tray');
  app.emit('second-instance', {}, ['--smoke', '--workbench']);
  await wait(120);
  assert.equal(main.isVisible(), false, 'a second diagnostic launch must not reveal the main window');
  app.emit('second-instance', {}, ['--workbench']);
  assert.equal(await activeView(/\/workbench\.html$/), models);
  assert.ok(main.isVisible());
  await until(() => models.webContents.executeJavaScript(`document.visibilityState === 'visible' && document.hasFocus()`), 'restored view focus');
  app.emit('second-instance', {}, ['--tasks']);
  assert.equal(await activeView(tasksURL), win);
  assert.equal(main.contentView.children.length, 4);
  assert.deepEqual(created, [main.id]);
  await shell(`document.getElementById('openMini').click()`);
  const mini = await windowAt(/\/mini$/);
  await shell(`document.getElementById('openMini').click(); document.getElementById('openDashboard').click()`);
  await until(() => dash.getVisible(), 'back to dashboard with mini');
  assert.deepEqual(created, [main.id, mini.id]);
  assert.equal(await mini.webContents.executeJavaScript('typeof window.atm.saveSettings'), 'undefined');
  assert.deepEqual(errors, []);
  console.log('PASS one main window, four retained pages, theme, draft, context, settings save, tray restore and explicit mini');
  console.log('PASS dashboard, isolated IPC, project identity, live update, decisions, undo, archive, activity and escaping');
}
