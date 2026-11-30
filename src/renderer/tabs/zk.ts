import { h, clear, call, toast, guarded, modal, fmtTime } from '../util';
import { split } from '../splitter';
import { Conn, S } from '../state';
import { icon } from '../icons';
import { connBar, barBtn, barIcon, roBar } from '../connBar';

interface ZkStat { version: number; cversion: number; aversion: number; numChildren: number; dataLength: number; ctime: number; mtime: number; czxid: string; mzxid: string; ephemeralOwner: string; ephemeral: boolean }
interface ZkChild { name: string; path: string; numChildren: number; ephemeral: boolean; dataLength: number }
interface ZkAcl { perms: string; scheme: string; id: string }
interface ZkNode { path: string; text: string; hex: string; binary: boolean; size: number; truncated: boolean; stat: ZkStat; acl: ZkAcl[] }
interface ZkServer { addr: string; ok: boolean; mode?: string; connections?: number; avgLatency?: number; outstanding?: number; nodes?: number; error?: string }

const FOUR = ['stat', 'srvr', 'mntr', 'ruok', 'conf', 'envi', 'cons', 'wchs'];
const join = (p: string, n: string) => (p === '/' ? '' : p) + '/' + n;

/** Dubbo registers providers as URL-encoded URLs; show them as ip:port + service. */
function dubboLabel(name: string): string | null {
  if (!/%3A%2F%2F/i.test(name)) return null;
  try {
    const u = decodeURIComponent(name);
    const m = /^(\w+):\/\/([^/?]+)(\/[^?]*)?/.exec(u);
    return m ? `${m[2]}  ${m[1]}` : u;
  } catch {
    return null;
  }
}

function fmtPretty(text: string, mode: string) {
  if (mode === 'json') {
    try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; }
  }
  return text;
}

export class ZkTab {
  el: HTMLElement;
  private sid?: string;
  private tree = h('div', { class: 'zk-tree brw-l' });
  private main = h('div', { class: 'kf-main zk-main' });
  private right = h('div', { class: 'zk-right' });
  private status = h('span', { class: 'cb-srv' }, '连接中…');
  private open = new Set<string>(['/']);
  private kids = new Map<string, ZkChild[]>();
  private cur?: ZkNode;
  private sel = '/';
  private view: 'json' | 'text' | 'hex' | 'properties' = 'json';
  private sub: 'data' | 'acl' | 'children' | 'cluster' = 'data';
  private editing = false;
  private servers: ZkServer[] = [];
  private searchRes?: string[];
  private disposed = false;
  private timer?: ReturnType<typeof setInterval>;
  onTitle?: (s: 'ok' | 'off' | 'warn') => void;

  constructor(readonly conn: Conn) {
    // Design (2026-11-30): header strip (新建节点), path box + node tree on the left, node detail on
    // the right with 数据 / ACL / 子节点 tabs. Cluster status and four-letter commands are a 集群 tab.
    const row = h('div', { class: 'zk-row' });
    split(row, this.tree, h('div', { class: 'kf-right' }, this.main), { axis: 'x', key: 'zk.tree', sized: 'a', def: 270, min: 160, max: () => Math.max(200, row.clientWidth - 420) });
    const bar = connBar(conn, [this.status, !conn.readOnly && barBtn('plus', '新建节点', () => this.createChild()), barIcon('refresh', '刷新', () => this.refresh())]);
    this.el = h('div', { class: 'pane zk-pane conn' }, bar, roBar(conn), row);
    clear(this.main, h('div', { class: 'kf-empty d' }, '连接中…'));
    this.connect();
  }

  focus() {}

  dispose() {
    this.disposed = true;
    if (this.timer) clearInterval(this.timer);
    if (this.sid) call('closeSession', this.sid).catch(() => undefined);
  }

  private get prod() {
    return S.envOf(this.conn)?.kind === 'prod';
  }

  private async connect() {
    try {
      const r = await call<{ sid: string; info: string; hops: string[] }>('openSession', this.conn.id);
      if (this.disposed) { call('closeSession', r.sid); return; }
      this.sid = r.sid;
      this.onTitle?.('ok');
      this.status.textContent = r.info;
      this.status.title = [r.info, [this.conn.username ? 'digest 认证' : '无认证', this.conn.tls?.enabled ? 'TLS' : ''].filter(Boolean).join(' · '),
        r.hops.length ? `经 ${r.hops.join(' → ')}` : '', this.conn.readOnly ? '只读' : this.prod ? '生产环境 · 删除和修改需确认' : '删除需确认'].filter(Boolean).join('\n');
      await this.loadKids('/');
      this.renderTree();
      await this.select('/');
      await this.loadServers();
      this.timer = setInterval(() => this.loadServers().catch(() => undefined), 10000);
    } catch (e: any) {
      this.onTitle?.('warn');
      clear(this.main, h('div', { class: 'kf-empty' }, h('div', { class: 'r' }, e.message), h('button', { class: 'btn', style: { marginTop: '10px' }, onclick: () => this.connect() }, '重新连接')));
    }
  }

  private async loadKids(path: string) {
    this.kids.set(path, await call<ZkChild[]>('zkChildren', this.sid, path));
  }

  // ---------- tree ----------
  /**
   * Design (2026-11-30): a path box on top (Enter jumps to the path; a pattern with * or a bare
   * word searches), the node tree with folder / node icons and child counts, a hint at the bottom.
   */
  private renderTree() {
    const keep = this.tree.querySelector<HTMLInputElement>('.hd .in');
    const had = keep && document.activeElement === keep;
    const pathIn = h('input', { class: 'in mono', value: had ? keep!.value : this.sel, spellcheck: 'false', placeholder: '/路径，或 /dubbo/*/providers 搜索', title: '回车跳到这个路径；带 * 或不以 / 开头时按模式搜索',
      onkeydown: (e: KeyboardEvent) => {
        if (e.key !== 'Enter') return;
        const v = (e.target as HTMLInputElement).value.trim();
        if (!v || (v.startsWith('/') && !v.includes('*'))) { this.searchRes = undefined; this.reveal(v || '/'); } else this.search(v);
      } }) as HTMLInputElement;
    const rows: HTMLElement[] = [];
    const node = (path: string, name: string, depth: number, n: number, eph: boolean, label: string | null) => {
      const isOpen = this.open.has(path);
      return h('button', { type: 'button', class: 'li', role: 'treeitem', 'aria-selected': String(this.sel === path), 'aria-expanded': n ? String(isOpen) : undefined,
        style: { paddingLeft: `${10 + depth * 14}px` }, title: label ? decodeURIComponent(name) : path,
        onclick: () => { if (this.sel === path && n) this.toggle(path); else { this.select(path); if (n && !isOpen) this.toggle(path); } } },
        h('span', { class: 'tw', onclick: (e: Event) => { e.stopPropagation(); if (n) this.toggle(path); } }, n ? icon(isOpen ? 'chev-d' : 'chev') : null),
        h('span', { class: 'ic' }, icon(n ? 'folder' : 'node')),
        h('span', { class: 'k' }, label ?? name),
        eph ? h('span', { class: 'm', title: '临时节点' }, '临时') : null,
        label ? h('span', { class: 'm' }, 'dubbo') : n ? h('span', { class: 'm' }, String(n)) : null);
    };
    const walk = (p: string, depth: number) => {
      for (const k of this.kids.get(p) ?? []) {
        rows.push(node(k.path, k.name, depth, k.numChildren, k.ephemeral, dubboLabel(k.name)));
        if (this.open.has(k.path)) walk(k.path, depth + 1);
      }
    };
    rows.push(node('/', '/', 0, (this.kids.get('/') ?? []).length, false, null));
    if (this.open.has('/')) walk('/', 1);
    const sr = this.searchRes;
    clear(this.tree,
      h('div', { class: 'hd' }, pathIn),
      sr ? h('div', { class: 'fl zk-srh' }, h('span', { class: 'd' }, `搜到 ${sr.length} 个`), h('span', { class: 'grow' }), barIcon('x', '清除搜索', () => { this.searchRes = undefined; this.renderTree(); })) : h('span'),
      h('div', { class: 'lst', role: 'tree', 'aria-label': '节点树' }, ...(sr
        ? sr.map((p) => h('button', { type: 'button', class: 'li', 'aria-selected': String(this.sel === p), title: p, onclick: () => this.reveal(p) }, h('span', { class: 'ic' }, icon('node')), h('span', { class: 'k' }, p.split('/').map((s) => dubboLabel(s) ?? s).join('/'))))
        : rows)),
      h('div', { class: 'ft' }, '点击展开 · 路径框回车跳转或搜索'));
    if (had) { const n = this.tree.querySelector<HTMLInputElement>('.hd .in'); n?.focus(); n?.setSelectionRange(n.value.length, n.value.length); }
  }

  private async toggle(p: string) {
    if (this.open.has(p)) this.open.delete(p);
    else {
      this.open.add(p);
      if (!this.kids.has(p)) await this.loadKids(p).catch((e) => toast(e.message, 'err'));
    }
    this.renderTree();
  }

  private async refresh() {
    for (const p of [...this.open]) await this.loadKids(p).catch(() => this.open.delete(p));
    this.renderTree();
    await this.select(this.sel);
  }

  private async search(q: string) {
    if (!q.trim()) { this.searchRes = undefined; return this.renderTree(); }
    try {
      const r = await call<{ paths: string[]; capped: boolean }>('zkSearch', this.sid, q.includes('*') ? q : `/**/*${q.replace(/^\/+/, '')}*`);
      this.searchRes = r.paths;
      if (r.capped) toast('结果超过 200 个，只显示前 200 个', 'info');
      this.renderTree();
    } catch (e: any) {
      toast(e.message, 'err');
    }
  }

  /** Expand every ancestor so the node is visible in the tree, then select it. */
  private async reveal(p: string) {
    const parts = p.split('/').filter(Boolean);
    let cur = '/';
    for (const seg of parts.slice(0, -1)) {
      cur = join(cur, seg);
      this.open.add(cur);
      if (!this.kids.has(cur)) await this.loadKids(cur).catch(() => undefined);
    }
    this.renderTree();
    await this.select(p);
  }

  // ---------- node view ----------
  private async select(p: string) {
    if (this.editing && !(await this.leaveEdit())) return;
    this.sel = p;
    this.editing = false;
    try {
      this.cur = await call<ZkNode>('zkGet', this.sid, p);
      if (this.cur.binary) this.view = 'hex';
      else if (this.view === 'hex') this.view = 'json';
    } catch (e: any) {
      this.cur = undefined;
      clear(this.main, h('div', { class: 'kf-empty r' }, e.message));
      this.renderTree();
      return;
    }
    this.renderTree();
    this.renderMain();
  }

  private async leaveEdit() {
    const ok = await modal('放弃未保存的修改？', h('div', null, `${this.sel} 有未保存的修改。`), [{ label: '取消' }, { label: '放弃修改', kind: 'dan', value: true }], 400);
    return !!ok;
  }

  private renderMain() {
    const n = this.cur;
    if (!n) return;
    const s = n.stat;
    const isSys = n.path === '/' || n.path === '/zookeeper' || n.path.startsWith('/zookeeper/');
    const aclTxt = n.acl.map((a) => `${a.scheme}${a.id && a.id !== 'anyone' ? ':' + a.id.split(':')[0] : ''} ${a.perms === 'rwcda' ? '全部' : a.perms === 'r' ? '只读' : a.perms}`).join(' · ');
    const body = h('div', { class: 'kf-body zk-body' });
    // Design: path · 版本 / 子节点 / 大小 ... 复制路径 · 删除. Persistent / ephemeral and ACL in the tooltip.
    clear(this.main,
      h('div', { class: 'dh' }, h('span', { class: 'k mono', title: `${n.path}\n${s.ephemeral ? '临时节点' : '持久节点'}${n.acl.length ? ` · ACL ${aclTxt}` : ''}` }, n.path),
        h('span', { class: 'meta' }, h('span', null, '版本 ', h('b', null, String(s.version))), h('span', null, '子节点 ', h('b', null, String(s.numChildren))),
          n.size ? h('span', null, '大小 ', h('b', null, `${n.size.toLocaleString()} B`)) : h('span', null, '无数据'),
          s.ephemeral ? h('span', { class: 'tag t-muted' }, '临时') : null),
        h('span', { class: 'r' },
          barBtn('copy', '复制路径', () => navigator.clipboard.writeText(n.path).then(() => toast('已复制路径', 'ok'))),
          !this.conn.readOnly && !isSys ? barBtn('trash', '删除', () => this.remove(), 'dan') : null)),
      h('div', { class: 'subtabs', role: 'tablist' }, ...([['data', '数据'], ['acl', 'ACL'], ['children', `子节点 (${s.numChildren})`], ['cluster', '集群']] as const).map(([k, l]) =>
        h('button', { type: 'button', role: 'tab', 'aria-selected': String(this.sub === k), onclick: () => { this.sub = k; this.renderMain(); } }, l))),
      body);
    if (this.sub === 'data') this.renderData(body);
    else if (this.sub === 'acl') this.renderAcl(body);
    else if (this.sub === 'cluster') this.renderCluster(body);
    else this.renderChildren(body);
    // Dubbo hint when looking inside a providers list.
    const prov = /\/providers$/.test(n.path) ? (this.kids.get(n.path) ?? []).map((k) => dubboLabel(k.name)).filter(Boolean) as string[] : [];
    if (prov.length) body.prepend(h('div', { class: 'zk-tip' }, icon('info'), h('b', null, 'Dubbo 服务视图 '), `当前 ${prov.length} 个提供者在线：`, h('span', { class: 'mono' }, prov.map((x) => x.split(' ')[0]).join('  '))));
  }

  private renderData(body: HTMLElement) {
    const n = this.cur!;
    const s = n.stat;
    const views: [typeof this.view, string][] = n.binary ? [['hex', 'Hex']] : [['json', 'JSON'], ['text', '文本'], ['hex', 'Hex'], ['properties', 'properties']];
    const content = this.view === 'hex'
      ? (n.hex.match(/.{1,32}/g) ?? []).map((l, i) => `${(i * 16).toString(16).padStart(6, '0')}  ${l.match(/../g)!.join(' ')}`).join('\n')
      : fmtPretty(n.text, this.view);
    // Design (2026-11-30): view segment + 保存 on one line, then the data in an editable box.
    // Editing starts as soon as the text changes (no separate 编辑 step); 保存 enables then.
    const canEdit = !this.conn.readOnly && !n.binary && !n.truncated && this.view !== 'hex';
    const ta = h('textarea', { class: 'in mono zk-ta', spellcheck: 'false', readonly: !canEdit || undefined, 'aria-label': '节点数据' }) as HTMLTextAreaElement;
    ta.value = content;
    const saveBtn = h('button', { type: 'button', class: 'btn sm pri', disabled: true, title: `带版本号 ${s.version} 提交，别人先改了会提示冲突，不会覆盖`, onclick: () => this.save(ta.value) }, '保存') as HTMLButtonElement;
    ta.oninput = () => { this.editing = ta.value !== content; saveBtn.disabled = !this.editing; };
    const seg = h('div', { class: 'seg', role: 'group', 'aria-label': '查看方式' },
      ...views.map(([k, l]) => h('button', { type: 'button', 'aria-pressed': String(this.view === k), onclick: async () => { if (this.editing && !(await this.leaveEdit())) return; this.editing = false; this.view = k; this.renderMain(); } }, l)));
    const props = h('details', { class: 'zk-props' }, h('summary', null, `节点属性 · 修改于 ${s.mtime ? fmtTime(s.mtime) : '—'}`),
      h('div', { class: 'kv' },
        h('span', null, '数据版本'), h('span', null, `dataVersion ${s.version}`),
        h('span', null, '修改时间'), h('span', null, s.mtime ? fmtTime(s.mtime) : '—'),
        h('span', null, '创建时间'), h('span', null, s.ctime ? fmtTime(s.ctime) : '—'),
        h('span', null, '修改事务'), h('span', null, s.mzxid),
        h('span', null, '临时节点会话'), h('span', null, s.ephemeral ? s.ephemeralOwner : '—（持久节点）')));
    clear(body, h('div', { class: 'db pad zk-data' },
      h('div', { class: 'zk-dbar' }, seg, h('span', { class: 'd', style: { fontSize: '11px' } }, `UTF-8 · ${n.size.toLocaleString()} 字节${n.truncated ? ' · 只显示前 1MB' : ''}`), h('span', { class: 'grow' }), canEdit ? saveBtn : null),
      n.size || canEdit ? ta : h('div', { class: 'rk-empty' }, h('b', null, '这个节点没有数据'), h('span', { class: 'd' }, '它只用来组织子节点')),
      props));
  }

  private renderAcl(body: HTMLElement) {
    const n = this.cur!;
    const P: Record<string, string> = { r: '读', w: '写', c: '建子节点', d: '删子节点', a: '改 ACL' };
    // Design: scheme / id / 权限 (the cdrwa letters), Chinese meaning in the tooltip.
    clear(body, h('table', { class: 'tbl' },
      h('tr', null, h('th', null, 'scheme'), h('th', null, 'id'), h('th', null, '权限')),
      ...n.acl.map((a) => h('tr', null, h('td', { class: 'mono' }, a.scheme), h('td', { class: 'mono' }, a.scheme === 'digest' ? a.id.split(':')[0] + ':******' : a.id),
        h('td', { class: 'mono', title: [...a.perms].map((c) => P[c] ?? c).join('、') }, a.perms)))),
      h('div', { class: 'd', style: { fontSize: '12px', padding: '8px 16px' } }, '只读展示。改 ACL 请用 zkCli setAcl，避免误把自己锁在外面'));
  }

  private async renderChildren(body: HTMLElement) {
    const p = this.sel;
    if (!this.kids.has(p)) await this.loadKids(p).catch(() => undefined);
    const list = this.kids.get(p) ?? [];
    // Design: 名称 + 打开; type / children / size shown small beside the name.
    clear(body, list.length ? h('table', { class: 'tbl' },
      h('tr', null, h('th', null, '名称'), h('th', null, '类型'), h('th', { class: 'num' }, '子节点'), h('th', { class: 'num' }, '数据'), h('th', null)),
      ...list.slice(0, 1000).map((k) => h('tr', null,
        h('td', { class: 'mono', title: decodeURIComponent(k.name) }, dubboLabel(k.name) ?? k.name), h('td', { class: k.ephemeral ? '' : 'd' }, k.ephemeral ? '临时' : '持久'),
        h('td', { class: 'num' }, String(k.numChildren)), h('td', { class: 'num' }, `${k.dataLength} B`),
        h('td', { class: 'acts' }, barBtn('chev', '打开', () => this.reveal(k.path)))))) : h('div', { class: 'rk-empty' }, h('b', null, '没有子节点')));
  }

  /** 集群 tab: server status cards and the four-letter commands (was the right-hand column). */
  private renderCluster(body: HTMLElement) {
    clear(body, h('div', { class: 'db pad zk-cluster' }, this.right));
    this.loadServers().catch(() => undefined);
  }

  // ---------- writes ----------
  private async save(text: string) {
    const n = this.cur!;
    if (this.view === 'json' && text.trim()) {
      try { JSON.parse(text); } catch (e: any) {
        const go = await modal('内容不是合法 JSON', h('div', null, `${e.message}。仍然保存吗？（ZK 不校验格式，读取方可能解析失败）`), [{ label: '返回修改' }, { label: '仍然保存', kind: 'dan', value: true }], 460);
        if (!go) return;
      }
    }
    try {
      const r = await guarded(this.conn.name, `set ${n.path}（版本 ${n.stat.version}）`, (c) => call<ZkStat>('zkSet', this.sid, n.path, text, n.stat.version, c));
      if (r === undefined) return;
      this.editing = false;
      toast(`已保存，版本 ${n.stat.version} → ${r.version}`, 'ok');
      await this.select(n.path);
    } catch (e: any) {
      toast(e.message, 'err');
    }
  }

  private async createChild() {
    const name = h('input', { class: 'in mono', placeholder: '节点名，如 alarm-service' }) as HTMLInputElement;
    const data = h('textarea', { class: 'in mono', rows: '5', placeholder: '数据，可留空' }) as HTMLTextAreaElement;
    const eph = h('input', { type: 'checkbox' }) as HTMLInputElement;
    const ok = await modal(`在 ${this.sel} 下新建节点`, h('div', null,
      h('div', { class: 'row' }, h('label', null, '名称'), name), h('div', { class: 'row' }, h('label', null, '数据'), data),
      h('label', { class: 'chk' }, eph, ' 临时节点（本连接断开后自动删除，一般只用于测试）')), [{ label: '取消' }, { label: '创建', kind: 'pri', value: true }], 480);
    if (!ok) return;
    const nm = name.value.trim();
    if (!nm || nm.includes('/')) return toast('节点名不能为空，也不能包含 /', 'err');
    const p = join(this.sel, nm);
    try {
      await call('zkCreate', this.sid, p, data.value, eph.checked);
      this.open.add(this.sel);
      await this.loadKids(this.sel);
      toast('已创建', 'ok');
      await this.reveal(p);
    } catch (e: any) {
      toast(e.message, 'err');
    }
  }

  private async remove() {
    const n = this.cur!;
    let recursive = false;
    if (n.stat.numChildren > 0) {
      const c = await call<{ count: number; capped: boolean }>('zkCount', this.sid, n.path);
      const ok = await modal('递归删除', h('div', null, h('div', { class: 'r' }, `${n.path} 下面还有 ${c.capped ? '超过 ' : ''}${c.count.toLocaleString()} 个子孙节点，会一起删除，不可恢复。`),
        h('div', { class: 'd', style: { marginTop: '6px', fontSize: '12px' } }, '如果是 Dubbo / Kafka 等组件自己维护的节点，删除可能导致服务异常。')), [{ label: '取消' }, { label: '继续', kind: 'dan', value: true }], 480);
      if (!ok) return;
      recursive = true;
    }
    try {
      const parent = n.path.slice(0, n.path.lastIndexOf('/')) || '/';
      const r = await guarded(this.conn.name, `${recursive ? 'deleteall' : 'delete'} ${n.path}`, (c) => call('zkDelete', this.sid, n.path, recursive ? -1 : n.stat.version, recursive, c));
      if (r === undefined) return;
      toast('已删除', 'ok');
      await this.loadKids(parent).catch(() => undefined);
      this.open.delete(n.path);
      await this.select(parent);
    } catch (e: any) {
      toast(e.message, 'err');
    }
  }

  // ---------- right: cluster ----------
  private fourOut = h('pre', { class: 'zk-out mono' }, '点上面的命令查看结果');
  private fourAddr = '';

  private async loadServers() {
    this.servers = await call<ZkServer[]>('zkServers', this.sid);
    if (!this.fourAddr) this.fourAddr = this.servers[0]?.addr ?? '';
    const bad = this.servers.some((s) => !s.ok || (s.avgLatency ?? 0) > 20 || (s.outstanding ?? 0) > 100);
    this.onTitle?.(bad ? 'warn' : 'ok');
    const hist = this.conn.id ? S.data.history.filter((x) => x.connId === this.conn.id && x.kind === 'zk').slice(-4).reverse() : [];
    // Header strip shows the server role; the detail lives in the 集群 tab.
    const lead = this.servers.find((s) => s.mode === 'leader' || s.mode === 'standalone');
    if (this.servers.length) this.status.textContent = `${this.servers.length} 台 · ${lead?.mode ?? this.servers[0].mode ?? '—'}`;
    clear(this.right,
      h('div', { class: 'rh' }, h('b', null, '集群状态'), h('span', { class: 'd', style: { fontSize: '12px' } }, '每 10 秒刷新'), h('span', { class: 'grow' }), barIcon('refresh', '刷新', () => this.loadServers())),
      ...this.servers.map((s) => h('div', { class: `srv ${this.fourAddr === s.addr ? 'on' : ''}`, onclick: () => { this.fourAddr = s.addr; this.loadServers(); } },
        h('div', { class: 't' }, h('span', { class: `dot ${!s.ok ? 'off' : (s.avgLatency ?? 0) > 20 || (s.outstanding ?? 0) > 100 ? 'warn' : ''}` }), h('span', { class: 'mono' }, s.addr),
          s.mode ? h('span', { class: `pill ${s.mode === 'leader' || s.mode === 'standalone' ? 'p-ok' : 'p-b'}`, style: { marginLeft: 'auto' } }, s.mode) : null),
        s.ok ? h('div', { class: 'g2' },
          h('div', null, '连接数', h('b', null, String(s.connections ?? '—'))),
          h('div', null, '平均延迟', h('b', { class: (s.avgLatency ?? 0) > 20 ? 'y' : '' }, `${s.avgLatency ?? '—'} ms`)),
          (s.outstanding ?? 0) > 100 ? h('div', null, '未处理请求', h('b', { class: 'y' }, String(s.outstanding))) : h('div', null, '节点数', h('b', null, (s.nodes ?? 0).toLocaleString())))
          : h('div', { class: 'r', style: { fontSize: '11.5px' } }, s.error ?? '无法连接'))),
      h('div', { class: 'fw' }, ...FOUR.map((c) => h('span', { onclick: () => this.four(c) }, c))),
      this.fourOut,
      hist.length ? h('div', { class: 'zk-hist' }, h('div', { style: { fontWeight: '600', color: 'var(--text-2)' } }, `最近操作 · ${this.conn.name}`),
        ...hist.map((x) => h('div', { class: x.blocked ? 'd' : '' }, `${fmtTime(x.at)}　${x.text}${x.blocked ? '（已拦截）' : ''}`))) : null);
  }

  private async four(cmd: string) {
    clear(this.fourOut, `$ ${cmd} · ${this.fourAddr}\n执行中…`);
    try {
      const out = await call<string>('zkFourLetter', this.sid, this.fourAddr, cmd);
      clear(this.fourOut, `$ ${cmd} · ${this.fourAddr}\n${out.replace(/\r/g, '').trim()}`);
    } catch (e: any) {
      clear(this.fourOut, h('span', { class: 'y' }, `$ ${cmd}\n${e.message}`));
    }
  }
}
