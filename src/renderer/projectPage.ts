import { h, clear, call, toast, typeTag, ENV_CLASS, confirmDelete } from './util';
import { S, Conn, Cert, onChange, type Project } from './state';
import { consolesOf, openConsole, editConsole, onConsolesChange } from './consoles';
import { KIND_LABEL } from './certCenter';
import { editConnection } from './connEditor';
import { exportProjectDialog } from './projectPack';
import { isLocked, unlockDialog, onLockChange } from './projectLockUi';

/**
 * The project page: one place to configure a project. The tree lives in the global sidebar;
 * this is the right-hand side, with 连接 / 控制台 / 证书 / 端口转发 for the selected project or env.
 */
export type Sel = { kind: 'project' | 'env'; id: string };
let sel: Sel | undefined = (() => {
  try { return JSON.parse(localStorage.getItem('sd.proj.sel') ?? 'null') ?? undefined; } catch { return undefined; }
})();
const selListeners = new Set<() => void>();
export function projectSel() { return sel; }
/** Select a project or environment; the page and the tree highlight follow. */
export function selectNode(s: Sel | undefined) {
  sel = s;
  localStorage.setItem('sd.proj.sel', JSON.stringify(s ?? null));
  for (const f of selListeners) f();
}
export function onProjectSel(f: () => void) { selListeners.add(f); }

interface FwRule { id: string; name: string; via: string[]; targetHost: string; targetPort: number; localPort: number; autoStart: boolean }
interface FwStatus { id: string; running: boolean; error?: string }

const envsOf = (projectId: string) => S.data.envs.filter((e) => e.projectId === projectId);
const connsOf = (envId: string) => S.data.connections.filter((c) => c.envId === envId);
const certsOf = (envId: string) => S.data.certs.filter((c) => c.envId === envId);
/** Envs in scope for the current selection: one env, or all envs of a project. */
function scope(): { project?: Project; envIds: string[]; envId?: string } {
  const d = S.data;
  if (sel?.kind === 'env') {
    const env = d.envs.find((e) => e.id === sel!.id);
    if (env) return { project: d.projects.find((p) => p.id === env.projectId), envIds: [env.id], envId: env.id };
  }
  if (sel?.kind === 'project') {
    const p = d.projects.find((x) => x.id === sel!.id);
    if (p) return { project: p, envIds: envsOf(p.id).map((e) => e.id) };
  }
  const first = d.projects[0];
  return first ? { project: first, envIds: envsOf(first.id).map((e) => e.id) } : { envIds: [] };
}

export function projectPanel(): HTMLElement {
  let sub = (localStorage.getItem('sd.proj.sub') as 'conns' | 'consoles' | 'certs' | 'fw') ?? 'conns';
  let fw: { rules: FwRule[]; status: FwStatus[] } = { rules: [], status: [] };
  const el = h('div', { class: 'panel proj-page' });
  const setSub = (s: typeof sub) => { sub = s; localStorage.setItem('sd.proj.sub', s); draw(); };
  const envName = (id: string) => S.data.envs.find((e) => e.id === id)?.name ?? '';
  const envKind = (id: string) => S.data.envs.find((e) => e.id === id)?.kind ?? 'dev';
  const envTag = (id: string) => h('span', { class: `tag ${ENV_CLASS[envKind(id)]}` }, envName(id));

  /** Section header with a count and an optional action. */
  const sect = (title: string, n: number, act?: Node) => h('div', { class: 'pp-sect' }, title, h('span', { class: 'd' }, String(n)), act);

  // ---- 连接 ----
  function connCard(c: Conn) {
    const open = S.data.envs.find((e) => e.id === c.envId);
    return h('div', { class: 'pp-card', ondblclick: () => openConnFn?.(c.id) },
      h('div', { class: 't' }, typeTag(c.type), h('b', null, c.name),
        c.readOnly && h('span', { class: 'chip ro' }, '只读')),
      h('div', { class: 'a' }, `${c.username ? c.username + '@' : ''}${c.host}:${c.port}`),
      h('div', { class: 'm' },
        !scope().envId && open && envTag(c.envId),
        c.jumpChain.length > 0 && h('span', { class: 'chip tun' }, `经 ${c.jumpChain.map((id) => S.conn(id)?.name ?? '?').join(' → ')}`),
        c.tls?.enabled && h('span', { class: 'chip cert' }, 'TLS'),
        h('span', { class: 'pp-acts' },
          h('span', { title: '编辑', onclick: (e: Event) => { e.stopPropagation(); editConnection(c.envId, c); } }, '✎'),
          h('span', { title: '删除', onclick: (e: Event) => { e.stopPropagation(); deleteConnFn?.(c); } }, '🗑')),
        h('button', { class: 'btn pri pp-open', onclick: () => openConnFn?.(c.id) }, '打开')));
  }

  function drawConns(body: HTMLElement) {
    const s = scope();
    const all = s.envIds.flatMap(connsOf);
    const groups: [string, Conn[]][] = [
      ['服务器', all.filter((c) => c.type === 'ssh')],
      ['数据库 / 缓存 / 中间件', all.filter((c) => c.type !== 'ssh')],
    ];
    clear(body,
      !all.length && h('div', { class: 'empty', style: { height: '220px' } },
        h('b', null, '这里还没有连接'),
        h('div', null, s.envId ? `在「${envName(s.envId)}」里新建连接，或从 Xshell / 项目包导入` : '选一个环境后新建连接'),
        h('button', { class: 'btn pri', onclick: () => newConnFn?.(s.envId ?? s.envIds[0]) }, '＋ 新建连接')),
      groups.map(([label, list]) => list.length ? [sect(label, list.length), h('div', { class: 'pp-grid' }, list.map(connCard))] : null),
      all.length > 0 && h('div', { class: 'pp-grid' }, h('div', { class: 'pp-add', onclick: () => newConnFn?.(s.envId ?? s.envIds[0]) }, '＋ 新建连接')));
  }

  // ---- 控制台 ----
  function drawConsoles(body: HTMLElement) {
    const s = scope();
    const list = s.envIds.flatMap((id) => consolesOf(id));
    clear(body,
      !list.length && h('div', { class: 'empty', style: { height: '220px' } },
        h('b', null, '还没有服务控制台'),
        h('div', null, '把 Nacos、PowerJob 这些管理界面配一次，之后点一下就能用浏览器打开'),
        h('button', { class: 'btn pri', onclick: () => editConsole(s.envId ?? s.envIds[0]) }, '＋ 添加服务')),
      list.length > 0 && h('div', { class: 'pp-grid' },
        list.map((c) => h('div', { class: 'pp-card', ondblclick: () => openConsole(c) },
          h('div', { class: 't' }, h('span', { class: 'pp-ic' }, '🌐'), h('b', null, c.name)),
          h('div', { class: 'a', title: c.url }, c.resolved.url ?? c.url),
          c.resolved.problem && h('div', { class: 'r', style: { fontSize: '11.5px' } }, c.resolved.problem),
          h('div', { class: 'm' },
            !s.envId && envTag(c.envId),
            c.viaJump && h('span', { class: 'chip tun' }, '⇄ 经跳板机'),
            c.note && h('span', { class: 'chip', title: c.note }, c.note.length > 14 ? c.note.slice(0, 14) + '…' : c.note),
            h('span', { class: 'pp-acts' }, h('span', { title: '编辑', onclick: (e: Event) => { e.stopPropagation(); editConsole(c.envId, c); } }, '✎')),
            h('button', { class: 'btn pri pp-open', disabled: !c.resolved.url, onclick: () => openConsole(c) }, '打开 ↗')))),
        h('div', { class: 'pp-add', onclick: () => editConsole(s.envId ?? s.envIds[0]) }, '＋ 添加服务')));
  }

  // ---- 证书 ----
  function drawCerts(body: HTMLElement) {
    const s = scope();
    const list = s.envIds.flatMap(certsOf);
    const shared = S.data.certs.filter((c) => !c.envId);
    const daysLeft = (na?: string) => (na ? Math.floor((new Date(na).getTime() - Date.now()) / 86400000) : undefined);
    const row = (c: Cert) => {
      const dl = daysLeft(c.notAfter);
      const used = S.data.connections.filter((x) => x.keyId === c.id || x.tls?.caId === c.id || x.tls?.certId === c.id || x.tls?.keyId === c.id);
      return h('tr', null,
        h('td', null, c.name),
        h('td', null, h('span', { class: 'chip' }, KIND_LABEL[c.kind])),
        h('td', { class: 'd' }, c.envId ? envName(c.envId) : '通用'),
        h('td', { class: dl === undefined ? 'd' : dl < 0 ? 'r' : dl < 30 ? 'y' : 'g' }, dl === undefined ? '—' : dl < 0 ? `已过期 ${-dl} 天` : `${c.notAfter!.slice(0, 10)}（剩 ${dl} 天）`),
        h('td', { class: 'd' }, used.map((u) => u.name).join('、') || '—'));
    };
    clear(body,
      !list.length && !shared.length
        ? h('div', { class: 'empty', style: { height: '220px' } },
            h('b', null, '还没有证书'),
            h('div', null, '把服务器上拿下来的证书文件夹直接拖进证书中心，会按环境归类'),
            h('button', { class: 'btn pri', onclick: () => openPanelFn?.('certs') }, '🔑 打开证书中心'))
        : [
            sect(s.envId ? `「${envName(s.envId)}」的证书` : '本项目的证书', list.length,
              h('button', { class: 'btn', style: { marginLeft: 'auto' }, onclick: () => openPanelFn?.('certs') }, '🔑 在证书中心管理')),
            list.length ? h('div', { class: 'pp-tbl' }, h('table', { 'data-grid-key': 'pp-certs' },
              h('thead', null, h('tr', null, h('th', null, '名称'), h('th', null, '类型'), h('th', null, '环境'), h('th', null, '有效期'), h('th', null, '被引用'))),
              h('tbody', null, list.map(row)))) : h('div', { class: 'd', style: { fontSize: '12px', marginBottom: '16px' } }, '这个范围里还没有证书。拖证书文件夹到证书中心，或在那里把「通用」里的证书拖到对应环境。'),
            shared.length > 0 && [sect('通用（各项目共用）', shared.length),
              h('div', { class: 'pp-tbl' }, h('table', { 'data-grid-key': 'pp-certs-shared' },
                h('thead', null, h('tr', null, h('th', null, '名称'), h('th', null, '类型'), h('th', null, '环境'), h('th', null, '有效期'), h('th', null, '被引用'))),
                h('tbody', null, shared.map(row))))],
          ]);
  }

  // ---- 端口转发 ----
  function drawFw(body: HTMLElement) {
    const s = scope();
    const ids = new Set(s.envIds.flatMap(connsOf).map((c) => c.id));
    // A rule belongs to this scope when it hops through one of this project's SSH connections.
    const list = fw.rules.filter((r) => r.via.some((v) => ids.has(v)));
    const st = (id: string) => fw.status.find((x) => x.id === id);
    clear(body,
      sect('端口转发', list.length, h('button', { class: 'btn', style: { marginLeft: 'auto' }, onclick: () => openPanelFn?.('forwards') }, '⇄ 在端口转发里管理')),
      list.length
        ? h('div', { class: 'pp-tbl' }, h('table', { 'data-grid-key': 'pp-fw' },
            h('tr', null, h('th', null, '名称'), h('th', null, '本机端口'), h('th', null, '目标'), h('th', null, '经过'), h('th', null, '状态')),
            list.map((r) => h('tr', null,
              h('td', null, r.name),
              h('td', { class: 'mono' }, `127.0.0.1:${r.localPort}`),
              h('td', { class: 'mono d' }, `${r.targetHost}:${r.targetPort}`),
              h('td', { class: 'd' }, r.via.map((v) => S.conn(v)?.name ?? '?').join(' → ')),
              h('td', null, st(r.id)?.running ? h('span', { class: 'chip ok' }, '● 运行中') : st(r.id)?.error ? h('span', { class: 'chip bad', title: st(r.id)!.error }, '● 出错') : h('span', { class: 'chip' }, '未启动'))))))
        : h('div', { class: 'empty', style: { height: '200px' } },
            h('b', null, '这个项目还没有端口转发'),
            h('div', null, '现场的控制台只能内网访问时，经跳板机映射到本机，浏览器打开 localhost 即可'),
            h('button', { class: 'btn pri', onclick: () => openPanelFn?.('forwards') }, '⇄ 新建端口转发')));
  }

  function draw() {
    const s = scope();
    if (!s.project) {
      clear(el, h('div', { class: 'panel-h' }, h('b', null, '▤ 项目')),
        h('div', { class: 'empty' }, h('b', null, '还没有项目'),
          h('div', null, '在左侧点「＋ 新建」创建第一个项目，会自动生成生产 / 测试 / 开发三个环境'),
          h('button', { class: 'btn pri', onclick: () => newProjectFn?.() }, '＋ 新建项目')));
      return;
    }
    // Project lock: the page shows nothing of a locked project but an unlock button.
    if (isLocked(s.project.id)) {
      const pid = s.project.id;
      clear(el, h('div', { class: 'pp-head' }, h('span', { class: 'crumb' }, `${s.project.name} ›`), h('span', { class: 'pj-code big' }, s.project.code)),
        h('div', { class: 'empty' }, h('b', null, '🔒 这个项目已锁定'),
          h('div', null, '输入项目密码后才能看到它的连接、控制台和证书'),
          h('button', { class: 'btn pri', onclick: () => unlockDialog(pid) }, '解锁项目')));
      return;
    }
    const conns = s.envIds.flatMap(connsOf).length;
    const cons = s.envIds.flatMap((id) => consolesOf(id)).length;
    const certs = s.envIds.flatMap(certsOf).length;
    const ids = new Set(s.envIds.flatMap(connsOf).map((c) => c.id));
    const fwN = fw.rules.filter((r) => r.via.some((v) => ids.has(v))).length;
    const ssh = s.envId ? S.data.connections.find((c) => c.envId === s.envId && c.type === 'ssh') : undefined;
    const body = h('div', { class: 'pp-body' });
    const tab = (k: typeof sub, label: string, n: number) =>
      h('span', { class: sub === k ? 'on' : '', onclick: () => setSub(k) }, label, h('small', null, String(n)));
    clear(el,
      h('div', { class: 'pp-head' },
        h('span', { class: 'crumb' }, `${s.project.name} ›`),
        h('span', { class: `pj-code big ${s.project.codeConfirmed ? '' : 'unc'}`, title: s.project.codeConfirmed ? '项目编号（不能改）' : '自动生成的编号，还没确认，点「项目信息」可以改' }, s.project.code),
        h('b', null, s.envId ? envName(s.envId) : '全部环境'),
        h('span', { class: 'd', style: { fontSize: '12px' } },
          (ssh ? `SSH ${ssh.host} · ` : '') + `${conns} 个连接 · ${cons} 个控制台 · ${certs} 个证书`),
        h('span', { style: { marginLeft: 'auto', display: 'flex', gap: '8px' } },
          h('button', { class: 'btn', onclick: () => editProjectFn?.(s.project!.id) }, 'ℹ 项目信息'),
          h('button', { class: 'btn', onclick: () => exportProjectDialog(s.project!.id) }, '⇪ 导出项目'),
          h('button', { class: 'btn pri', onclick: () => newConnFn?.(s.envId ?? s.envIds[0]) }, '＋ 新建连接'))),
      h('div', { class: 'pp-sub' }, tab('conns', '连接', conns), tab('consoles', '控制台', cons), tab('certs', '证书', certs), tab('fw', '端口转发', fwN)),
      body);
    if (sub === 'conns') drawConns(body);
    else if (sub === 'consoles') drawConsoles(body);
    else if (sub === 'certs') drawCerts(body);
    else drawFw(body);
  }

  const refreshFw = async () => {
    try { fw = await call<{ rules: FwRule[]; status: FwStatus[] }>('fwList'); } catch { /* locked */ }
    if (el.isConnected) draw();
  };
  onChange(draw);
  onConsolesChange(draw);
  onProjectSel(draw);
  onLockChange(() => { if (el.isConnected) draw(); });
  draw();
  refreshFw();
  return el;
}

/** Wired by main.ts so the page can open tabs and dialogs without importing main (circular). */
export let openConnFn: ((id: string) => void) | undefined;
export let newConnFn: ((envId: string) => void) | undefined;
export let deleteConnFn: ((c: Conn) => void) | undefined;
export let newProjectFn: (() => void) | undefined;
export let openPanelFn: ((kind: string) => void) | undefined;
export let editProjectFn: ((id: string) => void) | undefined;
export function wireProjectPage(w: { openConn: (id: string) => void; newConn: (envId: string) => void; deleteConn: (c: Conn) => void; newProject: () => void; openPanel: (k: string) => void; editProject: (id: string) => void }) {
  openConnFn = w.openConn; newConnFn = w.newConn; deleteConnFn = w.deleteConn; newProjectFn = w.newProject; openPanelFn = w.openPanel; editProjectFn = w.editProject;
}
