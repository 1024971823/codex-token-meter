const $=id => document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const glyph = {
  all:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  wait:'M21 5.5A2.5 2.5 0 0 0 18.5 3h-13A2.5 2.5 0 0 0 3 5.5v10A2.5 2.5 0 0 0 5.5 18H9l3 3 3-3h3.5a2.5 2.5 0 0 0 2.5-2.5zM12 7v4m0 3h.01',
  review:'M9 5H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-3M9 3h6v4H9zM8 14l2.5 2.5L16 11',
  run:'M2 12h5l3-9 4 18 3-9h5',done:'M3 4h18v4H3zM5 8v12h14V8M10 12h4',
  search:'M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0zm-2 4.5 5 5',
  history:'M3 11a9 9 0 1 1 2.25 7M3 5v6h5M12 7v5l3 2',clock:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7v5l3 2',
  info:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 11v5m0-9v.2',shield:'M12 2c4 3 8 3 8 3v6q0 7-8 11-8-4-8-11V5s4 0 8-3zM8.5 12l2 2 5-5',
  folder:'M3 19V5a1 1 0 0 1 1-1h6l2 3h8a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z',branch:'M6 3v12m3 3a3 3 0 1 1-6 0 3 3 0 0 1 6 0zm12-12a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM18 9a9 9 0 0 1-9 9',
  right:'M9 5l7 7-7 7',down:'M5 9l7 7 7-7',left:'M15 5l-7 7 7 7',next:'M4 12h16m-6-6 6 6-6 6',
  x:'M6 6l12 12M18 6 6 18',check:'M4 12l5 5L20 6',reset:'M4 10a8 8 0 1 1 1 7M4 4v6h6',
  back:'M9 5l-6 6 6 6m-6-6h11a7 7 0 0 1 7 7v1',route:'M4 5h9m-3-3 3 3-3 3M4 19h16m-3-3 3 3-3 3M4 12h11',
  file:'M6 3h8l5 5v13H6zM14 3v6h5M9 13h7M9 17h5'
};
const icon=(name,cl='')=>`<svg aria-hidden="true" class="ic ${cl}" viewBox="0 0 24 24"><path d="${glyph[name]}"/></svg>`;
document.querySelectorAll('[data-icon]').forEach(el=>el.outerHTML=icon(el.dataset.icon));

const api = window.tasks;
const modal = $('modal');
const narrow = matchMedia('(max-width:759px)');
const labels = { all: '任务总览', wait: '等我处理', review: '待验收', run: '工作中', recent: '最近会话', done: '已归档' };
const active = ['wait', 'review', 'run', 'recent'];
const badge = { codex: 'CX', claude: 'CC', antigravity: 'AG', 'devin-local': 'DL', 'devin-cloud': 'DC', omp: 'OM' };
const signals = {
  running: '近期运行中', idle: '暂无运行信号', done: '本轮已结束或已停止活动', waiting: '等待输入或批准',
  stale: '超过 5 分钟未更新', aborted: '本轮已中止', error: '会话报错', offline: '当前监测范围外 · 本机快照',
};
const changes = {
  wait: '标为等我处理', review: '标为待验收', reject: '已退回修改', accept: '验收通过并归档',
  archive: '已归档', restore: '已恢复跟随会话', undo: '已撤销上一步',
};
const waves = '<span class="waves" aria-hidden="true"><i></i><i></i><i></i><i></i></span>';
const shortId = t => t.id.slice(-10);
const title = t => t.title || `${providers[t.provider] || t.provider} · ${shortId(t)}`;
const agent = t => providers[t.provider] || t.provider;
const projectId = t => t.cwd || '(no project)';
const latest = t => Math.max(t.events.at(-1)?.at || 0, t.lastActive, t.startedAt);
const time = at => at ? new Date(at).toLocaleString('zh-CN', { hour12: false }) : '时间未知';
function since(at) {
  if (!at) return '<time>未知</time>';
  const m = Math.max(0, Math.floor((Date.now() - at) / 60000));
  const ago = !m ? '刚刚' : m < 60 ? `${m} 分钟前` : m < 1440 ? `${Math.floor(m / 60)} 小时前` : `${Math.floor(m / 1440)} 天前`;
  return `<time title="${esc(time(at))}">${ago}</time>`;
}
const avatar = t => `<span class="avatar" data-agent="${esc(t.provider)}" aria-hidden="true">${esc(badge[t.provider] || 'AI')}</span>`;
const symbol = state => state === 'recent' ? 'clock' : state;
const stateName = t => t.action === 'reject' ? '已退回 · 等我处理' : t.action === 'accept' ? '验收通过' : labels[t.state];
const button = (act, label, name, primary = false) => `<button class="btn${primary ? ' primary' : ''}" data-act="${act}">${label}${name ? icon(name) : ''}</button>`;
const link = (act, label, name) => `<button class="link" data-act="${act}">${icon(name, 'sm')}${label}</button>`;
let tasks = new Map(), projects = new Map(), providers = {}, version;
let scope = 'all', project = '', provider = '', selected, rows = [], timelineOpen = false, detailOpen = false;
let pending, undoTarget, toastTimer, writing = false, reading = false, generation = 0;
const current = () => tasks.get(selected);

// Keep the full path as the filter key. A short folder name alone can refer to several checkouts.
function projectNames(list) {
  const paths = [...new Set(list.map(t => t.cwd).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const leaf = p => p.split(/[\\/]/).filter(Boolean).at(-1) || p;
  const seen = new Set(), duplicates = new Set();
  for (const p of paths) {
    if (seen.has(leaf(p))) duplicates.add(leaf(p));
    seen.add(leaf(p));
  }
  const names = new Map(paths.map(p => [p, duplicates.has(leaf(p)) ? p : leaf(p)]));
  if (list.some(t => !t.cwd)) names.set('(no project)', '未提供目录');
  return names;
}

function receive(snapshot) {
  version = snapshot.version;
  providers = snapshot.providers;
  const list = snapshot.rows.sort((a, b) => latest(b) - latest(a));
  tasks = new Map(list.map(t => [t.key, t]));
  projects = projectNames(list);
  if (!projects.has(project)) project = '';
  const ids = new Set(list.map(t => t.provider));
  if (!ids.has(provider)) provider = '';
  const options = items => items.map(([id, name]) => `<option value="${esc(id)}">${esc(name)}</option>`).join('');
  put($('agent'), options([['', '全部智能体'], ...Object.entries(providers).filter(([id]) => ids.has(id))]));
  put($('projectSelect'), options([['', '全部项目'], ...projects]));
  $('syncStatus').textContent = '实时同步';
  $('syncStatus').parentElement.classList.remove('failed');
}

// Avoid replacing focused controls on a heartbeat or on an unrelated session update.
const rendered = new WeakMap();
function put(el, html) {
  if (rendered.get(el) === html) return;
  const focus = el.contains(document.activeElement) && document.activeElement.closest('button');
  const attr = focus && Object.keys(focus.dataset)[0];
  const scroll = el.querySelector('.detailScroll')?.scrollTop;
  el.innerHTML = html;
  rendered.set(el, html);
  if (scroll && el.querySelector('.detailScroll')) el.querySelector('.detailScroll').scrollTop = scroll;
  if (attr) [...el.querySelectorAll('button')].find(b => b.dataset[attr] === focus.dataset[attr])?.focus({ preventScroll: true });
}

function filters() {
  const words = $('search').value.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const counts = new Map(), groups = new Map(Object.keys(labels).map(key => [key, []]));
  const inScope = t => scope === 'all' ? t.state !== 'done' : t.state === scope;
  for (const t of tasks.values()) {
    if (provider && t.provider !== provider) continue;
    if (words.length) {
      const haystack = [title(t), t.id, agent(t), t.model, t.cwd, t.feedback].join(' ').toLowerCase();
      if (!words.every(word => haystack.includes(word))) continue;
    }
    const id = projectId(t);
    if (inScope(t)) for (const key of ['', id]) counts.set(key, (counts.get(key) || 0) + 1);
    if (project && id !== project) continue;
    groups.get(t.state).push(t);
  }
  groups.set('all', active.flatMap(key => groups.get(key)));
  put($('nav'), Object.entries(labels).map(([key, label]) => {
    const n = groups.get(key).length;
    return `<button class="navItem" data-scope="${key}" data-tone="${key}" aria-pressed="${key === scope}">
      ${icon(symbol(key))}<span>${label}</span><span class="count${n ? '' : ' zero'}">${n}</span></button>`;
  }).join(''));
  put($('projects'), [['', '全部项目'], ...projects].map(([id, label], i) => {
    const color = ['var(--green2)', 'var(--teal)', 'var(--orange)', 'var(--blue)'][i % 4];
    return `<button class="project" data-project="${esc(id)}" title="${esc(id && id !== '(no project)' ? id : label)}" aria-pressed="${id === project}">
      ${id ? `<i style="--pc:${color}"></i>` : icon('folder', 'sm')}<span class="label">${esc(label)}</span><span class="num">${counts.get(id) || 0}</span></button>`;
  }).join(''));
  $('agent').value = provider;
  $('projectSelect').value = project;
  $('clearSearch').hidden = !$('search').value;
  $('slash').hidden = !!$('search').value;
  return groups;
}

function empty() {
  const filtered = project || provider || $('search').value;
  const messages = {
    all: tasks.size ? '当前任务都已归档' : '暂未监测到会话', wait: '没有任务在等你', review: '还没有待验收任务',
    run: '近期没有运行中的智能体', recent: '暂无最近会话', done: '尚未归档任务',
  };
  const hint = !tasks.size ? '在受支持的工具里开始会话，或在仪表盘检查数据来源。' :
    scope === 'review' ? '选中任务，点「标为待验收」。回合结束不会自动送验。' : '请尝试其他视图或筛选条件。';
  return `<div class="blank">${icon('search')}<b>${filtered ? '没有匹配的任务' : messages[scope]}</b>
    <p>${esc(hint)}</p>${filtered ? button('clear-filters', '清除筛选') : tasks.size ? button('home', scope === 'all' ? '查看已归档' : '返回任务总览') : button('dashboard', '打开仪表盘')}</div>`;
}

function taskRow(t) {
  const subtitle = [agent(t), projects.get(projectId(t))];
  if (t.action === 'reject' || t.state === 'done') subtitle.unshift(stateName(t));
  else if (t.state === 'wait') subtitle.unshift(t.action === 'wait' ? '手动标记' : signals[t.signal]);
  return `<button class="task" data-task="${esc(t.key)}" data-tone="${t.state}" aria-pressed="${selected === t.key}" title="${esc(title(t))}">
    ${avatar(t)}<span class="tt"><b>${esc(title(t))}</b><small>${subtitle.map(esc).join('<i>·</i>')}</small></span>
    <span class="rowSide">${t.state === 'run' ? waves : icon(symbol(t.state), 'sm')}${since(latest(t))}</span></button>`;
}

function render(reveal = false) {
  const groups = filters();
  rows = groups.get(scope);
  if (!rows.some(t => t.key === selected)) {
    selected = rows[0]?.key;
    timelineOpen = detailOpen = false;
    reveal = true;
  }
  $('listTitle').textContent = scope === 'all' ? '任务队列' : labels[scope];
  $('total').textContent = `${rows.length} 项`;
  put($('queue'), rows.length ? (scope === 'all' ? active : [scope]).map(key => {
    const list = groups.get(key);
    if (!list.length) return '';
    const head = `<button class="sectionHead" data-group="${key}"><span class="dot"></span>${labels[key]}
      <span class="caption">${String(list.length).padStart(2, '0')}</span>${icon('right', 'sm')}</button>`;
    return `<section class="group" data-tone="${key}">${scope === 'all' ? head : ''}${list.map(taskRow).join('')}</section>`;
  }).join('') : empty());
  $('shell').classList.toggle('hasDetail', detailOpen && !!current());
  drawDetail(current());
  placeToast();
  if (reveal) {
    $('queue').querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest' });
    const scroll = $('detail').querySelector('.detailScroll');
    if (scroll) scroll.scrollTop = 0;
  }
}

function entries(t, full) {
  const events = t.events.map(e => ({ t, at: e.at, label: changes[e.action], note: e.note, local: true }));
  if (t.lastActive) events.push({ t, at: t.lastActive, label: '会话最近活动', note: t.signal === 'offline' ? '来自本机快照' : signals[t.signal] });
  if (full) {
    for (const [at, total] of t.usage) if (at) events.push({ t, at, label: '主代理用量更新', note: `累计 ${total.toLocaleString()} Token` });
    if (t.startedAt) events.push({ t, at: t.startedAt, label: '会话开始' });
  }
  return events;
}

function timeline(items, global = false) {
  if (!items.length) return '<p class="note">暂无活动记录</p>';
  return `<ol class="timeline">${items.sort((a, b) => b.at - a.at).map(e =>
    `<li class="event" data-tone="${e.local ? 'review' : 'recent'}">
      <span class="eventIcon">${icon(e.local ? 'review' : 'clock', 'sm')}</span><div class="eventBody">
      ${global ? `<button data-jump="${esc(e.t.key)}">${esc(title(e.t))}</button>` : ''}
      <b>${esc(e.label)}</b> <span class="mono">${e.local ? '本机' : esc(agent(e.t))}</span>
      ${e.note ? `<p>${esc(e.note)}</p>` : ''}</div>${since(e.at)}</li>`).join('')}</ol>`;
}

function details(t) {
  const copy = {
    wait: t.action === 'reject' ? '修改意见只保存在本机，请在原会话中自行沟通。修改后可再次标为待验收。' :
      '请在原工具里处理输入、批准或异常。这里的操作只会整理本机队列。',
    run: '主会话或子代理近期有运行记录。交付前请在原工具中核对实际结果。',
    recent: '回合结束不代表任务已经交付。确认有交付物后，可标为待验收。',
    review: '请先在原工具或项目中检查交付物。通过后自动归档，退回意见只保存在本机。',
    done: t.action === 'accept' ? '你已在本机验收通过。恢复后会按当前会话状态重新排队。' : '本机已归档，未记录验收通过。',
  };
  const fields = [
    ['会话信号', `${signals[t.signal]} · ${time(t.lastActive)}`], ['项目目录', t.cwd || '未提供'],
    ['使用模型', t.model || '未报告'], ['会话 ID', t.id], ['开始时间', time(t.startedAt)],
    ['用量合计', `${t.tokens.toLocaleString()} Token${t.acus == null ? '' : ` · ${t.acus} ACU`}`],
    ['任务规模', `${t.agents} 个子代理 · ${t.requests.toLocaleString()} 次模型请求`],
  ];
  return `<h3>${t.state === 'review' ? '验收说明' : t.state === 'recent' ? '会话概况' : stateName(t)}</h3>
    <p class="bodyCopy">${copy[t.state]}</p>
    ${t.feedback ? `<div class="feedback"><b>最近的退回意见 · 仅本机</b>${esc(t.feedback)}</div>` : ''}
    <dl class="fields">${fields.map(([label, value], i) => `<dt>${label}</dt><dd${i >= 1 && i <= 3 ? ' class="mono"' : ''}>${esc(value)}</dd>`).join('')}</dl>
    <div class="quickActions">
      ${t.state !== 'done' && t.state !== 'wait' ? link('wait', '标为等我处理', 'wait') : ''}
      ${t.action && t.action !== 'restore' && t.state !== 'done' ? link('restore', '恢复跟随会话', 'reset') : ''}
      ${t.state !== 'done' ? link('archive', '归档', 'done') : ''}
      ${t.canUndo ? link('undo-task', '撤销上一步', 'back') : ''}
    </div>`;
}

function drawDetail(t) {
  const el = $('detail');
  el.dataset.state = t?.state || '';
  if (!t) {
    put(el, `<div class="blank">${icon('review')}<b>暂无任务详情</b><p>选择其他任务视图，或清除筛选条件。</p></div>`);
    return;
  }
  const events = entries(t, true);
  const actions = timelineOpen ? button('details', '返回详情', 'left') :
    t.state === 'review' ? button('reject', '退回修改') + button('accept', '验收通过', 'check', true) :
    t.state === 'done' ? button('restore', '恢复跟随会话', 'reset', true) : button('review', '标为待验收', 'review', true);
  put(el, `<div class="detailScroll"><header><div class="head">
    <span class="provider">${avatar(t)}${esc(agent(t))}</span><span class="mono">/ ${esc(shortId(t))}</span>
    <span class="pill" data-tone="${t.state}">${t.state === 'run' ? waves : icon(symbol(t.state))}${stateName(t)}</span></div>
    <h2 tabindex="-1">${esc(title(t))}</h2>
    <div class="meta"><span>${icon('folder')}${esc(projects.get(projectId(t)))}</span><span class="mono">${icon('run')}${esc(t.model || '未报告模型')}</span><span>${icon('clock')}${since(latest(t))}</span></div></header>
    <div class="detailTabs"><button data-act="details" aria-pressed="${!timelineOpen}">任务详情</button>
    <button data-act="timeline" aria-pressed="${timelineOpen}">活动记录 <span class="mono">${events.length}</span></button></div>
    <div class="taskBody">${timelineOpen ? timeline(events) : details(t)}</div></div>
    <footer class="actionbar">${rows.length > 1 ? link('next', '下一项', 'down') : ''}<div class="actions">${actions}</div></footer>`);
}

const toast = $('toast');
function placeToast() {
  const bar = narrow.matches && detailOpen ? document.querySelector('.actionbar') : document.querySelector('.listFoot');
  if (bar && toast.nextElementSibling !== bar) bar.before(toast);
}
function dismiss() {
  clearTimeout(toastTimer);
  undoTarget = null;
  toast.hidden = true;
}
function notify(text, target) {
  dismiss();
  placeToast();
  undoTarget = target;
  toast.innerHTML = `<span>${esc(text)}</span>${target ? '<button data-act="undo">撤销</button>' : ''}
    <button data-act="dismiss" aria-label="关闭提示">${icon('x')}</button>`;
  toast.hidden = false;
  toastTimer = setTimeout(dismiss, 7000);
}

function openDialog(heading, body, actions = button('close', '关闭')) {
  dismiss();
  modal.innerHTML = `<header class="dialogHeader"><h2 id="dialogTitle">${heading}</h2>
    <button class="ico-btn" data-act="close" aria-label="关闭对话框">${icon('x')}</button></header>
    <div class="dialogBody">${body}<div class="error" id="reasonError" role="alert"></div></div>
    <footer class="dialogFooter">${actions}</footer>`;
  modal.showModal();
}
function confirm(t, action) {
  pending = t;
  const reject = action === 'reject';
  const body = reject ? `<label for="reason">修改意见</label>
    <textarea id="reason" required maxlength="1000" placeholder="需要调整哪些内容？" aria-describedby="reasonError"></textarea>
    <p class="tip">仅在本机记录并移入「等我处理」，不会发给 AI。</p>` :
    '<p>确认已经检查交付结果？通过后将移入「已归档」。</p><p class="tip">仅记录本机验收，不会发送消息、提交代码或操作项目。</p>';
  openDialog(reject ? '退回修改' : '确认验收通过？', `<p><b>${esc(title(t))}</b></p>${body}`,
    button('close', '取消') + button(`confirm-${action}`, reject ? '保存退回意见' : '通过并归档', reject ? 'back' : 'check', true));
  if (reject) $('reason').focus();
}
function activity() {
  const events = [...tasks.values()].flatMap(t => entries(t, false));
  openDialog('全部动态', `<p class="note">所有项目的最近会话活动和本机操作。点击任务名查看详情。</p>${timeline(events, true)}`);
}
function help() {
  openDialog('任务中心怎么用？', `<p>一个主会话对应一项任务，子代理用量计入主会话。任务来自仪表盘已连接的数据来源，并非每个工具都会报告等待状态。</p>
    <h3>等我处理 / 工作中</h3><p>工具报告等待输入、报错或中止时，会话进入「等我处理」。也可以手动标记。主会话或子代理报告运行、且近 5 分钟有更新时，显示为「工作中」。</p>
    <h3>最近会话 / 待验收</h3><p>回合结束、空闲或运行信号过期的会话放在「最近会话」。请在原工具核对交付物，手动标记待验收。退回意见只保存在这里。</p>
    <h3>归档和撤销</h3><p>通过验收会自动归档，也可以直接归档。手动状态会保留，直到选择「恢复跟随会话」或撤销。撤销不会删除活动记录。</p>
    <p class="tip">只有操作过的任务才在本机保存摘要（含会话标题、项目路径）、意见和操作记录。不会自动给 AI 发消息，也不会批准任何工具调用。</p>`, button('close', '知道了', 'check', true));
}

function select(key, keyboard = false) {
  if (!tasks.has(key)) return;
  selected = key;
  detailOpen = true;
  timelineOpen = false;
  render(true);
  if (keyboard) {
    const focus = narrow.matches ? $('detail').querySelector('h2') : $('queue').querySelector('[aria-pressed=true]');
    focus?.focus({ preventScroll: true });
  }
}
function move(step, keyboard) {
  const i = rows.findIndex(t => t.key === selected);
  if (i !== -1) select(rows[(i + step + rows.length) % rows.length].key, keyboard);
}
function clearFilters() {
  provider = project = $('search').value = '';
}
function filter() {
  detailOpen = timelineOpen = false;
  selected = null;
  render(true);
}

// Pin a confirmation to the original task and both revisions, not the next row after a refresh.
async function change(t, action, note) {
  if (!t || writing) return;
  dismiss();
  writing = true;
  generation++;
  try {
    const { key, revision, lastActive, sourceRevision } = t;
    receive(await api.change({ key, revision, lastActive, sourceRevision, action, note }));
    if (modal.open) modal.close();
    const changed = tasks.get(t.key);
    const leaving = changed.state === 'done' && scope !== 'done';
    if (!leaving) {
      if (scope !== 'all' && changed.state !== scope) scope = changed.state;
      if (action === 'undo' && !rows.some(row => row.key === t.key)) clearFilters();
      selected = t.key;
    }
    timelineOpen = false;
    render(true);
    notify(changes[action], action !== 'undo' ? changed : null);
  } catch (error) {
    if (modal.open) $('reasonError').textContent = error.message;
    else notify(error.message);
  } finally {
    writing = false;
  }
}

async function refresh() {
  if (reading || writing || modal.open) return;
  const id = generation;
  reading = true;
  try {
    const snapshot = await api.read(version);
    if (id !== generation || modal.open || !snapshot) return;
    receive(snapshot);
    render();
  } catch (error) {
    if (id !== generation) return;
    version = null;
    $('syncStatus').textContent = '同步失败';
    $('syncStatus').parentElement.classList.add('failed');
    put($('queue'), `<div class="blank">${icon('info')}<b>无法同步任务</b><p>${esc(error.message)}</p>${button('retry', '重新加载')}</div>`);
    put($('detail'), '');
    $('shell').classList.remove('hasDetail');
  } finally {
    reading = false;
  }
}

async function handle(action) {
  const t = current();
  switch (action) {
    case 'retry': return refresh();
    case 'dashboard': return api.dashboard();
    case 'help': return help();
    case 'activity': return activity();
    case 'dismiss': return dismiss();
    case 'close': return modal.close();
    case 'clear-search': $('search').value = ''; filter(); $('search').focus(); break;
    case 'clear-filters': clearFilters(); filter(); break;
    case 'home': scope = scope === 'all' ? 'done' : 'all'; clearFilters(); filter(); break;
    case 'next': return move(1);
    case 'back':
      detailOpen = false;
      render(true);
      $('queue').querySelector('[aria-pressed=true]')?.focus({ preventScroll: true });
      break;
    case 'details': case 'timeline': timelineOpen = action === 'timeline'; render(true); break;
    case 'wait': case 'restore': case 'review': case 'archive': return change(t, action);
    case 'undo': return change(undoTarget, 'undo');
    case 'undo-task': return change(t, 'undo');
    case 'accept': case 'reject': return confirm(t, action);
    case 'confirm-accept': return change(pending, 'accept');
    case 'confirm-reject': {
      const note = $('reason').value.trim();
      if (!note) {
        $('reasonError').textContent = '请先填写修改意见。';
        $('reason').setAttribute('aria-invalid', 'true');
        $('reason').focus();
        return;
      }
      return change(pending, 'reject', note);
    }
  }
}

document.addEventListener('click', e => {
  const d = e.target.closest('button')?.dataset;
  if (!d || writing) return;
  if (d.scope || d.group) { scope = d.scope || d.group; filter(); }
  else if (d.project !== undefined) { project = d.project; filter(); }
  else if (d.task) select(d.task, e.detail === 0);
  else if (d.jump) {
    modal.close();
    clearFilters();
    scope = tasks.get(d.jump).state === 'done' ? 'done' : 'all';
    select(d.jump);
  } else if (d.act) handle(d.act).catch(error => notify(error.message));
});
$('search').addEventListener('input', filter);
$('projectSelect').onchange = e => { project = e.target.value; filter(); };
$('agent').onchange = e => { provider = e.target.value; filter(); };
modal.oninput = e => {
  if (e.target.id === 'reason') {
    $('reasonError').textContent = '';
    e.target.removeAttribute('aria-invalid');
  }
};
modal.oncancel = e => { if (writing) e.preventDefault(); };
modal.onclose = () => { pending = null; refresh(); };
document.addEventListener('keydown', e => {
  if (modal.open || writing || e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
  if (e.target.matches('input,textarea,select')) {
    if (e.key === 'Escape' && e.target === $('search')) { e.target.value = ''; filter(); e.target.blur(); }
    return;
  }
  if (e.key === 'Escape') { if (narrow.matches && detailOpen) handle('back'); else dismiss(); }
  if (e.key === '/') { e.preventDefault(); detailOpen = false; render(); $('search').focus(); }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); move(e.key === 'ArrowDown' ? 1 : -1, true); }
});
narrow.addEventListener('change', () => render(true));
if (api) {
  refresh();
  setInterval(() => { if (!document.hidden) refresh(); }, 2000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
} else {
  $('syncStatus').textContent = '未连接';
  $('queue').textContent = '请从桌面仪表盘或托盘菜单打开任务中心。';
}
