import { h, clear, call, toast, modal, typeTag, ENV_CLASS, fmtTime, contextMenu, MenuItem } from './util';
import { S, Conn, onChange, TreeGroup, TREE_GROUPS, autoGroup } from './state';
import { editConnection, defaultEnvId, setCreateProjectHook } from './connEditor';
import { certPanel, commandPanel, historyPanel } from './panels';
import { settingsPanel } from './settingsPanel';
import { initUpdateUi } from './updateUi';
import { teamPanel } from './teamPanel';
import { toolsPanel, setToolOpener } from './toolsPanel';
import { notesPanel, openNoteDraft, setNotesChanged } from './notesPanel';
import { syncDialog } from './teamSync';
import { team } from './teamApi';
import { forwardsPanel } from './forwards';
import { settings, matches, effectiveTheme, update, onSettings } from './settings';
import { SplitView } from './tabs/split';
import { importXshell } from './xshImport';
import { ShellTab, setProbeOpener, setNoteOpener } from './tabs/shell';
import { RedisTab } from './tabs/redis';
import { SqlTab } from './tabs/sql';
import { KafkaTab } from './tabs/kafka';
import { NacosTab } from './tabs/nacos';
import { EsTab } from './tabs/es';
import { ZkTab } from './tabs/zk';
import { autoGrid } from './gridTable';
import { exportProjectDialog, importProjectPack } from './projectPack';
import { lanPanel } from './lanPanel';
import { projectPanel, selectNode, projectSel, onProjectSel, wireProjectPage } from './projectPage';
import { ApiTab } from './tabs/apiTab';
import { popOut, isPopped, focusPop, dropPop, dockPop, closeAllPops, onPopReturn, setPopCloseKey } from './popout';
import { icon, type IconName } from './icons';
import { lockScreen } from './lockScreen';
import { initProjectLock, lockMenuItems, isLocked, hasLock, onLockChange, unlockDialog, refreshLocks } from './projectLockUi';
import { consolePanel, consolesOf, openConsole, editConsole, onConsolesChange, reloadConsoles, abbrOf } from './consoles';

/** Small copy of the app icon (build/icon.svg, simplified 16 px version) for the title bar. */
function logoMark(): SVGSVGElement {
  const NS = 'http://www.w3.org/2000/svg';
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('viewBox', '0 0 16 16');
  s.setAttribute('class', 'logo-mk');
  s.setAttribute('aria-hidden', 'true');
  // Static markup (no user data). The gradient id is unique per copy.
  const id = `lg${Math.random().toString(36).slice(2, 8)}`;
  s.innerHTML = `<defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffb347"/><stop offset="1" stop-color="#ff5e8a"/></linearGradient></defs>`
    + `<rect x="3" y="1" width="10" height="6" rx="1.5" fill="url(#${id})" opacity=".8"/>`
    + `<rect x="0.5" y="4.5" width="15" height="11" rx="2.5" fill="#1f0f14" stroke="url(#${id})"/>`
    + `<path d="M3.5 8 L6 10 L3.5 12" fill="none" stroke="url(#${id})" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>`;
  return s;
}

type View = {
  id: string;
  title: Node;
  pane: HTMLElement;
  focus?: () => void;
  dispose?: () => void;
  connId?: string;
  kind?: string;
  /** Editable tab label; undefined for non-renamable panels. */
  label?: string;
  setLabel?: (s: string) => void;
  reconnect?: () => void;
  toggleFiles?: () => void;
  /** Told when the tab is shown or hidden (e.g. so a monitor only polls while visible). */
  visibility?: () => void;
  /** Present on split views: returns the connection ids it shows. */
  split?: () => string[];
  /** Set on tab kinds that can be dragged out into their own window (renderer/popout.ts). */
  popKind?: 'shell' | 'api' | 'conn' | 'split';
  /** Called after the pane moved between windows (xterm rebuilds itself in the new document). */
  rehost?: () => void;
};

const root = document.getElementById('root')!;
// Tree nodes start folded (user, 2026-11-28): only the ones the user opened are remembered.
// New key, so the old 'sd.collapsed' list (everything open by default) no longer applies.
const expanded = new Set<string>(JSON.parse(localStorage.getItem('sd.expanded') ?? '[]'));
const saveExpanded = () => localStorage.setItem('sd.expanded', JSON.stringify([...expanded]));

// ---------------- lock screen ----------------
async function boot() {
  const st = await call<{ hasVault: boolean; unlocked: boolean; dir: string }>('state');
  if (st.unlocked) return start();
  // Reference design 2026-12-01 (lockScreen.ts); the backdrop follows the theme or 设置 → 锁屏背景图.
  lockScreen(root, st, logoMark, () => start());
}

// ---------------- main layout ----------------
let views: View[] = [];
let active = '';
const tabsEl = h('div', { class: 'tabs' });
// Mouse wheel over the tab strip scrolls it sideways (user request 2026-12-11). A trackpad's own
// horizontal swipe (deltaX) is left to the browser.
tabsEl.addEventListener('wheel', (e) => {
  if (tabsEl.scrollWidth <= tabsEl.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
  e.preventDefault();
  tabsEl.scrollLeft += e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY;
}, { passive: false });
const panesEl = h('div', { style: { minHeight: '0', minWidth: '0', display: 'grid' } });
const sideEl = h('div', { class: 'side' });
const statusEl = h('div', { class: 'status' });
let railActive = 'home';
/**
 * The left column shows exactly one thing at a time, chosen by the rail: the project tree
 * (rail id 'projects') or nothing. Panels that used to live beside the tree now own the tab area.
 */
let sideCollapsed = localStorage.getItem('sd.sideCollapsed') === '1';
let bodyEl: HTMLElement | undefined;
function applySide() {
  // The tree is only in the layout when 'projects' is the active rail item and it isn't collapsed.
  const show = railActive === 'projects' && !sideCollapsed;
  bodyEl?.classList.toggle('side-collapsed', !show);
  drawRailFn?.();
  // Terminals and splitters inside the active pane re-measure via their ResizeObservers.
  window.dispatchEvent(new Event('resize'));
}
function toggleSide(force?: boolean) {
  // Ctrl+B: when another panel is active, jump to the project tree instead of hiding nothing.
  if (railActive !== 'projects' && force !== true) { openPanel('projects'); sideCollapsed = false; localStorage.setItem('sd.sideCollapsed', '0'); applySide(); return; }
  sideCollapsed = force ?? !sideCollapsed;
  localStorage.setItem('sd.sideCollapsed', sideCollapsed ? '1' : '0');
  applySide();
}

let titleEl: HTMLElement;
let titleTools: HTMLElement;
let searchKbd: HTMLElement;
/** Rail badges: certificates that expired or expire within 30 days, port forwards running now. */
const railBadges = { certs: 0, forwards: 0, notes: 0 };
let fwRunning = 0;
async function refreshRailBadges() {
  const soon = Date.now() + 30 * 86400000;
  const certs = S.data.certs.filter((c) => c.notAfter && new Date(c.notAfter).getTime() < soon).length;
  let fw = fwRunning;
  try { fw = (await call<{ status: { running: boolean }[] }>('fwList')).status.filter((x) => x.running).length; } catch { /* locked */ }
  // 备忘录: unsolved issues.
  let notes = railBadges.notes;
  try { notes = (await call<{ open: number }>('notesList', { kind: 'issue', status: 'open' })).open; } catch { /* locked */ }
  if (certs === railBadges.certs && fw === railBadges.forwards && notes === railBadges.notes) return;
  railBadges.certs = certs; railBadges.forwards = fw; railBadges.notes = notes; fwRunning = fw;
  drawRailFn?.();
  drawStatus();
}
/** Title-bar theme toggle: flips between dark and light (the 设置 page still offers 跟随系统). */
function themeBtn(): HTMLElement {
  const b = h('button', { type: 'button', class: 'ibtn' }) as HTMLButtonElement;
  const paint = () => {
    const dark = effectiveTheme() === 'dark';
    b.title = dark ? '切换到亮色主题' : '切换到暗色主题';
    b.setAttribute('aria-label', b.title);
    clear(b, icon(dark ? 'sun' : 'moon'));
  };
  b.onclick = () => { update({ theme: effectiveTheme() === 'dark' ? 'light' : 'dark' }); paint(); };
  onSettings(paint);
  paint();
  return b;
}
/** Global search lives in the project tree: bring that up and focus it. */
function focusSearch() {
  if (railActive !== 'projects') openPanel('projects');
  if (sideCollapsed) toggleSide(false);
  searchIn.focus();
  searchIn.select();
}
async function start() {
  await S.reload();
  const rail = h('div', { class: 'rail' });
  const drawRail = () => clear(rail,
    // Exactly one of these is lit; clicking shows that panel (and the project tree for 'projects').
    railBtn('home', 'home', '主页'),
    railBtn('projects', 'tree', `项目（${settings().keys.toggleSide}）`),
    h('div', { class: 'sep', role: 'separator' }),
    railBtn('consoles', 'console', '服务控制台（全部项目）'),
    railBtn('certs', 'cert', '证书中心（全部项目）', railBadges.certs),
    railBtn('cmds', 'cmdlist', '命令库'),
    railBtn('notes', 'notebook', '备忘录', railBadges.notes),
    railBtn('forwards', 'tunnel', '端口转发', railBadges.forwards, true),
    railBtn('lan', 'lan', '局域网传输'), railBtn('tools', 'toolbox', '工具箱'), railBtn('hist', 'history', '历史记录'),
    h('div', { class: 'grow', 'aria-hidden': 'true' }),
    railBtn('team', 'team', '团队'),
    railBtn('settings', 'gear', '设置'),
    h('button', { type: 'button', class: 'rb lockb', title: '锁定（保险库已解锁）', 'aria-label': '锁定', onclick: lock }, icon('unlock'), h('span', { class: 'rl' }, '锁定')),
    h('button', { type: 'button', class: 'rb rail-fold', title: railWide ? '收起导航' : '展开导航（显示文字）', 'aria-label': railWide ? '收起导航' : '展开导航', onclick: () => setRailWide(!railWide) },
      icon(railWide ? 'chev-l' : 'chev-r'), h('span', { class: 'rl' }, '收起导航')));
  // Clicking a rail button opens its panel (activate() lights the button to match the active tab).
  // Clicking the lit 项目 button collapses the tree, so the tabs can use the full width.
  // A badge shows a count that needs attention (yellow) or something running (green).
  // Expanded (railWide) the label shows beside the icon; the label is the title up to its first （.
  const railBtn = (id: string, ic: IconName, title: string, badge = 0, green = false) =>
    h('button', { type: 'button', class: `rb ${railActive === id ? 'on' : ''}`, title, 'aria-label': title, 'aria-current': railActive === id ? 'page' : undefined,
      onclick: () => (id === 'projects' && railActive === 'projects' ? toggleSide() : openPanel(id)) },
      icon(ic), h('span', { class: 'rl' }, title.split('（')[0]), badge > 0 && h('span', { class: `bdg ${green ? 'g' : ''}` }, String(badge)));
  let railWide = localStorage.getItem('sd.railWide') === '1';
  const setRailWide = (on: boolean) => {
    railWide = on;
    localStorage.setItem('sd.railWide', on ? '1' : '0');
    document.documentElement.classList.toggle('rail-wide', on);
    drawRail();
    // Terminals re-measure after the grid transition.
    setTimeout(() => window.dispatchEvent(new Event('resize')), 200);
  };
  document.documentElement.classList.toggle('rail-wide', railWide);
  drawRailFn = drawRail;
  drawRail();

  clear(root, h('div', { class: 'app' },
    (titleEl = h('div', { class: 'title' },
      h('div', { class: 'logo' }, logoMark(), h('span', null, 'Shell', h('b', null, 'Deck'))),
      h('span', { class: 'ver' }, `v${__APP_VERSION__} · 运维交付工具`),
      h('button', { type: 'button', class: 'gsearch', 'aria-label': '搜索项目和连接', onclick: () => focusSearch() },
        icon('search'), h('span', { class: 'lbl' }, '搜索项目 / 编号 / 名称 / IP'), (searchKbd = h('span', { class: 'kbd' }, settings().keys.findConn))),
      (titleTools = h('div', { class: 'tools' }, themeBtn())))),
    (bodyEl = h('div', { class: 'body' }, rail, sideEl, h('div', { class: 'main' }, tabsEl, panesEl))),
    statusEl));

  onChange(drawSide);
  onConsolesChange(drawSide);
  onProjectSel(drawSide);
  // The project page opens tabs and dialogs that live here; pass them in to avoid a circular import.
  setToolOpener((id, text) => {
    const el = openToolbox(id);
    const t = el.querySelector('textarea') as HTMLTextAreaElement | null;
    if (t) { t.value = text; t.dispatchEvent(new Event('input')); }
  });
  // The SSH tab's 探测 panel can hand its result to the toolbox.
  setProbeOpener((prefill) => openToolbox('net', prefill));
  setNotesChanged(() => refreshRailBadges());
  // Terminal right-click 「记到备忘录」: open the notes page on a new issue drafted from the selection.
  setNoteOpener(async (connId, sel) => {
    try {
      const d = await call<{ title: string; body: string; connId?: string; envId?: string; projectId?: string }>('noteDraftFromSelection', connId, sel);
      const draft = { kind: 'issue' as const, status: 'open' as const, ...d };
      if (!openNoteDraft(draft)) openPanel('notes'); else activate('panel:notes');
    } catch (e: any) { toast(e.message, 'err'); }
  });
  setCreateProjectHook(() => projectDialog());
  wireProjectPage({ openConn: (id) => openConn(id), newConn: (envId) => newConn(envId), deleteConn: (c) => deleteConn(c), newProject: () => newProject(), openPanel: (k) => openPanel(k), editProject: (id) => projectDialog(id), projectMenu: (id, name, x, y) => projectMenu(id, name, x, y), connOnline: (id) => connOnline(id) });
  drawSide();
  reloadConsoles().catch(() => undefined);
  applySide();
  setTimeout(() => confirmCodesDialog().catch((e) => toast(e.message, 'err')), 400);
  if (window.sd.update) initUpdateUi(titleTools).catch(() => undefined);
  onSettings(() => { searchKbd.textContent = settings().keys.findConn; });
  refreshRailBadges();
  setInterval(refreshRailBadges, 30000);
  initProjectLock((pid) => closeProjectTabs(pid));
  onLockChange(() => drawSide());
  // Every data table inside a tab gets gridlines and resizable columns.
  autoGrid(panesEl);
  // Dropping a .sdpack anywhere (that doesn't handle the drop itself) opens it for import.
  // Without this, Electron would navigate the window to the dropped file.
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    const f = [...(e.dataTransfer?.files ?? [])].map((x) => window.sd.pathOf(x)).find((p) => /\.sdpack$/i.test(p));
    if (f) importPack(f);
  });
  // An incoming LAN offer must be seen even when the transfer page isn't open.
  window.sd.on('lan:event', (ev: any) => {
    if (ev.t === 'offer' && !views.some((v) => v.id === 'panel:lan')) openPanel('lan');
    else if (ev.t === 'offer') activate('panel:lan');
  });
  openPanel('home');
  openPanel('projects');
  // Restore last session's tabs.
  for (const id of S.data.openTabs) if (S.conn(id)) openConn(id, false);
  // App-level shortcuts, all configurable in settings.
  window.addEventListener('keydown', (e) => {
    if ((e.target as HTMLElement)?.closest?.('.set-pane .keys-tbl')) return; // recorder owns keys
    const cur = views.find((v) => v.id === active);
    if (matches(e, 'toggleSide')) { e.preventDefault(); toggleSide(); }
    else if (matches(e, 'findConn')) {
      e.preventDefault();
      // Search lives in the project tree, so bring that up first no matter which panel is showing.
      focusSearch();
    }
    else if (matches(e, 'closeTab') && active) { e.preventDefault(); closeView(active); }
    else if (matches(e, 'dupSession') && cur) { e.preventDefault(); duplicateView(cur); }
    else if (matches(e, 'toggleSync')) {
      e.preventDefault();
      const shells = views.filter((v) => v.kind === 'ssh' && !v.split).map((v) => v.connId!);
      if (cur?.split) closeView(cur.id); else if (shells.length) openSplit(shells, true);
    }
    else if (matches(e, 'nextTab') || matches(e, 'prevTab')) {
      e.preventDefault();
      const i = views.findIndex((v) => v.id === active);
      const d = matches(e, 'nextTab') ? 1 : -1;
      if (views.length) activate(views[(i + d + views.length) % views.length].id);
    }
  });
}

// A pop-out window closed: its tab is docked here again; show it.
onPopReturn((id) => { if (views.some((v) => v.id === id)) activate(id); });
setPopCloseKey((e) => matches(e, 'closeTab'));
// Closing / reloading the main window takes its pop-outs with it (panes come home first).
window.addEventListener('pagehide', () => closeAllPops());

// ---------------- auto-lock (设置 → 连接与日志 → 自动锁定) ----------------
// 'os': lock when Windows locks (Win+L, screen saver lock, lid). 'idle': lock after N minutes with
// no keyboard / mouse input anywhere on the system. Only acts while unlocked (the app is showing).
const isUnlocked = () => !!document.querySelector('#root .app');
window.sd.on('sys:lock', () => { if (settings().autoLock === 'os' && isUnlocked()) lock(); });
setInterval(async () => {
  const s = settings();
  if (s.autoLock !== 'idle' || !isUnlocked()) return;
  const idle = await window.sd.idleSeconds().catch(() => 0);
  if (idle >= s.autoLockMin * 60 && isUnlocked()) lock();
}, 15000);

/** Close the tabs of a project's connections (its sessions were closed by lockProject). */
function closeProjectTabs(projectId: string) {
  const envIds = new Set(S.data.envs.filter((e) => e.projectId === projectId).map((e) => e.id));
  const ids = new Set(S.data.connections.filter((c) => envIds.has(c.envId)).map((c) => c.id));
  for (const v of views.filter((v) => v.connId && ids.has(v.connId))) closeView(v.id);
  drawSide();
}

async function lock() {
  closeAllPops();
  for (const v of views) v.dispose?.();
  // panesEl outlives the lock screen (start() reuses it), so the old panes must go with their
  // views; otherwise they stay .on under the next session's tabs (设置 drawn over 证书中心).
  panesEl.replaceChildren();
  views = [];
  active = '';
  await call('lock');
  boot();
}

// ---------------- sidebar ----------------
/**
 * Search box lives outside the redrawn tree (sideTree), so typing never loses focus:
 * drawSide() only clears sideTree.
 */
let query = '';
const searchIn = h('input', { class: 'in side-search', placeholder: '搜索项目 / 编号 / 名称 / IP', spellcheck: false, title: '搜项目和连接：项目名称或编号、连接名称、IP、类型、环境名都行，空格分隔多个词；回车打开第一个；Esc 清空' }) as HTMLInputElement;
const searchClear = h('span', { class: 'side-search-x', title: '清空（Esc）', onclick: () => setQuery('') }, '✕');
const searchCount = h('small', { class: 'side-search-n' });
const sideTree = h('div', { class: 'side-tree' });
function setQuery(q: string) {
  query = q;
  if (searchIn.value !== q) searchIn.value = q;
  drawSide();
}
searchIn.addEventListener('input', () => setQuery(searchIn.value));
searchIn.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.preventDefault(); setQuery(''); searchIn.blur(); }
  // Enter opens the first match: a connection opens its tab, a console opens the browser.
  if (e.key === 'Enter') {
    const first = sideTree.querySelector('.h.hit') as HTMLElement | null;
    if (first?.classList.contains('sv')) first.click(); else first?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  }
});
const sideHead = h('div', { class: 'side-head' },
  h('h4', null, '项目', h('span', { style: { display: 'flex', gap: '10px' } },
    h('span', { style: { cursor: 'pointer' }, title: '导入项目包或 Xshell 会话', onclick: (e: MouseEvent) => {
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      contextMenu(r.left, r.bottom + 4, [
        { label: '⇩ 导入项目包（.sdpack）…', act: () => importPack() },
        { label: '⇩ 从 Xshell 导入会话…', act: () => importXshell() },
      ]);
    } }, '⇩ 导入'),
    h('span', { style: { cursor: 'pointer' }, title: '新建项目', onclick: () => newProject() }, '＋ 新建'))),
  h('div', { class: 'side-search-box' }, h('span', { class: 'side-search-ic' }, '⌕'), searchIn, searchCount, searchClear));
sideEl.append(sideHead, sideTree);

/** Search terms: lower-cased, split on spaces; every term must match somewhere. */
const terms = () => query.trim().toLowerCase().split(/\s+/).filter(Boolean);
/** Team projects first, each group keeping its original order. */
function sortMineFirst<T extends { team?: unknown }>(list: T[]): T[] {
  return [...list.filter((p) => !p.team), ...list.filter((p) => p.team)];
}
function textHit(fields: (string | undefined)[], ts: string[]) {
  const hay = fields.filter(Boolean).join(' ').toLowerCase();
  return ts.every((t) => hay.includes(t));
}
/** Wrap matched terms in <mark>, safely (built from text nodes, never innerHTML). */
function hl(text: string, ts: string[]): (Node | string)[] {
  if (!ts.length) return [text];
  const low = text.toLowerCase();
  const marks: [number, number][] = [];
  for (const t of ts) for (let i = low.indexOf(t); i >= 0; i = low.indexOf(t, i + t.length)) marks.push([i, i + t.length]);
  if (!marks.length) return [text];
  marks.sort((a, b) => a[0] - b[0]);
  const out: (Node | string)[] = [];
  let at = 0;
  for (const [s, e] of marks) {
    if (e <= at) continue;
    const from = Math.max(s, at);
    if (from > at) out.push(text.slice(at, from));
    out.push(h('mark', null, text.slice(from, e)));
    at = e;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}
const TYPE_WORDS: Record<string, string> = { ssh: 'ssh 服务器', redis: 'redis 缓存', mysql: 'mysql 数据库', pg: 'pg postgresql postgres 数据库', kafka: 'kafka 中间件', es: 'es elasticsearch 中间件', zk: 'zk zookeeper 中间件', nacos: 'nacos 中间件' };

function drawSide() {
  const d = S.data;
  const psel = projectSel();
  const ts = terms();
  const searching = ts.length > 0;
  // Which items match, per env. When searching, everything that matches is shown and unfolded.
  const projOf = (envId: string) => d.projects.find((p) => p.id === d.envs.find((e) => e.id === envId)?.projectId);
  // Project name, code and note are searchable: a hit on them shows that project's items.
  const projName = (envId: string) => { const p = projOf(envId); return p ? `${p.name} ${p.code} ${p.note ?? ''}` : undefined; };
  const envName = (envId: string) => d.envs.find((e) => e.id === envId)?.name;
  // A search that matches the project itself (name / code / note) shows that whole project.
  const projHit = new Set(searching ? d.projects.filter((p) => textHit([p.name, p.code, p.note], ts)).map((p) => p.id) : []);
  const inHitProj = (envId: string) => projHit.has(d.envs.find((e) => e.id === envId)?.projectId ?? '');
  const hitConn = (c: Conn) => !searching || inHitProj(c.envId) || textHit([c.name, c.host, c.username, String(c.port), TYPE_WORDS[c.type], envName(c.envId), projName(c.envId)], ts);
  const hitCons = (s: ReturnType<typeof consolesOf>[number]) => !searching || inHitProj(s.envId) || textHit([s.name, s.resolved.url, s.url, s.note, '控制台 console', envName(s.envId), projName(s.envId)], ts);
  // Matched items, plus matched projects that have nothing inside (so the count isn't "无结果").
  const emptyHitProjects = d.projects.filter((p) => projHit.has(p.id) && !d.envs.some((e) => e.projectId === p.id && (d.connections.some((c) => c.envId === e.id) || consolesOf(e.id).length))).length;
  const total = searching ? d.connections.filter(hitConn).length + d.envs.reduce((a, e) => a + consolesOf(e.id).filter(hitCons).length, 0) + emptyHitProjects : 0;
  searchCount.textContent = searching ? (total ? `${total} 个` : '无结果') : '';
  searchCount.classList.toggle('none', searching && !total);
  searchClear.style.display = searching ? '' : 'none';
  sideEl.classList.toggle('searching', searching);
  clear(sideTree,
    !d.projects.length && h('div', { class: 'd', style: { padding: '10px', lineHeight: '1.8' } }, '还没有项目。', h('br'), '点击上方「＋ 新建」创建第一个项目，会自动生成生产 / 测试 / 开发三个环境。'),
    searching && !total && h('div', { class: 'd side-noresult' }, `没有找到「${query.trim()}」`, h('br'), '可以搜项目名称或编号、连接名称、IP、类型（ssh / redis / mysql…）、环境名或控制台地址'),
    // Design (项目树, 2026-12-08): 我的项目 first, then 团队项目. A heading only when both kinds exist.
    sortMineFirst(d.projects).map((p, i, all) => {
      const both = all.some((x) => x.team) && all.some((x) => !x.team);
      const header = !searching && both && (i === 0 || !!all[i - 1].team !== !!p.team) ? h('div', { class: 'side-sh' }, p.team ? '团队项目' : '我的项目') : null;
      const envs = d.envs.filter((e) => e.projectId === p.id);
      // While searching, hide projects with no hits; otherwise respect the user's folding.
      if (searching && !projHit.has(p.id) && !envs.some((e) => d.connections.some((c) => c.envId === e.id && hitConn(c)) || consolesOf(e.id).some(hitCons))) return null;
      const open = !isLocked(p.id) && (searching || expanded.has(p.id));
      return [header,
        h('div', { class: `grp ${psel?.kind === 'project' && psel.id === p.id ? 'nsel' : ''} ${isLocked(p.id) ? 'pj-locked' : ''}`, onclick: async () => { if (isLocked(p.id) && !(await unlockDialog(p.id))) return; selectNode({ kind: 'project', id: p.id }); openPanel('projects'); toggle(p.id); }, oncontextmenu: (e: MouseEvent) => { e.preventDefault(); projectMenu(p.id, p.name, e.clientX, e.clientY); } }, twisty(open), h('span', { class: 'pj-nm' }, hl(p.name, ts)), h('span', { class: `pj-code ${p.codeConfirmed ? '' : 'unc'}`, title: p.codeConfirmed ? `项目编号 ${p.code}` : `项目编号 ${p.code}（自动生成，还没确认）` }, hl(p.code, ts)), p.team && teamBadge(p),
          hasLock(p.id) && h('span', { class: `pj-lock ${isLocked(p.id) ? 'on' : ''}`, title: isLocked(p.id) ? '已锁定：点项目输入项目密码解锁' : '项目锁已解锁：右键可立即锁定', onclick: async (e: Event) => { e.stopPropagation(); if (isLocked(p.id)) await unlockDialog(p.id); } }, icon(isLocked(p.id) ? 'lock' : 'unlock')),
          h('span', { class: 'acts' },
            h('span', { title: '导出项目（给同事导入）', onclick: (e: Event) => { e.stopPropagation(); exportProjectDialog(p.id); } }, '⇪'),
            h('span', { title: '重命名', onclick: (e: Event) => { e.stopPropagation(); renameProject(p.id, p.name); } }, '✎'),
            h('span', { title: '删除项目', onclick: (e: Event) => { e.stopPropagation(); deleteProject(p.id, p.name); } }, '🗑'))),
        open && envs.map((env) => {
          const conns = d.connections.filter((c) => c.envId === env.id && hitConn(c));
          const cons = consolesOf(env.id).filter(hitCons);
          if (searching && !conns.length && !cons.length && !projHit.has(p.id)) return null;
          const eopen = searching || expanded.has(env.id);
          // Design (Open Design 项目树): colour square + bold name + count pill (connections + consoles).
          const envRow = h('div', { class: `grp i1 env-row ${psel?.kind === 'env' && psel.id === env.id ? 'nsel' : ''}`, 'data-env': env.kind, onclick: () => { selectNode({ kind: 'env', id: env.id }); openPanel('projects'); toggle(env.id); } }, twisty(eopen), h('span', { class: 'env-dot' }), h('span', { class: 'env-nm' }, env.name),
            countPill(conns.length + cons.length, `${conns.length} 个连接${cons.length ? ` · ${cons.length} 个控制台` : ''}`),
            h('span', { class: 'acts' },
              h('span', { title: '添加中间件控制台（浏览器打开的地址）', onclick: (e: Event) => { e.stopPropagation(); editConsole(env.id); } }, '🌐'),
              h('span', { title: '在此环境新建连接', onclick: (e: Event) => { e.stopPropagation(); newConn(env.id); } }, '＋')));
          // Dropping on the environment row keeps the item's group (automatic or the one it had).
          dropZone(envRow, env.id, undefined);
          return [
            envRow,
            eopen && TREE_GROUPS.map(([g, label]) => {
              const gc = conns.filter((c) => (c.group ?? autoGroup(c.type)) === g);
              const gs = cons.filter((s) => (s.group ?? 'console') === g);
              const n = gc.length + gs.length;
              // Empty groups are hidden. While dragging, two extra targets show: 其他, and the dragged
              // item's own automatic group (so it can be dragged back after a move to 其他).
              if (!n && !(dragging && (g === 'other' || g === dragging.auto))) return null;
              const key = `${env.id}:${g}`;
              const gopen = searching || expanded.has(key);
              const head = h('div', { class: `grp i2 tg ${n ? '' : 'tg-empty'}`, onclick: () => toggle(key) }, twisty(gopen), h('span', { class: 'tg-nm' }, label), countPill(n));
              dropZone(head, env.id, g);
              return [head, gopen && [...gc.map((c) => connRow(c, ts)), ...gs.map((s) => consoleRow(env.id, s, ts))]];
            }),
          ];
        }),
        // Per-project API client. Hidden while searching (it isn't a connection).
        open && !searching && h('div', { class: `grp i1 api-node ${active === `api:${p.id}` ? 'nsel' : ''}`, title: '接口调试（类似 Postman）：请求自动带上各环境的 {ip}，内网接口可以经 SSH 发送', onclick: () => openApi(p.id) },
          svgIcon('bolt', 'api-ic'), '接口调试'),
      ];
    }));
  drawStatus();
}

// ---------------- tree drag & drop ----------------
type DragItem = { kind: 'conn' | 'console'; id: string; name: string; auto: TreeGroup };
/** The item being dragged; while set, extra empty groups are shown as drop targets. */
let dragging: DragItem | undefined;
const DRAG_MIME = 'application/x-sd-tree';

/** Stop drag mode and hide the extra drop targets. Safe to call more than once. */
function endDrag() {
  document.body.classList.remove('sd-dragging');
  if (!dragging) return;
  dragging = undefined;
  drawSide();
}

function draggable(el: HTMLElement, item: DragItem) {
  el.draggable = true;
  el.addEventListener('dragstart', (e) => {
    e.dataTransfer!.setData(DRAG_MIME, JSON.stringify(item));
    e.dataTransfer!.effectAllowed = 'move';
    document.body.classList.add('sd-dragging');
    // Redraw on the next frame so the drag image is the original row, not the redrawn tree.
    requestAnimationFrame(() => { dragging = item; drawSide(); });
  });
}
// The source row is replaced by the drag-mode redraw, so its own dragend can't be relied on.
// dragend bubbles from wherever the drag started, so listen at the document.
document.addEventListener('dragend', () => endDrag());

/** Make an environment row or group header accept tree drops. group undefined = keep the item's group. */
function dropZone(el: HTMLElement, envId: string, group: TreeGroup | undefined) {
  el.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types.includes(DRAG_MIME)) return;
    e.preventDefault();
    e.stopPropagation();
    el.classList.add('drop');
  });
  el.addEventListener('dragleave', () => el.classList.remove('drop'));
  el.addEventListener('drop', async (e) => {
    const raw = e.dataTransfer?.getData(DRAG_MIME);
    if (!raw) return;
    e.preventDefault();
    e.stopPropagation();
    el.classList.remove('drop');
    // The source row is usually gone after the redraw, so its dragend may never fire: end the drag here.
    endDrag();
    await moveTreeItem(JSON.parse(raw) as DragItem, envId, group);
  });
}

async function moveTreeItem(item: DragItem, envId: string, group: TreeGroup | undefined) {
  const d = S.data;
  const env = d.envs.find((x) => x.id === envId)!;
  const cur = item.kind === 'conn' ? d.connections.find((c) => c.id === item.id) : undefined;
  const auto = cur ? autoGroup(cur.type) : 'console';
  // Dropping on a group equal to the automatic one clears the override instead of pinning it.
  const g: TreeGroup | null | undefined = group === undefined ? undefined : group === auto ? null : group;
  try {
    const r = await call<{ readOnlyOn: boolean }>('moveItem', { kind: item.kind, id: item.id, envId, group: g });
    await S.reload();
    await reloadConsoles();
    const proj = d.projects.find((x) => x.id === env.projectId)?.name;
    const label = group ? TREE_GROUPS.find(([k]) => k === group)![1] : '';
    toast(`已把「${item.name}」移到 ${proj} / ${env.name}${label ? ' / ' + label : ''}` + (r.readOnlyOn ? '，生产环境已自动开启只读' : ''), r.readOnlyOn ? 'info' : 'ok');
  } catch (e: any) {
    toast(e.message, 'err');
    drawSide();
  }
}

function consoleRow(envId: string, s: ReturnType<typeof consolesOf>[number], ts: string[] = []) {
  const el = h('div', { class: `h i3 sv ${ts.length ? 'hit' : ''}`, onclick: () => openConsole(s), title: `${s.resolved.url ?? s.resolved.problem ?? s.url}\n单击在浏览器打开，拖动可以换分组或环境${s.note ? '\n' + s.note : ''}` },
    // Design: a short tag like the connections' (NA / PJ / KB), from the template abbreviation or the name.
    h('span', { class: 'ty ty-web' }, abbrOf(s.name, s.abbr)),
    h('span', { class: 'leaf-nm sv-nm' }, ...hl(s.name, ts)),
    ts.length > 0 && s.resolved.url && !s.name.toLowerCase().includes(ts[0]) && h('small', { class: 'side-sub' }, ...hl(s.resolved.url.replace(/^https?:\/\//, ''), ts)),
    s.viaJump && h('span', { class: 'hop-mk', title: '经跳板机打开' }, icon('hop')),
    s.resolved.problem && h('span', { class: 'warn-mk', title: s.resolved.problem }, '!'),
    h('span', { class: 'acts' },
      h('span', { title: '编辑', onclick: (e: Event) => { e.stopPropagation(); editConsole(envId, s); } }, '✎')));
  draggable(el, { kind: 'console', id: s.id, name: s.name, auto: 'console' });
  return el;
}

function connMenu(c: Conn, x: number, y: number) {
  contextMenu(x, y, [
    { label: '▶ 打开', act: () => openConn(c.id) },
    { label: '✎ 编辑', act: () => editConnection(c.envId, c) },
    { label: '⧉ 复制', act: () => duplicate(c) },
    '-',
    { label: '◎ 探测这台机器', hint: `${c.host}:${c.port}`, act: () => probeConn(c) },
    '-',
    { label: '🗑 删除', danger: true, act: () => deleteConn(c) },
  ]);
}

/** Right-click → 探测这台机器: open the toolbox on 网络探测 with this host/port filled in. */
function probeConn(c: Conn) {
  closeView('panel:tools');
  openToolbox('net', { host: c.host, ports: String(c.port), mode: 'port' });
}

function openToolbox(tool: Parameters<typeof toolsPanel>[0], prefill?: Parameters<typeof toolsPanel>[1]) {
  closeView('panel:tools');
  for (const v of views.filter((v) => v.id.startsWith('panel:') && RAIL_PANELS.includes(v.id.slice(6)))) closeView(v.id);
  const [title, el] = toolboxView(tool, prefill);
  addView({ id: 'panel:tools', title, pane: el });
  return el;
}

/**
 * A 工具箱 tab. The rail's one (panel:tools) is swapped like any rail panel; extra ones
 * (「＋ 新标签」, right-click a tool → 在新标签打开) are tools:N and stay until closed, so two tools
 * can be used side by side. The tab title follows the tool that's showing.
 */
let toolTabSeq = 0;
function toolboxView(tool?: Parameters<typeof toolsPanel>[0], prefill?: Parameters<typeof toolsPanel>[1]): [HTMLElement, HTMLElement] {
  const nm = h('span', { class: 'nm' }, '🧰 工具箱');
  const el = toolsPanel(tool, prefill, {
    onTool: (_id, name) => { const t = `🧰 ${name}`; if (nm.textContent !== t) { nm.textContent = t; if (views.some((v) => v.title === nm)) drawTabs(); } },
    openNew: (id) => openToolTab(id),
  });
  el.classList.add('pane');
  return [nm, el];
}
function openToolTab(tool: Parameters<typeof toolsPanel>[0]) {
  const [title, el] = toolboxView(tool);
  // Right after the last toolbox tab, so they stay together.
  const last = views.map((v, i) => (v.id === 'panel:tools' || v.id.startsWith('tools:') ? i : -1)).reduce((a, b) => Math.max(a, b), -1);
  addView({ id: `tools:${++toolTabSeq}`, title, pane: el }, true, last >= 0 ? last + 1 : undefined);
}

/** Last reported state of each open connection tab ('ok' = connected). */
const viewState = new Map<string, string>();
function connOnline(connId: string) {
  return views.some((v) => v.connId === connId && viewState.get(v.id) === 'ok');
}
/** Tree chevron (rotates when open) and count pill, as in the 项目树 design. */
const SVG_NS = 'http://www.w3.org/2000/svg';
const ICONS: Record<string, string> = {
  chevron: '<path d="m8 4 9 8-9 8" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>',
  globe: '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3c2.5 2.6 2.5 15.4 0 18-2.5-2.6-2.5-15.4 0-18Z"/></g>',
  bolt: '<path d="M13.5 2 5 13.5h5L9.5 22 19 10h-5.5L13.5 2Z" fill="currentColor"/>',
};
function svgIcon(name: keyof typeof ICONS, cls: string) {
  const s = document.createElementNS(SVG_NS, 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('class', `sd-ic ${cls}`);
  s.setAttribute('aria-hidden', 'true');
  s.innerHTML = ICONS[name]; // static markup above, never user data
  return s;
}
const twisty = (open: boolean) => h('span', { class: `twisty ${open ? 'open' : ''}` }, svgIcon('chevron', ''));
const countPill = (n: number, title?: string) => (n ? h('span', { class: 'cnt', title }, String(n)) : h('span', { class: 'cnt-sp' }));
const connDot = (on: boolean) => h('span', { class: `conn-dot ${on ? 'on' : ''}`, title: on ? '已连接' : '未连接' });

function connRow(c: Conn, ts: string[] = []) {
  const hops = c.jumpChain.length;
  const el = h('div', { class: `h i3 ${c.readOnly ? 'ro' : ''} ${ts.length ? 'hit' : ''} ${views.find((v) => v.connId === c.id)?.id === active && active ? 'sel' : ''}`, ondblclick: () => openConn(c.id), oncontextmenu: (e: MouseEvent) => { e.preventDefault(); connMenu(c, e.clientX, e.clientY); }, title: `${c.host}:${c.port}${c.readOnly ? ' · 只读' : ''}${hops ? ` · 经 ${c.jumpChain.map((id) => S.conn(id)?.name ?? '?').join(' → ')}` : ''}\n双击打开，右键更多，拖动可以换分组或环境` },
    typeTag(c.type), h('span', { class: 'leaf-nm' }, ...hl(c.name, ts)),
    // When the match is on the IP rather than the name, show the IP so it's clear why this row matched.
    ts.length > 0 && !c.name.includes(c.host) && h('small', { class: 'side-sub' }, ...hl(c.host, ts)),
    hops > 0 && h('span', { class: 'hop-mk', title: `经 ${hops} 级跳板` }, icon('hop')),
    connDot(connOnline(c.id)),
    h('span', { class: 'acts' },
      h('span', { title: '打开', onclick: (e: Event) => { e.stopPropagation(); openConn(c.id); } }, '▶'),
      h('span', { title: '编辑', onclick: (e: Event) => { e.stopPropagation(); editConnection(c.envId, c); } }, '✎'),
      h('span', { title: '复制', onclick: (e: Event) => { e.stopPropagation(); duplicate(c); } }, '⧉'),
      h('span', { title: '删除', onclick: (e: Event) => { e.stopPropagation(); deleteConn(c); } }, '🗑')));
  draggable(el, { kind: 'conn', id: c.id, name: c.name, auto: autoGroup(c.type) });
  return el;
}

/** ⚑ next to a team project in the tree: state at a glance, click to sync / update. */
function teamBadge(p: (typeof S.data.projects)[number]) {
  const t = p.team!;
  const last = t.lastSyncAt ? new Date(t.lastSyncAt).toLocaleString() : '—';
  const team = t.teamName ? `「${t.teamName}」` : '';
  // Design: a word pill, not an icon. 团队 (blue) / 只读 (yellow) / 已删除 (yellow) / 已失效 (red).
  if (t.revoked?.reason === 'deleted') return h('span', { class: 'pj-team del', title: '这个团队项目已被管理员删除（在后台回收站里）。本机副本还能用；右键可以「重新上传到团队」或「转为我的项目」' }, '已删除');
  if (t.revoked) return h('span', { class: 'pj-team lk', title: `已失去这个团队项目的权限，已锁定：不能连接、不能导出。右键可以从本机移除` }, '已失效');
  return h('span', {
    class: `pj-team ${t.readOnly ? 'ro' : 'sync'}`,
    title: `团队${team}项目 · ${t.readOnly ? '只读' : '可编辑'} · 上次同步 ${last}\n点击${t.readOnly ? '更新' : '同步'}`,
    onclick: (e: Event) => { e.stopPropagation(); syncDialog(p.id, () => drawSide()); },
  }, t.readOnly ? '只读' : [icon('team'), '团队']);
}

/**
 * Project right-click (design/v28-team3.html 图 5). Personal projects: everything, always (export
 * works offline). Team projects follow the last known permission; greyed items say why. The main
 * process enforces the same rules (teamlock.ts), this only keeps the menu honest.
 */
async function projectMenu(id: string, name: string, x: number, y: number) {
  const p = S.data.projects.find((q) => q.id === id);
  const t = p?.team;
  if (!t) {
    // Upload needs a signed-in account with upload permission in some team; check lazily so the
    // menu still opens instantly offline.
    const st = await (window as any).sd.team.status().then((r: any) => (r.ok ? r.value : null)).catch(() => null);
    const items: Parameters<typeof contextMenu>[2] = [];
    if (st?.loggedIn && !st.offline) items.push({ label: '⚑ 上传到团队…', act: () => uploadDialog(id) });
    items.push(
      { label: '⇪ 导出离线包…', act: () => exportProjectDialog(id) },
      { label: '⇩ 导入项目包…', act: () => importPack() },
      '-',
      ...lockMenuItems(id),
      '-',
      { label: '✎ 重命名', act: () => renameProject(id, name) },
      { label: '🗑 删除项目', danger: true, act: () => deleteProject(id, name) });
    return contextMenu(x, y, items);
  }
  if (t.revoked?.reason === 'deleted') {
    // The team copy was deleted (it's in the admin's 回收站). This local copy may be the latest one:
    // the user decides. Waiting for a restore needs nothing: it unlocks on the next refresh.
    const st = await (window as any).sd.team.status().then((r: any) => (r.ok ? r.value : null)).catch(() => null);
    const online = st?.loggedIn && !st.offline;
    return contextMenu(x, y, [
      online
        ? { label: '⚑ 重新上传到团队…', act: () => uploadDialog(id) }
        : { label: '⚑ 重新上传到团队…', disabled: true, hint: '需要先登录' },
      { label: '⇄ 转为我的项目', act: () => detachDialog(id) },
      '-',
      { label: '⊘ 从本机移除', danger: true, act: () => deleteProject(id, name, true) },
    ]);
  }
  const revoked = !!t.revoked;
  const ro = revoked || !!t.readOnly;
  const canExport = !revoked && !!t.perms?.export;
  contextMenu(x, y, [
    revoked
      ? { label: '⟳ 和团队同步…', disabled: true, hint: '已失去权限' }
      : { label: t.readOnly ? '⟳ 从团队更新…' : '⟳ 和团队同步…', act: () => syncDialog(id, () => drawSide()) },
    canExport
      ? { label: '⇪ 导出离线包…', act: () => exportProjectDialog(id) }
      : { label: '⇪ 导出离线包…', disabled: true, hint: revoked ? '已失去权限' : '没有导出权限' },
    '-',
    ro ? { label: '✎ 重命名', disabled: true, hint: revoked ? '已锁定' : '团队项目只读' } : { label: '✎ 重命名', act: () => renameProject(id, name) },
    ro ? { label: '⇄ 转为我的项目', disabled: true, hint: revoked ? '已失去权限' : '只读不能转' } : { label: '⇄ 转为我的项目', act: () => detachDialog(id) },
    '-',
    ...lockMenuItems(id),
    '-',
    { label: '⊘ 从本机移除', danger: true, act: () => deleteProject(id, name, true) },
  ]);
}

/** 转为我的项目: keep everything on this machine, stop syncing with the team. */
async function detachDialog(projectId: string) {
  const p = S.data.projects.find((q) => q.id === projectId);
  if (!p?.team) return;
  const deleted = p.team.revoked?.reason === 'deleted';
  const ok = await modal<boolean>(`把「${p.name}」转为我的项目？`, h('div', null,
    deleted ? '团队里的这个项目已经被删除了。转过来以后它就是你自己的项目：可以随便改、离线导出，以后也可以再上传到团队。'
      : '转过来以后它就是你自己的项目，不再和团队同步。团队里的那份不受影响，其他成员照常使用。',
    h('div', { class: 'd', style: { marginTop: '8px' } }, '连接、密码、证书都留在本机，不会丢。')),
  [{ label: '取消' }, { label: '转为我的项目', kind: 'pri', value: true }], 440);
  if (!ok) return;
  try { await team.detach(projectId); await S.reload(); drawSide(); toast(`「${p.name}」已经是你自己的项目了`); }
  catch (e: any) { toast(e.message, 'err'); }
}

/** Pick which team to upload a personal project to (only teams where I may upload). */
async function uploadDialog(projectId: string) {
  const p = S.data.projects.find((q) => q.id === projectId);
  if (!p) return;
  let ov;
  try { ov = await team.overview(); } catch (e: any) { return toast(e.message, 'err'); }
  const ok = ov.teams.filter((t) => t.permissions.upload);
  if (!ok.length) return toast(ov.teams.length ? '你在团队里没有「上传新项目」权限，请找管理员在后台开通' : '你还不在任何团队里', 'err');
  if (!p.codeConfirmed) return toast('先在「项目信息」里确认项目编号，再上传到团队', 'err');
  const again = p.team?.revoked?.reason === 'deleted';
  let pick = ok[0].id;
  const seg = h('div', { class: 'tm-pick' });
  const paint = () => clear(seg, ok.map((t) => h('div', { class: t.id === pick ? 'on' : '', onclick: () => { pick = t.id; paint(); } }, t.name)));
  paint();
  const n = S.data.connections.filter((c) => S.envOf(c)?.projectId === projectId && !c.localOnly).length;
  const done = await modal<boolean>(again ? `重新上传「${p.name}」到团队` : `上传「${p.name}」到团队`, h('div', null,
    again && h('div', { class: 'tm-warn', style: { marginBottom: '8px' } }, '团队里的这个项目被删除了。重新上传会用本机这份内容在团队里新建一个项目；回收站里的那份管理员还能看到，但它和这个编号冲突，就不能再恢复了。'),
    h('div', { class: 'tm-l' }, '上传到'), seg,
    h('div', { class: 'd', style: { fontSize: '12px', marginTop: '10px', lineHeight: '1.8' } },
      `${n} 个连接（标了「只在本机」的不上传）和它们的密码会传到服务器，由服务器加密保存。团队成员按各自权限可以下载。`, h('br'),
      `上传后这个项目就变成团队项目，项目编号 ${p.code} 是它在团队里的身份。`)),
  [{ label: '取消' }, { label: '上传', kind: 'pri', act: async () => { await team.share(projectId, pick); return true; } }], 460);
  if (done) { await S.reload(); toast('已上传到团队'); }
}

/** Open a .sdpack (from a drop, or the open dialog when file is undefined) in an import tab. */
function importPack(file?: string) {
  importProjectPack(file, (title, el, onClose) => {
    const id = `pack:${Math.random().toString(36).slice(2)}`;
    el.classList.add('pane');
    addView({ id, title: h('span', { class: 'nm' }, title), pane: el, dispose: onClose });
  }).catch((e) => toast(e.message, 'err'));
}

function toggle(id: string) {
  expanded.has(id) ? expanded.delete(id) : expanded.add(id);
  saveExpanded();
  drawSide();
}

async function prompt(title: string, value = ''): Promise<string | undefined> {
  const input = h('input', { class: 'in', value }) as HTMLInputElement;
  input.onkeydown = (e) => { if (e.key === 'Enter') ([...document.querySelectorAll('.mask')].pop()?.querySelector('.btn.pri') as HTMLElement | null)?.click(); };
  return modal<string>(title, input, [{ label: '取消' }, { label: '确定', kind: 'pri', act: () => input.value.trim() || undefined }], 420);
}

/**
 * New project / edit project. The code is suggested from the name (until the user types their own)
 * and checked live; once confirmed it is read-only. Name and note can always change.
 */
async function projectDialog(id?: string) {
  const cur = id ? S.data.projects.find((p) => p.id === id) : undefined;
  const codeLocked = !!cur?.codeConfirmed;
  const name = h('input', { class: 'in', value: cur?.name ?? '', placeholder: '比如 某市智慧园区' }) as HTMLInputElement;
  const code = h('input', { class: 'in mono', value: cur?.code ?? '', placeholder: '比如 YF-ZHYQ-2026-018', disabled: codeLocked, spellcheck: false, autocomplete: 'off' }) as HTMLInputElement;
  const note = h('input', { class: 'in', value: cur?.note ?? '', placeholder: '客户、地址、合同号等（可选）' }) as HTMLInputElement;
  const codeHint = h('div', { class: 'pd-hint' });
  let userTyped = !!cur;
  let checkSeq = 0;
  const setHint = (text: string, kind = '') => { codeHint.textContent = text; codeHint.className = `pd-hint ${kind}`; };
  const DEFAULT_HINT = codeLocked ? '🔒 编号已确认，不能改。团队同步和导入导出按它认项目。' : cur ? '自动生成的编号，确认前可以改成公司的项目编号。' : '按名称自动生成的建议编号，可以改成公司的项目编号。建好后不能改。';
  const check = async () => {
    if (codeLocked) return true;
    const seq = ++checkSeq;
    const v = code.value.trim().toUpperCase();
    if (!v) { setHint('请填写项目编号', 'bad'); return false; }
    const bad = await call<string | null>('checkProjectCode', v, cur?.id);
    if (seq !== checkSeq) return !bad;
    if (bad) setHint(bad, 'bad'); else setHint(userTyped ? '✓ 可以用' : DEFAULT_HINT, userTyped ? 'ok' : '');
    return !bad;
  };
  let sugTimer: ReturnType<typeof setTimeout> | undefined;
  name.addEventListener('input', () => {
    if (userTyped || codeLocked) return;
    clearTimeout(sugTimer);
    sugTimer = setTimeout(async () => { code.value = name.value.trim() ? await call<string>('suggestProjectCode', name.value.trim()) : ''; check(); }, 150);
  });
  code.addEventListener('input', () => {
    userTyped = true;
    // Uppercase as you type, keeping the caret where it was.
    const at = code.selectionStart ?? code.value.length;
    code.value = code.value.toUpperCase();
    code.setSelectionRange(at, at);
    check();
  });
  setHint(DEFAULT_HINT);
  if (cur && !codeLocked) check();
  const body = h('div', { class: 'pd' },
    h('div', { class: 'pd-l' }, '项目名称 ', h('span', { class: 'req' }, '*')), name,
    h('div', { class: 'pd-l' }, '项目编号 ', h('span', { class: 'req' }, '*')), code, codeHint,
    h('div', { class: 'pd-l' }, '备注'), note);
  for (const el of [name, code, note]) el.addEventListener('keydown', (e) => { if (e.key === 'Enter') (document.querySelector('.mask .btn.pri') as HTMLElement)?.click(); });
  const ok = await modal<boolean>(cur ? '项目信息' : '新建项目', body, [
    { label: '取消' },
    { label: cur ? '保存' : '创建', kind: 'pri', act: async () => {
      if (!name.value.trim()) { toast('请填写项目名称', 'err'); name.focus(); return undefined; }
      if (!(await check())) { code.focus(); return undefined; }
      try {
        await call('saveProject', { id: cur?.id, name: name.value.trim(), note: note.value, ...(codeLocked ? {} : { code: code.value.trim() }) });
        return true;
      } catch (e: any) { toast(e.message, 'err'); return undefined; }
    } },
  ], 460);
  if (ok) await S.reload();
}
/**
 * After upgrading: projects created before codes existed got an auto code. Ask once per app start
 * (and only if some are unconfirmed) to review them. "以后再说" just closes; nothing is blocked.
 */
async function confirmCodesDialog() {
  const list = S.data.projects.filter((p) => !p.codeConfirmed);
  if (!list.length) return;
  const inputs = new Map<string, HTMLInputElement>();
  const marks = new Map<string, HTMLElement>();
  const connCount = (pid: string) => { const envs = new Set(S.data.envs.filter((e) => e.projectId === pid).map((e) => e.id)); return S.data.connections.filter((c) => envs.has(c.envId)).length; };
  const others = S.data.projects.filter((p) => p.codeConfirmed).map((p) => p.code);
  const validate = () => {
    const vals = list.map((p) => [p, inputs.get(p.id)!.value.trim().toUpperCase()] as const);
    let ok = true;
    for (const [p, v] of vals) {
      const m = marks.get(p.id)!;
      const fmt = !v ? '请填写' : !/^[A-Z0-9][A-Z0-9._-]{1,39}$/.test(v) ? '只能用字母、数字和 - _ .，2～40 位' : '';
      const dupIn = vals.filter(([, x]) => x === v).map(([q]) => list.indexOf(q) + 1).filter((i) => i !== list.indexOf(p) + 1);
      const dupOut = others.includes(v);
      const msg = fmt || (dupIn.length ? `和第 ${dupIn.join('、')} 个重复` : dupOut ? '和已确认的项目重复' : '');
      m.textContent = msg || '✓';
      m.className = msg ? 'cc-bad' : 'cc-ok';
      inputs.get(p.id)!.classList.toggle('bad', !!msg);
      if (msg) ok = false;
    }
    confirmBtn.disabled = !ok;
    return ok;
  };
  const confirmBtn = h('button', { class: 'btn pri' }, '确认编号') as HTMLButtonElement;
  const rows = list.map((p, i) => {
    const inp = h('input', { class: 'in mono', value: p.code, spellcheck: false, autocomplete: 'off', oninput: () => { inp.value = inp.value.toUpperCase(); validate(); } }) as HTMLInputElement;
    inputs.set(p.id, inp);
    const mk = h('span');
    marks.set(p.id, mk);
    return h('div', { class: 'cc-row' }, h('span', { class: 'd' }, String(i + 1)), h('span', { class: 'cc-name', title: p.name }, p.name), inp, h('span', { class: 'd' }, `${connCount(p.id)} 个连接`), mk);
  });
  const body = h('div', { class: 'cc' },
    h('div', { class: 'cc-intro' }, '以后项目要能上传到团队、从团队下载，需要一个唯一编号。下面是按名称自动生成的建议，可以改成公司的项目编号；确认后编号就不能再改了。'),
    h('div', { class: 'cc-head' }, h('span'), h('span', null, '项目名称'), h('span', null, '编号'), h('span', null, '连接数'), h('span')),
    rows);
  const done = new Promise<boolean>((resolve) => {
    modal<boolean>('给项目设置编号', body, [{ label: '以后再说', value: false }], 660).then((v) => resolve(!!v));
    // Put our confirm button into the footer (it needs custom enable/disable).
    const foot = document.querySelector('.mask:last-of-type .dlg-foot');
    foot?.append(confirmBtn);
    confirmBtn.onclick = async () => {
      if (!validate()) return;
      try {
        await call('confirmProjectCodes', Object.fromEntries(list.map((p) => [p.id, inputs.get(p.id)!.value.trim()])));
        (document.querySelector('.mask:last-of-type .dlg-head .x') as HTMLElement | null)?.click();
        toast('项目编号已确认', 'ok');
        resolve(true);
      } catch (e: any) { toast(e.message, 'err'); }
    };
  });
  validate();
  if (await done) await S.reload();
}

async function newProject() { await projectDialog(); }
async function renameProject(id: string, _old: string) { await projectDialog(id); }
async function deleteProject(id: string, name: string, teamCopy = false) {
  const n = S.data.connections.filter((c) => S.envOf(c)?.projectId === id).length;
  const ok = await modal<boolean>(teamCopy ? '从本机移除团队项目' : '删除项目', h('div', null, teamCopy
    ? `只删除这台电脑上的「${name}」（${n} 个连接和保存的密码）。服务器上的团队项目不受影响，以后可以在团队页重新下载。`
    : `确定删除项目「${name}」及其下 ${n} 个连接？此操作不可恢复。`), [{ label: '取消' }, { label: teamCopy ? '从本机移除' : '删除', kind: 'dan', value: true }], 420);
  if (!ok) return;
  try {
    await call('deleteProject', id);
    await S.reload();
  } catch (e: any) {
    toast(e.message, 'err');
  }
}

async function newConn(envId: string) {
  const c = await editConnection(envId);
  if (c) openConn(c.id);
}
async function duplicate(c: Conn) {
  const copy = { ...c, id: '', name: `${c.name}-副本`, createdAt: 0 };
  await editConnection(c.envId, copy as Conn);
}
async function deleteConn(c: Conn) {
  const ok = await modal<boolean>('删除连接', h('div', null, `确定删除连接「${c.name}」？保存的密码和历史记录也会一起删除。`), [{ label: '取消' }, { label: '删除', kind: 'dan', value: true }], 420);
  if (!ok) return;
  try {
    for (const v of views.filter((v) => v.connId === c.id)) closeView(v.id);
    await call('deleteConnection', c.id);
    await S.reload();
  } catch (e: any) {
    toast(e.message, 'err');
  }
}

// ---------------- tabs ----------------
let renaming: string | null = null;
function drawTabs() {
  clear(tabsEl, views.map((v) => {
    const label = renaming === v.id
      ? h('input', {
          value: v.label ?? '',
          onclick: (e: Event) => e.stopPropagation(),
          onkeydown: (e: KeyboardEvent) => {
            if (e.key === 'Enter') commitRename(v, (e.target as HTMLInputElement).value);
            if (e.key === 'Escape') { renaming = null; drawTabs(); }
          },
          onblur: (e: FocusEvent) => commitRename(v, (e.target as HTMLInputElement).value),
        })
      : v.title;
    const popped = isPopped(v.id);
    const el = h('div', {
      class: `tab ${v.id === active && !popped ? 'on' : ''} ${popped ? 'popped' : ''}`,
      title: popped ? '这个标签在独立窗口里，点击切过去；关掉那个窗口它会回到这里' : undefined,
      onclick: () => activate(v.id),
      onauxclick: (e: MouseEvent) => { if (e.button === 1) closeView(v.id); },
      ondblclick: () => !popped && v.label !== undefined && startRename(v.id),
      oncontextmenu: (e: MouseEvent) => { e.preventDefault(); tabMenu(v, e.clientX, e.clientY); },
    }, popped && h('span', { class: 'pop-ic', title: '在独立窗口中' }, '⧉'), label, h('span', { class: 'x', onclick: (e: Event) => { e.stopPropagation(); closeView(v.id); } }, '✕'));
    if (!popped && canPop(v)) tabDragOut(el, v);
    return el;
  }));
  (tabsEl.querySelector('input') as HTMLInputElement | null)?.select();
  // Keep the active tab in view when the strip is wider than the window.
  const on = tabsEl.querySelector('.tab.on') as HTMLElement | null;
  if (on && (on.offsetLeft < tabsEl.scrollLeft || on.offsetLeft + on.offsetWidth > tabsEl.scrollLeft + tabsEl.clientWidth)) on.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  call('saveTabs', views.filter((v) => v.connId && !v.split).map((v) => v.connId));
}

// ---------------- tab pop-out ----------------
/** Connection tabs (terminal, databases, Redis, Kafka, ES, Nacos, ZK), split views and API tabs. */
const canPop = (v: View) => !!v.popKind;
/** The tab's text for the pop-out window title. */
const titleText = (v: View) => (v.label ?? (v.title as HTMLElement).textContent ?? 'ShellDeck').trim();

function popView(v: View, at?: { x: number; y: number }) {
  const r = v.pane.getBoundingClientRect();
  const ok = popOut({ id: v.id, pane: v.pane, titleText: () => titleText(v), rehost: v.rehost, focus: v.focus, visibility: v.visibility }, at, { w: r.width + 40, h: r.height + 80 });
  if (!ok) return toast('没能打开独立窗口', 'err');
  // The main window moves on to another tab still docked here.
  if (active === v.id) {
    const next = views.find((x) => x.id !== v.id && !isPopped(x.id));
    if (next) activate(next.id); else { active = ''; drawTabs(); }
  } else drawTabs();
}

/**
 * Drag a tab out of the window to pop it out. Uses pointer events (not HTML drag and drop) so the
 * drop point outside the window is known; a short move inside the bar is just a click.
 */
function tabDragOut(el: HTMLElement, v: View) {
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('.x, input')) return;
    const x0 = e.clientX, y0 = e.clientY;
    let ghost: HTMLElement | null = null;
    const move = (ev: PointerEvent) => {
      if (!ghost && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 8) return;
      if (!ghost) {
        try { el.setPointerCapture(ev.pointerId); } catch { /* tab redrawn: window listeners still get the moves */ }
        ghost = h('div', { class: 'tab-ghost' }, titleText(v));
        document.body.append(ghost);
        document.body.classList.add('sd-tab-drag');
      }
      const outside = ev.clientX < 0 || ev.clientY < 0 || ev.clientX > window.innerWidth || ev.clientY > window.innerHeight;
      // Pulled well below the tab bar also counts: the window may be maximised.
      const far = ev.clientY > tabsEl.getBoundingClientRect().bottom + 60;
      ghost.classList.toggle('out', outside || far);
      ghost.textContent = outside || far ? `⧉ 松开：在独立窗口打开「${titleText(v)}」` : titleText(v);
      ghost.style.left = `${ev.clientX + 10}px`;
      ghost.style.top = `${ev.clientY + 10}px`;
    };
    // Listen on the window: the pointer leaves the tab right away, and the tab bar is redrawn when
    // the drag ends. Pointer capture keeps the moves coming even outside the window.
    const stop = () => {
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', cancel, true);
      window.removeEventListener('blur', onBlur);
      ghost?.remove();
      document.body.classList.remove('sd-tab-drag');
    };
    const up = (ev: PointerEvent) => {
      const out = !!ghost?.classList.contains('out');
      const dragged = !!ghost;
      stop();
      if (dragged && out) popView(v, { x: window.screenX + ev.clientX, y: window.screenY + ev.clientY });
    };
    const cancel = () => { stop(); ghost = null; };
    // Only the window itself losing focus cancels. Element blur events (the terminal's textarea
    // losing focus when the tab is pressed) bubble to window too and used to cancel every drag.
    const onBlur = (ev: FocusEvent) => { if (ev.target === window) cancel(); };
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', cancel, true);
    window.addEventListener('blur', onBlur);
  });
}

function startRename(id: string) {
  renaming = id;
  drawTabs();
}
function commitRename(v: View, name: string) {
  if (renaming !== v.id) return;
  renaming = null;
  const n = name.trim();
  if (n && v.setLabel) v.setLabel(n);
  drawTabs();
}

function tabMenu(v: View, x: number, y: number) {
  const k = settings().keys;
  const idx = views.indexOf(v);
  const isShell = v.kind === 'ssh';
  const isTools = v.id === 'panel:tools' || v.id.startsWith('tools:');
  contextMenu(x, y, [
    isTools && { label: '＋ 新建工具箱标签', act: () => openToolTab('json') },
    v.connId && { label: '⧉ 复制会话', hint: k.dupSession, act: () => duplicateView(v) },
    canPop(v) && !isPopped(v.id) && { label: '⧉ 在独立窗口打开', act: () => popView(v) },
    isPopped(v.id) && { label: '⇱ 放回主窗口', act: () => dockPop(v.id) },
    isShell && !v.split && { label: '⊞ 在分屏中打开', act: () => openSplit([v.connId!]) },
    isShell && { label: '⚡ 多会话同步…', act: () => openSplit(views.filter((x) => x.kind === 'ssh' && !x.split).map((x) => x.connId!), true) },
    '-',
    v.label !== undefined && { label: '✎ 重命名标签', act: () => startRename(v.id) },
    v.reconnect && { label: '⟳ 重新连接', act: () => v.reconnect!() },
    isShell && v.toggleFiles && { label: '⇆ 显示 / 隐藏文件面板', act: () => v.toggleFiles!() },
    '-',
    { label: '✕ 关闭', hint: k.closeTab, act: () => closeView(v.id) },
    { label: '关闭其他标签', disabled: views.length < 2, act: () => views.filter((x) => x !== v).forEach((x) => closeView(x.id)) },
    { label: '关闭右侧标签', disabled: idx === views.length - 1, act: () => views.slice(idx + 1).forEach((x) => closeView(x.id)) },
  ].filter(Boolean) as MenuItem[]);
}

/** Open another session to the same connection, right after the original tab. */
function duplicateView(v: View) {
  if (!v.connId) return;
  if (v.split) return openSplit(v.split(), false);
  openConn(v.connId, true, views.indexOf(v) + 1);
}

function activate(id: string) {
  // A popped-out tab lives in its own window: clicking its tab brings that window to the front.
  if (isPopped(id) && focusPop(id)) return;
  active = id;
  for (const v of views) v.pane.classList.toggle('on', v.id === id);
  for (const v of views) v.visibility?.();
  // The rail highlight follows the active tab: lit only when its own panel is showing.
  // A connection tab belongs to a project, so keep the tree visible for those too.
  railActive = id.startsWith('panel:') ? id.slice('panel:'.length) : id.startsWith('tools:') ? 'tools' : 'projects';
  applySide();
  drawTabs();
  drawSide();
  views.find((v) => v.id === id)?.focus?.();
}
/** Set by start() so activate() can repaint the rail. */
let drawRailFn: (() => void) | undefined;

function addView(v: View, focus = true, at?: number) {
  if (at === undefined || at < 0 || at > views.length) views.push(v);
  else views.splice(at, 0, v);
  panesEl.appendChild(v.pane);
  if (focus || !active) activate(v.id);
  else drawTabs();
}

function closeView(id: string) {
  const i = views.findIndex((v) => v.id === id);
  if (i < 0) return;
  const [v] = views.splice(i, 1);
  dropPop(id); // closing in the main window is the real close: its pop-out (if any) goes too
  v.dispose?.();
  v.pane.remove();
  viewState.delete(id);
  if (active === id) active = views[Math.min(i, views.length - 1)]?.id ?? '';
  if (active) activate(active);
  else drawTabs();
  drawSide(); // the closed tab's connection may no longer be online
}

/** Panels the rail switches between: only one is kept open, so the tab bar stays for connections. */
const RAIL_PANELS = ['projects', 'home', 'consoles', 'certs', 'cmds', 'notes', 'forwards', 'lan', 'hist', 'tools', 'team', 'settings'];

function openPanel(kind: string) {
  const id = `panel:${kind}`;
  if (views.find((v) => v.id === id)) {
    // Close the other rail panels so switching panels doesn't pile up tabs.
    if (RAIL_PANELS.includes(kind)) for (const v of views.filter((v) => v.id.startsWith('panel:') && v.id !== id && RAIL_PANELS.includes(v.id.slice(6)))) closeView(v.id);
    return activate(id);
  }
  if (RAIL_PANELS.includes(kind)) for (const v of views.filter((v) => v.id.startsWith('panel:') && RAIL_PANELS.includes(v.id.slice(6)))) closeView(v.id);
  const make: Record<string, () => [string | HTMLElement, HTMLElement]> = {
    projects: () => ['▤ 项目', projectPanel()],
    home: () => ['🏠 主页', home()],
    cmds: () => ['⌘ 命令库', commandPanel()],
    notes: () => ['📒 备忘录', notesPanel()],
    certs: () => ['🔑 证书中心', certPanel()],
    hist: () => ['⏱ 历史记录', historyPanel((cid) => openConn(cid))],
    settings: () => ['⚙ 设置', settingsPanel()],
    team: () => ['⚑ 团队', teamPanel(() => S.reload().then(drawSide), (id) => uploadDialog(id))],
    tools: () => toolboxView(),
    forwards: () => ['⇄ 端口转发', forwardsPanel()],
    lan: () => ['⇵ 局域网传输', lanPanel()],
    consoles: () => ['🌐 服务控制台', consolePanel()],
  };
  const [title, el] = make[kind]();
  el.classList.add('pane');
  el.style.display = '';
  // A panel that can refresh itself (the team page) does so whenever it comes back into view:
  // the project tree and connection tabs don't close it, so without this a permission change made
  // in the admin UI (removed, taken down, export granted) would only show after a restart.
  const refresh = (el as { refresh?: () => void }).refresh;
  let shown = true;
  addView({
    id, title: typeof title === 'string' ? h('span', { class: 'nm' }, title) : title, pane: el,
    visibility: refresh ? () => { const on = el.classList.contains('on'); if (on && !shown) refresh(); shown = on; } : undefined,
  });
}

function openConn(connId: string, focus = true, at?: number) {
  const c = S.conn(connId);
  if (!c) return;
  // A tab of this connection that failed to connect (wrong password, wrong port…): opening again
  // replaces it with a fresh one built from the current settings, in the same place, instead of
  // stacking a second "(2)" tab next to the broken one (user report 2026-12-04).
  const failed = views.find((v) => v.connId === connId && !v.split && viewState.get(v.id) === 'warn');
  if (failed) {
    const pos = views.indexOf(failed);
    closeView(failed.id);
    at ??= pos;
  }
  const env = S.envOf(c);
  const tab = c.type === 'ssh' ? new ShellTab(c) : c.type === 'redis' ? new RedisTab(c) : c.type === 'kafka' ? new KafkaTab(c) : c.type === 'nacos' ? new NacosTab(c) : c.type === 'es' ? new EsTab(c) : c.type === 'zk' ? new ZkTab(c) : new SqlTab(c);
  const dot = h('span', { class: 'dot off' });
  if (tab instanceof ShellTab) tab.onSplit = () => openSplit([connId]);
  tab.onTitle = (s) => {
    dot.className = `dot ${s === 'ok' ? '' : s === 'warn' ? 'warn' : 'off'}`;
    // The tree shows a green dot for connections with a live tab.
    const was = connOnline(connId);
    viewState.set(view.id, s);
    if (connOnline(connId) !== was) drawSide();
  };
  // Number duplicate tabs of the same connection so they're distinguishable.
  const n = views.filter((v) => v.connId === connId && !v.split).length;
  const nm = h('span', { class: 'nm' }, n ? `${c.name} (${n + 1})` : c.name);
  // The tab follows a rename in the editor (unless the user renamed the tab itself).
  let custom = false;
  let shownName = c.name;
  onChange(() => {
    const cur = S.conn(connId);
    if (!cur || custom || !nm.isConnected || cur.name === shownName) return;
    nm.textContent = nm.textContent!.replace(shownName, cur.name);
    view.label = nm.textContent;
    shownName = cur.name;
  });
  // tab-tt is the part of the tab that shrinks: only the name is cut off (…), never the status dot,
  // the type tag, the 生产 tag or the tab's ✕. The full name is in the tooltip.
  const title = h('span', { class: 'tab-tt', title: `${c.name}\n${c.host}:${c.port}` }, dot, typeTag(c.type), nm,
    env?.kind === 'prod' && h('span', { class: 'tag t-prod' }, c.readOnly ? '生产·只读' : '生产'));
  const view: View = {
    id: `conn:${Math.random().toString(36).slice(2)}`,
    connId,
    kind: c.type,
    title,
    pane: tab.el,
    label: nm.textContent ?? c.name,
    setLabel: (s) => { nm.textContent = s; view.label = s; custom = true; },
    focus: () => tab.focus(),
    dispose: () => tab.dispose(),
    visibility: tab instanceof ShellTab ? () => tab.visibilityChanged() : undefined,
    reconnect: 'reconnect' in tab ? () => (tab as ShellTab).reconnect() : undefined,
    toggleFiles: tab instanceof ShellTab ? () => tab.toggleSftp() : undefined,
    // Every connection tab can be popped out; only the terminal needs rebuilding after a move.
    popKind: tab instanceof ShellTab ? 'shell' : 'conn',
    rehost: tab instanceof ShellTab ? () => tab.rehost() : undefined,
  };
  addView(view, focus, at);
}

// ---------------- home ----------------
function greeting(): string {
  const hr = new Date().getHours();
  return hr < 6 ? '夜深了' : hr < 12 ? '早上好' : hr < 14 ? '中午好' : hr < 18 ? '下午好' : '晚上好';
}

function home(): HTMLElement {
  const el = h('div', { class: 'home' });
  /** Blocked dangerous operations from history (newest first), loaded with each draw. */
  let blocked: { connId: string; text: string; at: number }[] = [];
  const draw = () => {
    const d = S.data;
    const recent = [...d.connections].filter((c) => c.lastUsedAt).sort((a, b) => b.lastUsedAt! - a.lastUsedAt!).slice(0, 6);
    const activeCount = views.filter((v) => v.connId && !v.split).length;
    const soon = Date.now() + 30 * 86400000;
    const certsSoon = d.certs.filter((c) => c.notAfter && new Date(c.notAfter).getTime() < soon)
      .sort((a, b) => new Date(a.notAfter!).getTime() - new Date(b.notAfter!).getTime());
    const prodRo = d.connections.filter((c) => c.readOnly && S.envOf(c)?.kind === 'prod');
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const blockedToday = blocked.filter((b) => b.at >= today.getTime());

    const stat = (n: number, label: string, tone?: string) =>
      h('div', { class: 'stat' }, h('div', { class: `n ${n ? tone ?? '' : ''}` }, String(n)), h('div', { class: 'l' }, label));
    const where = (c: Conn) => {
      const env = S.envOf(c);
      const proj = env && d.projects.find((x) => x.id === env.projectId);
      return [proj?.name, env?.name, c.readOnly ? '只读' : '', `${c.username ? c.username + '@' : ''}${c.host}:${c.port}`].filter(Boolean).join(' · ');
    };
    const recentRow = (c: Conn) => h('button', { type: 'button', class: 'rc', onclick: () => openConn(c.id), title: '点击打开' },
      typeTag(c.type),
      h('span', { class: 'body2' }, h('span', { class: 'nm' }, c.name), h('span', { class: 'meta' }, where(c))),
      h('span', { class: 'when' }, c.lastUsedAt ? ago(c.lastUsedAt) : ''),
      h('span', { class: 'go' }, icon('chev')));

    type Al = { tone: '' | 'dan'; ic: IconName; t1: string; t2: string; mono?: boolean; act: string; fn: () => void };
    const days = (iso: string) => Math.ceil((new Date(iso).getTime() - Date.now()) / 86400000);
    const alerts: Al[] = [
      ...certsSoon.map((c): Al => {
        const n = days(c.notAfter!);
        const env = c.envId ? d.envs.find((e) => e.id === c.envId) : undefined;
        const proj = env && d.projects.find((x) => x.id === env.projectId);
        return { tone: n < 0 ? 'dan' : '', ic: 'cert', t1: n < 0 ? `证书 ${c.name} 已过期 ${-n} 天` : `证书 ${c.name} 将在 ${n} 天后到期`,
          t2: `${c.notAfter!.slice(0, 10)} 到期${proj ? ` · ${proj.name}` : ''}`, act: '更新', fn: () => openPanel('certs') };
      }),
      ...blocked.slice(0, 3).map((b): Al => {
        const c = S.conn(b.connId);
        return { tone: 'dan', ic: 'ban', t1: `在 ${c?.name ?? '已删除的连接'} 拦截了一条写操作`, t2: b.text, mono: true, act: '查看', fn: () => openPanel('hist') };
      }),
      ...prodRo.map((c): Al => ({ tone: '', ic: 'shield', t1: `${c.name} 是生产 · 只读保护已开`, t2: '写操作会被拦截，危险命令需输入连接名确认', act: '打开', fn: () => openConn(c.id) })),
    ];

    clear(el, h('div', { class: 'home-in' },
      h('div', null,
        h('h1', { class: 'hi' }, `${greeting()}，`, h('b', null, '这里是 ShellDeck')),
        h('div', { class: 'hsub' }, `${d.connections.length} 个连接 · ${activeCount} 个正在使用` + (recent[0] ? ` · 上次打开 ${recent[0].name}` : ''))),
      h('div', { class: 'quick' },
        h('button', { type: 'button', class: 'btn pri', onclick: quickNewConn }, icon('plus'), '新建连接'),
        h('button', { type: 'button', class: 'btn', onclick: () => importXshell() }, icon('import'), '导入（Xshell / .ssh）'),
        h('button', { type: 'button', class: 'btn', onclick: () => openPanel('cmds') }, icon('cmdlist'), '命令库'),
        h('button', { type: 'button', class: 'btn', onclick: () => openPanel('certs') }, icon('cert'), '证书管理')),
      h('div', { class: 'stat4' },
        stat(d.connections.length, '连接总数'),
        stat(activeCount, '活动会话'),
        stat(certsSoon.length, '证书 30 天内到期', 'y'),
        stat(blockedToday.length, '今天拦截的危险操作', 'r')),
      !d.connections.length
        ? h('div', { class: 'card' }, h('div', { class: 'card-h' }, h('b', null, '开始使用')),
            h('div', { class: 'empty-c' },
              h('div', null, '1. 在左侧新建项目（自动生成生产 / 测试 / 开发三个环境）'),
              h('div', null, '2. 鼠标移到环境上，点「＋」新建连接'),
              h('div', null, '3. 需要证书或私钥的，先到「证书中心」导入'),
              h('div', { style: { display: 'flex', gap: '8px', marginTop: '10px' } },
                h('button', { type: 'button', class: 'btn pri', onclick: newProject }, icon('plus'), '新建项目'),
                h('button', { type: 'button', class: 'btn', onclick: () => importXshell() }, icon('import'), '从 Xshell 导入'))))
        : h('div', { class: 'home-cols' },
            h('div', { class: 'card' },
              h('div', { class: 'card-h' }, h('b', null, '最近使用'), h('span', { class: 'r' }, h('button', { type: 'button', class: 'btn', onclick: () => openPanel('projects') }, '全部连接'))),
              recent.length ? recent.map(recentRow) : h('div', { class: 'empty-c' }, '还没有使用记录，双击左侧连接开始。')),
            h('div', { class: 'card' },
              h('div', { class: 'card-h' }, h('b', null, '需要留意')),
              alerts.length
                ? alerts.map((a) => h('div', { class: `alert ${a.tone}` },
                    h('span', { class: 'ai' }, icon(a.ic)),
                    h('span', { class: 'txt' }, h('span', { class: 't1' }, a.t1), h('span', { class: `t2 ${a.mono ? 'mono' : ''}`, title: a.t2 }, a.t2)),
                    h('button', { type: 'button', class: 'btn', onclick: a.fn }, a.act)))
                : h('div', { class: 'empty-c' }, '一切正常，没有需要处理的提醒。')))));
  };
  const loadBlocked = async () => {
    try {
      const all = await call<{ connId: string; text: string; at: number; blocked?: boolean }[]>('history');
      blocked = all.filter((x) => x.blocked).sort((a, b) => b.at - a.at);
    } catch { blocked = []; }
    draw();
  };
  onChange(() => { draw(); void loadBlocked(); });
  draw();
  void loadBlocked();
  return el;
}

/** "5 分钟前" style relative time for the home page. */
function ago(t: number): string {
  const m = Math.round((Date.now() - t) / 60000);
  return m < 1 ? '刚刚' : m < 60 ? `${m} 分钟前` : m < 1440 ? `${Math.round(m / 60)} 小时前` : `${Math.round(m / 1440)} 天前`;
}

/** Quick "new connection": pick the first env (or make a project) then open the editor. */
async function quickNewConn() {
  const d = S.data;
  if (!d.envs.length) { await newProject(); return; }
  await newConn(defaultEnvId() ?? d.envs[0].id);
}

function drawStatus() {
  const d = S.data;
  const st = (ic: IconName, ...kids: (Node | string | false)[]) => h('span', { class: 'st-g' }, icon(ic), ...kids);
  clear(statusEl,
    st('unlock', h('span', { class: 'ok' }, '已解锁')),
    st('link', h('span', { class: 'v' }, String(d.connections.length)), ' 个连接'),
    st('terminal', h('span', { class: 'v' }, String(views.filter((v) => v.connId).length)), ' 个打开的会话'),
    fwRunning > 0 && st('tunnel', h('span', { class: 'v' }, String(fwRunning)), ' 条转发运行中'),
    h('span', { class: 'sr' },
      st('shield', '密码与证书已加密保存'),
      h('span', { class: 'st-g' }, h('span', { class: 'kbd' }, settings().keys.closeTab), ' 关闭标签')));
}

/** One API-client tab per project; opening it again just switches to it. */
function openApi(projectId: string) {
  const id = `api:${projectId}`;
  if (views.some((v) => v.id === id)) return activate(id);
  const p = S.data.projects.find((x) => x.id === projectId);
  if (!p) return;
  const tab = new ApiTab(projectId);
  addView({
    id,
    title: h('span', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, h('span', { style: { color: 'var(--yellow)' } }, '⚡'), h('span', { class: 'nm' }, `${p.name} 接口`)),
    pane: tab.el,
    focus: () => tab.focus(),
    dispose: () => tab.dispose(),
    popKind: 'api',
  });
}

/** Open a split view of SSH sessions (up to 4), optionally with sync on. */
function openSplit(connIds: string[], sync = false) {
  const ids = connIds.filter((id) => S.conn(id)?.type === 'ssh').slice(0, 4);
  if (!ids.length) return toast('分屏只支持 SSH 连接', 'err');
  const sv = new SplitView(ids, sync);
  const label = h('span', { class: 'nm' }, `分屏 ×${ids.length}`);
  const badge = h('span', { class: 'tag', style: { background: 'var(--yellow-soft)', color: 'var(--yellow)', display: sync ? '' : 'none' } }, '同步中');
  sv.onChange = (n, on) => { label.textContent = `分屏 ×${n}`; badge.style.display = on ? '' : 'none'; };
  sv.pickConn = () => pickSshConn();
  addView({
    id: `split:${Math.random().toString(36).slice(2)}`,
    connId: ids[0],
    kind: 'ssh',
    title: h('span', { style: { display: 'flex', alignItems: 'center', gap: '7px' } }, typeTag('ssh'), label, badge),
    pane: sv.el,
    focus: () => sv.focus(),
    dispose: () => sv.dispose(),
    split: () => sv.connIds(),
    popKind: 'split',
    rehost: () => sv.rehost(),
  });
}

/** Let the user choose an SSH connection to add to a split. */
async function pickSshConn(): Promise<string | undefined> {
  const conns = S.data.connections.filter((c) => c.type === 'ssh');
  if (!conns.length) { toast('还没有 SSH 连接', 'err'); return undefined; }
  let picked: string | undefined;
  const list = h('div', { style: { maxHeight: '50vh', overflow: 'auto' } },
    conns.map((c) => h('div', { class: 'cmd-card', style: { cursor: 'pointer' }, onclick: () => { picked = c.id; (document.querySelector('.mask .dlg-head .x') as HTMLElement)?.click(); } },
      h('div', { class: 't' }, typeTag(c.type), c.name, h('span', { class: 'd', style: { marginLeft: 'auto', fontSize: '11.5px' } }, `${c.host}:${c.port}`)))));
  await modal('添加到分屏', list, [{ label: '取消' }], 520);
  return picked;
}

boot().catch((e) => toast(e.message, 'err'));
