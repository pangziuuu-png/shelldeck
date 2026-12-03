
"use strict";
/* ================= 工具函数 ================= */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ic = (n, cls = '') => `<svg class="od-icon${cls ? ' ' + cls : ''}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? '刚刚' : m < 60 ? `${m} 分钟前` : m < 1440 ? `${Math.round(m / 60)} 小时前` : `${Math.round(m / 1440)} 天前`; };
const fmtTime = (t) => { const d = new Date(t); const p = (n) => String(n).padStart(2, '0'); return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; };
const daysTo = (iso) => Math.ceil((new Date(iso).getTime() - Date.now()) / 86400000);

function toast(msg, kind = 'ok') {
  const el = document.createElement('div');
  el.className = 'toast' + (kind === 'ok' ? '' : ' ' + kind);
  el.innerHTML = ic(kind === 'err' ? 'alert' : kind === 'warn' ? 'info' : 'check') + '<span></span>';
  el.querySelector('span').textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 160); }, 2400);
}

function copy(text, msg = '已复制') {
  const done = () => toast(msg);
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done, () => fallbackCopy(text, done));
  else fallbackCopy(text, done);
}
function fallbackCopy(text, done) {
  const ta = document.createElement('textarea');
  ta.value = text; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;opacity:0';
  document.body.appendChild(ta); ta.select();
  try { document.execCommand('copy'); done(); } catch { toast('复制失败，请手动选择', 'err'); }
  ta.remove();
}

/* ================= 示例数据：结构对齐 main/types.ts AppData ================= */
const NOW = Date.now();
const H = 3600000, D = 86400000;
const TYPE_LABEL = { ssh: ['SSH', 'ty-ssh'], redis: ['RDS', 'ty-rds'], mysql: ['MY', 'ty-my'], pg: ['PG', 'ty-pg'], kafka: ['KFK', 'ty-kfk'], nacos: ['NC', 'ty-nc'], es: ['ES', 'ty-es'], zk: ['ZK', 'ty-zk'] };
const tyTag = (t) => { const [l, c] = TYPE_LABEL[t] || [String(t).toUpperCase(), 'ty-ssh']; return `<span class="ty ${c}">${l}</span>`; };
const ENV_NAME = { prod: '生产', test: '测试', dev: '开发' };
const GROUPS = [['server', '服务器'], ['database', '数据库'], ['cache', '缓存'], ['middleware', '中间件'], ['console', '控制台'], ['other', '其他']];
const autoGroup = (t) => t === 'ssh' ? 'server' : (t === 'mysql' || t === 'pg') ? 'database' : t === 'redis' ? 'cache' : ['kafka', 'es', 'zk', 'nacos'].includes(t) ? 'middleware' : 'other';

const DATA = {
  projects: [
    { id: 'p1', name: 'liteaiss', code: 'LITEAISS', owner: 'shared', team: { teamName: '交付一组', readOnly: false, lastSyncAt: NOW - 2 * H } },
    { id: 'p2', name: '玲珑检索平台', code: 'LINGLONG', owner: 'personal' },
    { id: 'p3', name: '华东客户现场', code: 'HD-SITE', owner: 'shared', team: { teamName: '交付一组', readOnly: true, lastSyncAt: NOW - 3 * D } },
  ],
  envs: [
    { id: 'e1', projectId: 'p1', name: '生产', kind: 'prod' },
    { id: 'e2', projectId: 'p1', name: '测试', kind: 'test' },
    { id: 'e3', projectId: 'p1', name: '开发', kind: 'dev' },
    { id: 'e4', projectId: 'p2', name: '测试', kind: 'test' },
    { id: 'e5', projectId: 'p3', name: '生产', kind: 'prod' },
  ],
  connections: [
    { id: 'c1', envId: 'e1', name: '172.16.28.54', type: 'ssh', host: '172.16.28.54', port: 22, username: 'ops', readOnly: true, confirmDanger: true, jumpChain: [], lastUsedAt: NOW - 50 * 60000 },
    { id: 'c2', envId: 'e1', name: 'prod-mysql', type: 'mysql', host: '172.16.28.60', port: 3306, username: 'readonly', readOnly: true, confirmDanger: true, jumpChain: ['c1'], database: 'linglong', lastUsedAt: NOW - 5 * H },
    { id: 'c3', envId: 'e2', name: '10.255.60.221', type: 'ssh', host: '10.255.60.221', port: 22, username: 'ops', readOnly: false, confirmDanger: true, jumpChain: [], lastUsedAt: NOW - 8 * 60000 },
    { id: 'c4', envId: 'e2', name: 'test-kafka', type: 'kafka', host: '10.255.60.221', port: 9092, readOnly: false, confirmDanger: true, jumpChain: [], lastUsedAt: NOW - 1 * D },
    { id: 'c5', envId: 'e3', name: '172.16.28.131-ssh', type: 'ssh', host: '172.16.28.131', port: 22, username: 'root', readOnly: false, confirmDanger: false, jumpChain: [], lastUsedAt: NOW - 20 * 60000 },
    { id: 'c6', envId: 'e3', name: '172.16.28.131-mysql', type: 'mysql', host: '172.16.28.131', port: 3306, username: 'root', readOnly: false, confirmDanger: true, jumpChain: [], database: 'linglong', lastUsedAt: NOW - 30 * 60000 },
    { id: 'c7', envId: 'e3', name: '172.16.28.131-redis', type: 'redis', host: '172.16.28.131', port: 6379, readOnly: false, confirmDanger: true, jumpChain: [], lastUsedAt: NOW - 2 * H },
    { id: 'c8', envId: 'e3', name: '172.16.28.131-redis-tls', type: 'redis', host: '172.16.28.131', port: 6380, readOnly: false, confirmDanger: true, jumpChain: [], tls: { enabled: true, verify: 'verify-ca' } },
    { id: 'c9', envId: 'e3', name: '172.16.28.131-es', type: 'es', host: '172.16.28.131', port: 9200, readOnly: false, confirmDanger: true, jumpChain: [], lastUsedAt: NOW - 3 * D },
    { id: 'c10', envId: 'e3', name: '172.16.28.131-nacos', type: 'nacos', host: '172.16.28.131', port: 8848, readOnly: false, confirmDanger: true, jumpChain: [], nacos: { contextPath: '/nacos' } },
    { id: 'c11', envId: 'e3', name: '172.16.28.131-zk', type: 'zk', host: '172.16.28.131', port: 2181, readOnly: false, confirmDanger: true, jumpChain: [] },
    { id: 'c12', envId: 'e4', name: 'll-test-pg', type: 'pg', host: '10.20.4.15', port: 5432, username: 'linglong', readOnly: false, confirmDanger: true, jumpChain: [], database: 'search' },
    { id: 'c13', envId: 'e5', name: 'hd-app-01', type: 'ssh', host: '192.168.10.21', port: 22, username: 'deploy', readOnly: true, confirmDanger: true, jumpChain: [] },
  ],
  consoles: [
    { id: 's1', envId: 'e1', name: 'Nacos', abbr: 'NA', url: 'http://{ip}:8848/nacos', resolved: 'http://172.16.28.54:8848/nacos', viaJump: true },
    { id: 's2', envId: 'e2', name: 'Nacos', abbr: 'NA', url: 'http://{ip}:8848/nacos', resolved: 'http://10.255.60.221:8848/nacos' },
    { id: 's3', envId: 'e3', name: 'Nacos', abbr: 'NA', url: 'http://{ip}:8848/nacos', resolved: 'http://172.16.28.131:8848/nacos', note: '测试账号 nacos / 见团队群' },
    { id: 's4', envId: 'e3', name: 'PowerJob', abbr: 'PJ', url: 'http://{ip}:7700', resolved: 'http://172.16.28.131:7700' },
    { id: 's5', envId: 'e3', name: 'Kibana', abbr: 'KB', url: 'http://{ip}:5601', resolved: null, problem: '这个环境没有 SSH 连接能提供 {ip}' },
  ],
  certs: [
    { id: 'k1', name: 'ops_ed25519', kind: 'ssh-key', envId: undefined, subject: 'ED25519 · ops@deliver', notAfter: null, fp: 'SHA256:9fK2…q1Lw' },
    { id: 'k2', name: 'liteaiss-prod-ca', kind: 'ca', envId: 'e1', subject: 'CN=liteaiss Root CA', notAfter: new Date(NOW + 18 * D).toISOString(), fp: 'SHA256:a71c…02be' },
    { id: 'k3', name: 'redis-client', kind: 'client-cert', envId: 'e3', subject: 'CN=redis-client', notAfter: new Date(NOW + 220 * D).toISOString(), fp: 'SHA256:3d4e…ff10' },
    { id: 'k4', name: 'redis-client.key', kind: 'client-key', envId: 'e3', subject: 'RSA 2048', notAfter: null, fp: 'SHA256:3d4e…ff10' },
    { id: 'k5', name: 'hd-gateway', kind: 'client-cert', envId: 'e5', subject: 'CN=gw.hd.example.cn', notAfter: new Date(NOW - 4 * D).toISOString(), fp: 'SHA256:c90a…7712' },
  ],
  commands: [
    { id: 'm1', title: '看最近日志', category: 'linux', body: 'tail -f -n 200 ${file}', favorite: true, builtin: true },
    { id: 'm2', title: '端口占用', category: 'linux', body: 'ss -lntp | grep :${port}', favorite: true, builtin: true },
    { id: 'm3', title: '磁盘大目录', category: 'linux', body: 'du -h --max-depth=1 ${dir} | sort -hr | head -20', favorite: false, builtin: true },
    { id: 'm4', title: '抓 HTTP 包', category: 'tcpdump', body: 'tcpdump -i any -A -s 0 port ${port} -w /tmp/${name}.pcap', favorite: false, builtin: true },
    { id: 'm5', title: '大 Key 扫描', category: 'redis', body: 'redis-cli --bigkeys -i 0.1', favorite: false, builtin: true },
    { id: 'm6', title: '慢查询 Top10', category: 'sql', body: 'select * from performance_schema.events_statements_summary_by_digest\norder by sum_timer_wait desc limit 10;', favorite: true, builtin: true },
    { id: 'm7', title: '消费组积压', category: 'kafka', body: 'kafka-consumer-groups.sh --bootstrap-server ${broker} --describe --group ${group}', favorite: false, builtin: true },
    { id: 'm8', title: '重启玲珑服务', category: 'linux', body: 'systemctl restart linglong-api && journalctl -u linglong-api -n 50 --no-pager', favorite: false, builtin: false },
    { id: 'm9', title: '集群健康', category: 'es', body: 'GET _cluster/health?pretty', favorite: false, builtin: true },
    { id: 'm10', title: '查看节点', category: 'zk', body: 'ls -s ${path}', favorite: false, builtin: true },
  ],
  history: [
    { id: 'h1', connId: 'c3', kind: 'shell', text: 'systemctl status linglong-api --no-pager', at: NOW - 8 * 60000 },
    { id: 'h2', connId: 'c1', kind: 'shell', text: 'rm -rf /data/logs/linglong/*.log', at: NOW - 52 * 60000, blocked: true },
    { id: 'h3', connId: 'c6', kind: 'sql', text: 'select id, struct_name, created_at from ll_sib_record order by id desc limit 50', at: NOW - 30 * 60000 },
    { id: 'h4', connId: 'c2', kind: 'sql', text: 'update ll_sib_record set status = 2 where id = 12840', at: NOW - 5 * H, blocked: true },
    { id: 'h5', connId: 'c7', kind: 'redis', text: 'TTL linglong:dict:struct', at: NOW - 2 * H },
    { id: 'h6', connId: 'c4', kind: 'kafka', text: '读取 ll-search-events 分区 0，offset 18420 起 50 条', at: NOW - 1 * D },
    { id: 'h7', connId: 'c5', kind: 'shell', text: 'tail -f -n 200 /data/logs/linglong/api.log', at: NOW - 20 * 60000 },
  ],
  forwards: [
    { id: 'f1', name: 'prod Nacos', via: 'c1', local: 18848, remote: '127.0.0.1:8848', on: true, conns: 2 },
    { id: 'f2', name: 'prod MySQL', via: 'c1', local: 13306, remote: '172.16.28.60:3306', on: true, conns: 1 },
    { id: 'f3', name: 'test Kibana', via: 'c3', local: 15601, remote: '127.0.0.1:5601', on: false, conns: 0 },
  ],
};
const conn = (id) => DATA.connections.find((c) => c.id === id);
const envOf = (c) => DATA.envs.find((e) => e.id === c.envId);
const projOf = (env) => DATA.projects.find((p) => p.id === env.projectId);

/* ================= 标签与视图（对应 main.ts 的 addView / activate / openPanel） ================= */
const RAIL_PANELS = ['projects', 'home', 'consoles', 'certs', 'cmds', 'forwards', 'lan', 'hist', 'tools', 'team', 'settings'];
const PANEL_META = {
  home: ['home', '主页'], projects: ['tree', '项目'], consoles: ['console', '服务控制台'], certs: ['cert', '证书中心'],
  cmds: ['cmdlist', '命令库'], forwards: ['tunnel', '端口转发'], lan: ['lan', '局域网传输'], hist: ['history', '历史记录'],
  tools: ['toolbox', '工具箱'], team: ['team', '团队'], settings: ['gear', '设置'],
};
const views = [];      // { id, kind, connId?, title, render(el), dispose?, state?, popped? }
let active = null;
let railActive = 'home';
let sideCollapsed = false;
const tabsEl = $('#tabs'), panesEl = $('#panes');

function addView(v, focus = true) {
  const pane = document.createElement('section');
  pane.className = 'pane'; pane.id = 'pane-' + v.id; pane.hidden = true;
  pane.setAttribute('role', 'tabpanel');
  panesEl.appendChild(pane);
  v.pane = pane;
  views.push(v);
  const r = v.render(pane, v);
  if (r && r.onShow) v.onShow = r.onShow;
  if (focus || !active) activate(v.id); else drawTabs();
}
function activate(id) {
  const v = views.find((x) => x.id === id);
  if (!v) return;
  active = id;
  for (const x of views) x.pane.hidden = x.id !== id;
  railActive = id.startsWith('panel:') ? id.slice(6) : 'projects';
  if (v.onShow) v.onShow();
  applySide(); drawTabs(); drawRail(); drawStatus(); drawTree();
}
function closeView(id) {
  const i = views.findIndex((x) => x.id === id);
  if (i < 0) return;
  const v = views[i];
  if (v.dispose) v.dispose();
  v.pane.remove(); views.splice(i, 1);
  if (active === id) {
    const next = views[Math.min(i, views.length - 1)];
    active = null;
    if (next) activate(next.id); else openPanel('home');
  } else { drawTabs(); drawStatus(); drawTree(); }
}
function openPanel(kind) {
  const id = 'panel:' + kind;
  if (views.some((x) => x.id === id)) activate(id);
  else { const [icn, name] = PANEL_META[kind]; addView({ id, kind: 'panel', icon: icn, title: name, render: PANELS[kind] }); }
  // 同一时刻只保留一个导航面板，免得面板标签越堆越多（先打开新的再关旧的，避免中途回落到主页）
  for (const v of views.filter((x) => x.id.startsWith('panel:') && x.id !== id && RAIL_PANELS.includes(x.id.slice(6)))) closeView(v.id);
}

function drawTabs() {
  tabsEl.innerHTML = views.map((v) => {
    const on = v.id === active;
    const c = v.connId ? conn(v.connId) : null;
    const env = c ? envOf(c) : null;
    const prod = env?.kind === 'prod';
    const dot = c ? `<span class="cdot ${v.state === 'ok' ? 'on' : v.state === 'warn' ? 'warn' : v.state === 'off' ? 'off' : ''}"></span><span class="sr-only">${v.state === 'ok' ? '已连接' : v.state === 'warn' ? '重连中' : '未连接'}</span>` : '';
    const lead = c ? tyTag(c.type) : ic(v.icon || 'file', 'lead');
    return `<div class="tab${on ? ' on' : ''}${prod ? ' prod' : ''}" role="tab" tabindex="${on ? 0 : -1}" aria-selected="${on}" data-tab="${v.id}" title="${esc(c ? c.name + '\n' + c.host + ':' + c.port : v.title)}">
      <span class="tt">${dot}${lead}<span class="nm">${esc(v.label || v.title)}</span>${prod ? `<span class="tag t-prod">${c.readOnly ? '生产·只读' : '生产'}</span>` : ''}${v.popped ? `<span class="pop" title="在独立窗口中">${ic('popout')}</span>` : ''}</span>
      <button type="button" class="ibtn x" data-close="${v.id}" aria-label="关闭 ${esc(v.label || v.title)}">${ic('x')}</button>
    </div>`;
  }).join('') + `<button type="button" class="ibtn add" id="tabAdd" aria-label="新建连接" title="新建连接">${ic('plus')}</button>`;
}
tabsEl.addEventListener('click', (e) => {
  const x = e.target.closest('[data-close]');
  if (x) { e.stopPropagation(); closeView(x.dataset.close); return; }
  if (e.target.closest('#tabAdd')) { newConnDialog(); return; }
  const t = e.target.closest('[data-tab]');
  if (t) activate(t.dataset.tab);
});
tabsEl.addEventListener('auxclick', (e) => { const t = e.target.closest('[data-tab]'); if (t && e.button === 1) closeView(t.dataset.tab); });
tabsEl.addEventListener('keydown', (e) => {
  const t = e.target.closest('[data-tab]');
  if (!t || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
  e.preventDefault();
  const i = views.findIndex((v) => v.id === t.dataset.tab);
  const n = views[(i + (e.key === 'ArrowRight' ? 1 : views.length - 1)) % views.length];
  activate(n.id); $(`[data-tab="${n.id}"]`, tabsEl)?.focus();
});
tabsEl.addEventListener('contextmenu', (e) => {
  const t = e.target.closest('[data-tab]');
  if (!t) return;
  e.preventDefault();
  const v = views.find((x) => x.id === t.dataset.tab);
  const idx = views.indexOf(v);
  const isShell = v.kind === 'ssh';
  showMenu(e.clientX, e.clientY, [
    v.connId && { icon: 'copy', label: '复制会话', hk: 'Ctrl+Shift+D', act: () => openConn(v.connId) },
    v.connId && !v.popped && { icon: 'popout', label: '在独立窗口打开', act: () => { v.popped = true; drawTabs(); toast('已在独立窗口打开；关掉那个窗口它会回到这里'); } },
    v.popped && { icon: 'popout', label: '放回主窗口', act: () => { v.popped = false; drawTabs(); } },
    isShell && { icon: 'layout-split', label: '在分屏中打开', act: () => openSplit([v.connId]) },
    isShell && { icon: 'sync-type', label: '多会话同步…', act: () => openSplit(views.filter((x) => x.kind === 'ssh').map((x) => x.connId), true) },
    '-',
    v.connId && { icon: 'edit', label: '重命名标签', act: () => renameTab(v) },
    v.reconnect && { icon: 'refresh', label: '重新连接', act: () => v.reconnect() },
    isShell && { icon: 'panel', label: '显示 / 隐藏文件面板', act: () => v.toggleSide?.() },
    '-',
    { icon: 'x', label: '关闭', hk: 'Ctrl+W', act: () => closeView(v.id) },
    { label: '关闭其他标签', disabled: views.length < 2, act: () => views.filter((x) => x !== v).forEach((x) => closeView(x.id)) },
    { label: '关闭右侧标签', disabled: idx === views.length - 1, act: () => views.slice(idx + 1).forEach((x) => closeView(x.id)) },
  ]);
});
async function renameTab(v) {
  const name = await promptDlg('重命名标签', v.label || v.title);
  if (name) { v.label = name; drawTabs(); }
}

/* ================= 左侧导航 ================= */
const rail = $('#rail'), appEl = $('#app'), bodyEl = $('#body');
function drawRail() {
  for (const b of $$('[data-nav]', rail)) {
    if (b.dataset.nav === railActive) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
  const expiring = DATA.certs.filter((c) => c.notAfter && daysTo(c.notAfter) < 30).length;
  const fwdOn = DATA.forwards.filter((f) => f.on).length;
  setBadge('#certBdg', expiring, `${expiring} 张证书 30 天内到期或已过期`);
  setBadge('#fwdBdg', fwdOn, `${fwdOn} 条转发运行中`);
}
function setBadge(sel, n, label) {
  const b = $(sel);
  b.hidden = !n; b.textContent = n > 99 ? '99+' : String(n);
  b.setAttribute('aria-label', label);
}
rail.addEventListener('click', (e) => {
  const b = e.target.closest('[data-nav]');
  if (b) {
    const id = b.dataset.nav;
    // 已经在项目页时再点「项目」= 收起/展开项目树，和 Ctrl+B 一致
    if (id === 'projects' && railActive === 'projects') { toggleSide(); return; }
    if (id === 'projects') { sideCollapsed = false; }
    openPanel(id); return;
  }
  if (e.target.closest('#lockBtn')) { lockApp(); return; }
  if (e.target.closest('#railExpand')) {
    const wide = appEl.dataset.rail === 'wide';
    appEl.dataset.rail = wide ? '' : 'wide';
    const x = $('#railExpand');
    x.setAttribute('aria-expanded', String(!wide));
    x.dataset.tip = wide ? '展开导航' : '收起导航';
    $('#railExpandIc').innerHTML = `<use href="#i-${wide ? 'chev' : 'chev-l'}"/>`;
  }
});
rail.addEventListener('keydown', (e) => {
  if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
  const bs = $$('.rb', rail).filter((b) => b.offsetParent);
  const i = bs.indexOf(document.activeElement);
  if (i < 0) return;
  e.preventDefault();
  bs[(i + (e.key === 'ArrowDown' ? 1 : bs.length - 1)) % bs.length].focus();
});
function applySide() {
  const show = railActive === 'projects' && !sideCollapsed;
  bodyEl.classList.toggle('side-collapsed', !show);
}
function toggleSide(force) {
  if (railActive !== 'projects' && force !== true) { sideCollapsed = false; openPanel('projects'); return; }
  sideCollapsed = force ?? !sideCollapsed;
  applySide();
}

/* ================= 状态栏 ================= */
function drawStatus() {
  const open = views.filter((v) => v.connId).length;
  const live = views.filter((v) => v.connId && v.state === 'ok').length;
  $('#status').innerHTML = `
    <span class="g ok">${ic('unlock')}已解锁</span>
    <span class="g">${ic('link')}<span class="v">${DATA.connections.length}</span> 个连接</span>
    <span class="g">${ic('terminal')}<span class="v">${open}</span> 个打开的会话${live !== open ? `，<span class="v">${live}</span> 个在线` : ''}</span>
    ${DATA.forwards.some((f) => f.on) ? `<span class="g opt">${ic('tunnel')}<span class="v">${DATA.forwards.filter((f) => f.on).length}</span> 条转发运行中</span>` : ''}
    <span class="r">
      <span class="g opt">${ic('shield')}密码与证书已加密保存</span>
      <span class="g"><span class="kbd">Ctrl+W</span> 关闭标签</span>
    </span>`;
}

/* ================= 项目树 ================= */
const treeEl = $('#tree'), treeQ = $('#treeQ'), treeQx = $('#treeQx');
const openSet = new Set(['p1', 'e1', 'e2', 'e3', 'e1:server', 'e1:database', 'e1:console', 'e2:server', 'e2:middleware', 'e2:console', 'e3:server', 'e3:database', 'e3:cache', 'e3:middleware', 'e3:console']);
let query = '';
let selNode = null;

const online = (cid) => views.some((v) => v.connId === cid && v.state === 'ok');
function match(...fields) {
  if (!query) return true;
  const hay = fields.join(' ').toLowerCase();
  return query.split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}
function teamBadge(p) {
  if (!p.team) return '';
  if (p.team.revoked) return `<span class="pj-team lk" title="已失去这个团队项目的权限，已锁定">${ic('lock')}已锁定</span>`;
  if (p.team.readOnly) return `<span class="pj-team ro" title="团队${esc(p.team.teamName)}项目 · 只读 · 上次同步 ${ago(p.team.lastSyncAt)}">${ic('eye')}只读</span>`;
  return `<span class="pj-team sync" title="团队${esc(p.team.teamName)}项目 · 可编辑 · 上次同步 ${ago(p.team.lastSyncAt)}">${ic('cloud-sync')}团队</span>`;
}

function drawTree() {
  const searching = !!query;
  let html = '', hits = 0, firstHit = null;
  const activeConn = views.find((v) => v.id === active)?.connId;
  const sections = [['我的项目', DATA.projects.filter((p) => !p.team)], ['团队项目', DATA.projects.filter((p) => p.team)]];
  for (const [label, ps] of sections) {
    let sec = '';
    for (const p of ps) {
      const pHit = match(p.name, p.code);
      const envs = DATA.envs.filter((e) => e.projectId === p.id);
      let envHtml = '';
      for (const env of envs) {
        const eHit = pHit || match(env.name);
        let grpHtml = '';
        for (const [g, gname] of GROUPS) {
          const items = [
            ...DATA.connections.filter((c) => c.envId === env.id && (c.group || autoGroup(c.type)) === g).map((c) => ({ c })),
            ...(g === 'console' ? DATA.consoles.filter((s) => s.envId === env.id).map((s) => ({ s })) : []),
          ].filter((it) => eHit || match(it.c ? [it.c.name, it.c.host, it.c.type, TYPE_LABEL[it.c.type][0]].join(' ') : [it.s.name, it.s.resolved || ''].join(' ')));
          if (!items.length) continue;
          hits += items.length;
          const key = `${env.id}:${g}`;
          const gOpen = searching || openSet.has(key);
          grpHtml += `<div class="tr grp" role="treeitem" tabindex="-1" aria-expanded="${gOpen}" data-toggle="${key}" data-drop="${env.id}:${g}">
            <span class="tw">${ic('chev')}</span><span class="nm">${gname}</span><span class="cnt">${items.length}</span></div>`;
          if (!gOpen) continue;
          for (const it of items) {
            if (it.c) {
              const c = it.c;
              if (!firstHit) firstHit = c.id;
              const sel = activeConn === c.id || selNode === c.id;
              grpHtml += `<div class="tr leaf${c.readOnly ? ' ro' : ''}" role="treeitem" tabindex="-1" aria-selected="${sel}" data-conn="${c.id}" draggable="true" title="${esc(c.host + ':' + c.port)}&#10;双击打开，右键更多，拖动可以换分组或环境">
                ${tyTag(c.type)}<span class="nm od-truncate">${esc(c.name)}</span>
                ${c.jumpChain.length ? `<span class="dd" title="经 ${c.jumpChain.length} 级跳板">${ic('hop')}</span>` : ''}
                <span class="cdot${online(c.id) ? ' on' : ''}"></span><span class="sr-only">${online(c.id) ? '已连接' : '未连接'}</span>
                <span class="acts">
                  <button type="button" class="ibtn" data-act="open" aria-label="打开">${ic('play')}</button>
                  <button type="button" class="ibtn" data-act="edit" aria-label="编辑">${ic('edit')}</button>
                  <button type="button" class="ibtn" data-act="more" aria-label="更多">${ic('more')}</button>
                </span></div>`;
            } else {
              const s = it.s;
              grpHtml += `<div class="tr leaf" role="treeitem" tabindex="-1" data-console="${s.id}" title="${esc(s.resolved || s.problem)}&#10;单击在浏览器打开">
                <span class="ty ty-web">${esc(s.abbr)}</span><span class="nm od-truncate" style="font-family:var(--font-ui)">${esc(s.name)}</span>
                ${s.problem ? `<span class="warn-mk" title="${esc(s.problem)}">!</span>` : ''}
                ${s.viaJump ? `<span class="dd" title="经跳板机打开">${ic('hop')}</span>` : ''}
                <span class="acts"><button type="button" class="ibtn" data-act="cedit" aria-label="编辑">${ic('edit')}</button></span></div>`;
            }
          }
        }
        if (!grpHtml && !eHit) continue;
        const eOpen = searching || openSet.has(env.id);
        envHtml += `<div class="tr env" role="treeitem" tabindex="-1" aria-expanded="${eOpen}" data-toggle="${env.id}" data-env="${env.kind}" data-envid="${env.id}">
          <span class="tw">${ic('chev')}</span><span class="env-dot"></span><span class="nm">${esc(env.name)}</span>
          <span class="cnt">${DATA.connections.filter((c) => c.envId === env.id).length}</span>
          <span class="acts">
            <button type="button" class="ibtn" data-act="addconsole" aria-label="添加服务控制台">${ic('console')}</button>
            <button type="button" class="ibtn" data-act="newconn" aria-label="在此环境新建连接">${ic('plus')}</button>
          </span></div>` + (eOpen ? grpHtml : '');
      }
      if (!envHtml && !pHit) continue;
      const pOpen = searching || openSet.has(p.id);
      sec += `<div class="tr pj" role="treeitem" tabindex="-1" aria-expanded="${pOpen}" data-toggle="${p.id}" data-proj="${p.id}">
        <span class="tw">${ic('chev')}</span><span class="nm od-truncate">${esc(p.name)}</span><span class="pj-code">${esc(p.code)}</span>${teamBadge(p)}
        <span class="acts"><button type="button" class="ibtn" data-act="pmore" aria-label="项目操作">${ic('more')}</button></span></div>`;
      if (pOpen) {
        sec += envHtml;
        if (!searching) sec += `<div class="tr api" role="treeitem" tabindex="-1" data-api="${p.id}" aria-selected="${active === 'api:' + p.id}" title="接口调试：请求自动带上各环境的 {ip}，内网接口可以经 SSH 发送">${ic('bolt', 'lead')}<span class="nm">接口调试</span></div>`;
      }
    }
    if (sec) html += `<div class="tsec">${label}</div>` + sec;
  }
  if (searching && !hits) html = `<div class="tree-empty"><b>没有匹配「${esc(query)}」的连接</b><span>可以搜项目名、编号、连接名、IP、类型或环境名，空格分隔多个词</span></div>`;
  const hadFocus = treeEl.contains(document.activeElement);
  treeEl.innerHTML = html;
  treeEl.dataset.first = firstHit || '';
  // 树只有一个 Tab 停靠点：选中项，否则第一行
  const stop = $('.tr[aria-selected="true"]', treeEl) || $('.tr', treeEl);
  if (stop) { stop.tabIndex = 0; if (hadFocus) stop.focus(); }
}

treeEl.addEventListener('click', (e) => {
  const a = e.target.closest('[data-act]');
  const row = e.target.closest('.tr');
  if (!row) return;
  if (a) {
    e.stopPropagation();
    const act = a.dataset.act;
    const cid = row.dataset.conn;
    if (act === 'open') openConn(cid);
    else if (act === 'edit') editConnDialog(conn(cid));
    else if (act === 'more') { const r = a.getBoundingClientRect(); connMenu(conn(cid), r.left, r.bottom + 4); }
    else if (act === 'newconn') newConnDialog(row.dataset.envid);
    else if (act === 'addconsole') toast('添加服务控制台：填写名称与地址模板，{ip} 自动取这个环境的 SSH');
    else if (act === 'cedit') toast('编辑服务控制台');
    else if (act === 'pmore') { const r = a.getBoundingClientRect(); projMenu(DATA.projects.find((p) => p.id === row.dataset.proj), r.left, r.bottom + 4); }
    return;
  }
  if (row.dataset.toggle) { const k = row.dataset.toggle; openSet.has(k) ? openSet.delete(k) : openSet.add(k); drawTree(); return; }
  if (row.dataset.conn) { selNode = row.dataset.conn; drawTree(); return; }
  if (row.dataset.console) { const s = DATA.consoles.find((x) => x.id === row.dataset.console); s.problem ? toast(s.problem, 'warn') : toast(`已在浏览器打开 ${s.resolved}${s.viaJump ? '（经跳板机端口转发）' : ''}`); return; }
  if (row.dataset.api) openApi(row.dataset.api);
});
treeEl.addEventListener('dblclick', (e) => { const r = e.target.closest('[data-conn]'); if (r && !e.target.closest('[data-act]')) openConn(r.dataset.conn); });
treeEl.addEventListener('contextmenu', (e) => {
  const r = e.target.closest('[data-conn]');
  const p = e.target.closest('[data-proj]');
  if (r) { e.preventDefault(); connMenu(conn(r.dataset.conn), e.clientX, e.clientY); }
  else if (p) { e.preventDefault(); projMenu(DATA.projects.find((x) => x.id === p.dataset.proj), e.clientX, e.clientY); }
});
treeEl.addEventListener('keydown', (e) => {
  const row = e.target.closest('.tr');
  if (!row) return;
  const rows = $$('.tr', treeEl);
  const i = rows.indexOf(row);
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus(); }
  else if (e.key === 'Enter') { e.preventDefault(); row.dataset.conn ? openConn(row.dataset.conn) : row.click(); }
  else if ((e.key === 'ArrowRight' && row.getAttribute('aria-expanded') === 'false') || (e.key === 'ArrowLeft' && row.getAttribute('aria-expanded') === 'true')) { e.preventDefault(); const k = row.dataset.toggle; openSet.has(k) ? openSet.delete(k) : openSet.add(k); drawTree(); $(`[data-toggle="${k}"]`, treeEl)?.focus(); }
});
treeEl.addEventListener('focusin', (e) => { for (const r of $$('.tr[tabindex="0"]', treeEl)) r.tabIndex = -1; const r = e.target.closest('.tr'); if (r) r.tabIndex = 0; });
// 拖动连接换分组 / 换环境
let dragId = null;
treeEl.addEventListener('dragstart', (e) => { const r = e.target.closest('[data-conn]'); if (!r) return; dragId = r.dataset.conn; e.dataTransfer.effectAllowed = 'move'; });
treeEl.addEventListener('dragover', (e) => { const g = e.target.closest('[data-drop]'); if (!dragId || !g) return; e.preventDefault(); $$('.drop-target', treeEl).forEach((x) => x.classList.remove('drop-target')); g.classList.add('drop-target'); });
treeEl.addEventListener('dragleave', (e) => { const g = e.target.closest('[data-drop]'); if (g && !g.contains(e.relatedTarget)) g.classList.remove('drop-target'); });
treeEl.addEventListener('drop', (e) => {
  const g = e.target.closest('[data-drop]');
  if (!dragId || !g) return;
  e.preventDefault();
  const [envId, grp] = g.dataset.drop.split(':');
  const c = conn(dragId);
  const moved = c.envId !== envId;
  c.envId = envId; c.group = grp === autoGroup(c.type) ? undefined : grp;
  dragId = null; drawTree();
  toast(`已把 ${c.name} 移到 ${envOf(c).name} · ${GROUPS.find((x) => x[0] === grp)[1]}${moved ? '' : ''}`);
});
treeEl.addEventListener('dragend', () => { dragId = null; $$('.drop-target', treeEl).forEach((x) => x.classList.remove('drop-target')); });

treeQ.addEventListener('input', () => { query = treeQ.value.trim().toLowerCase(); treeQx.hidden = !query; drawTree(); });
treeQ.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { treeQ.value = ''; query = ''; treeQx.hidden = true; drawTree(); }
  if (e.key === 'Enter' && treeEl.dataset.first) openConn(treeEl.dataset.first);
});
treeQx.addEventListener('click', () => { treeQ.value = ''; query = ''; treeQx.hidden = true; drawTree(); treeQ.focus(); });
$('#gsearch').addEventListener('click', () => focusSearch());
function focusSearch() { if (railActive !== 'projects') openPanel('projects'); sideCollapsed = false; applySide(); treeQ.focus(); treeQ.select(); }
$('#newProjBtn').addEventListener('click', async () => { const n = await promptDlg('新建项目', ''); if (n) { const id = 'p' + Date.now(); DATA.projects.push({ id, name: n, code: n.toUpperCase().replace(/[^A-Z0-9]+/g, '-').slice(0, 12) || 'NEW', owner: 'personal' }); for (const k of ['prod', 'test', 'dev']) DATA.envs.push({ id: id + k, projectId: id, name: ENV_NAME[k], kind: k }); openSet.add(id); drawTree(); toast(`已新建项目「${n}」，带生产 / 测试 / 开发三个环境`); } });
$('#importBtn').addEventListener('click', (e) => { const r = e.currentTarget.getBoundingClientRect(); showMenu(r.left, r.bottom + 4, [{ icon: 'import', label: '导入项目包（.sdpack）…', act: () => toast('选择 .sdpack 项目包，也可以直接拖进窗口') }, { icon: 'terminal', label: '从 Xshell 导入会话…', act: () => toast('选择 Xshell 会话目录（.xsh），或读取 ~/.ssh/config') }]); });

function connMenu(c, x, y) {
  showMenu(x, y, [
    { icon: 'play', label: '打开', act: () => openConn(c.id) },
    { icon: 'edit', label: '编辑', act: () => editConnDialog(c) },
    { icon: 'copy', label: '复制', act: () => { const n = { ...c, id: 'c' + Date.now(), name: c.name + ' 副本', lastUsedAt: undefined }; DATA.connections.push(n); drawTree(); toast('已复制连接'); } },
    '-',
    { icon: 'radar', label: '探测这台机器', hk: `${c.host}:${c.port}`, act: () => openToolbox('net', `${c.host}:${c.port}`) },
    '-',
    { icon: 'trash', label: '删除', danger: true, act: () => deleteConn(c) },
  ]);
}
function projMenu(p, x, y) {
  const ro = p.team?.readOnly;
  showMenu(x, y, [
    p.team ? { icon: 'refresh', label: ro ? '从团队更新…' : '和团队同步…', act: () => { p.team.lastSyncAt = Date.now(); drawTree(); toast(`已和团队「${p.team.teamName}」同步`); } } : { icon: 'cloud-sync', label: '上传到团队…', act: () => toast('选择要上传的团队和连接；标记了「不上传」的连接留在本机') },
    { icon: 'export', label: '导出离线包…', act: () => toast('导出 .sdpack：可选是否带上密码，导出时要设一个口令') },
    { icon: 'import', label: '导入项目包…', act: () => toast('选择 .sdpack 项目包') },
    '-',
    ro ? { icon: 'edit', label: '重命名', disabled: true, hint: '团队项目只读' } : { icon: 'edit', label: '重命名', act: async () => { const n = await promptDlg('重命名项目', p.name); if (n) { p.name = n; drawTree(); } } },
    p.team && !ro && { icon: 'swap', label: '转为我的项目', act: () => toast('转为我的项目后，就不再和团队同步') },
    { icon: 'trash', label: p.team ? '从本机移除' : '删除项目', danger: true, act: () => toast(p.team ? '会从本机移除，团队里的项目不受影响' : '删除前会弹窗确认，并列出会一起删掉的连接', 'warn') },
  ]);
}

/* ================= 右键菜单 ================= */
let menuEl = null, menuReturn = null;
function showMenu(x, y, items) {
  closeMenu();
  menuReturn = document.activeElement;
  menuEl = document.createElement('div');
  menuEl.className = 'menu'; menuEl.setAttribute('role', 'menu');
  const list = items.filter(Boolean);
  // 去掉开头、结尾和连续的分隔线
  const clean = list.filter((it, i) => it !== '-' || (i > 0 && i < list.length - 1 && list[i - 1] !== '-'));
  menuEl.innerHTML = clean.map((it, i) => it === '-' ? '<hr>' :
    `<button type="button" role="menuitem" data-i="${i}"${it.disabled ? ' disabled' : ''} class="${it.danger ? 'dan' : ''}" ${it.hint ? `title="${esc(it.hint)}"` : ''}>${it.icon ? ic(it.icon) : '<span class="od-icon" aria-hidden="true"></span>'}<span>${esc(it.label)}</span>${it.hk ? `<span class="hk">${esc(it.hk)}</span>` : it.hint && it.disabled ? `<span class="hk">${esc(it.hint)}</span>` : ''}</button>`).join('');
  document.body.appendChild(menuEl);
  const r = menuEl.getBoundingClientRect();
  menuEl.style.left = Math.min(x, innerWidth - r.width - 8) + 'px';
  menuEl.style.top = Math.min(y, innerHeight - r.height - 8) + 'px';
  menuEl.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-i]');
    if (!b || b.disabled) return;
    const it = clean[+b.dataset.i];
    closeMenu(); it.act?.();
  });
  menuEl.addEventListener('keydown', (e) => {
    const bs = $$('button:not(:disabled)', menuEl);
    const i = bs.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); bs[(i + (e.key === 'ArrowDown' ? 1 : bs.length - 1)) % bs.length].focus(); }
    if (e.key === 'Escape') { e.preventDefault(); closeMenu(true); }
  });
  $('button:not(:disabled)', menuEl)?.focus();
}
function closeMenu(restore) { if (!menuEl) return; menuEl.remove(); menuEl = null; if (restore && menuReturn?.isConnected) menuReturn.focus(); }
document.addEventListener('mousedown', (e) => { if (menuEl && !menuEl.contains(e.target)) closeMenu(); });
window.addEventListener('blur', () => closeMenu());
window.addEventListener('resize', () => closeMenu());

/* ================= 对话框 ================= */
const dlg = $('#dlg');
let dlgReturn = null;
function openDlg({ title, body, width = 480, actions }) {
  return new Promise((resolve) => {
    dlgReturn = document.activeElement;
    dlg.style.setProperty('--dlg-w', width + 'px');
    dlg.innerHTML = `<div class="dlg-h"><b id="dlgTitle">${esc(title)}</b><button type="button" class="ibtn" data-dlg-close aria-label="关闭">${ic('x')}</button></div>
      <div class="dlg-b">${body}</div>
      <div class="dlg-f">${actions.map((a, i) => `<button type="button" class="btn ${a.kind || ''}" data-dlg="${i}">${esc(a.label)}</button>`).join('')}</div>`;
    let done = false;
    const finish = (v) => { if (done) return; done = true; dlg.close(); resolve(v); if (dlgReturn?.isConnected) dlgReturn.focus(); };
    dlg.onclick = async (e) => {
      if (e.target.closest('[data-dlg-close]')) return finish(undefined);
      const b = e.target.closest('[data-dlg]');
      if (!b) return;
      const a = actions[+b.dataset.dlg];
      if (!a.act) return finish(a.value);
      try { const v = await a.act(dlg); if (v !== false) finish(v); } catch (err) { toast(err.message, 'err'); }
    };
    dlg.oncancel = (e) => { e.preventDefault(); finish(undefined); };
    dlg.showModal();
    requestAnimationFrame(() => ($('[autofocus]', dlg) || $('.dlg-b input, .dlg-b select, .dlg-b textarea', dlg) || $('[data-dlg]:last-child', dlg))?.focus());
  });
}
function promptDlg(title, value) {
  return openDlg({ title, width: 420,
    body: `<div class="field"><label class="fl" for="pIn">名称</label><input class="in" id="pIn" value="${esc(value)}" autofocus></div>`,
    actions: [{ label: '取消' }, { label: '确定', kind: 'pri', act: (d) => { const v = $('#pIn', d).value.trim(); if (!v) throw new Error('名称不能为空'); return v; } }],
  });
}
dlg.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('input.in:not([type=checkbox])')) { e.preventDefault(); $('.dlg-f .btn.pri, .dlg-f .btn.dan', dlg)?.click(); } });

const DEFAULT_PORT = { ssh: 22, redis: 6379, mysql: 3306, pg: 5432, kafka: 9092, nacos: 8848, es: 9200, zk: 2181 };
function connForm(c, envId) {
  const env = DATA.envs.find((e) => e.id === (c?.envId || envId)) || DATA.envs[2];
  const envOpts = DATA.envs.map((e) => `<option value="${e.id}"${e.id === env.id ? ' selected' : ''}>${esc(projOf(e).name)} · ${esc(e.name)}</option>`).join('');
  const typeOpts = Object.keys(TYPE_LABEL).map((t) => `<option value="${t}"${(c?.type || 'ssh') === t ? ' selected' : ''}>${{ ssh: 'SSH 服务器', redis: 'Redis', mysql: 'MySQL', pg: 'PostgreSQL', kafka: 'Kafka', nacos: 'Nacos', es: 'Elasticsearch', zk: 'ZooKeeper' }[t]}</option>`).join('');
  const jumps = DATA.connections.filter((x) => x.type === 'ssh' && x.id !== c?.id).map((x) => `<option value="${x.id}"${c?.jumpChain?.[0] === x.id ? ' selected' : ''}>${esc(x.name)}</option>`).join('');
  return `
    <div class="od-grid" style="--od-cols:2">
      <div class="field"><label class="fl" for="fType">类型</label><select class="in" id="fType">${typeOpts}</select></div>
      <div class="field"><label class="fl" for="fEnv">环境</label><select class="in" id="fEnv">${envOpts}</select></div>
    </div>
    <div class="field" id="fNameF"><label class="fl" for="fName">名称 <span class="req">*</span></label><input class="in" id="fName" value="${esc(c?.name || '')}" placeholder="如 172.16.28.131-ssh"><span class="fe" hidden>${ic('alert')}请填写一个名称，方便在项目树里找到它</span></div>
    <div class="od-grid" style="--od-cols:3; grid-template-columns: minmax(0,2fr) minmax(0,1fr) minmax(0,1.2fr)">
      <div class="field" id="fHostF"><label class="fl" for="fHost">主机 <span class="req">*</span></label><input class="in mono" id="fHost" value="${esc(c?.host || '')}" placeholder="IP 或域名"><span class="fe" hidden>${ic('alert')}主机不能为空</span></div>
      <div class="field"><label class="fl" for="fPort">端口</label><input class="in mono" id="fPort" value="${c?.port || 22}" inputmode="numeric"></div>
      <div class="field"><label class="fl" for="fUser">用户名</label><input class="in mono" id="fUser" value="${esc(c?.username || '')}"></div>
    </div>
    <div class="field"><label class="fl" for="fJump">跳板机</label><select class="in" id="fJump"><option value="">不经跳板，直连</option>${jumps}</select><span class="fh">内网连不通时，先经这台 SSH 再连目标；可以在编辑页继续添加多级</span></div>
    <div class="od-grid" style="--od-cols:2">
      <label class="mc" style="padding:10px 12px"><span style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="fRo"${c?.readOnly ? ' checked' : ''}><b>只读</b></span><span class="dd" style="font-size:11px">拦截写入命令和写 SQL；生产环境建议开启</span></label>
      <label class="mc" style="padding:10px 12px"><span style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="fDanger"${c?.confirmDanger !== false ? ' checked' : ''}><b>危险命令要确认</b></span><span class="dd" style="font-size:11px">rm -rf、FLUSHALL、DROP 等需输入连接名才能执行</span></label>
    </div>
    <div class="hint">${ic('shield')} 密码和私钥加密保存在本机保险库，不会写进项目包，除非导出时你选了带上。</div>`;
}
function wireConnForm(d) {
  const t = $('#fType', d), p = $('#fPort', d);
  t.addEventListener('change', () => { p.value = DEFAULT_PORT[t.value]; });
  for (const id of ['fName', 'fHost']) $('#' + id, d).addEventListener('blur', () => validateField(d, id));
}
function validateField(d, id) {
  const f = $('#' + id + 'F', d), v = $('#' + id, d).value.trim();
  f.dataset.invalid = String(!v); $('.fe', f).hidden = !!v;
  return !!v;
}
function readConnForm(d) {
  const okN = validateField(d, 'fName'), okH = validateField(d, 'fHost');
  if (!okN || !okH) { $(okN ? '#fHost' : '#fName', d).focus(); return false; }
  const jump = $('#fJump', d).value;
  return { type: $('#fType', d).value, envId: $('#fEnv', d).value, name: $('#fName', d).value.trim(), host: $('#fHost', d).value.trim(), port: +$('#fPort', d).value || 22, username: $('#fUser', d).value.trim(), jumpChain: jump ? [jump] : [], readOnly: $('#fRo', d).checked, confirmDanger: $('#fDanger', d).checked };
}
function newConnDialog(envId) {
  const p = openDlg({ title: '新建连接', width: 600, body: connForm(null, envId), actions: [{ label: '取消' }, { label: '测试连接', act: () => { toast('连接成功 · 38 ms'); return false; } }, { label: '保存并打开', kind: 'pri', act: (d) => readConnForm(d) }] });
  wireConnForm(dlg);
  p.then((v) => { if (!v) return; const c = { id: 'c' + Date.now(), ...v, owner: 'personal', createdAt: Date.now() }; DATA.connections.push(c); openSet.add(c.envId); openSet.add(`${c.envId}:${autoGroup(c.type)}`); openSet.add(envOf(c).projectId); drawTree(); openConn(c.id); toast(`已保存 ${c.name}`); });
}
function editConnDialog(c) {
  const p = openDlg({ title: '编辑连接', width: 600, body: connForm(c), actions: [{ label: '取消' }, { label: '保存', kind: 'pri', act: (d) => readConnForm(d) }] });
  wireConnForm(dlg);
  p.then((v) => { if (!v) return; Object.assign(c, v); drawTree(); drawTabs(); toast('已保存'); });
}
function deleteConn(c) {
  openDlg({ title: '删除连接', width: 440,
    body: `<div>确定删除连接「<b>${esc(c.name)}</b>」？保存的密码和历史记录也会一起删除。</div><dl class="kv"><dt>环境</dt><dd>${esc(projOf(envOf(c)).name)} · ${esc(envOf(c).name)}</dd><dt>地址</dt><dd>${esc(c.host)}:${c.port}</dd></dl>`,
    actions: [{ label: '取消' }, { label: '删除', kind: 'dan', value: true }],
  }).then((ok) => { if (!ok) return; views.filter((v) => v.connId === c.id).forEach((v) => closeView(v.id)); DATA.connections.splice(DATA.connections.indexOf(c), 1); drawTree(); drawStatus(); toast('已删除'); });
}

/* 危险命令确认：要求输入连接名（对应 main/guard.ts 的 confirmDanger） */
function confirmDanger(c, cmd, why) {
  return openDlg({ title: '确认执行危险操作', width: 520,
    body: `<div class="danger-box"><span class="t">${ic('alert')}${esc(why)}</span><pre>${esc(cmd)}</pre><dl class="kv"><dt>连接</dt><dd>${esc(c.name)}</dd><dt>环境</dt><dd>${esc(projOf(envOf(c)).name)} · ${esc(envOf(c).name)}</dd></dl></div>
      <div class="field" id="dgF"><label class="fl" for="dgIn">输入连接名 <b class="mono" style="color:var(--text-hi)">${esc(c.name)}</b> 以确认</label><input class="in mono" id="dgIn" autocomplete="off" spellcheck="false" autofocus><span class="fe" hidden>${ic('alert')}输入的名称和连接名不一致</span></div>`,
    actions: [{ label: '取消' }, { label: '仍然执行', kind: 'dan', act: (d) => { const ok = $('#dgIn', d).value.trim() === c.name; const f = $('#dgF', d); f.dataset.invalid = String(!ok); $('.fe', f).hidden = ok; if (!ok) { $('#dgIn', d).focus(); return false; } return true; } }],
  });
}
const DANGER = [[/\brm\s+-[a-z]*r[a-z]*f|\brm\s+-[a-z]*f[a-z]*r/i, '递归强制删除文件'], [/\b(shutdown|reboot|init\s+0|halt)\b/i, '关机或重启'], [/\bmkfs|\bdd\s+if=/i, '格式化或覆写磁盘'], [/\bflush(all|db)\b/i, '清空 Redis 数据'], [/\b(drop|truncate)\s+(table|database)/i, '删除表或库'], [/\bdelete\s+from\s+\w+\s*;?\s*$/i, '没有 WHERE 的 DELETE'], [/\bsystemctl\s+(stop|restart)\b/i, '停止或重启服务']];
const WRITE = /^\s*(insert|update|delete|replace|alter|create|drop|truncate|grant|revoke)\b|^\s*(set|del|hset|hdel|lpush|rpush|sadd|zadd|expire|flushall|flushdb|rename)\b|>\s*\S|\b(rm|mv|cp|chmod|chown|kill|systemctl\s+(stop|restart|start))\b/i;
async function guard(c, cmd, kind, onRun) {
  const env = envOf(c);
  if (c.readOnly && WRITE.test(cmd)) {
    DATA.history.unshift({ id: 'h' + Date.now(), connId: c.id, kind, text: cmd, at: Date.now(), blocked: true });
    toast(`${env.kind === 'prod' ? '生产 · ' : ''}只读保护：这条是写操作，已拦截`, 'err');
    return false;
  }
  const d = DANGER.find(([re]) => re.test(cmd));
  if (d && c.confirmDanger) {
    const ok = await confirmDanger(c, cmd, `这条命令会${d[1]}`);
    if (!ok) { toast('已取消', 'warn'); return false; }
  }
  DATA.history.unshift({ id: 'h' + Date.now(), connId: c.id, kind, text: cmd, at: Date.now() });
  onRun();
  return true;
}

/* ================= 锁定 ================= */
function lockApp() {
  const el = document.createElement('div');
  el.className = 'lock'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-labelledby', 'lockT');
  el.innerHTML = `<div class="lock-card"><span class="li2">${ic('lock')}</span><h2 id="lockT">ShellDeck 已锁定</h2><span class="d">保险库已关闭。打开的会话保持连接，解锁后可继续使用。</span>
    <form id="lockF"><div class="field" id="lkF"><label class="sr-only" for="lkIn">主密码</label><input class="in" id="lkIn" type="password" placeholder="主密码" autocomplete="current-password"><span class="fe" hidden>${ic('alert')}主密码不对，请再试一次</span></div>
    <button type="button" class="btn pri" id="lkGo">解锁</button></form><span class="dd" style="font-size:11px">示例：输入任意 4 位以上即可解锁</span></div>`;
  document.body.appendChild(el);
  appEl.inert = true;
  const inp = $('#lkIn', el);
  const go = () => {
    const ok = inp.value.length >= 4;
    $('#lkF', el).dataset.invalid = String(!ok); $('.fe', el).hidden = ok;
    if (!ok) { inp.focus(); return; }
    appEl.inert = false; el.remove(); $('#lockBtn').focus(); toast('已解锁');
  };
  $('#lkGo', el).addEventListener('click', go);
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
  $('#lockF', el).addEventListener('submit', (e) => e.preventDefault());
  setTimeout(() => inp.focus(), 50);
}

/* ================= 连接标签页 ================= */
function openConn(cid, focus = true) {
  const c = conn(cid);
  if (!c) return;
  c.lastUsedAt = Date.now();
  const n = views.filter((v) => v.connId === cid).length;
  const render = { ssh: renderShell, redis: renderRedis, mysql: renderSql, pg: renderSql, kafka: renderKafka, nacos: renderNacos, es: renderEs, zk: renderZk }[c.type];
  const v = { id: 'conn-' + Math.random().toString(36).slice(2), kind: c.type, connId: cid, title: c.name, label: n ? `${c.name} (${n + 1})` : undefined, state: 'warn', render };
  addView(v, focus);
  // 模拟连接建立
  setTimeout(() => { v.state = 'ok'; drawTabs(); drawTree(); drawStatus(); v.onConnected?.(); }, 600);
}
function connToolbar(c, extra = '') {
  const env = envOf(c);
  return `<div class="ctool">
    <span class="who">${tyTag(c.type)}<span class="nm od-truncate">${esc(c.name)}</span><span class="tag t-${env.kind}">${esc(env.name)}</span>${c.readOnly ? `<span class="tag t-ro">${ic('eye')}只读</span>` : ''}${c.tls?.enabled ? `<span class="tag t-muted">${ic('lock')}TLS</span>` : ''}<span class="hp">${esc(c.username ? c.username + '@' : '')}${esc(c.host)}:${c.port}</span>${c.jumpChain.length ? `<span class="tag t-muted" title="经 ${esc(c.jumpChain.map((j) => conn(j)?.name).join(' → '))}">${ic('hop')}经跳板</span>` : ''}</span>
    <span class="r">${extra}</span></div>`;
}
const roBar = (c) => c.readOnly ? `<div class="ro-bar">${ic('shield')}<span><b>${envOf(c).kind === 'prod' ? '生产 · ' : ''}只读保护已开</b>：写操作会被拦截，危险命令需输入连接名确认</span></div>` : '';

/* ---------- SSH ---------- */
const FILES = {
  '/data/logs/linglong': [['..', 1], ['archive', 1], ['api.log', 0, '18.4 MB'], ['api.log.2026-11-29', 0, '96.1 MB'], ['gc.log', 0, '2.3 MB'], ['search.log', 0, '41.0 MB']],
  '/data/logs/linglong/archive': [['..', 1], ['api-2026-11.tar.gz', 0, '412 MB']],
};
function renderShell(pane, v) {
  const c = conn(v.connId);
  let side = 'files', showSide = true, rec = false, cwd = '/data/logs/linglong', findOn = false;
  const prompt = `${c.username || 'root'}@${c.name.replace(/[^a-z0-9.-]/gi, '').slice(0, 18)}`;
  let buf = `<span class="m">Last login: ${new Date(NOW - 3 * H).toString().slice(0, 24)} from 172.16.28.9</span>
<span class="m">Connected via ShellDeck · ${esc(c.host)}:${c.port}${c.jumpChain.length ? ' · 经 ' + esc(conn(c.jumpChain[0]).name) : ''}</span>
<span class="p">[${prompt} ~]$</span> systemctl status linglong-api --no-pager
<span class="u">● linglong-api.service</span> - LingLong API Service
   Loaded: loaded (/etc/systemd/system/linglong-api.service; enabled)
   Active: <span class="p">active (running)</span> since Sun 2026-11-30 08:41:12 CST; 1h 8min ago
 Main PID: 24871 (java)
   Memory: 1.2G
<span class="p">[${prompt} ~]$</span> tail -n 4 /data/logs/linglong/api.log
2026-11-30 09:47:01.118 INFO  c.l.s.SearchService - search/sibs pageNo=1 pageSize=8 cost=154ms
2026-11-30 09:47:01.119 INFO  c.l.s.SearchService - result total=0
2026-11-30 09:48:22.402 <span class="w">WARN</span>  c.l.s.DictCache - struct dict miss, reload from db
2026-11-30 09:48:22.977 <span class="e">ERROR</span> c.l.w.Advice - Timeout calling auth-service after 3000ms
`;
  const draw = () => {
    pane.innerHTML = `<div class="conn">
      ${connToolbar(c, `
        <button type="button" class="btn sm${rec ? ' dan' : ''}" data-x="rec" aria-pressed="${rec}">${ic('record')}${rec ? '录制中' : '录制'}</button>
        <button type="button" class="btn sm" data-x="cmds">${ic('cmdlist')}命令库</button>
        <span class="vsep"></span>
        <button type="button" class="ibtn" data-x="find" aria-label="终端内搜索（Ctrl+F）" title="终端内搜索（Ctrl+F）" aria-pressed="${findOn}">${ic('search')}</button>
        <button type="button" class="ibtn" data-x="split" aria-label="在分屏中打开" title="在分屏中打开">${ic('layout-split')}</button>
        <button type="button" class="ibtn" data-x="reconn" aria-label="重新连接" title="重新连接">${ic('refresh')}</button>
        <button type="button" class="ibtn" data-x="side" aria-label="显示或隐藏侧栏" title="显示 / 隐藏文件面板" aria-pressed="${showSide}">${ic('panel')}</button>`)}
      <div style="display:grid;grid-template-rows:auto minmax(0,1fr);min-height:0">${roBar(c) || '<span></span>'}
      <div class="shell${showSide ? '' : ' no-side'}">
        <div class="term-wrap">
          <pre class="term" tabindex="0" aria-label="终端输出，聚焦后直接输入命令，回车执行">${buf}<span class="p">[${prompt} ${cwd === '/data/logs/linglong' ? 'linglong' : '~'}]$</span> <span class="typed"></span><span class="cur"></span></pre>
          ${findOn ? `<div class="term-find" role="search"><label class="sr-only" for="tf-${v.id}">在终端中查找</label><input class="in" id="tf-${v.id}" placeholder="查找" autocomplete="off"><span class="cnt">0/0</span><button type="button" class="ibtn" data-x="fprev" aria-label="上一个（Shift+Enter）">${ic('up')}</button><button type="button" class="ibtn" data-x="fnext" aria-label="下一个（Enter）">${ic('down')}</button><button type="button" class="ibtn" data-x="fclose" aria-label="关闭查找（Esc）">${ic('x')}</button></div>` : ''}
          ${v.state === 'off' ? `<div class="reconn">${ic('alert')}<span>连接已断开 · 4 秒后第 2 次重连，按任意键立即重连</span><button type="button" class="btn sm" data-x="reconn">立即重连</button></div>` : ''}
        </div>
        <div class="sside">
          <div class="subtabs" role="tablist" aria-label="侧栏">${[['files', '文件'], ['monitor', '监控'], ['probe', '探测']].map(([k, l]) => `<button type="button" role="tab" aria-selected="${side === k}" data-side="${k}">${l}</button>`).join('')}</div>
          ${side === 'files' ? sftpView() : side === 'monitor' ? monView() : probeView()}
        </div>
      </div></div></div>`;
    if (findOn) { const fi = $('.term-find input', pane); fi.focus(); fi.addEventListener('input', () => highlight(fi.value)); fi.addEventListener('keydown', (e) => { if (e.key === 'Escape') { findOn = false; draw(); } }); }
    const t = $('.term', pane); t.scrollTop = t.scrollHeight;
  };
  const highlight = (q) => {
    const t = $('.term', pane);
    t.innerHTML = t.innerHTML.replace(/<mark class="hit">(.*?)<\/mark>/g, '$1');
    if (!q) { $('.term-find .cnt', pane).textContent = '0/0'; return; }
    let n = 0;
    const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    t.innerHTML = t.innerHTML.replace(/(^|>)([^<]+)/g, (m, a, txt) => a + txt.replace(re, (x) => { n++; return `<mark class="hit">${x}</mark>`; }));
    $('.term-find .cnt', pane).textContent = n ? `1/${n}` : '无结果';
  };
  const sftpView = () => {
    const list = FILES[cwd] || [['..', 1]];
    return `<div class="sftp">
      <div class="sftp-path"><button type="button" class="ibtn" data-x="follow" aria-label="跟随终端目录" title="跟随终端目录">${ic('link')}</button><label class="sr-only" for="sp-${v.id}">远程路径</label><input class="in" id="sp-${v.id}" value="${esc(cwd)}" spellcheck="false"></div>
      <div class="sftp-acts">
        <button type="button" class="ibtn" data-x="up" aria-label="上传文件" title="上传文件">${ic('upload')}</button>
        <button type="button" class="ibtn" data-x="upd" aria-label="上传文件夹" title="上传文件夹">${ic('folder')}</button>
        <button type="button" class="ibtn" data-x="mkdir" aria-label="新建目录" title="新建目录">${ic('plus')}</button>
        <span class="grow"></span>
        <button type="button" class="ibtn" data-x="ls" aria-label="刷新" title="刷新">${ic('refresh')}</button>
      </div>
      <div class="flist" role="list">${list.map(([n, dir, size]) => `<div class="frow${dir ? ' dir' : ''}" role="listitem" data-f="${esc(n)}" data-dir="${dir}">
        <span class="fi">${ic(dir ? 'folder' : 'file')}</span><span class="fn od-truncate" title="${esc(n)}">${esc(n)}</span><span class="fs">${size || ''}</span>
        ${n === '..' ? '' : `<span class="fa"><button type="button" class="ibtn" data-x="dl" aria-label="下载 ${esc(n)}">${ic('download')}</button><button type="button" class="ibtn" data-x="ed" aria-label="在本地编辑 ${esc(n)}">${ic('edit')}</button><button type="button" class="ibtn dan" data-x="rm" aria-label="删除 ${esc(n)}">${ic('trash')}</button></span>`}
      </div>`).join('')}</div>
      <div class="xfer" id="xf-${v.id}" hidden></div>
    </div>`;
  };
  const monView = () => `<div class="mon">
    ${[['CPU', 37, '4 核'], ['内存', 71, '5.7 / 8 GB'], ['磁盘 /data', 86, '172 / 200 GB'], ['负载', 42, '1.68 · 1.42 · 1.20']].map(([l, p, m]) => `<div class="mon-g"><span class="t">${l}<span class="dd">${m}</span><b class="od-nowrap">${p}%</b></span><span class="bar" role="meter" aria-label="${l} ${p}%" aria-valuenow="${p}" aria-valuemin="0" aria-valuemax="100"><i class="${p > 85 ? 'r' : p > 70 ? 'y' : ''}" style="width:${p}%"></i></span></div>`).join('')}
    <div class="mon-g"><span class="t">网络<span class="dd">↓ 2.1 MB/s · ↑ 340 KB/s</span></span>
      <svg class="spark" viewBox="0 0 280 44" preserveAspectRatio="none" role="img" aria-label="最近 60 秒网络吞吐"><polyline fill="none" stroke="var(--accent)" stroke-width="1.5" points="0,30 20,26 40,32 60,22 80,24 100,14 120,20 140,18 160,28 180,16 200,12 220,22 240,18 260,24 280,20"/><polyline fill="none" stroke="var(--blue)" stroke-width="1.5" points="0,38 20,36 40,38 60,34 80,37 100,33 120,36 140,35 160,38 180,34 200,33 220,36 240,35 260,37 280,36"/></svg></div>
    <div class="card"><div class="card-h"><b>占用最高的进程</b></div><table class="tbl proc"><tr><th>PID</th><th>进程</th><th class="num">CPU</th><th class="num">内存</th></tr>
      ${[[24871, 'java linglong-api', '28.4%', '1.2G'], [1802, 'elasticsearch', '6.1%', '2.1G'], [990, 'redis-server', '0.8%', '310M']].map((r) => `<tr><td>${r[0]}</td><td>${r[1]}</td><td class="num">${r[2]}</td><td class="num">${r[3]}</td></tr>`).join('')}</table></div>
    <span class="dd" style="font-size:11px">每 3 秒采样一次；磁盘超过 85% 标红</span></div>`;
  const probeView = () => `<div class="probe">
    <div class="field"><label class="fl" for="pb-${v.id}">从这台机器探测</label><div style="display:flex;gap:6px"><input class="in mono" id="pb-${v.id}" value="172.16.28.60:3306" spellcheck="false"><button type="button" class="btn pri" data-x="probe">探测</button></div><span class="fh">在远端执行，看看服务器到目标端口通不通</span></div>
    <div id="pbr-${v.id}" class="od-stack" style="--od-gap:4px">
      <div class="pr"><span class="st ok-t">${ic('check')}</span><span class="t">auth-service:8080</span><span class="ms">3 ms</span></div>
      <div class="pr"><span class="st err-t">${ic('x')}</span><span class="t">10.255.60.9:9092</span><span class="ms">超时</span></div>
    </div>
    <button type="button" class="btn sm" data-x="totool">${ic('toolbox')}在工具箱里继续</button></div>`;

  v.toggleSide = () => { showSide = !showSide; draw(); };
  v.reconnect = () => { v.state = 'warn'; drawTabs(); draw(); setTimeout(() => { v.state = 'ok'; buf += `<span class="m">— 已重新连接，回到 ${cwd} —</span>\n`; drawTabs(); drawStatus(); draw(); }, 700); };
  v.onConnected = () => draw();
  let typed = '';
  pane.addEventListener('keydown', (e) => {
    if (!e.target.classList?.contains('term')) return;
    if (v.state === 'off') { v.reconnect(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); findOn = true; draw(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const tEl = $('.typed', pane);
    if (e.key === 'Enter') {
      e.preventDefault();
      const cmd = typed.trim(); typed = ''; tEl.textContent = '';
      const line = `<span class="p">[${prompt} linglong]$</span> ${esc(cmd)}\n`;
      if (!cmd) { buf += line; draw(); $('.term', pane).focus(); return; }
      guard(c, cmd, 'shell', () => { buf += line + fakeOut(cmd); }).then((ran) => {
        if (!ran) buf += line + `<span class="e">ShellDeck: 已拦截（${c.readOnly ? '只读连接' : '未确认'}），命令没有发到服务器</span>\n`;
        draw(); $('.term', pane).focus();
      });
    } else if (e.key === 'Backspace') { e.preventDefault(); typed = typed.slice(0, -1); tEl.textContent = typed; }
    else if (e.key.length === 1) { e.preventDefault(); typed += e.key; tEl.textContent = typed; }
  });
  pane.addEventListener('click', (e) => {
    const b = e.target.closest('[data-x]');
    const s = e.target.closest('[data-side]');
    if (s) { side = s.dataset.side; draw(); return; }
    const row = e.target.closest('.frow');
    if (row && !b && row.dataset.dir === '1') { cwd = row.dataset.f === '..' ? cwd.split('/').slice(0, -1).join('/') || '/' : cwd + '/' + row.dataset.f; draw(); return; }
    if (!b) { if (e.target.closest('.term')) $('.term', pane).focus(); return; }
    const x = b.dataset.x;
    if (x === 'rec') { rec = !rec; draw(); toast(rec ? '开始录制这个会话的日志' : '已停止录制，日志已保存'); }
    else if (x === 'cmds') pickCommand('linux', (body) => { typed = body; draw(); $('.typed', pane).textContent = typed; $('.term', pane).focus(); });
    else if (x === 'find') { findOn = !findOn; draw(); }
    else if (x === 'fclose') { findOn = false; draw(); }
    else if (x === 'fnext' || x === 'fprev') toast('跳到' + (x === 'fnext' ? '下' : '上') + '一处匹配');
    else if (x === 'split') openSplit([c.id]);
    else if (x === 'reconn') v.reconnect();
    else if (x === 'side') v.toggleSide();
    else if (x === 'dl') { const f = row.dataset.f; const xf = $('#xf-' + v.id, pane); xf.hidden = false; xf.innerHTML = `<span class="row">${ic('download')}<span class="od-fill od-truncate">${esc(f)}</span><span class="mono dd">0%</span></span><span class="bar"><i style="transform:scaleX(0)"></i></span>`; let p = 0; const tm = setInterval(() => { p = Math.min(100, p + 20); if (!xf.isConnected) return clearInterval(tm); $('.mono', xf).textContent = p + '%'; $('i', xf).style.transform = `scaleX(${p / 100})`; if (p === 100) { clearInterval(tm); toast(`已下载 ${f}`); setTimeout(() => { if (xf.isConnected) xf.hidden = true; }, 900); } }, 260); }
    else if (x === 'ed') toast(`已在本地编辑器打开 ${row.dataset.f}，保存后自动传回服务器`);
    else if (x === 'rm') guard(c, `rm -rf ${cwd}/${row.dataset.f}`, 'shell', () => { FILES[cwd] = FILES[cwd].filter((r) => r[0] !== row.dataset.f); draw(); toast('已删除'); });
    else if (x === 'probe') { const tgt = $('#pb-' + v.id, pane).value.trim(); const box = $('#pbr-' + v.id, pane); box.insertAdjacentHTML('afterbegin', `<div class="pr"><span class="st ok-t">${ic('check')}</span><span class="t">${esc(tgt)}</span><span class="ms">2 ms</span></div>`); }
    else if (x === 'totool') openToolbox('net', $('#pb-' + v.id, pane)?.value);
    else if (x === 'follow') { cwd = '/data/logs/linglong'; draw(); }
    else toast({ up: '选择要上传的文件，也可以直接拖到文件列表里', upd: '选择要上传的文件夹', mkdir: '在当前目录新建文件夹', ls: '已刷新' }[x] || '');
  });
  draw();
}
function fakeOut(cmd) {
  if (/^ls\b/.test(cmd)) return 'api.log  api.log.2026-11-29  archive  gc.log  search.log\n';
  if (/^pwd\b/.test(cmd)) return '/data/logs/linglong\n';
  if (/^df\b/.test(cmd)) return 'Filesystem      Size  Used Avail Use% Mounted on\n/dev/vdb1       200G  172G   28G  <span class="w">86%</span> /data\n';
  if (/^free\b/.test(cmd)) return '              total        used        free\nMem:           7.8G        5.7G        2.1G\n';
  if (/^(clear)$/.test(cmd)) return '';
  return `<span class="m">（示例输出）${esc(cmd)} 已执行</span>\n`;
}

/* ---------- SQL（MySQL / PostgreSQL） ---------- */
const SQL_TABLES = [['ll_sib_record', 12840], ['ll_struct_dict', 36], ['ll_search_log', 218400], ['ll_user', 412], ['ll_auth_token', 1890]];
const SIB_ROWS = Array.from({ length: 50 }, (_, i) => {
  const id = 12840 - i;
  return [id, ['男', '女', '男', '未知'][i % 4], 'SIB-' + (88000 + id), i % 7 === 0 ? null : ['华东', '华南', '华北'][i % 3], i % 5 === 0 ? 2 : 1, `2026-11-${String(29 - Math.floor(i / 6)).padStart(2, '0')} ${String(17 - (i % 9)).padStart(2, '0')}:${String((i * 7) % 60).padStart(2, '0')}:11`];
});
function renderSql(pane, v) {
  const c = conn(v.connId);
  let table = 'll_sib_record', page = 1, size = 20, edits = {}, editing = null, running = false, lastMs = 38;
  let text = `-- ${c.type === 'pg' ? 'PostgreSQL' : 'MySQL'} · ${c.database || ''}\nselect id, struct_name, sib_no, region, status, created_at\n  from ${table}\n order by id desc\n limit 50;`;
  const cols = ['id', 'struct_name', 'sib_no', 'region', 'status', 'created_at'];
  const draw = () => {
    const total = SIB_ROWS.length, pages = Math.ceil(total / size);
    const rows = SIB_ROWS.slice((page - 1) * size, page * size);
    const nEdits = Object.keys(edits).length;
    pane.innerHTML = `<div class="conn">
      ${connToolbar(c, `<button type="button" class="ibtn" data-x="reload" aria-label="刷新库表" title="刷新库表">${ic('refresh')}</button>`)}
      <div style="display:grid;grid-template-rows:auto minmax(0,1fr);min-height:0">${roBar(c) || '<span></span>'}
      <div class="sql">
        <aside class="dbtree" aria-label="库表">
          <div class="hd"><label class="sr-only" for="dbs-${v.id}">数据库</label><select class="in" id="dbs-${v.id}"><option>${esc(c.database || 'linglong')}</option><option>information_schema</option><option>${c.type === 'pg' ? 'postgres' : 'mysql'}</option></select></div>
          <div class="lst" role="listbox" aria-label="表">${SQL_TABLES.map(([t, n]) => `<button type="button" class="li" role="option" aria-selected="${t === table}" data-tbl="${t}">${ic('table', '')}<span class="k od-truncate">${t}</span><span class="m">${n.toLocaleString()}</span></button>`).join('')}
            <div class="tsec" style="padding-left:10px">视图</div><button type="button" class="li" role="option" aria-selected="false" data-tbl="v_daily_search">${ic('eye')}<span class="k">v_daily_search</span></button>
          </div>
        </aside>
        <div class="sqlmain">
          <div class="qbar">
            <button type="button" class="btn pri sm" data-x="run"${running ? ' aria-busy="true" disabled' : ''}>${ic('play')}${running ? '执行中…' : '执行'}</button>
            <span class="kbd">Ctrl+Enter</span>
            <button type="button" class="btn sm ghost" data-x="fmt">${ic('braces')}格式化</button>
            <button type="button" class="btn sm ghost" data-x="cmds">${ic('cmdlist')}命令库</button>
            <button type="button" class="btn sm ghost" data-x="hist">${ic('history')}历史</button>
            <span style="margin-left:auto" class="hint">只读连接会自动拦截写 SQL</span>
          </div>
          <div class="editor"><div class="gut" aria-hidden="true">${text.split('\n').map((_, i) => `<span>${i + 1}</span>`).join('')}</div><label class="sr-only" for="sq-${v.id}">SQL 编辑器</label><textarea id="sq-${v.id}" spellcheck="false">${esc(text)}</textarea></div>
          <div class="rbar">
            ${running ? `<span>正在执行…</span>` : `<span><b class="pg">${total}</b> 行 · <span class="pg">${lastMs} ms</span></span>`}
            ${nEdits ? `<span class="tag t-ro">${nEdits} 处修改未提交</span>` : `<span class="dd">双击单元格可修改</span>`}
            <span class="r">
              <button type="button" class="btn sm" data-x="prev"${page <= 1 ? ' disabled' : ''} aria-label="上一页">${ic('chev-l')}</button>
              <span class="pg">${page} / ${pages}</span>
              <button type="button" class="btn sm" data-x="next"${page >= pages ? ' disabled' : ''} aria-label="下一页">${ic('chev')}</button>
              <label class="sr-only" for="ps-${v.id}">每页行数</label><select class="in" id="ps-${v.id}" style="width:86px;height:26px">${[20, 50, 100].map((n) => `<option value="${n}"${n === size ? ' selected' : ''}>${n} 行/页</option>`).join('')}</select>
              <button type="button" class="btn sm" data-x="csv">${ic('download')}导出 CSV</button>
              ${nEdits ? `<button type="button" class="btn sm ghost" data-x="revert">撤销修改</button><button type="button" class="btn pri sm" data-x="commit">提交修改…</button>` : ''}
            </span>
          </div>
          <div class="rset">${running ? `<div style="padding:16px;display:grid;gap:8px">${'<div style="height:12px;border-radius:3px;background:var(--bg-4)"></div>'.repeat(6)}</div>` :
            `<table class="tbl"><thead><tr><th class="rn">#</th>${cols.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((r, ri) => `<tr>${`<td class="rn">${(page - 1) * size + ri + 1}</td>`}${r.map((cell, ci) => {
              const key = r[0] + ':' + ci;
              if (editing === key) return `<td class="edit"><input value="${esc(edits[key] ?? cell ?? '')}" data-edit="${key}" aria-label="${cols[ci]}"></td>`;
              const val = key in edits ? edits[key] : cell;
              return `<td class="${key in edits ? 'dirty ' : ''}${ci === 0 || ci === 4 ? 'num' : 'mono'}" data-cell="${key}" title="${esc(val ?? 'NULL')}">${val === null ? '<span class="null">NULL</span>' : esc(val)}</td>`;
            }).join('')}</tr>`).join('')}</tbody></table>`}</div>
        </div>
      </div></div></div>`;
    const ta = $('textarea', pane), gut = $('.gut', pane);
    ta.addEventListener('input', () => { text = ta.value; gut.innerHTML = text.split('\n').map((_, i) => `<span>${i + 1}</span>`).join(''); });
    ta.addEventListener('scroll', () => { gut.scrollTop = ta.scrollTop; });
    ta.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); run(); } });
    $('#ps-' + v.id, pane).addEventListener('change', (e) => { size = +e.target.value; page = 1; draw(); });
    const ei = $('[data-edit]', pane);
    if (ei) { ei.focus(); ei.select(); const commitCell = () => { const k = ei.dataset.edit; const [id, ci] = k.split(':'); const orig = SIB_ROWS.find((r) => String(r[0]) === id)[+ci]; if (ei.value !== String(orig ?? '')) edits[k] = ei.value; else delete edits[k]; editing = null; draw(); }; ei.addEventListener('blur', commitCell); ei.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ei.blur(); } if (e.key === 'Escape') { editing = null; draw(); } }); }
  };
  const run = () => {
    const sql = text.replace(/--.*$/gm, '').trim();
    if (!sql) { toast('先写一条 SQL', 'warn'); return; }
    guard(c, sql, 'sql', () => { running = true; draw(); setTimeout(() => { running = false; lastMs = 20 + Math.round(Math.random() * 60); page = 1; draw(); }, 600); });
  };
  pane.addEventListener('click', (e) => {
    const t = e.target.closest('[data-tbl]');
    if (t) { table = t.dataset.tbl; text = `select *\n  from ${table}\n limit 50;`; edits = {}; draw(); run(); return; }
    const b = e.target.closest('[data-x]');
    if (!b) return;
    const x = b.dataset.x;
    if (x === 'run') run();
    else if (x === 'prev') { page--; draw(); }
    else if (x === 'next') { page++; draw(); }
    else if (x === 'fmt') { text = text.replace(/\s+(from|where|order by|group by|limit|left join|join)\s+/gi, '\n $1 '); draw(); }
    else if (x === 'cmds') pickCommand('sql', (body) => { text = body; draw(); });
    else if (x === 'hist') openPanel('hist');
    else if (x === 'csv') toast(`已导出 ${c.name}.csv（${SIB_ROWS.length} 行）`);
    else if (x === 'reload') toast('已刷新库表');
    else if (x === 'revert') { edits = {}; draw(); }
    else if (x === 'commit') {
      const stmts = Object.entries(edits).map(([k, val]) => { const [id, ci] = k.split(':'); return `update ${table} set ${cols[ci]} = '${String(val).replace(/'/g, "''")}' where id = ${id};`; });
      openDlg({ title: '提交修改', width: 560, body: `<div class="hint">将在 <b>${esc(c.name)}</b> 执行以下 ${stmts.length} 条语句，在一个事务里提交：</div><pre class="codeview" style="background:var(--bg-term);border-radius:6px;max-height:240px;overflow:auto">${esc(stmts.join('\n'))}</pre>`, actions: [{ label: '取消' }, { label: '提交', kind: 'pri', value: true }] })
        .then((ok) => { if (!ok) return; guard(c, stmts[0], 'sql', () => { for (const [k, val] of Object.entries(edits)) { const [id, ci] = k.split(':'); SIB_ROWS.find((r) => String(r[0]) === id)[+ci] = val; } edits = {}; draw(); toast(`已提交 ${stmts.length} 处修改`); }); });
    }
  });
  pane.addEventListener('dblclick', (e) => { const td = e.target.closest('[data-cell]'); if (!td) return; if (c.readOnly) { toast('只读连接不能修改数据', 'err'); return; } editing = td.dataset.cell; draw(); });
  draw();
}

/* ---------- Redis ---------- */
const REDIS_KEYS = [
  { k: 'linglong:dict:struct', t: 'hash', ttl: 3482, size: '1.2 KB', v: [['male', '男'], ['female', '女'], ['unknown', '未知'], ['version', '20261130']] },
  { k: 'linglong:dict:area', t: 'hash', ttl: -1, size: '4.8 KB', v: [['310000', '上海'], ['320000', '江苏'], ['330000', '浙江']] },
  { k: 'linglong:token:ops', t: 'string', ttl: 1790, size: '212 B', v: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJvcHMiLCJleHAiOjE3OTk5OTk5OTl9.Q2x…' },
  { k: 'linglong:search:recent', t: 'list', ttl: -1, size: '3.1 KB', v: ['{"q":"男","at":"09:47"}', '{"q":"华东","at":"09:31"}', '{"q":"SIB-100840","at":"09:12"}'] },
  { k: 'linglong:online:users', t: 'set', ttl: 600, size: '640 B', v: ['ops', 'zhangwei', 'liuyang', 'admin'] },
  { k: 'linglong:rank:hot', t: 'zset', ttl: -1, size: '1.9 KB', v: [['男', 1284], ['华东', 902], ['SIB-100840', 211]] },
  { k: 'linglong:lock:reindex', t: 'string', ttl: 28, size: '18 B', v: 'node-2:24871' },
  { k: 'session:7f3c91ab20c6', t: 'string', ttl: 86012, size: '1.4 KB', v: '{"uid":12,"name":"ops","roles":["admin"]}' },
];
function renderRedis(pane, v) {
  const c = conn(v.connId);
  let q = 'linglong:*', type = 'all', sel = REDIS_KEYS[0].k, outOpen = true;
  let out = `<span class="m">已连接 ${esc(c.host)}:${c.port} · Redis 7.2 · db0${c.tls?.enabled ? ' · TLS' : ''}</span>\n`;
  const draw = () => {
    const keys = REDIS_KEYS.filter((x) => (type === 'all' || x.t === type) && (!q || new RegExp('^' + q.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$').test(x.k)));
    const cur = REDIS_KEYS.find((x) => x.k === sel);
    pane.innerHTML = `<div class="conn">
      ${connToolbar(c, `<button type="button" class="btn pri sm" data-x="new">${ic('plus')}新建 Key</button><button type="button" class="btn sm" data-x="cmds">${ic('cmdlist')}命令库</button>`)}
      <div style="display:grid;grid-template-rows:auto minmax(0,1fr) ${outOpen ? 'minmax(150px,32%)' : 'auto'};min-height:0">${roBar(c) || '<span></span>'}
      <div class="brw">
        <aside class="brw-l" aria-label="Key 列表">
          <div class="hd"><div class="searchbox">${ic('search')}<label class="sr-only" for="rq-${v.id}">按模式匹配 Key</label><input class="in mono" id="rq-${v.id}" value="${esc(q)}" spellcheck="false" placeholder="匹配模式，如 user:*"></div></div>
          <div class="fl" role="group" aria-label="按类型筛选">${[['all', '全部'], ['string', 'string'], ['hash', 'hash'], ['list', 'list'], ['set', 'set'], ['zset', 'zset']].map(([k, l]) => `<button type="button" class="chip" data-type="${k}" aria-pressed="${type === k}">${l}</button>`).join('')}</div>
          <div class="lst" role="listbox" aria-label="Key">${keys.length ? keys.map((x) => `<button type="button" class="li" role="option" aria-selected="${x.k === sel}" data-key="${esc(x.k)}"><span class="rt rt-${x.t}">${x.t}</span><span class="k od-truncate" title="${esc(x.k)}">${esc(x.k)}</span><span class="m">${x.ttl < 0 ? '' : fmtTtl(x.ttl)}</span></button>`).join('') : `<div class="empty" style="min-height:160px"><b>没有匹配的 Key</b><span class="d">换个模式试试，比如 *dict*</span></div>`}</div>
          <div class="ft"><span>已扫描 <b class="mono">${keys.length}</b> / 1,842</span><button type="button" class="btn sm" style="margin-left:auto" data-x="more">继续扫描</button></div>
        </aside>
        <div class="brw-r">${cur ? keyDetail(cur) : `<div class="empty"><span class="ei">${ic('key')}</span><b>选一个 Key</b><span class="d">左侧按模式扫描，SCAN 分批进行，不会卡住线上 Redis</span></div>`}</div>
      </div>
      <div class="cmdout">
        <div class="oh">${ic('terminal')}命令<button type="button" class="btn sm ghost" style="margin-left:auto" data-x="out">${outOpen ? '收起' : '展开'}</button></div>
        ${outOpen ? `<pre class="ob" aria-live="polite">${out}</pre><div class="oi"><span class="pr">${esc(c.host)}:${c.port}&gt;</span><label class="sr-only" for="rc-${v.id}">Redis 命令</label><input id="rc-${v.id}" autocomplete="off" spellcheck="false" placeholder="输入命令，回车执行；空输入框按 / 打开命令库"></div>` : ''}
      </div></div></div>`;
    const qi = $('#rq-' + v.id, pane);
    qi.addEventListener('keydown', (e) => { if (e.key === 'Enter') { q = qi.value.trim(); draw(); $('#rq-' + v.id, pane).focus(); } });
    const ci = $('#rc-' + v.id, pane);
    if (ci) ci.addEventListener('keydown', (e) => {
      if (e.key === '/' && !ci.value) { e.preventDefault(); pickCommand('redis', (b) => { ci.value = b; ci.focus(); }); return; }
      if (e.key !== 'Enter' || !ci.value.trim()) return;
      const cmd = ci.value.trim();
      guard(c, cmd, 'redis', () => { out += `<span class="p">&gt;</span> ${esc(cmd)}\n${redisOut(cmd)}\n`; }).then((ok) => { if (!ok) out += `<span class="p">&gt;</span> ${esc(cmd)}\n<span class="e">(已拦截)</span>\n`; draw(); const n = $('#rc-' + v.id, pane); n?.focus(); const ob = $('.ob', pane); if (ob) ob.scrollTop = ob.scrollHeight; });
    });
  };
  const keyDetail = (x) => `
    <div class="dh"><span class="rt rt-${x.t}">${x.t}</span><span class="k">${esc(x.k)}</span>
      <span class="meta"><span>TTL <b>${x.ttl < 0 ? '永久' : fmtTtl(x.ttl)}</b></span><span>大小 <b>${x.size}</b></span>${Array.isArray(x.v) ? `<span>元素 <b>${x.v.length}</b></span>` : ''}</span>
      <span class="r"><button type="button" class="btn sm" data-x="ttl">${ic('clock')}设置 TTL</button><button type="button" class="btn sm" data-x="copyk">${ic('copy')}复制</button><button type="button" class="btn sm dan" data-x="del">${ic('trash')}删除</button></span></div>
    <span></span>
    <div class="db">${x.t === 'string' ? `<div class="db pad" style="display:grid;gap:8px"><div class="seg" role="group" aria-label="查看方式"><button type="button" aria-pressed="true">文本</button><button type="button" aria-pressed="false">JSON</button><button type="button" aria-pressed="false">Hex</button></div><textarea class="in" rows="8" aria-label="值">${esc(x.v)}</textarea><div style="display:flex;justify-content:flex-end"><button type="button" class="btn pri sm" data-x="save">保存</button></div></div>` :
      x.t === 'hash' ? `<table class="tbl"><thead><tr><th>field</th><th>value</th><th></th></tr></thead><tbody>${x.v.map(([f, val]) => `<tr><td class="mono">${esc(f)}</td><td class="mono">${esc(val)}</td><td class="acts"><button type="button" class="ibtn" aria-label="编辑 ${esc(f)}" data-x="ed">${ic('edit')}</button><button type="button" class="ibtn dan" aria-label="删除 ${esc(f)}" data-x="hdel">${ic('trash')}</button></td></tr>`).join('')}</tbody></table><div style="padding:8px 16px"><button type="button" class="btn sm" data-x="add">${ic('plus')}添加字段</button></div>` :
      x.t === 'zset' ? `<table class="tbl"><thead><tr><th>member</th><th class="num">score</th><th></th></tr></thead><tbody>${x.v.map(([m, s]) => `<tr><td class="mono">${esc(m)}</td><td class="num">${s}</td><td class="acts"><button type="button" class="ibtn dan" aria-label="删除 ${esc(m)}" data-x="hdel">${ic('trash')}</button></td></tr>`).join('')}</tbody></table>` :
      `<table class="tbl"><thead><tr><th class="rn">#</th><th>value</th><th></th></tr></thead><tbody>${x.v.map((val, i) => `<tr><td class="rn">${i}</td><td class="mono">${esc(val)}</td><td class="acts"><button type="button" class="ibtn dan" aria-label="删除第 ${i} 个" data-x="hdel">${ic('trash')}</button></td></tr>`).join('')}</tbody></table><div style="padding:8px 16px;display:flex;gap:6px"><button type="button" class="btn sm" data-x="add">${ic('plus')}${x.t === 'list' ? '加到开头' : '添加成员'}</button>${x.t === 'list' ? `<button type="button" class="btn sm" data-x="add">${ic('plus')}加到末尾</button>` : ''}</div>`}</div>`;
  pane.addEventListener('click', (e) => {
    const k = e.target.closest('[data-key]');
    if (k) { sel = k.dataset.key; draw(); return; }
    const t = e.target.closest('[data-type]');
    if (t) { type = t.dataset.type; draw(); return; }
    const b = e.target.closest('[data-x]');
    if (!b) return;
    const x = b.dataset.x, cur = REDIS_KEYS.find((r) => r.k === sel);
    if (x === 'out') { outOpen = !outOpen; draw(); }
    else if (x === 'del') guard(c, `DEL ${sel}`, 'redis', () => { REDIS_KEYS.splice(REDIS_KEYS.indexOf(cur), 1); sel = REDIS_KEYS[0]?.k; draw(); toast('已删除'); });
    else if (x === 'hdel' || x === 'save' || x === 'add' || x === 'ed') guard(c, `${cur.t === 'hash' ? 'HSET' : 'SET'} ${sel}`, 'redis', () => toast('已写入'));
    else if (x === 'ttl') guard(c, `EXPIRE ${sel} 3600`, 'redis', () => { cur.ttl = 3600; draw(); toast('TTL 已设为 1 小时'); });
    else if (x === 'copyk') copy(sel, '已复制 Key');
    else if (x === 'cmds') pickCommand('redis', (b2) => { const ci = $('#rc-' + v.id, pane); if (ci) { ci.value = b2; ci.focus(); } });
    else if (x === 'new') toast('新建 Key：选类型（string / hash / list / set / zset），填名称和值，可设 TTL');
    else if (x === 'more') toast('已扫完匹配的 Key');
  });
  draw();
}
const fmtTtl = (s) => s < 60 ? `${s}s` : s < 3600 ? `${Math.round(s / 60)}m` : s < 86400 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86400)}d`;
function redisOut(cmd) {
  const [op, key] = cmd.split(/\s+/);
  const k = REDIS_KEYS.find((x) => x.k === key);
  if (/^ttl$/i.test(op)) return `(integer) ${k ? k.ttl : -2}`;
  if (/^type$/i.test(op)) return k ? k.t : 'none';
  if (/^get$/i.test(op)) return k && k.t === 'string' ? `"${esc(k.v)}"` : '(nil)';
  if (/^ping$/i.test(op)) return 'PONG';
  if (/^dbsize$/i.test(op)) return '(integer) 1842';
  if (/^info$/i.test(op)) return '# Server\nredis_version:7.2.4\nuptime_in_days:41\n# Keyspace\ndb0:keys=1842,expires=640';
  return 'OK';
}

/* ---------- Kafka ---------- */
const TOPICS = [['ll-search-events', 6, 3, '1.8M'], ['ll-sib-sync', 3, 3, '420K'], ['ll-audit-log', 12, 2, '9.4M'], ['__consumer_offsets', 50, 3, '—']];
const GROUPS_K = [['ll-search-indexer', 'Stable', 4, 0], ['ll-sib-consumer', 'Stable', 2, 1840], ['ll-audit-archiver', 'Empty', 0, 412600]];
function renderKafka(pane, v) {
  const c = conn(v.connId);
  let mode = 'topic', sel = TOPICS[0][0], sub = 'parts', gsel = GROUPS_K[0][0], gsub = 'lag', q = '';
  const draw = () => {
    const list = mode === 'topic' ? TOPICS.filter((t) => !q || t[0].includes(q)) : GROUPS_K.filter((g) => !q || g[0].includes(q));
    pane.innerHTML = `<div class="conn">${connToolbar(c, `<span class="dd" style="font-size:11px">brokers 3 · Kafka 3.6</span><button type="button" class="ibtn" data-x="ref" aria-label="刷新">${ic('refresh')}</button>`)}
      <div class="brw">
        <aside class="brw-l"><div class="hd"><div class="seg" role="group" aria-label="切换列表"><button type="button" data-mode="topic" aria-pressed="${mode === 'topic'}">主题</button><button type="button" data-mode="group" aria-pressed="${mode === 'group'}">消费组</button></div></div>
          <div class="fl" style="padding-top:0"><div class="searchbox" style="inline-size:100%">${ic('search')}<label class="sr-only" for="kq-${v.id}">筛选</label><input class="in" id="kq-${v.id}" value="${esc(q)}" placeholder="筛选${mode === 'topic' ? '主题' : '消费组'}"></div></div>
          <div class="lst" role="listbox">${list.map((r) => mode === 'topic' ? `<button type="button" class="li" role="option" aria-selected="${r[0] === sel}" data-t="${r[0]}">${ic('stream', '')}<span class="k od-truncate">${r[0]}</span><span class="m">${r[1]} 分区</span></button>` : `<button type="button" class="li" role="option" aria-selected="${r[0] === gsel}" data-g="${r[0]}">${ic('group')}<span class="k od-truncate">${r[0]}</span><span class="m${r[3] > 10000 ? ' exp-bad' : r[3] ? ' exp-warn' : ''}">${r[3] ? '积压 ' + r[3].toLocaleString() : '无积压'}</span></button>`).join('')}</div>
          <div class="ft">${mode === 'topic' ? `${TOPICS.length} 个主题` : `${GROUPS_K.length} 个消费组`}</div></aside>
        <div class="brw-r">${mode === 'topic' ? topicView() : groupView()}</div>
      </div></div>`;
    $('#kq-' + v.id, pane).addEventListener('input', (e) => { q = e.target.value.trim(); const pos = e.target.selectionStart; draw(); const n = $('#kq-' + v.id, pane); n.focus(); n.setSelectionRange(pos, pos); });
  };
  const topicView = () => {
    const t = TOPICS.find((x) => x[0] === sel);
    return `<div class="dh"><span class="k">${t[0]}</span><span class="meta"><span>分区 <b>${t[1]}</b></span><span>副本 <b>${t[2]}</b></span><span>消息 <b>${t[3]}</b></span></span></div>
      <div class="subtabs" role="tablist">${[['parts', '分区'], ['msgs', '消息浏览'], ['config', '配置']].map(([k, l]) => `<button type="button" role="tab" aria-selected="${sub === k}" data-sub="${k}">${l}</button>`).join('')}</div>
      <div class="db">${sub === 'parts' ? `<table class="tbl"><thead><tr><th>分区</th><th>Leader</th><th>副本</th><th>ISR</th><th class="num">起始 offset</th><th class="num">最新 offset</th></tr></thead><tbody>${Array.from({ length: t[1] > 6 ? 6 : t[1] }, (_, i) => `<tr><td class="num" style="text-align:left">${i}</td><td class="mono">broker-${(i % 3) + 1}</td><td class="mono">${[1, 2, 3].slice(0, t[2]).join(', ')}</td><td>${i === 4 ? `<span class="tag t-ro">${ic('alert')}2/3</span>` : '<span class="ok-t">完整</span>'}</td><td class="num">${(1200 * i).toLocaleString()}</td><td class="num">${(18420 + i * 977).toLocaleString()}</td></tr>`).join('')}</tbody></table>` :
        sub === 'msgs' ? `<div class="db pad" style="display:grid;gap:10px"><div style="display:flex;gap:8px;flex-wrap:wrap;align-items:end">
            <div class="field" style="width:110px"><label class="fl" for="kp-${v.id}">分区</label><select class="in" id="kp-${v.id}">${Array.from({ length: Math.min(t[1], 6) }, (_, i) => `<option>${i}</option>`).join('')}</select></div>
            <div class="field" style="width:140px"><label class="fl" for="ko-${v.id}">起始 offset</label><input class="in mono" id="ko-${v.id}" value="18420"></div>
            <div class="field" style="width:100px"><label class="fl" for="kn-${v.id}">条数</label><input class="in mono" id="kn-${v.id}" value="50"></div>
            <button type="button" class="btn pri" data-x="read">读取</button><button type="button" class="btn" data-x="send">${ic('send')}发送消息</button></div>
          <table class="tbl"><thead><tr><th class="num" style="text-align:left">offset</th><th>时间</th><th>key</th><th>value</th></tr></thead><tbody>${[0, 1, 2, 3, 4].map((i) => `<tr><td class="num" style="text-align:left">${18420 + i}</td><td class="mono">11-30 09:4${i}:0${i}</td><td class="mono">sib-${100840 - i}</td><td class="mono od-truncate" style="max-width:420px">{"op":"index","id":${12840 - i},"struct":"${['男', '女'][i % 2]}","region":"华东"}</td></tr>`).join('')}</tbody></table></div>` :
        `<table class="tbl"><thead><tr><th>配置项</th><th>值</th><th>来源</th></tr></thead><tbody>${[['retention.ms', '604800000', '默认'], ['cleanup.policy', 'delete', '默认'], ['min.insync.replicas', '2', '主题覆盖'], ['max.message.bytes', '1048588', '默认']].map((r) => `<tr><td class="mono">${r[0]}</td><td class="mono">${r[1]}</td><td>${r[2] === '默认' ? '<span class="dd">默认</span>' : `<span class="tag t-muted">${r[2]}</span>`}</td></tr>`).join('')}</tbody></table>`}</div>`;
  };
  const groupView = () => {
    const g = GROUPS_K.find((x) => x[0] === gsel);
    const lags = g[3] ? [g[3] * .5, g[3] * .3, g[3] * .2].map(Math.round) : [0, 0, 0];
    const mx = Math.max(...lags, 1);
    return `<div class="dh"><span class="k">${g[0]}</span><span class="meta"><span>状态 <b>${g[1] === 'Stable' ? '稳定' : '无成员'}</b></span><span>成员 <b>${g[2]}</b></span><span>总积压 <b class="${g[3] > 10000 ? 'exp-bad' : g[3] ? 'exp-warn' : ''}">${g[3].toLocaleString()}</b></span></span><span class="r"><button type="button" class="btn sm" data-x="reset">重置 offset…</button></span></div>
      <div class="subtabs" role="tablist">${[['lag', '消费积压'], ['members', '成员']].map(([k, l]) => `<button type="button" role="tab" aria-selected="${gsub === k}" data-gsub="${k}">${l}</button>`).join('')}</div>
      <div class="db">${gsub === 'lag' ? `<table class="tbl"><thead><tr><th>主题</th><th>分区</th><th class="num">已提交</th><th class="num">最新</th><th style="width:40%">积压</th></tr></thead><tbody>${lags.map((l, i) => `<tr><td class="mono">ll-search-events</td><td>${i}</td><td class="num">${(18420 - l).toLocaleString()}</td><td class="num">${(18420).toLocaleString()}</td><td><div class="lagbar"><span class="b"><i class="${l > 5000 ? 'r' : l ? 'y' : ''}" style="width:${(l / mx) * 100}%"></i></span><span class="v">${l.toLocaleString()}</span></div></td></tr>`).join('')}</tbody></table>` :
        g[2] ? `<table class="tbl"><thead><tr><th>成员 ID</th><th>客户端</th><th>主机</th><th>分配的分区</th></tr></thead><tbody>${Array.from({ length: g[2] }, (_, i) => `<tr><td class="mono od-truncate" style="max-width:220px">consumer-${i + 1}-7f3c91ab</td><td class="mono">indexer-${i + 1}</td><td class="mono">/172.16.28.${131 + i}</td><td class="mono">${i * 2}, ${i * 2 + 1}</td></tr>`).join('')}</tbody></table>` : `<div class="empty"><b>这个消费组当前没有成员</b><span class="d">没有消费者在线时积压会一直增长</span></div>`}</div>`;
  };
  pane.addEventListener('click', (e) => {
    const m = e.target.closest('[data-mode]'); if (m) { mode = m.dataset.mode; q = ''; draw(); return; }
    const t = e.target.closest('[data-t]'); if (t) { sel = t.dataset.t; draw(); return; }
    const g = e.target.closest('[data-g]'); if (g) { gsel = g.dataset.g; draw(); return; }
    const s = e.target.closest('[data-sub]'); if (s) { sub = s.dataset.sub; draw(); return; }
    const gs = e.target.closest('[data-gsub]'); if (gs) { gsub = gs.dataset.gsub; draw(); return; }
    const b = e.target.closest('[data-x]'); if (!b) return;
    if (b.dataset.x === 'read') { DATA.history.unshift({ id: 'h' + Date.now(), connId: c.id, kind: 'kafka', text: `读取 ${sel} 分区 ${$('#kp-' + v.id, pane).value}，offset ${$('#ko-' + v.id, pane).value} 起 ${$('#kn-' + v.id, pane).value} 条`, at: Date.now() }); toast('已读取 50 条消息'); }
    else if (b.dataset.x === 'send') guard(c, `send ${sel}`, 'kafka', () => toast('消息已发送'));
    else if (b.dataset.x === 'reset') guard(c, `reset offsets ${gsel}`, 'kafka', () => toast('选择重置到：最早 / 最新 / 指定时间 / 指定 offset'));
    else toast('已刷新');
  });
  draw();
}

/* ---------- Nacos ---------- */
const NACOS = [
  { id: 'linglong-api.yaml', group: 'DEFAULT_GROUP', ns: 'dev', fmt: 'yaml', md5: 'a71c02be', body: 'server:\n  port: 10002\nlinglong:\n  search:\n    page-size: 8\n    timeout-ms: 3000\n  auth:\n    url: http://auth-service:8080\n' },
  { id: 'linglong-search.properties', group: 'DEFAULT_GROUP', ns: 'dev', fmt: 'properties', md5: '3d4eff10', body: 'search.es.hosts=172.16.28.131:9200\nsearch.index=ll_sib_v3\nsearch.max-window=10000\n' },
  { id: 'common-redis.yaml', group: 'COMMON', ns: 'dev', fmt: 'yaml', md5: '9fk2q1lw', body: 'spring:\n  redis:\n    host: 172.16.28.131\n    port: 6379\n    database: 0\n' },
];
function renderNacos(pane, v) {
  const c = conn(v.connId);
  let sel = NACOS[0].id, sub = 'edit', draft = null;
  const draw = () => {
    const cfg = NACOS.find((x) => x.id === sel);
    const dirty = draft !== null && draft !== cfg.body;
    pane.innerHTML = `<div class="conn">${connToolbar(c, `<label class="sr-only" for="ns-${v.id}">命名空间</label><select class="in" id="ns-${v.id}" style="width:140px;height:26px"><option>dev</option><option>test</option><option>public</option></select><button type="button" class="btn sm" data-x="new">${ic('plus')}新建配置</button>`)}
      <div class="brw">
        <aside class="brw-l"><div class="hd"><div class="searchbox">${ic('search')}<label class="sr-only" for="nq-${v.id}">搜索 Data ID</label><input class="in" id="nq-${v.id}" placeholder="搜索 Data ID / Group"></div></div><span></span>
          <div class="lst" role="listbox">${NACOS.map((x) => `<button type="button" class="li" role="option" aria-selected="${x.id === sel}" data-cfg="${x.id}">${ic('file')}<span class="k od-truncate">${x.id}</span><span class="m">${x.group === 'DEFAULT_GROUP' ? '' : x.group}</span></button>`).join('')}</div>
          <div class="ft">${NACOS.length} 个配置 · 命名空间 dev</div></aside>
        <div class="brw-r">
          <div class="dh"><span class="k">${cfg.id}</span><span class="meta"><span>Group <b>${cfg.group}</b></span><span>格式 <b>${cfg.fmt}</b></span><span>MD5 <b>${cfg.md5}</b></span></span>
            <span class="r">${dirty ? `<button type="button" class="btn sm ghost" data-x="discard">放弃修改</button>` : ''}<button type="button" class="btn pri sm" data-x="pub"${dirty ? '' : ' disabled'}>${ic('upload')}发布</button></span></div>
          <div class="subtabs" role="tablist">${[['edit', '编辑'], ['diff', '发布前对比'], ['history', '历史版本'], ['listeners', '监听者']].map(([k, l]) => `<button type="button" role="tab" aria-selected="${sub === k}" data-sub="${k}">${l}${k === 'diff' && dirty ? '<span class="dot-dirty" aria-label="有未发布修改"></span>' : ''}</button>`).join('')}</div>
          <div class="db">${sub === 'edit' ? `<div class="editor" style="height:100%"><div class="gut" aria-hidden="true">${(draft ?? cfg.body).split('\n').map((_, i) => `<span>${i + 1}</span>`).join('')}</div><label class="sr-only" for="nb-${v.id}">配置内容</label><textarea id="nb-${v.id}" spellcheck="false">${esc(draft ?? cfg.body)}</textarea></div>` :
            sub === 'diff' ? (dirty ? `<div class="diffview" style="padding:8px 0">${lineDiff(cfg.body, draft)}</div>` : `<div class="empty"><b>没有未发布的修改</b><span class="d">在「编辑」里改动后，这里会逐行显示和线上版本的差异</span></div>`) :
            sub === 'history' ? `<table class="tbl"><thead><tr><th>版本时间</th><th>操作人</th><th>操作</th><th></th></tr></thead><tbody>${[['11-29 18:20', 'zhangwei', '更新'], ['11-21 10:02', 'ops', '更新'], ['10-30 15:47', 'ops', '新建']].map((r) => `<tr><td class="mono">${r[0]}</td><td>${r[1]}</td><td>${r[2]}</td><td class="acts"><button type="button" class="btn sm" data-x="cmp">对比</button><button type="button" class="btn sm" data-x="rollback">回滚到此版本</button></td></tr>`).join('')}</tbody></table>` :
            `<table class="tbl"><thead><tr><th>客户端 IP</th><th>MD5</th><th>状态</th></tr></thead><tbody>${[['172.16.28.131', cfg.md5, 1], ['172.16.28.132', cfg.md5, 1], ['172.16.28.140', 'e01d77aa', 0]].map((r) => `<tr><td class="mono">${r[0]}</td><td class="mono">${r[1]}</td><td>${r[2] ? '<span class="ok-t">已是最新</span>' : `<span class="exp-warn">${ic('alert')} 未拉到最新</span>`}</td></tr>`).join('')}</tbody></table>`}</div>
        </div></div></div>`;
    const ta = $('#nb-' + v.id, pane);
    if (ta) ta.addEventListener('input', () => { draft = ta.value; const tab = $('[data-sub="diff"]', pane); if (!$('.dot-dirty', tab) && draft !== cfg.body) tab.insertAdjacentHTML('beforeend', '<span class="dot-dirty" aria-label="有未发布修改"></span>'); $('[data-x="pub"]', pane).disabled = draft === cfg.body; $('.gut', pane).innerHTML = draft.split('\n').map((_, i) => `<span>${i + 1}</span>`).join(''); });
  };
  pane.addEventListener('click', (e) => {
    const f = e.target.closest('[data-cfg]'); if (f) { sel = f.dataset.cfg; draft = null; sub = 'edit'; draw(); return; }
    const s = e.target.closest('[data-sub]'); if (s) { sub = s.dataset.sub; draw(); return; }
    const b = e.target.closest('[data-x]'); if (!b) return;
    const cfg = NACOS.find((x) => x.id === sel);
    if (b.dataset.x === 'pub') { if (sub !== 'diff') { sub = 'diff'; draw(); toast('先看一眼差异，再点「发布」', 'warn'); return; } guard(c, `publish ${sel}`, 'nacos', () => { cfg.body = draft; draft = null; cfg.md5 = Math.random().toString(16).slice(2, 10); sub = 'edit'; draw(); toast('已发布，监听者会在几秒内拉到新配置'); }); }
    else if (b.dataset.x === 'discard') { draft = null; draw(); }
    else if (b.dataset.x === 'rollback') guard(c, `rollback ${sel}`, 'nacos', () => toast('已回滚'));
    else if (b.dataset.x === 'cmp') { sub = 'diff'; draw(); }
    else toast('新建配置：填 Data ID、Group 和格式');
  });
  draw();
}
function lineDiff(a, b) {
  const A = a.split('\n'), B = b.split('\n'), out = [];
  const n = Math.max(A.length, B.length);
  for (let i = 0; i < n; i++) {
    if (A[i] === B[i]) out.push(`<div>  ${esc(A[i] ?? '')}</div>`);
    else { if (A[i] !== undefined) out.push(`<div class="del">- ${esc(A[i])}</div>`); if (B[i] !== undefined) out.push(`<div class="add">+ ${esc(B[i])}</div>`); }
  }
  return out.join('');
}

/* ---------- Elasticsearch ---------- */
function renderEs(pane, v) {
  const c = conn(v.connId);
  let sub = 'indices', q = 'GET ll_sib_v3/_search\n{\n  "query": { "match": { "struct": "男" } },\n  "size": 5\n}', res = null;
  const IDX = [['ll_sib_v3', 'green', 3, 1, '128,402', '412 MB'], ['ll_sib_v2', 'yellow', 3, 1, '118,990', '388 MB'], ['ll_search_log-2026.11', 'green', 1, 1, '2,184,000', '1.9 GB'], ['.kibana_1', 'green', 1, 0, '42', '96 KB']];
  const draw = () => {
    pane.innerHTML = `<div class="conn">${connToolbar(c, `<span class="health yellow">集群 yellow</span><span class="dd" style="font-size:11px">3 节点 · 8.11</span>`)}
      <div style="display:grid;grid-template-rows:auto minmax(0,1fr) minmax(200px,42%);min-height:0">
        <div class="subtabs" role="tablist">${[['indices', '索引'], ['shards', '分片'], ['nodes', '节点']].map(([k, l]) => `<button type="button" role="tab" aria-selected="${sub === k}" data-sub="${k}">${l}</button>`).join('')}</div>
        <div style="overflow:auto;min-height:0">${sub === 'indices' ? `<table class="tbl"><thead><tr><th>健康</th><th>索引</th><th class="num">主分片</th><th class="num">副本</th><th class="num">文档数</th><th class="num">大小</th><th></th></tr></thead><tbody>${IDX.map((r) => `<tr><td><span class="health ${r[1]}">${r[1]}</span></td><td class="mono">${r[0]}</td><td class="num">${r[2]}</td><td class="num">${r[3]}</td><td class="num">${r[4]}</td><td class="num">${r[5]}</td><td class="acts"><button type="button" class="btn sm" data-q="${r[0]}">查询</button><button type="button" class="btn sm" data-x="map">Mapping</button></td></tr>`).join('')}</tbody></table>` :
          sub === 'shards' ? `<table class="tbl"><thead><tr><th>索引</th><th>分片</th><th>主/副</th><th>状态</th><th>节点</th></tr></thead><tbody>${[['ll_sib_v2', 0, 'p', 'STARTED', 'es-node-1'], ['ll_sib_v2', 0, 'r', 'UNASSIGNED', '—'], ['ll_sib_v3', 0, 'p', 'STARTED', 'es-node-2'], ['ll_sib_v3', 0, 'r', 'STARTED', 'es-node-3']].map((r) => `<tr><td class="mono">${r[0]}</td><td>${r[1]}</td><td>${r[2] === 'p' ? '主' : '副本'}</td><td>${r[3] === 'STARTED' ? '<span class="ok-t">STARTED</span>' : `<span class="exp-warn">${ic('alert')} 未分配</span>`}</td><td class="mono">${r[4]}</td></tr>`).join('')}</tbody></table>` :
          `<table class="tbl"><thead><tr><th>节点</th><th>角色</th><th class="num">堆内存</th><th class="num">磁盘</th><th class="num">CPU</th></tr></thead><tbody>${[['es-node-1', 'master · data', '61%', '58%', '12%'], ['es-node-2', 'data', '72%', '64%', '18%'], ['es-node-3', 'data', '55%', '91%', '9%']].map((r) => `<tr><td class="mono">${r[0]}</td><td>${r[1]}</td><td class="num">${r[2]}</td><td class="num${parseInt(r[3]) > 85 ? ' exp-bad' : ''}">${r[3]}</td><td class="num">${r[4]}</td></tr>`).join('')}</tbody></table>`}</div>
        <div class="cmdout" style="grid-template-rows:auto minmax(0,1fr)"><div class="oh">${ic('code-x')}查询<button type="button" class="btn pri sm" style="margin-left:auto" data-x="run">${ic('play')}执行</button><span class="kbd">Ctrl+Enter</span></div>
          <div style="display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:1px;background:var(--line);min-height:0"><label class="sr-only" for="eq-${v.id}">查询语句</label><textarea id="eq-${v.id}" class="in" style="border:0;border-radius:0;resize:none;background:var(--bg-term);min-height:0" spellcheck="false">${esc(q)}</textarea><pre class="codeview" style="background:var(--bg-term);overflow:auto">${res ?? '<span class="c">// 结果显示在这里</span>'}</pre></div></div>
      </div></div>`;
    const ta = $('#eq-' + v.id, pane);
    ta.addEventListener('input', () => { q = ta.value; });
    ta.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); run(); } });
  };
  const run = () => guard(c, q.split('\n')[0], 'es', () => { res = `{\n  <span class="k">"took"</span>: <span class="n">14</span>,\n  <span class="k">"hits"</span>: {\n    <span class="k">"total"</span>: { <span class="k">"value"</span>: <span class="n">64201</span> },\n    <span class="k">"hits"</span>: [\n      { <span class="k">"_id"</span>: <span class="s">"12840"</span>, <span class="k">"_source"</span>: { <span class="k">"struct"</span>: <span class="s">"男"</span>, <span class="k">"region"</span>: <span class="s">"华东"</span> } },\n      { <span class="k">"_id"</span>: <span class="s">"12838"</span>, <span class="k">"_source"</span>: { <span class="k">"struct"</span>: <span class="s">"男"</span>, <span class="k">"region"</span>: <span class="s">"华北"</span> } }\n    ]\n  }\n}`; draw(); });
  pane.addEventListener('click', (e) => {
    const s = e.target.closest('[data-sub]'); if (s) { sub = s.dataset.sub; draw(); return; }
    const qq = e.target.closest('[data-q]'); if (qq) { q = `GET ${qq.dataset.q}/_search\n{\n  "query": { "match_all": {} },\n  "size": 10\n}`; draw(); $('#eq-' + v.id, pane).focus(); return; }
    const b = e.target.closest('[data-x]'); if (!b) return;
    if (b.dataset.x === 'run') run(); else toast('Mapping：字段名、类型、分词器，可以挑字段拼查询');
  });
  draw();
}

/* ---------- ZooKeeper ---------- */
const ZK_TREE = { '/': ['linglong', 'dubbo', 'zookeeper'], '/linglong': ['config', 'leader', 'workers'], '/linglong/config': ['search', 'auth'], '/linglong/workers': ['node-1', 'node-2', 'node-3'], '/dubbo': ['com.linglong.SearchService'] };
const ZK_DATA = { '/linglong/config/search': '{"pageSize":8,"timeoutMs":3000,"index":"ll_sib_v3"}', '/linglong/config/auth': 'auth.url=http://auth-service:8080\nauth.cache.ttl=600', '/linglong/leader': 'node-2:24871' };
function renderZk(pane, v) {
  const c = conn(v.connId);
  let path = '/linglong/config/search', sub = 'data', view = 'json';
  const open = new Set(['/', '/linglong', '/linglong/config']);
  const node = (p, depth) => {
    const kids = ZK_TREE[p];
    const name = p === '/' ? '/' : p.split('/').pop();
    let s = `<button type="button" class="li" role="treeitem" aria-selected="${p === path}" ${kids ? `aria-expanded="${open.has(p)}"` : ''} data-zp="${p}" style="padding-left:${10 + depth * 14}px"><span class="tw">${kids ? ic('chev') : ''}</span>${ic(kids ? 'folder' : 'node')}<span class="k od-truncate">${esc(name)}</span>${kids ? `<span class="m">${kids.length}</span>` : ''}</button>`;
    if (kids && open.has(p)) for (const k of kids) s += node((p === '/' ? '' : p) + '/' + k, depth + 1);
    return s;
  };
  const draw = () => {
    const data = ZK_DATA[path] ?? '';
    const kids = ZK_TREE[path] || [];
    const pretty = view === 'json' ? (() => { try { return JSON.stringify(JSON.parse(data), null, 2); } catch { return null; } })() : null;
    const body = view === 'hex' ? Array.from(new TextEncoder().encode(data)).map((b) => b.toString(16).padStart(2, '0')).join(' ').replace(/((?:\S\S ){16})/g, '$1\n') : view === 'json' ? (pretty ?? '这个节点的数据不是 JSON，换「文本」查看') : view === 'properties' ? data.split(/\n|,/).join('\n') : data;
    pane.innerHTML = `<div class="conn">${connToolbar(c, `<button type="button" class="btn sm" data-x="create">${ic('plus')}新建节点</button>`)}
      <div class="brw">
        <aside class="brw-l"><div class="hd"><label class="sr-only" for="zp-${v.id}">路径</label><input class="in mono" id="zp-${v.id}" value="${esc(path)}" spellcheck="false"></div><span></span>
          <div class="lst" role="tree" aria-label="节点树">${node('/', 0)}</div><div class="ft">Ctrl+点击可多选</div></aside>
        <div class="brw-r">
          <div class="dh"><span class="k">${esc(path)}</span><span class="meta"><span>版本 <b>7</b></span><span>子节点 <b>${kids.length}</b></span><span>${data ? `大小 <b>${new TextEncoder().encode(data).length} B</b>` : '无数据'}</span></span><span class="r"><button type="button" class="btn sm" data-x="copyp">${ic('copy')}复制路径</button><button type="button" class="btn sm dan" data-x="del">${ic('trash')}删除</button></span></div>
          <div class="subtabs" role="tablist">${[['data', '数据'], ['acl', 'ACL'], ['children', `子节点 (${kids.length})`]].map(([k, l]) => `<button type="button" role="tab" aria-selected="${sub === k}" data-sub="${k}">${l}</button>`).join('')}</div>
          <div class="db">${sub === 'data' ? `<div class="db pad" style="display:grid;gap:8px;align-content:start"><div style="display:flex;gap:8px;align-items:center"><div class="seg" role="group" aria-label="查看方式">${[['json', 'JSON'], ['text', '文本'], ['hex', 'Hex'], ['properties', 'properties']].map(([k, l]) => `<button type="button" data-view="${k}" aria-pressed="${view === k}">${l}</button>`).join('')}</div><button type="button" class="btn pri sm" style="margin-left:auto" data-x="save"${data ? '' : ' disabled'}>保存</button></div>${data ? `<textarea class="in" rows="12" aria-label="节点数据"${view === 'hex' ? ' readonly' : ''}>${esc(body)}</textarea>` : `<div class="empty" style="min-height:160px"><b>这个节点没有数据</b><span class="d">它只用来组织子节点</span></div>`}</div>` :
            sub === 'acl' ? `<table class="tbl"><thead><tr><th>scheme</th><th>id</th><th>权限</th></tr></thead><tbody><tr><td class="mono">world</td><td class="mono">anyone</td><td class="mono">cdrwa</td></tr></tbody></table>` :
            kids.length ? `<table class="tbl"><thead><tr><th>名称</th><th></th></tr></thead><tbody>${kids.map((k) => `<tr><td class="mono">${k}</td><td class="acts"><button type="button" class="btn sm" data-zp="${(path === '/' ? '' : path) + '/' + k}">打开</button></td></tr>`).join('')}</tbody></table>` : `<div class="empty"><b>没有子节点</b></div>`}</div>
        </div></div></div>`;
    $('#zp-' + v.id, pane).addEventListener('keydown', (e) => { if (e.key === 'Enter') { path = e.target.value.trim() || '/'; draw(); } });
  };
  pane.addEventListener('click', (e) => {
    const z = e.target.closest('[data-zp]');
    if (z) { const p = z.dataset.zp; if (ZK_TREE[p]) { open.has(p) && p === path ? open.delete(p) : open.add(p); } path = p; draw(); return; }
    const s = e.target.closest('[data-sub]'); if (s) { sub = s.dataset.sub; draw(); return; }
    const vw = e.target.closest('[data-view]'); if (vw) { view = vw.dataset.view; draw(); return; }
    const b = e.target.closest('[data-x]'); if (!b) return;
    if (b.dataset.x === 'copyp') copy(path, '已复制路径');
    else if (b.dataset.x === 'del') guard(c, `deleteall ${path}`, 'zk', () => toast('已删除节点'));
    else if (b.dataset.x === 'save') guard(c, `set ${path}`, 'zk', () => toast('已保存'));
    else toast('新建节点：填路径、数据，选持久 / 临时 / 顺序');
  });
  draw();
}

/* ---------- 分屏 / 多会话同步 ---------- */
function openSplit(ids, sync = false) {
  ids = [...new Set(ids.filter(Boolean))];
  if (!ids.length) ids = DATA.connections.filter((c) => c.type === 'ssh').slice(0, 2).map((c) => c.id);
  if (ids.length < 2) ids.push(DATA.connections.find((c) => c.type === 'ssh' && !ids.includes(c.id)).id);
  const v = { id: 'split:' + Date.now(), kind: 'split', icon: sync ? 'sync-type' : 'layout-split', title: sync ? `多会话同步（${ids.length}）` : `分屏（${ids.length}）`, render: (pane) => {
    let on = sync;
    const draw = () => {
      pane.innerHTML = `<div class="conn" style="grid-template-rows:auto auto minmax(0,1fr)">
        <div class="ctool"><span class="who"><b class="nm">${on ? '多会话同步' : '分屏'}</b><span class="hp">${ids.length} 个会话</span></span><span class="r"><label class="check" style="display:flex;gap:6px;align-items:center;font-size:12px"><input type="checkbox" data-x="sync"${on ? ' checked' : ''}>同步输入到所有会话</label><button type="button" class="btn sm" data-x="add">${ic('plus')}添加会话</button></span></div>
        ${on ? `<div class="sync-bar">${ic('alert')}同步输入已开：在任一窗格输入的内容会发到全部 ${ids.length} 个会话，只读连接和需确认的危险命令仍会单独拦截</div>` : '<span></span>'}
        <div class="split">${ids.map((id) => { const c = conn(id); return `<div class="cell"><div class="cell-h">${tyTag(c.type)}<span class="od-truncate">${esc(c.name)}</span><span class="tag t-${envOf(c).kind}">${envOf(c).name}</span><span class="cdot on" style="margin-left:auto"></span></div><pre class="term"><span class="p">[${esc(c.username || 'root')}@${esc(c.host)} ~]$</span> uptime\n 09:49:12 up 41 days,  load average: 1.68, 1.42, 1.20\n<span class="p">[${esc(c.username || 'root')}@${esc(c.host)} ~]$</span> <span class="cur"></span></pre></div>`; }).join('')}</div></div>`;
    };
    pane.addEventListener('change', (e) => { if (e.target.dataset.x === 'sync') { on = e.target.checked; draw(); } });
    pane.addEventListener('click', (e) => { const b = e.target.closest('[data-x="add"]'); if (!b) return; const more = DATA.connections.find((c) => c.type === 'ssh' && !ids.includes(c.id)); if (more) { ids.push(more.id); draw(); } else toast('没有更多 SSH 连接可以加入', 'warn'); });
    draw();
  } };
  addView(v);
}

/* ---------- 接口调试（每个项目一个） ---------- */
function openApi(pid) {
  const id = 'api:' + pid;
  if (views.some((x) => x.id === id)) return activate(id);
  const p = DATA.projects.find((x) => x.id === pid);
  const envs = DATA.envs.filter((e) => e.projectId === pid);
  addView({ id, kind: 'api', icon: 'bolt', title: `${p.name} 接口`, render: (pane) => {
    let env = envs.find((e) => e.kind === 'test') || envs[0], verb = 'POST', path = '/api/v3/linglong/search/sibs', state = 'idle', sub = 'body', via = 'auto';
    let body = '{\n  "pageInfo": { "pageNo": 1, "pageSize": 8 },\n  "startTime": "2026-11-01 08:00:00",\n  "endTime": "2026-11-02 16:00:00",\n  "structs": ["男"]\n}';
    const ipOf = (e) => DATA.connections.find((c) => c.envId === e.id && c.type === 'ssh')?.host || '{ip}';
    const draw = () => {
      let valid = true; try { JSON.parse(body); } catch { valid = false; }
      const url = `https://{ip}:10002${path}`, real = url.replace('{ip}', ipOf(env));
      pane.innerHTML = `<div class="conn" style="grid-template-rows:auto auto minmax(0,1fr) minmax(0,1fr)">
        <div class="ctool">
          <label class="sr-only" for="ae-${pid}">环境</label><select class="in" id="ae-${pid}" style="width:96px;height:30px">${envs.map((e) => `<option value="${e.id}"${e.id === env.id ? ' selected' : ''}>${e.name}</option>`).join('')}</select>
          <label class="sr-only" for="av-${pid}">方法</label><select class="in mono" id="av-${pid}" style="width:96px;height:30px">${['GET', 'POST', 'PUT', 'DELETE'].map((m) => `<option${m === verb ? ' selected' : ''}>${m}</option>`).join('')}</select>
          <label class="sr-only" for="au-${pid}">地址</label><input class="in mono" id="au-${pid}" style="flex:1 1 260px;min-width:0" value="${esc(url)}" spellcheck="false">
          <button type="button" class="btn pri" data-x="send"${state === 'loading' ? ' aria-busy="true" disabled' : ''}>${state === 'loading' ? '发送中…' : '发送'}${ic('send')}</button>
          <button type="button" class="btn" data-x="save">保存</button>
        </div>
        <div class="rbar" style="border-top:0"><span>实际发送</span><span class="mono od-truncate" style="flex:1 1 0;color:var(--text)">${esc(real)}</span>
          <span class="r"><label class="sr-only" for="ar-${pid}">路由</label><select class="in" id="ar-${pid}" style="width:150px;height:26px"><option value="auto"${via === 'auto' ? ' selected' : ''}>路由：自动</option><option value="direct"${via === 'direct' ? ' selected' : ''}>路由：本机直连</option><option value="ssh"${via === 'ssh' ? ' selected' : ''}>路由：经 SSH 发送</option></select><label style="display:flex;gap:6px;align-items:center"><input type="checkbox" checked>忽略证书错误</label></span></div>
        <div style="display:grid;grid-template-rows:auto auto minmax(0,1fr) auto;min-height:0">
          <div class="subtabs" role="tablist">${[['params', 'Params'], ['headers', 'Headers 2'], ['auth', '认证 · Bearer'], ['body', 'Body · JSON'], ['extract', '响应后提取 1']].map(([k, l]) => `<button type="button" role="tab" aria-selected="${sub === k}" data-sub="${k}">${l}</button>`).join('')}</div>
          <div style="display:flex;gap:8px;align-items:center;padding:8px 16px"><div class="seg" role="group" aria-label="Body 类型"><button type="button" aria-pressed="false">无</button><button type="button" aria-pressed="true">JSON</button><button type="button" aria-pressed="false">表单</button><button type="button" aria-pressed="false">文本</button></div><button type="button" class="btn sm ghost" data-x="fmt">${ic('braces')}格式化</button></div>
          <div class="editor" style="margin:0 16px;border:1px solid var(--line);border-radius:6px"><div class="gut" aria-hidden="true">${body.split('\n').map((_, i) => `<span>${i + 1}</span>`).join('')}</div><label class="sr-only" for="ab-${pid}">请求体</label><textarea id="ab-${pid}" spellcheck="false">${esc(body)}</textarea></div>
          <div class="hint" id="aj-${pid}" aria-live="polite" style="padding:6px 16px 10px;color:${valid ? 'var(--accent)' : 'var(--red-text)'}">${ic(valid ? 'check' : 'alert')} ${valid ? 'JSON 格式正确' : 'JSON 解析失败，发送前请修正'}</div>
        </div>
        <div style="display:grid;grid-template-rows:auto minmax(0,1fr);min-height:0;border-top:1px solid var(--line)">
          <div class="rbar" style="border-top:0">${state === 'ok' ? `<span class="tag t-dev">200 成功</span><span>耗时 <b class="pg">154 ms</b></span><span>大小 <b class="pg">123 B</b></span><span>${via === 'ssh' ? '经 SSH' : '直连'}</span><span class="r"><button type="button" class="btn sm" data-x="copy">${ic('copy')}复制</button><button type="button" class="btn sm" data-x="curl">${ic('terminal')}复制为 curl</button></span>` : state === 'loading' ? '<span>正在请求…</span>' : '<span>还没有发送</span>'}</div>
          <pre class="codeview" style="overflow:auto">${state === 'ok' ? `{\n  <span class="k">"code"</span>: <span class="n">200</span>,\n  <span class="k">"message"</span>: <span class="s">"成功"</span>,\n  <span class="k">"data"</span>: {\n    <span class="k">"pageInfo"</span>: { <span class="k">"pageNo"</span>: <span class="n">1</span>, <span class="k">"pageSize"</span>: <span class="n">8</span>, <span class="k">"totalNum"</span>: <span class="n">0</span> },\n    <span class="k">"records"</span>: []\n  }\n}` : state === 'loading' ? '<span class="c">…</span>' : '<span class="c">// 点「发送」后响应显示在这里；地址里的 {ip} 会按所选环境的 SSH 自动替换</span>'}</pre>
        </div></div>`;
      const ta = $('#ab-' + pid, pane);
      const gut = $('.gut', pane), hintEl = $('#aj-' + pid, pane);
      ta.addEventListener('input', () => {
        body = ta.value;
        gut.innerHTML = body.split('\n').map((_, i) => `<span>${i + 1}</span>`).join('');
        let ok = true; try { JSON.parse(body); } catch { ok = false; }
        hintEl.style.color = ok ? 'var(--accent)' : 'var(--red-text)';
        hintEl.innerHTML = `${ic(ok ? 'check' : 'alert')} ${ok ? 'JSON 格式正确' : 'JSON 解析失败，发送前请修正'}`;
      });
      ta.addEventListener('scroll', () => { gut.scrollTop = ta.scrollTop; });
      $('#ae-' + pid, pane).addEventListener('change', (e) => { env = envs.find((x) => x.id === e.target.value); draw(); });
      $('#av-' + pid, pane).addEventListener('change', (e) => { verb = e.target.value; });
      $('#ar-' + pid, pane).addEventListener('change', (e) => { via = e.target.value; });
      $('#au-' + pid, pane).addEventListener('change', (e) => { path = e.target.value.replace(/^https?:\/\/[^/]+/, ''); draw(); });
    };
    pane.addEventListener('click', (e) => {
      const s = e.target.closest('[data-sub]'); if (s) { sub = s.dataset.sub; draw(); return; }
      const b = e.target.closest('[data-x]'); if (!b) return;
      const x = b.dataset.x;
      if (x === 'send') { try { JSON.parse(body); } catch { toast('请求体不是合法 JSON，已取消发送', 'err'); return; } state = 'loading'; draw(); setTimeout(() => { state = 'ok'; draw(); }, 700); }
      else if (x === 'fmt') { try { body = JSON.stringify(JSON.parse(body), null, 2); draw(); } catch { toast('JSON 有语法错误，无法格式化', 'err'); } }
      else if (x === 'curl') copy(`curl -k -X ${verb} 'https://${ipOf(env)}:10002${path}' -H 'Content-Type: application/json' -d '${body.replace(/\s+/g, ' ')}'`, 'curl 命令已复制');
      else if (x === 'copy') copy('{"code":200,"message":"成功"}', '响应已复制');
      else toast('已保存到这个项目的接口收藏');
    });
    draw();
  } });
}

/* ---------- 命令库选择器（终端 / Redis / SQL 里按「命令库」或 /） ---------- */
function pickCommand(cat, onPick) {
  const items = DATA.commands.filter((c) => c.category === cat || (cat === 'linux' && c.category === 'tcpdump') || c.favorite);
  openDlg({ title: '从命令库选择', width: 560,
    body: `<div class="searchbox" style="inline-size:100%">${ic('search')}<label class="sr-only" for="pkq">搜索命令</label><input class="in" id="pkq" placeholder="搜索标题或内容" autofocus></div>
      <div role="listbox" id="pkl" style="display:grid;gap:6px;max-height:340px;overflow:auto">${items.map((c) => `<button type="button" class="cmd-card" role="option" data-pick="${c.id}" style="text-align:left;cursor:pointer"><span class="t"><b>${esc(c.title)}</b><span class="tag t-muted">${c.category}</span>${c.favorite ? `<span class="star" aria-pressed="true">${ic('star-f')}</span>` : ''}</span><pre>${hlVars(c.body)}</pre></button>`).join('')}</div>
      <div class="hint">命令里的 <code>\${变量}</code> 会在使用时让你填写</div>`,
    actions: [{ label: '取消' }],
  });
  const filter = () => { const q = $('#pkq', dlg).value.toLowerCase(); for (const b of $$('[data-pick]', dlg)) { const c = DATA.commands.find((x) => x.id === b.dataset.pick); b.hidden = !!q && !(c.title + c.body).toLowerCase().includes(q); } };
  $('#pkq', dlg).addEventListener('input', filter);
  $('#pkl', dlg).addEventListener('click', async (e) => {
    const b = e.target.closest('[data-pick]'); if (!b) return;
    const c = DATA.commands.find((x) => x.id === b.dataset.pick);
    dlg.close();
    const vars = [...new Set([...c.body.matchAll(/\$\{(\w+)\}/g)].map((m) => m[1]))];
    if (!vars.length) return onPick(c.body);
    const val = await openDlg({ title: `填写「${c.title}」`, width: 480,
      body: `<pre class="codeview" style="background:var(--bg-term);border-radius:6px;padding:8px 10px">${hlVars(c.body)}</pre>${vars.map((n, i) => `<div class="field"><label class="fl" for="pv-${n}">${n}</label><input class="in mono" id="pv-${n}" data-var="${n}"${i === 0 ? ' autofocus' : ''}></div>`).join('')}`,
      actions: [{ label: '取消' }, { label: '填入', kind: 'pri', act: (d) => { let s = c.body; for (const inp of $$('[data-var]', d)) s = s.split('${' + inp.dataset.var + '}').join(inp.value); return s; } }] });
    if (val) onPick(val);
  });
}
const hlVars = (s) => esc(s).replace(/\$\{(\w+)\}/g, '<span class="var">${$1}</span>');

/* ================= 导航面板 ================= */
const PANELS = {};
PANELS.home = (pane) => {
  const draw = () => {
    const d = DATA;
    const recent = [...d.connections].filter((c) => c.lastUsedAt).sort((a, b) => b.lastUsedAt - a.lastUsedAt).slice(0, 6);
    const activeN = views.filter((v) => v.connId).length;
    const expiring = d.certs.filter((c) => c.notAfter && daysTo(c.notAfter) < 30);
    const prodRo = d.connections.filter((c) => c.readOnly && envOf(c).kind === 'prod');
    const blocked = d.history.filter((h) => h.blocked && Date.now() - h.at < D);
    const hr = new Date().getHours();
    const greet = hr < 6 ? '夜深了' : hr < 12 ? '早上好' : hr < 14 ? '中午好' : hr < 18 ? '下午好' : '晚上好';
    pane.innerHTML = `<div class="home"><div class="home-in">
      <div><h1 class="hi">${greet}，<b>这里是 ShellDeck</b></h1><div class="hsub">${d.connections.length} 个连接 · ${activeN} 个正在使用${recent[0] ? ` · 上次打开 ${esc(recent[0].name)}` : ''}</div></div>
      <div class="quick">
        <button type="button" class="btn pri" data-h="new">${ic('plus')}新建连接</button>
        <button type="button" class="btn" data-h="import">${ic('import')}导入（Xshell / .ssh）</button>
        <button type="button" class="btn" data-h="cmds">${ic('cmdlist')}命令库</button>
        <button type="button" class="btn" data-h="certs">${ic('cert')}证书管理</button>
      </div>
      <div class="od-grid stat4">
        <div class="stat od-stat"><span class="n">${d.connections.length}</span><span class="l">连接总数</span></div>
        <div class="stat od-stat"><span class="n">${activeN}</span><span class="l">活动会话</span></div>
        <div class="stat od-stat"><span class="n${expiring.length ? ' y' : ''}">${expiring.length}</span><span class="l">证书 30 天内到期</span></div>
        <div class="stat od-stat"><span class="n${blocked.length ? ' r' : ''}">${blocked.length}</span><span class="l">今天拦截的危险操作</span></div>
      </div>
      <div class="home-cols">
        <div class="card"><div class="card-h"><b>最近使用</b><span class="r"><button type="button" class="btn sm ghost" data-h="projects">全部连接</button></span></div>
          ${recent.length ? recent.map((c) => { const e = envOf(c); return `<button type="button" class="rc" data-open="${c.id}">${tyTag(c.type)}<span class="body2"><span class="nm od-truncate">${esc(c.name)}</span><span class="meta od-truncate">${esc([projOf(e).name + ' · ' + e.name, c.readOnly ? '只读' : '', `${c.username ? c.username + '@' : ''}${c.host}:${c.port}`].filter(Boolean).join(' · '))}</span></span><span class="when od-nowrap">${ago(c.lastUsedAt)}</span><span class="go">${ic('chev')}</span></button>`; }).join('') : `<div class="empty" style="min-height:160px"><b>还没有用过的连接</b><span class="d">新建或导入一个连接，用过之后会出现在这里</span></div>`}
        </div>
        <div class="card"><div class="card-h"><b>需要留意</b></div>
          ${prodRo.length + expiring.length + blocked.length ? [
            ...expiring.map((c) => { const n = daysTo(c.notAfter); return `<div class="alert${n < 0 ? ' dan' : ''}"><span class="ai">${ic('cert')}</span><span class="txt"><span class="t1">证书 ${esc(c.name)} ${n < 0 ? `已过期 ${-n} 天` : `将在 ${n} 天后到期`}</span><span class="t2">${c.notAfter.slice(0, 10)} 到期 · ${c.envId ? esc(projOf(DATA.envs.find((e) => e.id === c.envId)).name) : '通用'}</span></span><button type="button" class="btn sm" data-h="certs">更新</button></div>`; }),
            ...blocked.slice(0, 2).map((h) => `<div class="alert dan"><span class="ai">${ic('ban')}</span><span class="txt"><span class="t1">在 ${esc(conn(h.connId)?.name)} 拦截了一条写操作</span><span class="t2 mono od-truncate">${esc(h.text)}</span></span><button type="button" class="btn sm" data-h="hist">查看</button></div>`),
            ...prodRo.map((c) => `<div class="alert"><span class="ai">${ic('shield')}</span><span class="txt"><span class="t1">${esc(c.name)} 是生产 · 只读保护已开</span><span class="t2">写操作会被拦截，危险命令需输入连接名确认</span></span><button type="button" class="btn sm" data-open="${c.id}">打开</button></div>`),
          ].join('') : `<div class="empty" style="min-height:160px"><b>一切正常</b><span class="d">证书到期、被拦截的操作会显示在这里</span></div>`}
        </div>
      </div>
    </div></div>`;
  };
  pane.addEventListener('click', (e) => {
    const o = e.target.closest('[data-open]'); if (o) { openConn(o.dataset.open); return; }
    const b = e.target.closest('[data-h]'); if (!b) return;
    const h = b.dataset.h;
    if (h === 'new') newConnDialog(); else if (h === 'import') $('#importBtn').click(); else openPanel(h);
  });
  draw();
  return { onShow: draw };
};

PANELS.projects = (pane) => {
  const draw = () => {
    const p = DATA.projects.find((x) => x.id === (DATA.envs.find((e) => e.id === envOf(conn(selNode) || {})?.id)?.projectId)) || DATA.projects[0];
    const envs = DATA.envs.filter((e) => e.projectId === p.id);
    const cs = DATA.connections.filter((c) => envs.some((e) => e.id === c.envId));
    pane.innerHTML = `<div class="panel"><div class="panel-h"><h1>${ic('tree')}${esc(p.name)}</h1><span class="pj-code">${esc(p.code)}</span>${teamBadge(p)}<span class="sub">${envs.length} 个环境 · ${cs.length} 个连接</span>
      <span class="r"><button type="button" class="btn" data-x="export">${ic('export')}导出项目包</button><button type="button" class="btn pri" data-x="new">${ic('plus')}新建连接</button></span></div>
      <div class="panel-b"><div class="od-stack" style="--od-gap:16px">${envs.map((e) => {
        const ec = cs.filter((c) => c.envId === e.id), sv = DATA.consoles.filter((s) => s.envId === e.id);
        return `<div class="card"><div class="card-h"><span class="tag t-${e.kind}">${esc(e.name)}</span><b>${ec.length} 个连接 · ${sv.length} 个控制台</b><span class="r"><button type="button" class="btn sm" data-new="${e.id}">${ic('plus')}在此环境新建</button></span></div>
          ${ec.length ? `<table class="tbl"><thead><tr><th>类型</th><th>名称</th><th>地址</th><th>保护</th><th>最近使用</th><th></th></tr></thead><tbody>${ec.map((c) => `<tr><td>${tyTag(c.type)}</td><td class="mono">${esc(c.name)}</td><td class="mono">${esc(c.host)}:${c.port}${c.jumpChain.length ? ` <span class="dd" title="经跳板">${ic('hop')}</span>` : ''}</td><td>${c.readOnly ? '<span class="tag t-ro">只读</span>' : ''}${c.confirmDanger ? ' <span class="tag t-muted">危险需确认</span>' : ''}</td><td class="dd">${c.lastUsedAt ? ago(c.lastUsedAt) : '未使用'}</td><td class="acts"><button type="button" class="btn sm" data-open="${c.id}">${ic('play')}打开</button></td></tr>`).join('')}</tbody></table>` : `<div class="empty" style="min-height:120px"><b>这里还没有连接</b><span class="d">点右上角「在此环境新建」，或从 Xshell 导入</span></div>`}</div>`;
      }).join('')}</div></div></div>`;
  };
  pane.addEventListener('click', (e) => {
    const o = e.target.closest('[data-open]'); if (o) return openConn(o.dataset.open);
    const n = e.target.closest('[data-new]'); if (n) return newConnDialog(n.dataset.new);
    const b = e.target.closest('[data-x]'); if (!b) return;
    b.dataset.x === 'new' ? newConnDialog() : toast('导出 .sdpack：可选是否带上密码，导出时要设一个口令');
  });
  draw();
  return { onShow: draw };
};

PANELS.consoles = (pane) => {
  pane.innerHTML = `<div class="panel"><div class="panel-h"><h1>${ic('console')}服务控制台</h1><span class="sub">中间件管理界面的地址，按环境配置；{ip} 自动取该环境的 SSH 连接，换项目只改 SSH 的 IP</span><span class="r"><button type="button" class="btn" data-x="tpl">模板管理</button></span></div>
    <div class="panel-b"><div class="od-stack" style="--od-gap:16px">${DATA.envs.filter((e) => DATA.consoles.some((s) => s.envId === e.id)).map((e) => `<div class="card"><div class="card-h"><b>${esc(projOf(e).name)}</b><span class="tag t-${e.kind}">${esc(e.name)}</span><span class="dd" style="font-size:11px">{ip} = ${esc(DATA.connections.find((c) => c.envId === e.id && c.type === 'ssh')?.host || '未设置')}</span><span class="r"><button type="button" class="btn sm" data-x="add">${ic('plus')}添加</button></span></div>
      <table class="tbl"><thead><tr><th>名称</th><th>地址模板</th><th>实际地址</th><th>备注</th><th></th></tr></thead><tbody>${DATA.consoles.filter((s) => s.envId === e.id).map((s) => `<tr><td><span class="ty ty-web">${esc(s.abbr)}</span> ${esc(s.name)}</td><td class="mono">${esc(s.url)}</td><td class="mono">${s.resolved ? esc(s.resolved) : `<span class="exp-warn">${ic('alert')} ${esc(s.problem)}</span>`}${s.viaJump ? ` <span class="tag t-muted">${ic('hop')}经跳板</span>` : ''}</td><td class="dd">${esc(s.note || '')}</td><td class="acts"><button type="button" class="btn sm" data-open="${s.id}"${s.resolved ? '' : ' disabled'}>${ic('globe')}打开</button><button type="button" class="ibtn" aria-label="编辑 ${esc(s.name)}" data-x="edit">${ic('edit')}</button></td></tr>`).join('')}</tbody></table></div>`).join('')}</div></div></div>`;
  pane.addEventListener('click', (e) => {
    const o = e.target.closest('[data-open]'); if (o) { const s = DATA.consoles.find((x) => x.id === o.dataset.open); return toast(`已在浏览器打开 ${s.resolved}${s.viaJump ? '（先经 SSH 建端口转发）' : ''}`); }
    const b = e.target.closest('[data-x]'); if (b) toast({ tpl: '模板：Nacos 8848/nacos、PowerJob 7700、Kibana 5601… 改了端口所有环境一起生效', add: '从模板添加，或自己填地址', edit: '编辑名称、地址模板、备注' }[b.dataset.x]);
  });
};

PANELS.certs = (pane) => {
  let scope = 'all';
  const KIND = { 'ssh-key': 'SSH 私钥', ca: 'CA 证书', 'client-cert': '客户端证书', 'client-key': '客户端私钥' };
  const draw = () => {
    const list = DATA.certs.filter((c) => scope === 'all' || (scope === 'common' ? !c.envId : c.envId === scope));
    const navItem = (id, label, n, extra = '') => `<button type="button" class="ti" data-scope="${id}" aria-current="${scope === id}">${extra}<span class="nm od-truncate">${label}</span><span class="cnt" style="font-family:var(--font-mono);font-size:10px;color:var(--text-3)">${n}</span></button>`;
    pane.innerHTML = `<div class="panel"><div class="panel-h"><h1>${ic('cert')}证书中心</h1><span class="sub">证书和私钥加密保存在本机，按 项目 → 环境 归类；拖到左边的环境上可以移动</span><span class="r"><button type="button" class="btn pri" data-x="imp">${ic('import')}导入证书</button></span></div>
      <div class="cert-l"><nav class="cert-nav tool-nav" aria-label="按环境筛选">${navItem('all', '全部', DATA.certs.length, ic('cert'))}${navItem('common', '通用', DATA.certs.filter((c) => !c.envId).length, ic('globe'))}
        ${DATA.projects.map((p) => `<div class="tg">${esc(p.name)}</div>` + DATA.envs.filter((e) => e.projectId === p.id).map((e) => navItem(e.id, e.name, DATA.certs.filter((c) => c.envId === e.id).length, `<span class="env-dot" style="background:var(--${e.kind === 'prod' ? 'red' : e.kind === 'test' ? 'blue' : 'accent'})"></span>`)).join('')).join('')}</nav>
        <div class="cert-main">
          <div class="drop" id="certDrop" tabindex="0" role="button" aria-label="选择证书文件夹导入">${ic('upload')}<span>把服务器上拿下来的证书<b>文件夹</b>或<b>文件</b>拖到这里（或点这里选择），自动识别类型，证书名默认用文件名</span></div>
          <div style="overflow:auto;padding:16px 24px 32px">${list.length ? `<table class="tbl"><thead><tr><th>名称</th><th>类型</th><th>主体</th><th>归属</th><th>到期</th><th></th></tr></thead><tbody>${list.map((c) => { const n = c.notAfter ? daysTo(c.notAfter) : null; const e = DATA.envs.find((x) => x.id === c.envId); return `<tr draggable="true"><td class="mono">${esc(c.name)}</td><td><span class="tag t-muted">${KIND[c.kind]}</span></td><td class="mono od-truncate" style="max-width:220px" title="${esc(c.subject)}">${esc(c.subject)}</td><td>${e ? `${esc(projOf(e).name)} · <span class="tag t-${e.kind}">${e.name}</span>` : '<span class="dd">通用</span>'}</td><td>${n === null ? '<span class="dd">—</span>' : `<span class="${n < 0 ? 'exp-bad' : n < 30 ? 'exp-warn' : 'exp-ok'} od-nowrap">${n < 0 ? `已过期 ${-n} 天` : n < 30 ? `${n} 天后到期` : c.notAfter.slice(0, 10)}</span>`}</td><td class="acts"><button type="button" class="btn sm" data-x="view">查看</button><button type="button" class="ibtn dan" aria-label="删除 ${esc(c.name)}" data-x="del">${ic('trash')}</button></td></tr>`; }).join('')}</tbody></table>` : `<div class="empty"><span class="ei">${ic('cert')}</span><b>还没有证书</b><span class="d">把证书文件拖到上面的区域，或点「导入证书」</span></div>`}</div>
        </div></div></div>`;
    const dz = $('#certDrop', pane);
    dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('over'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('over'));
    dz.addEventListener('drop', (e) => { e.preventDefault(); dz.classList.remove('over'); toast(`识别到 ${e.dataTransfer.files.length || 3} 个文件：1 张 CA、1 对客户端证书和私钥（已配对）`); });
    dz.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); dz.click(); } });
  };
  pane.addEventListener('click', (e) => {
    const s = e.target.closest('[data-scope]'); if (s) { scope = s.dataset.scope; draw(); return; }
    if (e.target.closest('#certDrop')) return toast('选择证书文件夹：自动识别 PEM / DER / PKCS#12，带口令的会提示输入');
    const b = e.target.closest('[data-x]'); if (b) toast({ imp: '选择证书文件夹：自动识别 PEM / DER / PKCS#12', view: '证书详情：主体、颁发者、有效期、指纹、证书链', del: '删除前会确认，并列出正在使用它的连接' }[b.dataset.x], b.dataset.x === 'del' ? 'warn' : 'ok');
  });
  draw();
};

PANELS.cmds = (pane) => {
  let cat = 'all', q = '';
  const CATS = [['all', '全部'], ['fav', '收藏'], ['linux', 'Linux'], ['tcpdump', '抓包'], ['redis', 'Redis'], ['sql', 'SQL'], ['kafka', 'Kafka'], ['es', 'ES'], ['zk', 'ZK']];
  const draw = () => {
    const items = DATA.commands.filter((c) => (cat === 'all' || (cat === 'fav' ? c.favorite : c.category === cat)) && (!q || (c.title + c.body).toLowerCase().includes(q)));
    $('.chips', pane).innerHTML = CATS.map(([k, l]) => `<button type="button" class="chip" data-cat="${k}" aria-pressed="${k === cat}">${k === 'fav' ? ic('star') : ''}${l}<span class="n">${k === 'all' ? DATA.commands.length : k === 'fav' ? DATA.commands.filter((c) => c.favorite).length : DATA.commands.filter((c) => c.category === k).length}</span></button>`).join('');
    $('.cmd-list', pane).innerHTML = items.length ? items.map((c) => `<div class="cmd-card"><span class="t"><button type="button" class="ibtn star" data-star="${c.id}" aria-pressed="${c.favorite}" aria-label="${c.favorite ? '取消收藏' : '收藏'} ${esc(c.title)}">${ic(c.favorite ? 'star-f' : 'star')}</button><b class="od-truncate">${esc(c.title)}</b><span class="tag t-muted">${c.category}</span>${c.builtin ? '<span class="tag t-muted">内置</span>' : ''}
      <span class="r"><button type="button" class="ibtn" data-copy="${c.id}" aria-label="复制">${ic('copy')}</button>${c.builtin ? '' : `<button type="button" class="ibtn" data-edit="${c.id}" aria-label="编辑">${ic('edit')}</button><button type="button" class="ibtn dan" data-del="${c.id}" aria-label="删除">${ic('trash')}</button>`}</span></span><pre>${hlVars(c.body)}</pre></div>`).join('') : `<div class="empty" style="grid-column:1/-1"><b>没有匹配的命令</b><span class="d">换个分类或关键词，或者新建一条</span></div>`;
  };
  pane.innerHTML = `<div class="panel"><div class="panel-h"><h1>${ic('cmdlist')}命令库</h1><div class="searchbox">${ic('search')}<label class="sr-only" for="cmdq">搜索命令</label><input class="in" id="cmdq" placeholder="搜索标题或内容"></div><span class="r"><button type="button" class="btn pri" data-x="new">${ic('plus')}新建命令</button></span></div>
    <div class="panel-b"><p class="hint" style="margin:0 0 12px">命令中写 <code>\${变量名}</code> 作为占位符，使用时会弹窗让你填写。在终端、Redis、SQL 页面点「命令库」即可调用。</p><div class="chips od-cluster" style="--od-gap:6px;margin-bottom:14px" role="group" aria-label="分类"></div><div class="od-grid cmd-grid cmd-list"></div></div></div>`;
  $('#cmdq', pane).addEventListener('input', (e) => { q = e.target.value.trim().toLowerCase(); draw(); });
  pane.addEventListener('click', (e) => {
    const c1 = e.target.closest('[data-cat]'); if (c1) { cat = c1.dataset.cat; draw(); return; }
    const st = e.target.closest('[data-star]'); if (st) { const c = DATA.commands.find((x) => x.id === st.dataset.star); c.favorite = !c.favorite; draw(); $(`[data-star="${c.id}"]`, pane)?.focus(); return; }
    const cp = e.target.closest('[data-copy]'); if (cp) return copy(DATA.commands.find((x) => x.id === cp.dataset.copy).body);
    const dl = e.target.closest('[data-del]'); if (dl) { const c = DATA.commands.find((x) => x.id === dl.dataset.del); openDlg({ title: '删除命令', width: 440, body: `<div>确定删除命令「<b>${esc(c.title)}</b>」？</div><dl class="kv"><dt>分类</dt><dd>${c.category}</dd><dt>命令</dt><dd>${esc(c.body.slice(0, 80))}</dd></dl>`, actions: [{ label: '取消' }, { label: '删除', kind: 'dan', value: true }] }).then((ok) => { if (ok) { DATA.commands.splice(DATA.commands.indexOf(c), 1); draw(); toast('已删除'); } }); return; }
    const ed = e.target.closest('[data-edit]'); if (ed || e.target.closest('[data-x="new"]')) { editCmd(ed ? DATA.commands.find((x) => x.id === ed.dataset.edit) : null).then(draw); }
  });
  draw();
};
function editCmd(c) {
  const cur = c ? { ...c } : { id: 'm' + Date.now(), title: '', category: 'linux', body: '', favorite: false, builtin: false };
  return openDlg({ title: c ? '编辑命令' : '新建命令', width: 600,
    body: `<div class="field" id="ctF"><label class="fl" for="ct">标题 <span class="req">*</span></label><input class="in" id="ct" value="${esc(cur.title)}" autofocus><span class="fe" hidden>${ic('alert')}标题不能为空</span></div>
      <div class="field"><label class="fl" for="cc">分类</label><select class="in" id="cc">${[['linux', 'Linux'], ['tcpdump', '抓包'], ['redis', 'Redis'], ['sql', 'SQL'], ['kafka', 'Kafka'], ['es', 'ES'], ['zk', 'ZK']].map(([k, l]) => `<option value="${k}"${k === cur.category ? ' selected' : ''}>${l}</option>`).join('')}</select></div>
      <div class="field" id="cbF"><label class="fl" for="cb">命令 <span class="req">*</span></label><textarea class="in" id="cb" rows="5" placeholder="如：tail -f -n 200 \${file}">${esc(cur.body)}</textarea><span class="fe" hidden>${ic('alert')}命令不能为空</span></div>`,
    actions: [{ label: '取消' }, { label: '保存', kind: 'pri', act: (d) => {
      cur.title = $('#ct', d).value.trim(); cur.category = $('#cc', d).value; cur.body = $('#cb', d).value.trim();
      for (const [f, ok] of [['ctF', !!cur.title], ['cbF', !!cur.body]]) { $('#' + f, d).dataset.invalid = String(!ok); $('#' + f + ' .fe', d).hidden = ok; }
      if (!cur.title || !cur.body) return false;
      const i = DATA.commands.findIndex((x) => x.id === cur.id); i >= 0 ? (DATA.commands[i] = cur) : DATA.commands.unshift(cur);
      toast('已保存'); return true;
    } }],
  });
}

PANELS.forwards = (pane) => {
  const draw = () => {
    pane.innerHTML = `<div class="panel"><div class="panel-h"><h1>${ic('tunnel')}端口转发</h1><span class="sub">经 SSH 把远端端口映射到本机，内网服务在本机用 localhost 访问</span><span class="r"><button type="button" class="btn pri" data-x="new">${ic('plus')}新建转发</button></span></div>
      <div class="panel-b">${DATA.forwards.length ? `<table class="tbl"><thead><tr><th>状态</th><th>名称</th><th>本机端口</th><th></th><th>远端地址</th><th>经由</th><th class="num">连接数</th><th></th></tr></thead><tbody>${DATA.forwards.map((f) => `<tr><td>${f.on ? '<span class="health green">运行中</span>' : '<span class="dd">已停止</span>'}</td><td>${esc(f.name)}</td><td class="mono">127.0.0.1:${f.local}</td><td class="dd">${ic('chev')}</td><td class="mono">${esc(f.remote)}</td><td>${tyTag('ssh')} <span class="mono">${esc(conn(f.via).name)}</span></td><td class="num">${f.conns}</td><td class="acts"><button type="button" class="btn sm${f.on ? '' : ' pri'}" data-tg="${f.id}">${f.on ? '停止' : '启动'}</button><button type="button" class="btn sm" data-cp="${f.local}">${ic('copy')}复制地址</button><button type="button" class="ibtn dan" aria-label="删除 ${esc(f.name)}" data-rm="${f.id}">${ic('trash')}</button></td></tr>`).join('')}</tbody></table>` : `<div class="empty"><span class="ei">${ic('tunnel')}</span><b>还没有端口转发</b><span class="d">经 SSH 打通到内网的数据库、控制台，在本机直接访问</span></div>`}</div></div>`;
  };
  pane.addEventListener('click', (e) => {
    const t = e.target.closest('[data-tg]'); if (t) { const f = DATA.forwards.find((x) => x.id === t.dataset.tg); f.on = !f.on; f.conns = f.on ? f.conns : 0; draw(); drawRail(); drawStatus(); toast(f.on ? `已启动 · 127.0.0.1:${f.local}` : '已停止'); return; }
    const c = e.target.closest('[data-cp]'); if (c) return copy('127.0.0.1:' + c.dataset.cp);
    const r = e.target.closest('[data-rm]'); if (r) { DATA.forwards = DATA.forwards.filter((x) => x.id !== r.dataset.rm); draw(); drawRail(); drawStatus(); toast('已删除'); return; }
    if (e.target.closest('[data-x="new"]')) toast('新建转发：选 SSH 连接、本机端口、远端地址；支持本地 / 远程 / 动态（SOCKS）');
  });
  draw();
};

PANELS.lan = (pane) => {
  let mode = 'files';
  const draw = () => {
    pane.innerHTML = `<div class="panel"><div class="panel-h"><h1>${ic('lan')}局域网传输</h1><span class="sub">点对点直连，加密传输，不经过任何服务器；不广播、不扫描</span></div>
      <div class="panel-b"><div class="od-stack" style="--od-gap:16px">
        <div class="lan-me"><div class="od-stat"><span class="dd" style="font-size:11px">本机地址</span><span class="mono" style="color:var(--text-hi);font-size:15px">192.168.1.37:47820</span></div><div class="od-stat"><span class="dd" style="font-size:11px">配对码（对方输入）</span><span class="code">4 8 2 9</span></div><span style="margin-left:auto" class="health green">正在接收</span><button type="button" class="btn sm" data-x="dir">${ic('folder')}保存到…</button></div>
        <div class="lan-cols">
          <div class="card"><div class="card-h"><b>发送</b><span class="r"><div class="seg" role="group" aria-label="发送内容"><button type="button" data-m="files" aria-pressed="${mode === 'files'}">文件</button><button type="button" data-m="pack" aria-pressed="${mode === 'pack'}">项目包</button></div></span></div>
            <div class="card-b od-stack" style="--od-gap:12px"><div class="od-grid" style="--od-cols:2"><div class="field"><label class="fl" for="lip">对方地址</label><input class="in mono" id="lip" value="192.168.1.52"></div><div class="field"><label class="fl" for="lpt">端口</label><input class="in mono" id="lpt" value="47820"></div></div>
              <div class="drop" style="margin:0">${ic('upload')}<span>${mode === 'files' ? '把要发的<b>文件</b>或<b>文件夹</b>拖到这里，或点这里选择' : '把 <b>.sdpack</b> 项目包拖到这里，或选择项目包'}</span></div>
              <button type="button" class="btn pri" data-x="send" style="justify-self:start">${ic('send')}发送</button></div></div>
          <div class="card"><div class="card-h"><b>最近收到</b></div>
            ${[['部署说明.md 等 3 个文件', '192.168.1.52', '6.2 MB', 2 * H, 'files'], ['liteaiss.sdpack', '192.168.1.48', '48 KB', 1 * D, 'pack']].map((r) => `<div class="rc" style="cursor:default">${ic(r[4] === 'pack' ? 'box' : 'file')}<span class="body2"><span class="nm">${r[0]}</span><span class="meta">来自 ${r[1]} · ${r[2]}</span></span><span class="when">${ago(NOW - r[3])}</span><button type="button" class="btn sm">${r[4] === 'pack' ? '导入' : '打开文件夹'}</button></div>`).join('')}</div>
        </div></div></div></div>`;
  };
  pane.addEventListener('click', (e) => {
    const m = e.target.closest('[data-m]'); if (m) { mode = m.dataset.m; draw(); return; }
    const b = e.target.closest('[data-x]'); if (b) toast(b.dataset.x === 'send' ? '对方确认后开始传输，双方都能看到进度' : '选择接收文件的保存目录');
  });
  draw();
};

PANELS.hist = (pane) => {
  let q = '', onlyBlocked = false;
  const draw = () => {
    const items = DATA.history.filter((h) => (!q || h.text.toLowerCase().includes(q)) && (!onlyBlocked || h.blocked));
    $('.hist-b', pane).innerHTML = items.length ? `<table class="tbl"><thead><tr><th>时间</th><th>连接</th><th>内容</th><th></th></tr></thead><tbody>${items.map((h) => { const c = conn(h.connId); return `<tr><td class="dd od-nowrap">${fmtTime(h.at)}</td><td class="od-nowrap">${c ? `${tyTag(c.type)} ${esc(c.name)}` : '<span class="dd">(已删除)</span>'}</td><td class="mono" style="word-break:break-all">${h.blocked ? `<span class="tag t-prod" style="margin-right:6px">${ic('ban')}已拦截</span>` : ''}${esc(h.text)}</td><td class="acts"><button type="button" class="ibtn" aria-label="复制" data-cp="${h.id}">${ic('copy')}</button>${c ? `<button type="button" class="btn sm" data-open="${c.id}">打开连接</button>` : ''}</td></tr>`; }).join('')}</tbody></table>` : `<div class="empty"><b>${q || onlyBlocked ? '没有匹配的记录' : '暂无历史记录'}</b><span class="d">在终端、Redis、SQL 里执行过的命令会记在这里</span></div>`;
  };
  pane.innerHTML = `<div class="panel"><div class="panel-h"><h1>${ic('history')}历史记录</h1><div class="searchbox" style="inline-size:300px">${ic('search')}<label class="sr-only" for="hq">搜索命令或 SQL</label><input class="in" id="hq" placeholder="搜索命令或 SQL…"></div><label style="display:flex;gap:6px;align-items:center;font-size:12px"><input type="checkbox" id="hb">只看被拦截的</label><span class="r"><button type="button" class="btn" data-x="ref">${ic('refresh')}刷新</button></span></div><div class="panel-b hist-b"></div></div>`;
  $('#hq', pane).addEventListener('input', (e) => { q = e.target.value.trim().toLowerCase(); draw(); });
  $('#hb', pane).addEventListener('change', (e) => { onlyBlocked = e.target.checked; draw(); });
  pane.addEventListener('click', (e) => {
    const o = e.target.closest('[data-open]'); if (o) return openConn(o.dataset.open);
    const c = e.target.closest('[data-cp]'); if (c) return copy(DATA.history.find((h) => h.id === c.dataset.cp).text);
    if (e.target.closest('[data-x="ref"]')) { draw(); toast('已刷新'); }
  });
  draw();
  return { onShow: draw };
};

/* ---------- 工具箱：与 toolsPanel.ts 的工具清单一致 ---------- */
const TOOLS = [
  { id: 'net', group: '网络', icon: 'radar', name: '网络探测' },
  { id: 'json', group: '格式', icon: 'braces', name: 'JSON 格式化' },
  { id: 'xml', group: '格式', icon: 'code-x', name: 'JSON ⇄ XML', isNew: true },
  { id: 'md', group: '格式', icon: 'markdown', name: 'Markdown', isNew: true },
  { id: 'diff', group: '格式', icon: 'diff', name: '文本对比' },
  { id: 'regex', group: '格式', icon: 'regex', name: '正则测试', isNew: true },
  { id: 'url', group: '编码', icon: 'percent', name: 'URL 编解码' },
  { id: 'b64', group: '编码', icon: 'text', name: 'Base64' },
  { id: 'gbk', group: '编码', icon: 'text', name: 'GBK / 编码转换', isNew: true },
  { id: 'jwt', group: '编码', icon: 'token', name: 'JWT 解码' },
  { id: 'hash', group: '编码', icon: 'hash', name: '哈希 MD5/SHA' },
  { id: 'cert', group: '证书', icon: 'cert', name: '证书解析', isNew: true },
  { id: 'csv', group: '转换', icon: 'sheet', name: 'CSV → SQL', isNew: true },
  { id: 'cron', group: '转换', icon: 'timer', name: 'Cron 表达式', isNew: true },
  { id: 'time', group: '转换', icon: 'clock', name: '时间戳' },
  { id: 'subnet', group: '转换', icon: 'network', name: '子网计算' },
];
let toolPrefill = null, toolCur = 'json';
function openToolbox(id, prefill) { toolCur = id; toolPrefill = prefill ?? null; const ex = views.find((v) => v.id === 'panel:tools'); if (ex) { closeView(ex.id); } openPanel('tools'); }
PANELS.tools = (pane) => {
  let q = '';
  const SAMPLE = { json: '{"code":200,"message":"成功","data":{"pageInfo":{"pageNo":1,"pageSize":8,"totalNum":0},"records":[]}}', url: 'q=%E7%94%B7&region=%E5%8D%8E%E4%B8%9C', b64: '5Yqo5oCB5aGr5YaZ', jwt: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJvcHMiLCJleHAiOjE3OTk5OTk5OTl9.sig', time: String(Math.floor(NOW / 1000)), hash: 'linglong', regex: '2026-11-30 09:48:22.977 ERROR c.l.w.Advice - Timeout calling auth-service after 3000ms', subnet: '172.16.28.0/22', cron: '0 0/15 9-18 * * ?', net: toolPrefill || '172.16.28.60:3306' };
  const run = (id, src) => {
    try {
      if (id === 'json') return JSON.stringify(JSON.parse(src), null, 2);
      if (id === 'url') return decodeURIComponent(src);
      if (id === 'b64') return decodeURIComponent(escape(atob(src)));
      if (id === 'jwt') { const [h, p] = src.split('.'); const dec = (s) => JSON.stringify(JSON.parse(atob(s.replace(/-/g, '+').replace(/_/g, '/'))), null, 2); const pl = JSON.parse(atob(p)); return `// Header\n${dec(h)}\n\n// Payload\n${dec(p)}${pl.exp ? `\n\n// exp = ${new Date(pl.exp * 1000).toLocaleString('zh-CN')}${pl.exp * 1000 < Date.now() ? '（已过期）' : ''}` : ''}`; }
      if (id === 'time') { const n = +src; const d = new Date(n < 1e12 ? n * 1000 : n); return `本地时间   ${d.toLocaleString('zh-CN', { hour12: false })}\nISO 8601   ${d.toISOString()}\n秒         ${Math.floor(d / 1000)}\n毫秒       ${+d}`; }
      if (id === 'regex') return '模式  /(\\d{4}-\\d{2}-\\d{2} [\\d:.]+) (ERROR|WARN) (\\S+)/\n\n匹配 1 处\n  $1 = 2026-11-30 09:48:22.977\n  $2 = ERROR\n  $3 = c.l.w.Advice';
      if (id === 'subnet') { const [ip, bits] = src.split('/'); const b = +bits; const hosts = 2 ** (32 - b) - 2; return `网段       ${ip}/${b}\n掩码       ${[0, 8, 16, 24].map((s) => (0xffffffff << (32 - b) >>> 0) >>> (24 - s) & 255).join('.')}\n可用主机   ${hosts.toLocaleString()} 个\n范围       172.16.28.1 – 172.16.31.254\n广播       172.16.31.255`; }
      if (id === 'cron') return 'Quartz / Spring 格式（6 位，带秒）\n\n含义：每天 9:00–18:59，每 15 分钟执行一次\n\n接下来 5 次：\n  11-30 10:00:00\n  11-30 10:15:00\n  11-30 10:30:00\n  11-30 10:45:00\n  11-30 11:00:00';
      if (id === 'net') return `从本机探测 ${src}\n\nDNS      —（是 IP）\nTCP      连接成功 · 2 ms\nTLS      否\n\n要从服务器上探测，请在 SSH 标签页的「探测」侧栏里做`;
      if (id === 'hash') return 'MD5      4a1e5c2b8e…（示例）\nSHA-1    9c0a5f71d2…\nSHA-256  e3b7f28c41…';
      return '（示例）结果会实时显示在这里';
    } catch (err) { throw new Error(err.message); }
  };
  const draw = () => {
    const t = TOOLS.find((x) => x.id === toolCur);
    const list = TOOLS.filter((x) => !q || (x.name + x.id).toLowerCase().includes(q));
    const groups = [...new Set(list.map((x) => x.group))];
    pane.innerHTML = `<div class="panel"><div class="panel-h"><h1>${ic('toolbox')}工具箱</h1><div class="searchbox">${ic('search')}<label class="sr-only" for="tlq">搜索工具</label><input class="in" id="tlq" value="${esc(q)}" placeholder="搜工具：json、时间戳、乱码、cron…"></div></div>
      <div class="tool-l"><nav class="tool-nav" aria-label="工具">${groups.map((g) => `<div class="tg">${g}</div>` + list.filter((x) => x.group === g).map((x) => `<button type="button" class="ti" data-tool="${x.id}" aria-current="${x.id === toolCur}">${ic(x.icon)}<span class="nm">${x.name}</span>${x.isNew ? '<span class="tag t-new">新</span>' : ''}</button>`).join('')).join('') || '<div class="tree-empty"><b>没有这个工具</b></div>'}</nav>
        <div class="tool-main">
          <div class="tl-bar"><b style="color:var(--text-hi)">${t.name}</b>${t.id === 'json' ? `<div class="seg" role="group" aria-label="模式"><button type="button" aria-pressed="true">格式化</button><button type="button" aria-pressed="false">压缩</button><button type="button" aria-pressed="false">转义字符串</button><button type="button" aria-pressed="false">去转义</button></div><div class="seg" role="group" aria-label="缩进"><button type="button" aria-pressed="true">缩进 2</button><button type="button" aria-pressed="false">4</button><button type="button" aria-pressed="false">Tab</button></div>` : t.id === 'url' || t.id === 'b64' ? `<div class="seg" role="group" aria-label="方向"><button type="button" aria-pressed="true">解码</button><button type="button" aria-pressed="false">编码</button></div>` : ''}<span class="hint" style="margin-left:auto">输入后实时转换</span></div>
          <span></span>
          <div class="tl-io"><div><div class="lbl">输入<span class="r"><button type="button" class="ibtn" data-x="clr" aria-label="清空输入">${ic('x')}</button></span></div><label class="sr-only" for="tli">输入</label><textarea id="tli" spellcheck="false">${esc(SAMPLE[t.id] || '')}</textarea></div>
            <div><div class="lbl">结果<span class="r"><button type="button" class="ibtn" data-x="cp" aria-label="复制结果">${ic('copy')}</button></span></div><pre id="tlo" aria-live="polite"></pre></div></div>
        </div></div></div>`;
    const inp = $('#tli', pane), outEl = $('#tlo', pane);
    const go = () => { if (!inp.value.trim()) { outEl.innerHTML = '<span class="dd">在左边输入内容</span>'; return; } try { outEl.className = ''; outEl.textContent = run(t.id, inp.value.trim()); } catch (err) { outEl.className = 'tl-err'; outEl.textContent = '无法解析：' + err.message; } };
    inp.addEventListener('input', go); go();
    const tq = $('#tlq', pane);
    tq.addEventListener('input', () => { q = tq.value.trim().toLowerCase(); const p = tq.selectionStart; draw(); const n = $('#tlq', pane); n.focus(); n.setSelectionRange(p, p); });
  };
  pane.addEventListener('click', (e) => {
    const t = e.target.closest('[data-tool]'); if (t) { toolCur = t.dataset.tool; draw(); $(`[data-tool="${toolCur}"]`, pane)?.focus(); return; }
    const b = e.target.closest('[data-x]'); if (!b) return;
    if (b.dataset.x === 'cp') copy($('#tlo', pane).textContent, '结果已复制');
    else { $('#tli', pane).value = ''; $('#tli', pane).dispatchEvent(new Event('input')); $('#tli', pane).focus(); }
  });
  draw();
};

PANELS.team = (pane) => {
  pane.innerHTML = `<div class="panel"><div class="panel-h"><h1>${ic('team')}团队</h1><span class="sub">登录公司账号后，可以下载和同步团队项目</span><span class="r"><span class="dd" style="font-size:12px">ops@company · 交付一组</span><button type="button" class="btn" data-x="ref">${ic('refresh')}刷新</button></span></div>
    <div class="panel-b"><div class="od-stack" style="--od-gap:16px;max-width:900px">
      <div class="tm-note"><b>不登录也能用全部功能。</b>在客户电脑上连不到公司内网时，用「导出项目包 / 导入项目包」把项目带过去就行。</div>
      <div class="card"><div class="card-h"><b>交付一组</b><span class="tag t-muted">成员 8</span><span class="r"><span class="dd" style="font-size:11px">我的权限：可写 · 可上传 · 可导出</span></span></div>
        <table class="tbl"><thead><tr><th>团队项目</th><th>编号</th><th>本机状态</th><th>上次同步</th><th></th></tr></thead><tbody>
          ${[['liteaiss', 'LITEAISS', 'sync', NOW - 2 * H], ['华东客户现场', 'HD-SITE', 'ro', NOW - 3 * D], ['西南运营商', 'XN-ISP', 'none', null]].map((r) => `<tr><td>${r[0]}</td><td><span class="pj-code">${r[1]}</span></td><td>${r[2] === 'sync' ? `<span class="pj-team sync">${ic('cloud-sync')}已下载 · 可编辑</span>` : r[2] === 'ro' ? `<span class="pj-team ro">${ic('eye')}已下载 · 只读</span>` : '<span class="dd">未下载</span>'}</td><td class="dd">${r[3] ? ago(r[3]) : '—'}</td><td class="acts">${r[2] === 'none' ? `<button type="button" class="btn sm pri" data-x="dl">${ic('download')}下载到本机</button>` : `<button type="button" class="btn sm" data-x="sync">${ic('refresh')}${r[2] === 'ro' ? '更新' : '同步'}</button>`}</td></tr>`).join('')}
        </tbody></table></div>
      <div class="card"><div class="card-h"><b>同步规则</b></div><div class="card-b hint" style="display:grid;gap:6px">
        <span>${ic('check')} 连接、环境、服务控制台、证书元数据会同步；<b>密码和私钥不上传</b>，每个人在自己电脑上填。</span>
        <span>${ic('check')} 标记了「仅本机」的连接永远不会上传。</span>
        <span>${ic('check')} 两人同时改了同一个连接时，同步前会列出冲突让你选。</span></div></div>
    </div></div></div>`;
  pane.addEventListener('click', (e) => { const b = e.target.closest('[data-x]'); if (b) toast({ ref: '已刷新团队列表', dl: '已下载，出现在左侧「团队项目」里', sync: '已同步，没有冲突' }[b.dataset.x]); });
};

PANELS.settings = (pane) => {
  let sec = 'look', recKey = null;
  const S = { theme: document.documentElement.dataset.theme, font: 'Cascadia Mono', size: 13, lh: 1.2, cos: true, rc: 'menu', recon: true, log: false };
  const KEYS = [['toggleSide', '显示 / 隐藏项目栏', 'Ctrl+B'], ['findConn', '搜索连接', 'Ctrl+K'], ['closeTab', '关闭标签', 'Ctrl+W'], ['nextTab', '下一个标签', 'Ctrl+Tab'], ['dupSession', '复制会话', 'Ctrl+Shift+D'], ['termFind', '终端内搜索', 'Ctrl+F'], ['runSql', '执行 SQL', 'Ctrl+Enter']];
  const draw = () => {
    pane.innerHTML = `<div class="panel"><div class="panel-h"><h1>${ic('gear')}设置</h1></div><div class="set-l">
      <nav class="set-nav" aria-label="设置分类">${[['look', '外观与输入'], ['keys', '快捷键'], ['update', '升级与服务器']].map(([k, l]) => `<button type="button" data-sec="${k}" aria-current="${sec === k}">${l}</button>`).join('')}</nav>
      <div class="set-body">${sec === 'look' ? `<h2>外观与输入</h2><p class="sub">修改后立即生效，自动保存</p>
        <div class="set-sec">主题</div><div class="themes" role="radiogroup" aria-label="主题">${[['dark', '暗色', 'dk'], ['light', '亮色', 'lt'], ['system', '跟随系统', 'sys']].map(([m, l, sw]) => `<button type="button" class="th" role="radio" aria-checked="${S.theme === m}" aria-pressed="${S.theme === m}" data-thm="${m}"><span class="sw ${sw}"></span><span>${l}</span></button>`).join('')}</div>
        <div class="set-sec">终端字体</div><div style="display:flex;gap:12px;flex-wrap:wrap"><label class="sr-only" for="sf">字体</label><select class="in" id="sf" style="width:240px">${['Cascadia Mono', 'Consolas', 'JetBrains Mono', 'Sarasa Mono SC'].map((f) => `<option${f === S.font ? ' selected' : ''}>${f}</option>`).join('')}</select><label class="sr-only" for="ss">字号</label><select class="in" id="ss" style="width:110px">${[11, 12, 13, 14, 16, 18].map((n) => `<option value="${n}"${n === S.size ? ' selected' : ''}>字号 ${n}</option>`).join('')}</select><label class="sr-only" for="sl">行高</label><select class="in" id="sl" style="width:110px">${[1, 1.1, 1.2, 1.3, 1.5].map((n) => `<option${n === S.lh ? ' selected' : ''}>行高 ${n}</option>`).join('')}</select></div>
        <div class="set-sec">鼠标行为</div><div class="mouse">
          <div class="mc"><b>选中文字时</b><label><input type="radio" name="cos" checked>自动复制到剪贴板</label><label><input type="radio" name="cos">不复制，需按快捷键</label></div>
          <div class="mc"><b>在终端里右键</b><label><input type="radio" name="rc">直接粘贴</label><label><input type="radio" name="rc" checked>弹出菜单（复制 / 粘贴 / 搜索…）</label></div></div>
        <p class="hint">无论哪种设置，<span class="kbd">Ctrl+Insert</span> 复制、<span class="kbd">Shift+Insert</span> 粘贴都始终可用。</p>
        <div class="set-sec">连接与日志</div><div class="mouse">
          <div class="mc"><b>断线自动重连</b><label><input type="checkbox" checked>网络断开后自动重连，并回到原来的目录</label><span class="dd" style="font-size:11.5px">间隔 2、4、8 … 秒逐步拉长，最多重试 10 次；等待时按任意键立即重连</span></div>
          <div class="mc"><b>会话日志</b><label><input type="checkbox">所有 SSH 会话自动保存日志</label><span class="dd" style="font-size:11.5px">未开启时，也可在终端工具栏点「录制」单独记录某个会话</span></div></div>` :
        sec === 'keys' ? `<h2>快捷键</h2><p class="sub">点击右侧按键框后按下新的组合键；Esc 取消</p><table class="tbl keys-tbl"><thead><tr><th>操作</th><th>快捷键</th></tr></thead><tbody>${KEYS.map(([id, l, k]) => `<tr><td>${l}</td><td><button type="button" class="krec" data-key="${id}" aria-pressed="${recKey === id}">${recKey === id ? '请按下组合键…' : k}</button></td></tr>`).join('')}</tbody></table>` :
        `<h2>升级与服务器</h2><p class="sub">团队功能和检查更新用同一台公司服务器</p>
          <div class="fieldrow"><label for="su">服务器地址</label><input class="in mono" id="su" value="https://deck.company.internal"></div>
          <div class="fieldrow"><label>当前版本</label><span class="mono">v0.33.0</span></div>
          <div class="fieldrow"><label>最新版本</label><span style="display:flex;gap:8px;align-items:center"><span class="mono" style="color:var(--accent)">v0.34.0</span><button type="button" class="btn pri sm" data-x="upd">${ic('download')}下载并安装</button></span></div>
          <div class="fieldrow"><label>更新通道</label><select class="in" style="width:200px"><option>稳定版</option><option>测试版</option></select></div>`}</div></div></div>`;
  };
  pane.addEventListener('click', (e) => {
    const s = e.target.closest('[data-sec]'); if (s) { sec = s.dataset.sec; draw(); return; }
    const t = e.target.closest('[data-thm]'); if (t) { S.theme = t.dataset.thm; setTheme(S.theme === 'system' ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : S.theme); draw(); return; }
    const k = e.target.closest('[data-key]'); if (k) { recKey = k.dataset.key; draw(); $(`[data-key="${recKey}"]`, pane).focus(); return; }
    if (e.target.closest('[data-x="upd"]')) toast('正在下载 v0.34.0，完成后重启即可安装');
  });
  pane.addEventListener('keydown', (e) => {
    if (!recKey || !e.target.closest('[data-key]')) return;
    e.preventDefault(); e.stopPropagation();
    if (e.key === 'Escape') { recKey = null; draw(); return; }
    if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
    const combo = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.key.length === 1 ? e.key.toUpperCase() : e.key].filter(Boolean).join('+');
    const row = KEYS.find((x) => x[0] === recKey); row[2] = combo; const id = recKey; recKey = null; draw(); $(`[data-key="${id}"]`, pane)?.focus(); toast(`已设为 ${combo}`);
  });
  draw();
};

/* ================= 主题 ================= */
function setTheme(t) {
  document.documentElement.dataset.theme = t;
  const b = $('#themeBtn');
  b.innerHTML = ic(t === 'dark' ? 'sun' : 'moon');
  b.setAttribute('aria-label', t === 'dark' ? '切换亮色主题' : '切换暗色主题');
}
$('#themeBtn').addEventListener('click', () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));
$('#updBtn').addEventListener('click', () => { openPanel('settings'); });

/* ================= 全局快捷键 ================= */
window.addEventListener('keydown', (e) => {
  if (e.target.closest?.('.keys-tbl') || $('.lock')) return;
  const mod = e.ctrlKey || e.metaKey;
  const k = e.key.toLowerCase();
  if (mod && k === 'b') { e.preventDefault(); toggleSide(); }
  else if (mod && k === 'k') { e.preventDefault(); focusSearch(); }
  else if (mod && k === 'w') { if (active) { e.preventDefault(); closeView(active); } }
  else if (mod && e.key === 'Tab') { e.preventDefault(); const i = views.findIndex((v) => v.id === active); const n = views[(i + (e.shiftKey ? views.length - 1 : 1)) % views.length]; if (n) activate(n.id); }
  else if (mod && e.shiftKey && k === 'd') { const v = views.find((x) => x.id === active); if (v?.connId) { e.preventDefault(); openConn(v.connId); } }
});

/* ================= 启动：对应 start() —— 先开主页，再恢复上次的标签 ================= */
openPanel('home');
openConn('c3', false);
openConn('c6', false);
openConn('c7', false);
activate('panel:home');
drawTree(); drawRail(); drawStatus();
