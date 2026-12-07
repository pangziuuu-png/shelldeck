import { h, clear, call, toast, typeTag, ENV_CLASS, confirmDelete } from './util';
import { S, Conn, Cert, onChange, type Project } from './state';
import { consolesOf, openConsole, editConsole, onConsolesChange } from './consoles';
import { KIND_LABEL } from './certCenter';
import { editConnection } from './connEditor';
import { exportProjectDialog } from './projectPack';
import { isLocked, unlockDialog, onLockChange } from './projectLockUi';
import { syncDialog } from './teamSync';
import { icon } from './icons';

/** New connections from 全部环境 go to 测试 first (safest), else the first env. */
const defaultEnv = (envs: { id: string; kind: string }[]) => (envs.find((e) => e.kind === 'test') ?? envs[0])?.id;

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
  const sect = (title: string, n: number, act?: Node) => h('div', { class: 'pp-sect' }, h('b', null, title), h('span', { class: 'n' }, String(n)), act && h('span', { class: 'r' }, act));

  // ---- 连接 ---- (card per design: type, name, live dot / address / tags / last used · edit · delete · 打开)
  function connCard(c: Conn) {
    const key = c.authMethod === 'key' && c.keyId ? S.data.certs.find((x) => x.id === c.keyId)?.name : undefined;
    const online = connOnlineFn?.(c.id);
    const edit = h('button', { class: 'ibtn', title: '编辑', 'aria-label': '编辑', onclick: (e: Event) => { e.stopPropagation(); editConnection(c.envId, c); } }, icon('edit'));
    const del = h('button', { class: 'ibtn dan', title: '删除', 'aria-label': '删除', onclick: (e: Event) => { e.stopPropagation(); deleteConnFn?.(c); } }, icon('trash'));
    return h('div', { class: 'pp-card', 'data-card-conn': c.id, ondblclick: () => openConnFn?.(c.id) },
      h('div', { class: 't' }, typeTag(c.type), h('b', { class: 'od-truncate', title: c.name }, c.name),
        h('span', { class: `cdot ${online ? 'on' : ''}`, title: online ? '已连接' : '未连接' })),
      h('div', { class: 'a mono od-truncate', title: addr(c) }, addr(c)),
      h('div', { class: 'm' },
        !scope().envId && envTag(c.envId),
        c.readOnly && h('span', { class: 'tag t-ro' }, '只读'),
        key && h('span', { class: 'tag t-muted', title: `私钥 ${key}` }, `私钥 ${key}`),
        c.jumpChain.length > 0 && h('span', { class: 'tag t-muted', title: `经 ${c.jumpChain.map((id) => S.conn(id)?.name ?? '?').join(' → ')}` }, `经 ${c.jumpChain.map((id) => S.conn(id)?.name ?? '?').join(' → ')}`),
        c.tls?.enabled && h('span', { class: 'tag t-muted' }, 'TLS'),
        c.askPassword && h('span', { class: 'tag t-muted', title: '每次连接时输入密码' }, '不存密码')),
      h('div', { class: 'f' },
        h('span', { class: 'dd' }, used(c.lastUsedAt)),
        h('span', { class: 'sp' }),
        edit, del,
        h('button', { class: 'btn sm pri pp-open', onclick: (e: Event) => { e.stopPropagation(); openConnFn?.(c.id); } }, icon('play'), '打开')));
  }
  const addr = (c: Conn) => `${c.username ? c.username + '@' : ''}${c.host}:${c.port}${c.database ? ` / ${c.database}` : ''}`;
  /** 「50 分钟前」 like the design; 未使用 for connections never opened. */
  const used = (t?: number) => {
    if (!t) return '未使用';
    const m = Math.round((Date.now() - t) / 60000);
    return m < 1 ? '刚刚' : m < 60 ? `${m} 分钟前` : m < 1440 ? `${Math.round(m / 60)} 小时前` : `${Math.round(m / 1440)} 天前`;
  };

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
      all.length > 0 && h('div', { class: 'pp-grid' }, h('button', { class: 'pp-add', onclick: () => newConnFn?.(s.envId ?? defaultEnv(S.data.envs.filter((e) => s.envIds.includes(e.id)))) }, icon('plus'), '新建连接')));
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
    const p = s.project;
    const conns = s.envIds.flatMap(connsOf).length;
    const cons = s.envIds.flatMap((id) => consolesOf(id)).length;
    const certs = s.envIds.flatMap(certsOf).length;
    const ids = new Set(s.envIds.flatMap(connsOf).map((c) => c.id));
    const fwN = fw.rules.filter((r) => r.via.some((v) => ids.has(v))).length;
    const body = h('div', { class: 'pp-body' });
    const allEnvs = envsOf(p.id).sort((a, b) => ({ prod: 0, test: 1, dev: 2 } as any)[a.kind] - ({ prod: 0, test: 1, dev: 2 } as any)[b.kind]);
    const t = p.team;
    const teamRo = !!t && (!!t.revoked || !!t.readOnly);
    const ago = (ms?: number) => (ms ? used(ms) : '');

    // Title line: name, code, team tag (design .pp-title)
    const title = h('div', { class: 'pp-title' },
      h('h1', { class: 'od-truncate', title: p.name }, p.name),
      h('span', { class: `pj-code big ${p.codeConfirmed ? '' : 'unc'}`, title: p.codeConfirmed ? `项目编号 ${p.code}（已确认，不能改）` : '自动生成的编号，还没确认，点「项目信息」可以改' }, p.code),
      t && h('span', { class: `pj-team ${t.revoked ? (t.revoked.reason === 'deleted' ? 'del' : 'lk') : t.readOnly ? 'ro' : 'sync'}`,
        title: `团队${t.teamName ? `「${t.teamName}」` : ''}项目 · ${t.revoked ? '已失去权限' : t.readOnly ? '只读' : '可编辑'}${t.lastSyncAt ? ` · 上次同步 ${ago(t.lastSyncAt)}` : ''}` },
        icon('team'), t.revoked ? '已失效' : t.readOnly ? '团队 · 只读' : '团队'));
    // Meta line: note (customer / contract), team, last sync
    const meta = [p.note, t && `团队${t.teamName ? `「${t.teamName}」` : ''}${t.lastSyncAt ? ` · 上次同步 ${ago(t.lastSyncAt)}` : ''}`].filter(Boolean) as string[];
    const metaEl = meta.length ? h('div', { class: 'pp-meta' }, ...meta.flatMap((m, i) => [i ? h('span', { class: 'sep' }, '·') : null, h('span', { class: i === 0 ? 'od-truncate' : '' }, m)])) : null;
    const moreBtn = h('button', { class: 'ibtn', title: '更多', 'aria-label': '更多', onclick: (e: MouseEvent) => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); projectMenuFn?.(p.id, p.name, r.left, r.bottom + 4); } }, icon('more'));
    const acts = h('div', { class: 'pp-acts' },
      t && !t.revoked && h('button', { class: 'btn', onclick: () => syncDialog(p.id) }, icon('refresh'), t.readOnly ? '从团队更新' : '和团队同步'),
      h('button', { class: 'btn', onclick: () => editProjectFn?.(p.id) }, icon('info'), '项目信息'),
      h('button', { class: 'btn', disabled: !!t && (!!t.revoked || !t.perms?.export) || undefined, title: t && !t.perms?.export ? '没有导出权限' : undefined, onclick: () => exportProjectDialog(p.id) }, icon('export'), '导出'),
      h('button', { class: 'btn pri', disabled: teamRo || undefined, title: teamRo ? '团队只读项目不能新建' : undefined, onclick: () => newConnFn?.(s.envId ?? defaultEnv(allEnvs)) }, icon('plus'), '新建连接'),
      moreBtn);

    // Environment chips (design .pp-envs): 全部环境 / 生产 / 测试 / 开发 with connection counts
    const chip = (envId: string | null, label: string, n: number, kind?: string) =>
      h('button', { class: 'pp-env', 'data-env': kind, 'data-scope': envId ? undefined : 'all', 'aria-selected': String((envId ?? null) === (s.envId ?? null)),
        onclick: () => selectNode(envId ? { kind: 'env', id: envId } : { kind: 'project', id: p.id }) },
        kind && h('span', { class: 'dot' }), h('span', { class: 'nm' }, label), h('span', { class: 'n' }, String(n)));
    const envChips = h('div', { class: 'pp-envs', role: 'tablist', 'aria-label': '环境' },
      chip(null, '全部环境', allEnvs.flatMap((e) => connsOf(e.id)).length),
      allEnvs.map((e) => chip(e.id, e.name, connsOf(e.id).length, e.kind)));

    // Overview per environment (design .pp-ov): {ip}, 保护, 证书
    const ov = (envId: string) => {
      const e = S.data.envs.find((x) => x.id === envId)!;
      const list = connsOf(envId);
      const ssh = list.find((c) => c.type === 'ssh');
      const ro = list.filter((c) => c.readOnly).length;
      const soon = certsOf(envId).filter((c) => c.notAfter && new Date(c.notAfter).getTime() - Date.now() < 30 * 86400000).length;
      return h('div', { class: 'pp-ov', 'data-env': e.kind, onclick: () => selectNode({ kind: 'env', id: envId }), title: `只看「${e.name}」` },
        h('div', { class: 'h' }, h('span', { class: `tag ${ENV_CLASS[e.kind]}` }, e.name), h('span', { class: 'dd' }, `${list.length} 个连接`)),
        h('dl', null,
          h('dt', null, '{ip}'), h('dd', { class: 'mono' }, ssh ? ssh.host : h('span', { class: 'dd' }, '还没有 SSH')),
          h('dt', null, '保护'), h('dd', null, !list.length ? h('span', { class: 'dd' }, '—') : ro === list.length ? h('span', { class: 'ok-t' }, icon('shield'), ' 全部只读') : ro ? h('span', { class: 'dd' }, `${ro} 个只读`) : h('span', { class: 'dd' }, '可写')),
          h('dt', null, '证书'), h('dd', null, soon ? h('span', { class: 'exp-warn' }, `${soon} 张即将到期或已过期`) : h('span', { class: 'dd' }, certsOf(envId).length ? '正常' : '—'))));
    };
    const ovs = h('div', { class: 'pp-ovs' }, (s.envId ? [s.envId] : allEnvs.map((e) => e.id)).map(ov));

    // Sub tabs (design .pp-subs)
    const tab = (k: typeof sub, label: string, n: number) =>
      h('button', { role: 'tab', 'aria-selected': String(sub === k), 'data-sub': k, onclick: () => setSub(k) }, label, h('span', { class: 'n' }, String(n)));

    clear(el,
      h('div', { class: 'pp-head' }, title, metaEl, acts),
      h('div', { class: 'pp-scroll' },
        envChips,
        ovs,
        h('div', { class: 'subtabs pp-subs', role: 'tablist' }, tab('conns', '连接', conns), tab('consoles', '控制台', cons), tab('certs', '证书', certs), tab('fw', '端口转发', fwN)),
        body));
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
export let projectMenuFn: ((id: string, name: string, x: number, y: number) => void) | undefined;
export let connOnlineFn: ((connId: string) => boolean) | undefined;
export function wireProjectPage(w: { openConn: (id: string) => void; newConn: (envId: string) => void; deleteConn: (c: Conn) => void; newProject: () => void; openPanel: (k: string) => void; editProject: (id: string) => void; projectMenu?: (id: string, name: string, x: number, y: number) => void; connOnline?: (id: string) => boolean }) {
  openConnFn = w.openConn; newConnFn = w.newConn; deleteConnFn = w.deleteConn; newProjectFn = w.newProject; openPanelFn = w.openPanel; editProjectFn = w.editProject;
  projectMenuFn = w.projectMenu; connOnlineFn = w.connOnline;
}
