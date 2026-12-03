import { h, clear, call, toast, guarded, modal, fmtTime, contextMenu } from '../util';
import { split } from '../splitter';
import { Conn, S } from '../state';
import { icon } from '../icons';
import { connBar, barBtn, barIcon, roBar } from '../connBar';

interface NNamespace { id: string; name: string; count: number }
interface NConfigItem { dataId: string; group: string; type: string; md5?: string; modified?: number }
interface NConfig { dataId: string; group: string; tenant: string; content: string; type: string; md5: string; modified?: number }
interface NHistory { nid: string; opType: string; srcUser: string; modified: number }
interface NService { name: string; group: string; instances: number; healthy: number }
interface NInstance { ip: string; port: number; healthy: boolean; enabled: boolean; weight: number; cluster: string; ephemeral: boolean; metadata: Record<string, string> }
interface NNode { address: string; state: string; leader: boolean }
type DiffOp = { t: 'same' | 'del' | 'add'; a?: number; b?: number; text: string };
interface Diff { ops: DiffOp[]; hunks: number; lines: number }
interface Check { ok: boolean; message: string; line?: number }

const OP_CN: Record<string, string> = { I: '新建', U: '修改', D: '删除' };

/** Two-column diff: deleted lines on the left, added on the right, unchanged on both. */
function diffView(ops: DiffOp[], leftTitle: Node | string, rightTitle: Node | string) {
  const L: HTMLElement[] = [], R: HTMLElement[] = [];
  let i = 0;
  while (i < ops.length) {
    const o = ops[i];
    if (o.t === 'same') { L.push(line(o.a, o.text, '')); R.push(line(o.b, o.text, '')); i++; continue; }
    const dels: DiffOp[] = [], adds: DiffOp[] = [];
    while (i < ops.length && ops[i].t !== 'same') (ops[i].t === 'del' ? dels : adds).push(ops[i++]);
    const n = Math.max(dels.length, adds.length);
    for (let k = 0; k < n; k++) {
      L.push(dels[k] ? line(dels[k].a, dels[k].text, 'del') : line(undefined, '', 'pad'));
      R.push(adds[k] ? line(adds[k].b, adds[k].text, 'add') : line(undefined, '', 'pad'));
    }
  }
  const l = h('div', { class: 'nc-dp' }, ...L), r = h('div', { class: 'nc-dp' }, ...R);
  // Scroll both sides together.
  l.onscroll = () => { r.scrollTop = l.scrollTop; };
  r.onscroll = () => { l.scrollTop = r.scrollTop; };
  return h('div', { class: 'nc-diff' },
    h('div', { class: 'nc-dcol' }, h('div', { class: 'nc-dh' }, leftTitle), l),
    h('div', { class: 'nc-dcol' }, h('div', { class: 'nc-dh' }, rightTitle), r));
}
function line(n: number | undefined, text: string, cls: string) {
  return h('div', { class: `nc-ln ${cls}` }, h('i', null, n === undefined ? '' : String(n)), text || ' ');
}

export class NacosTab {
  el: HTMLElement;
  private sid?: string;
  private list = h('div', { class: 'nc-list brw-l' });
  private main = h('div', { class: 'kf-main nc-main' });
  private status = h('span', { class: 'cb-srv' }, '连接中…');
  private nsSel!: HTMLSelectElement;
  private nss: NNamespace[] = [];
  private ns = '';
  private nodes: NNode[] = [];
  private mode: 'configs' | 'services' = 'configs';
  private group = '';
  private q = '';
  private items: NConfigItem[] = [];
  private total = 0;
  private cur?: NConfig;
  /** Text being edited; undefined when no local change. */
  private draft?: string;
  private sub: 'edit' | 'diff' | 'history' | 'listeners' = 'edit';
  private services: NService[] = [];
  private curService?: NService;
  private disposed = false;
  onTitle?: (s: 'ok' | 'off' | 'warn') => void;

  constructor(readonly conn: Conn) {
    // Design (2026-11-30): header strip with the namespace picker and 新建配置; config list on the
    // left (search, flat list, count footer); the open config on the right.
    const row = h('div', { class: 'nc-row' });
    split(row, this.list, h('div', { class: 'kf-right' }, this.main), { axis: 'x', key: 'nacos.left', sized: 'a', def: 300, min: 200, max: () => Math.max(240, row.clientWidth - 420) });
    this.nsSel = h('select', { class: 'in nc-nssel', 'aria-label': '命名空间', onchange: (e: any) => this.switchNs(e.target.value) }) as HTMLSelectElement;
    const bar = connBar(conn, [this.status, this.nsSel, !conn.readOnly && barBtn('plus', '新建配置', () => this.newConfig()), barIcon('refresh', '刷新', () => this.connect())]);
    this.el = h('div', { class: 'pane nacos-pane conn' }, bar, roBar(conn), row);
    clear(this.main, h('div', { class: 'rk-empty d' }, '连接中…'));
    this.connect();
  }

  focus() {}

  dispose() {
    this.disposed = true;
    if (this.sid) call('closeSession', this.sid).catch(() => undefined);
  }

  private get envProd() {
    return S.envOf(this.conn)?.kind === 'prod';
  }

  private async connect() {
    try {
      const r = await call<{ sid: string; info: string; hops: string[] }>('openSession', this.conn.id);
      if (this.disposed) { call('closeSession', r.sid); return; }
      this.sid = r.sid;
      this.onTitle?.('ok');
      [this.nss, this.nodes] = await Promise.all([call<NNamespace[]>('ncNamespaces', this.sid), call<NNode[]>('ncNodes', this.sid)]);
      if (!this.nss.find((n) => n.id === this.ns)) this.ns = this.nss[0]?.id ?? '';
      const down = this.nodes.filter((n) => n.state !== 'UP');
      this.status.textContent = r.info + (this.nodes.length > 1 ? ` · ${this.nodes.length} 节点` : '');
      this.status.classList.toggle('exp-warn', down.length > 0);
      this.status.title = [r.info, (this.conn.tls?.enabled ? 'HTTPS' : 'HTTP') + (this.conn.username ? ' · 用户名密码' : ' · 未开启鉴权'),
        r.hops.length ? `经 ${r.hops.join(' → ')}` : '', down.length ? `节点异常：${down.map((n) => `${n.address} ${n.state}`).join('，')}` : '',
        this.conn.readOnly ? '只读' : this.envProd ? '生产环境 · 发布需确认' : ''].filter(Boolean).join('\n');
      this.renderSide();
      await this.loadList();
      this.renderMain();
    } catch (e: any) {
      this.onTitle?.('warn');
      clear(this.main, h('div', { class: 'rk-empty' }, h('div', { class: 'r' }, e.message), h('button', { class: 'btn', style: { marginTop: '10px' }, onclick: () => this.connect() }, '重新连接')));
    }
  }

  private nsName(id = this.ns) {
    return this.nss.find((n) => n.id === id)?.name || 'public';
  }

  /** Namespace picker in the header strip (design). Names may repeat, so show the id when shared. */
  private renderSide() {
    const dupe = (n: NNamespace) => this.nss.filter((x) => x.name === n.name).length > 1;
    clear(this.nsSel, ...this.nss.map((n) => h('option', { value: n.id, selected: n.id === this.ns || undefined }, `${n.name}${dupe(n) ? ` (${n.id || 'public'})` : ''}`)));
    this.nsSel.title = `命名空间 · ${this.nss.find((n) => n.id === this.ns)?.count ?? 0} 个配置`;
  }

  private async switchNs(id: string) {
    if (!(await this.leaveDraft())) return;
    this.ns = id;
    this.cur = undefined;
    this.curService = undefined;
    this.renderSide();
    await this.loadList();
    this.renderMain();
  }

  private async switchMode(m: 'configs' | 'services') {
    if (!(await this.leaveDraft())) return;
    this.mode = m;
    this.renderSide();
    await this.loadList();
    this.renderMain();
  }

  /** Ask before throwing away unpublished edits. */
  private async leaveDraft() {
    if (this.draft === undefined || this.draft === this.cur?.content) return true;
    const ok = await modal('放弃未发布的修改？', h('div', null, `${this.cur?.dataId} 有未发布的修改，切换后会丢失。`), [{ label: '取消' }, { label: '放弃修改', kind: 'dan', value: true }], 420);
    if (ok) this.draft = undefined;
    return !!ok;
  }

  // ---------- middle list ----------
  private async loadList() {
    if (!this.sid) return;
    clear(this.list, h('div', { class: 'd', style: { padding: '12px' } }, '加载中…'));
    try {
      if (this.mode === 'configs') {
        const r = await call<{ total: number; items: NConfigItem[] }>('ncConfigs', this.sid, this.ns, { dataId: this.q, group: this.group, size: 200 });
        this.items = r.items;
        this.total = r.total;
      } else {
        this.services = await call<NService[]>('ncServices', this.sid, this.ns, this.group || undefined);
      }
      this.renderSide();
      this.renderList();
    } catch (e: any) {
      clear(this.list, h('div', { class: 'r', style: { padding: '12px' } }, e.message));
    }
  }

  /**
   * Design (2026-11-30): search box, flat list (file icon · Data ID · group when not DEFAULT_GROUP),
   * footer "N 个配置 · 命名空间 X". A 配置 / 服务 switch sits above (服务 is kept from before).
   * The search matches Data ID or Group; Enter queries the server for configs.
   */
  private renderList() {
    const keep = this.list.querySelector<HTMLInputElement>('.searchbox .in');
    const had = keep && document.activeElement === keep;
    const q = h('input', { class: 'in', placeholder: this.mode === 'configs' ? '搜索 Data ID / Group' : '筛选服务', value: this.q,
      oninput: (e: any) => { if (this.mode === 'services') { this.q = e.target.value.trim(); this.renderList(); } },
      onkeydown: (e: KeyboardEvent) => {
        if (e.key !== 'Enter' || this.mode !== 'configs') return;
        const v = (e.target as HTMLInputElement).value.trim();
        // "group:XYZ" or a value matching a known group filters by group; otherwise by Data ID.
        const gm = /^group:(.+)$/i.exec(v);
        if (gm) { this.group = gm[1].trim(); this.q = ''; } else { this.q = v; this.group = ''; }
        this.loadList();
      } }) as HTMLInputElement;
    const seg = h('div', { class: 'seg', role: 'group', 'aria-label': '切换列表' },
      h('button', { type: 'button', 'aria-pressed': String(this.mode === 'configs'), onclick: () => this.switchMode('configs') }, '配置'),
      h('button', { type: 'button', 'aria-pressed': String(this.mode === 'services'), onclick: () => this.switchMode('services') }, '服务'));
    const isCur = (c: NConfigItem) => !!this.cur && this.cur.dataId === c.dataId && this.cur.group === c.group;
    let items: HTMLElement[];
    let foot: string;
    if (this.mode === 'configs') {
      items = this.items.map((c) => h('button', { type: 'button', class: 'li', role: 'option', 'aria-selected': String(isCur(c)), title: `${c.group} / ${c.dataId}${c.modified ? '\n更新于 ' + fmtTime(c.modified) : ''}`, onclick: () => this.openConfig(c.group, c.dataId) },
        h('span', { class: 'ic' }, icon('file')), h('span', { class: 'k' }, c.dataId),
        isCur(c) && this.draft !== undefined && this.draft !== this.cur!.content ? h('span', { class: 'm exp-warn', title: '有未发布的修改' }, '未发布') : null,
        c.group !== 'DEFAULT_GROUP' ? h('span', { class: 'm' }, c.group) : null));
      foot = `${this.total} 个配置 · 命名空间 ${this.nsName()}${this.group ? ` · 分组 ${this.group}` : ''}`;
      if (this.total > this.items.length) items.push(h('div', { class: 'd', style: { padding: '10px', textAlign: 'center', fontSize: '12px' } }, `显示 ${this.items.length} / 共 ${this.total} 个，用搜索缩小范围`));
    } else {
      const f = this.q.toLowerCase();
      const list = this.services.filter((s) => !f || s.name.toLowerCase().includes(f));
      items = list.map((s) => h('button', { type: 'button', class: 'li', role: 'option', 'aria-selected': String(this.curService?.name === s.name), title: s.group, onclick: () => { this.curService = s; this.renderList(); this.renderMain(); } },
        h('span', { class: 'ic' }, icon('node')), h('span', { class: 'k' }, s.name),
        h('span', { class: `m ${s.instances === 0 ? 'exp-bad' : s.healthy < s.instances ? 'exp-warn' : ''}` }, `${s.healthy}/${s.instances}`)));
      foot = `${list.length} 个服务 · 命名空间 ${this.nsName()}`;
    }
    clear(this.list,
      h('div', { class: 'hd' }, seg, h('div', { class: 'searchbox' }, icon('search'), q)),
      h('span'),
      h('div', { class: 'lst', role: 'listbox' }, ...(items.length ? items : [h('div', { class: 'd', style: { padding: '12px' } }, this.mode === 'configs' ? '没有配置' : '没有服务')])),
      h('div', { class: 'ft' }, foot, this.group ? h('span', { class: 'b', style: { cursor: 'pointer', marginLeft: 'auto' }, onclick: () => { this.group = ''; this.loadList(); } }, '全部分组') : null));
    if (had) { const n = this.list.querySelector<HTMLInputElement>('.searchbox .in'); n?.focus(); n?.setSelectionRange(n.value.length, n.value.length); }
  }

  // ---------- config editor ----------
  private async openConfig(group: string, dataId: string) {
    if (!this.sid) return;
    if (this.cur && (this.cur.group !== group || this.cur.dataId !== dataId) && !(await this.leaveDraft())) return;
    try {
      const c = await call<NConfig | null>('ncConfig', this.sid, this.ns, group, dataId);
      if (!c) return toast('配置不存在或已被删除', 'err');
      this.cur = c;
      this.draft = undefined;
      if (this.sub === 'diff') this.sub = 'edit';
      this.renderList();
      this.renderMain();
    } catch (e: any) {
      toast(e.message, 'err');
    }
  }

  private renderMain() {
    if (this.mode === 'services') return this.renderService();
    const c = this.cur;
    if (!c) return clear(this.main, h('div', { class: 'rk-empty d' }, '在左侧选择一个配置'));
    const dirty = this.draft !== undefined && this.draft !== c.content;
    const tabs: [typeof this.sub, string][] = [['edit', '编辑'], ['diff', '发布前对比'], ['history', '历史版本'], ['listeners', '监听者']];
    const body = h('div', { class: 'kf-body nc-body' });
    const ro = this.conn.readOnly;
    // Design: Data ID · Group / 格式 / MD5 ... [放弃修改] 发布. 发布 goes through the diff first.
    // 跨环境对比 and 删除 are under 更多.
    const more = barIcon('more', '更多', () => {
      const r = more.getBoundingClientRect();
      contextMenu(r.right - 180, r.bottom + 4, [
        { label: '跨环境对比…', act: () => this.compareDialog() },
        { label: '复制 Data ID', act: () => navigator.clipboard.writeText(c.dataId) },
        '-',
        { label: '删除配置…', danger: true, disabled: ro, act: () => this.deleteConfig() },
      ]);
    });
    const pub = barBtn('upload', this.envProd ? '发布到生产' : '发布', () => this.goPublish(), 'pri');
    pub.disabled = !dirty || ro;
    clear(this.main,
      h('div', { class: 'dh' }, h('span', { class: 'k mono', title: `${this.nsName()} / ${c.group} / ${c.dataId}${c.modified ? '\n更新于 ' + fmtTime(c.modified) : ''}` }, c.dataId),
        h('span', { class: 'meta' }, h('span', null, 'Group ', h('b', null, c.group)), h('span', null, '格式 ', h('b', null, c.type)), c.md5 ? h('span', null, 'MD5 ', h('b', null, c.md5.slice(0, 8))) : null),
        h('span', { class: 'r' }, dirty ? barBtn('x', '放弃修改', () => { this.draft = undefined; this.renderList(); this.renderMain(); }, 'ghost') : null, !ro ? pub : null, more)),
      h('div', { class: 'subtabs', role: 'tablist' }, ...tabs.map(([k, l]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(this.sub === k), onclick: () => { this.sub = k; this.renderMain(); } },
        l, k === 'diff' && dirty ? h('span', { class: 'dot-dirty', 'aria-label': '有未发布修改' }) : null))),
      body);
    if (this.sub === 'edit') this.renderEdit(body);
    else if (this.sub === 'diff') this.renderDiff(body);
    else if (this.sub === 'history') this.renderHistory(body);
    else this.renderListeners(body);
  }

  /** 发布 (header button / Ctrl+S): show the diff first; the 发布 there opens the confirm dialog. */
  private goPublish() {
    if (this.sub !== 'diff') { this.sub = 'diff'; this.renderMain(); toast('先看一眼差异，再点「发布」', 'info'); return; }
    const c = this.cur!;
    call<Diff>('cfgDiff', c.content, this.draft ?? c.content).then((d) => { if (d.lines) this.publish(this.draft ?? c.content, d); });
  }

  private renderEdit(body: HTMLElement) {
    const c = this.cur!;
    // Design: an editor with line numbers filling the area. The format check and the format picker
    // are one slim line under it.
    const ta = h('textarea', { class: 'mono nc-ed', spellcheck: 'false', readonly: this.conn.readOnly || undefined, 'aria-label': '配置内容' }) as HTMLTextAreaElement;
    ta.value = this.draft ?? c.content;
    const gut = h('div', { class: 'gut', 'aria-hidden': 'true' });
    const paintGut = () => { const n = Math.max(1, ta.value.split('\n').length); if (gut.childElementCount !== n) clear(gut, ...Array.from({ length: n }, (_, i) => h('span', null, String(i + 1)))); gut.scrollTop = ta.scrollTop; };
    ta.addEventListener('scroll', () => (gut.scrollTop = ta.scrollTop));
    const chk = h('span', { class: 'd' });
    const typeSel = h('select', { class: 'in', 'aria-label': '格式', style: { width: '110px', height: '24px' } }, ...['yaml', 'properties', 'json', 'text', 'xml', 'html'].map((t) => h('option', { value: t, selected: t === c.type || undefined }, t))) as HTMLSelectElement;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      const r = await call<Check>('cfgCheck', typeSel.value, ta.value);
      clear(chk, h('span', { class: r.ok ? 'ok-t' : 'exp-bad' }, r.message + (r.line ? `（第 ${r.line} 行）` : '')));
      return r;
    };
    ta.oninput = () => {
      const wasDirty = this.draft !== undefined && this.draft !== c.content;
      this.draft = ta.value;
      paintGut();
      const nowDirty = this.draft !== c.content;
      // Toggle 发布 / 放弃修改 and the dirty dot without rebuilding the editor.
      if (wasDirty !== nowDirty) { const pos = ta.selectionStart; this.renderMain(); const n = this.main.querySelector<HTMLTextAreaElement>('.nc-ed'); n?.focus(); n?.setSelectionRange(pos, pos); }
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { check(); this.renderList(); }, 300);
    };
    ta.onkeydown = (e: KeyboardEvent) => {
      if (e.key === 'Tab') { e.preventDefault(); ta.setRangeText('  ', ta.selectionStart, ta.selectionEnd, 'end'); ta.dispatchEvent(new Event('input')); }
      if (e.key === 's' && e.ctrlKey) { e.preventDefault(); this.goPublish(); }
    };
    typeSel.onchange = () => { c.type = typeSel.value; check(); };
    clear(body, h('div', { class: 'nc-edit' },
      h('div', { class: 'editor' }, gut, ta),
      h('div', { class: 'nc-ef' }, typeSel, chk, h('span', { class: 'd', style: { marginLeft: 'auto', fontSize: '11px' } }, this.conn.readOnly ? '只读连接，不能修改' : 'Ctrl+S 对比后发布'))));
    paintGut();
    check();
    ta.focus();
  }

  private async renderDiff(body: HTMLElement) {
    const c = this.cur!;
    const next = this.draft ?? c.content;
    const d = await call<Diff>('cfgDiff', c.content, next);
    const chk = await call<Check>('cfgCheck', c.type, next);
    clear(body,
      diffView(d.ops, h('span', null, h('b', null, '线上版本'), c.modified ? ' · ' + fmtTime(c.modified) : ''), h('span', null, h('b', { class: 'y' }, '待发布'), ' · 本地修改')),
      h('div', { class: 'nc-ef' },
        h('span', { class: chk.ok ? 'g' : 'r' }, (chk.ok ? '' : '') + chk.message),
        h('span', { class: 'd' }, d.lines ? `改动 ${d.hunks} 处 · ${d.lines} 行` : '没有改动'),
        h('span', { style: { marginLeft: 'auto' } }),
        barBtn('edit', '返回编辑', () => { this.sub = 'edit'; this.renderMain(); }, 'ghost'),
        !this.conn.readOnly && d.lines > 0 && chk.ok ? barBtn('upload', this.envProd ? '发布到生产…' : '发布', () => this.publish(next, d), 'pri') : null));
  }

  private async publish(content: string, d: Diff) {
    if (!this.sid || !this.cur) return;
    const c = this.cur;
    let listeners = 0;
    try { listeners = (await call<{ ip: string }[]>('ncListeners', this.sid, this.ns, c.group, c.dataId)).length; } catch { /* older servers */ }
    const ok = await modal(this.envProd ? '确认发布到生产环境' : '确认发布', h('div', { class: 'nc-pop' },
      h('div', { class: 'pr' }, h('span', { class: 'd' }, '配置'), h('span', { class: 'mono' }, c.dataId)),
      h('div', { class: 'pr' }, h('span', { class: 'd' }, '命名空间'), h('span', { class: this.envProd ? 'r' : '' }, this.nsName() + (this.envProd ? '（生产）' : ''))),
      h('div', { class: 'pr' }, h('span', { class: 'd' }, '改动'), h('span', null, `${d.hunks} 处 · ${d.lines} 行`)),
      h('div', { class: 'pr' }, h('span', { class: 'd' }, '影响实例'), h('span', null, listeners ? `${listeners} 个监听中，将实时生效` : '当前没有客户端监听')),
      h('div', { class: 'd', style: { fontSize: '12px', marginTop: '8px' } }, 'Nacos 会保留发布前的版本，可在「历史版本」里一键回滚。别人在你之后改过这个配置时，发布会被拒绝，不会覆盖。')), [
      { label: '取消' }, { label: '确认发布', kind: this.envProd ? 'dan' : 'pri', value: true }], 460);
    if (!ok) return;
    try {
      const r = await guarded(this.conn.name, `发布 ${this.nsName()}/${c.group}/${c.dataId}`, (confirm) => call<NConfig>('ncPublish', this.sid, this.ns, c.group, c.dataId, content, c.type, c.md5, confirm));
      if (r === undefined) return;
      this.cur = r;
      this.draft = undefined;
      this.sub = 'edit';
      toast('已发布', 'ok');
      await this.loadList();
      this.renderMain();
    } catch (e: any) {
      toast(e.message, 'err');
    }
  }

  private async renderHistory(body: HTMLElement) {
    const c = this.cur!;
    clear(body, h('div', { class: 'd', style: { padding: '12px' } }, '加载中…'));
    let hs: NHistory[] = [];
    try { hs = await call<NHistory[]>('ncHistory', this.sid, this.ns, c.group, c.dataId); } catch (e: any) { clear(body, h('div', { class: 'r' }, e.message)); return; }
    // Design: a table of 版本时间 / 操作人 / 操作 with 对比 · 回滚到此版本 per row. 对比 opens the
    // diff against the current version under the table.
    const view = h('div', { class: 'nc-hv' });
    const show = async (x: NHistory, row: HTMLElement) => {
      tbl.querySelectorAll('tr.sel').forEach((e) => e.classList.remove('sel'));
      row.classList.add('sel');
      const old = await call<string>('ncHistoryDetail', this.sid, this.ns, c.group, c.dataId, x.nid);
      const d = await call<Diff>('cfgDiff', old, c.content);
      clear(view, h('div', { class: 'nc-ef' }, h('span', { class: 'd' }, `#${x.nid} · ${fmtTime(x.modified)} 与当前线上：`, d.lines ? `相差 ${d.hunks} 处 · ${d.lines} 行` : '内容相同')),
        diffView(d.ops, h('span', null, h('b', null, `历史 #${x.nid}`), ` · ${x.srcUser || '未知'}`), h('span', null, h('b', null, '当前线上'))));
    };
    // Each history row is the content *before* that change; for "U" it is the previous version.
    const tbl = h('table', { class: 'tbl' },
      h('tr', null, h('th', null, '版本时间'), h('th', null, '操作人'), h('th', null, '操作'), h('th', null)),
      ...hs.map((x) => {
        const row = h('tr', null, h('td', { class: 'mono', title: `#${x.nid}` }, fmtTime(x.modified)), h('td', null, x.srcUser || '未知'), h('td', null, OP_CN[x.opType] ?? x.opType),
          h('td', { class: 'acts' }, barBtn('diff', '对比', () => show(x, row)), !this.conn.readOnly ? barBtn('history', '回滚到此版本', () => this.rollback(x)) : null));
        return row;
      }));
    clear(body, hs.length ? tbl : h('div', { class: 'rk-empty' }, h('b', null, '没有历史记录')), view);
  }

  private async rollback(x: NHistory) {
    if (!this.sid || !this.cur) return;
    const c = this.cur;
    try {
      const r = await guarded(this.conn.name, `回滚 ${this.nsName()}/${c.group}/${c.dataId} 到 #${x.nid}`, (confirm) => call<NConfig>('ncRollback', this.sid, this.ns, c.group, c.dataId, x.nid, c.md5, confirm));
      if (r === undefined) return;
      this.cur = r;
      this.draft = undefined;
      toast(`已回滚到 #${x.nid}`, 'ok');
      this.renderMain();
    } catch (e: any) {
      toast(e.message, 'err');
    }
  }

  private async renderListeners(body: HTMLElement) {
    const c = this.cur!;
    try {
      const ls = await call<{ ip: string; md5: string }[]>('ncListeners', this.sid, this.ns, c.group, c.dataId);
      // Design: 客户端 IP / MD5 / 状态 (已是最新 green, 未拉到最新 warning).
      clear(body, ls.length ? h('table', { class: 'tbl' },
        h('tr', null, h('th', null, '客户端 IP'), h('th', null, 'MD5'), h('th', null, '状态')),
        ...ls.map((l) => h('tr', null, h('td', { class: 'mono' }, l.ip), h('td', { class: 'mono' }, l.md5),
          h('td', null, l.md5 === c.md5 ? h('span', { class: 'ok-t' }, '已是最新') : h('span', { class: 'exp-warn' }, icon('alert'), ' 未拉到最新')))))
        : h('div', { class: 'rk-empty' }, h('b', null, '没有客户端在监听这个配置'), h('span', { class: 'd' }, '应用启动并订阅后会出现在这里')));
    } catch (e: any) {
      clear(body, h('div', { class: 'r', style: { padding: '12px' } }, e.message));
    }
  }

  private async newConfig() {
    if (!this.sid) return;
    const id = h('input', { class: 'in mono', placeholder: 'alarm-service.yaml' }) as HTMLInputElement;
    const g = h('input', { class: 'in mono', value: this.group || 'DEFAULT_GROUP' }) as HTMLInputElement;
    const ok = await modal(`新建配置 · ${this.nsName()}`, h('div', null, h('div', { class: 'row' }, h('label', null, 'Data ID'), id), h('div', { class: 'row' }, h('label', null, '分组'), g),
      h('div', { class: 'd', style: { fontSize: '12px' } }, '格式按扩展名识别（.yaml / .properties / .json），创建后在编辑页填写内容再发布')), [{ label: '取消' }, { label: '下一步', kind: 'pri', value: true }], 460);
    if (!ok || !id.value.trim()) return;
    const dataId = id.value.trim(), group = g.value.trim() || 'DEFAULT_GROUP';
    const ext = /\.(ya?ml|json|properties)$/i.exec(dataId)?.[1].toLowerCase();
    this.cur = { dataId, group, tenant: this.ns, content: '', type: ext === 'yml' ? 'yaml' : ext ?? 'text', md5: '' };
    this.draft = '';
    this.sub = 'edit';
    this.renderMain();
  }

  private async deleteConfig() {
    if (!this.sid || !this.cur) return;
    const c = this.cur;
    try {
      const r = await guarded(this.conn.name, `删除 ${this.nsName()}/${c.group}/${c.dataId}`, (confirm) => call('ncDelete', this.sid, this.ns, c.group, c.dataId, confirm));
      if (r === undefined) return;
      toast('已删除', 'ok');
      this.cur = undefined;
      this.draft = undefined;
      await this.loadList();
      this.renderMain();
    } catch (e: any) {
      toast(e.message, 'err');
    }
  }

  /**
   * Compare the current config with the same Data ID in another namespace of this
   * server, or on another Nacos connection (e.g. test vs prod).
   */
  private async compareDialog() {
    if (!this.sid) return;
    if (!this.cur) return toast('先在左侧选一个配置', 'info');
    const c = this.cur;
    const others = S.data.connections.filter((x) => x.type === 'nacos' && x.id !== this.conn.id);
    const sel = h('select', { class: 'in' },
      ...this.nss.filter((n) => n.id !== this.ns).map((n) => h('option', { value: `ns:${n.id}` }, `本连接 · 命名空间 ${n.name}`)),
      ...others.map((o) => h('option', { value: `conn:${o.id}` }, `${o.name}（${S.envOf(o)?.name ?? ''}）· 同名命名空间`))) as HTMLSelectElement;
    if (!sel.options.length) return toast('没有可对比的环境：这个 Nacos 只有一个命名空间，也没有其他 Nacos 连接', 'info');
    const target = await modal('跨环境对比', h('div', null, h('div', { class: 'row' }, h('label', null, '配置'), h('span', { class: 'mono' }, `${c.group} / ${c.dataId}`)), h('div', { class: 'row' }, h('label', null, '对比'), sel)),
      [{ label: '取消' }, { label: '对比', kind: 'pri', act: () => sel.value }], 520);
    if (!target) return;
    let otherSid = this.sid, otherNs = '', label = '', temp = false;
    try {
      if (target.startsWith('ns:')) {
        otherNs = target.slice(3);
        label = `命名空间 ${this.nsName(otherNs)}`;
      } else {
        const o = S.conn(target.slice(5))!;
        const r = await call<{ sid: string }>('openSession', o.id);
        otherSid = r.sid;
        temp = true;
        const nss = await call<NNamespace[]>('ncNamespaces', otherSid);
        const me = this.nsName();
        otherNs = nss.find((n) => n.name === me || n.id === this.ns)?.id ?? '';
        label = `${o.name} · ${nss.find((n) => n.id === otherNs)?.name ?? 'public'}`;
      }
      const r = await call<{ left: NConfig | null; right: NConfig | null; ops: DiffOp[]; hunks: number; lines: number }>('ncCompare', this.sid, this.ns, c.group, c.dataId, otherSid, otherNs);
      const box = h('div', { class: 'nc-cmp' },
        !r.right ? h('div', { class: 'y', style: { marginBottom: '8px' } }, `${label} 里没有这个配置`) : h('div', { class: 'd', style: { marginBottom: '8px' } }, r.lines ? `相差 ${r.hunks} 处 · ${r.lines} 行` : '两边内容完全相同'),
        diffView(r.ops, h('b', null, `${this.conn.name} · ${this.nsName()}`), h('b', null, label)));
      await modal(`对比 · ${c.dataId}`, box, [{ label: '关闭' }], 1100);
    } catch (e: any) {
      toast(e.message, 'err');
    } finally {
      if (temp) call('closeSession', otherSid).catch(() => undefined);
    }
  }

  // ---------- services ----------
  private async renderService() {
    const s = this.curService;
    if (!s) {
      const bad = this.services.filter((x) => x.healthy < x.instances || x.instances === 0);
      return clear(this.main, h('div', { class: 'rk-empty' },
        h('div', { class: 'd' }, `共 ${this.services.length} 个服务`),
        bad.length ? h('div', { class: 'y', style: { marginTop: '8px' } }, `有不健康实例或无实例的服务：${bad.map((b) => b.name).join('、')}`) : h('div', { class: 'g', style: { marginTop: '8px' } }, '所有服务实例都健康')));
    }
    const body = h('div', { class: 'kf-body nc-body' }, h('div', { class: 'd', style: { padding: '12px' } }, '加载中…'));
    clear(this.main, h('div', { class: 'dh' }, h('span', { class: 'k mono' }, s.name),
      h('span', { class: 'meta' }, h('span', null, 'Group ', h('b', null, s.group)), h('span', null, '健康 ', h('b', { class: s.healthy < s.instances ? 'exp-warn' : '' }, `${s.healthy}/${s.instances}`))),
      h('span', { class: 'r' }, barIcon('refresh', '刷新', () => this.renderService()))), h('span'), body);
    try {
      const ins = await call<NInstance[]>('ncInstances', this.sid, this.ns, s.group, s.name);
      clear(body, h('table', { class: 'tbl' },
        h('tr', null, h('th', null, '实例'), h('th', null, '健康'), h('th', null, '上线'), h('th', { class: 'num' }, '权重'), h('th', null, '集群'), h('th', null, '元数据'), h('th', null)),
        ...ins.map((i) => h('tr', null,
          h('td', { class: 'mono' }, `${i.ip}:${i.port}`), h('td', null, i.healthy ? h('span', { class: 'ok-t' }, '健康') : h('span', { class: 'exp-bad' }, '不健康')),
          h('td', null, i.enabled ? '在线' : h('span', { class: 'exp-warn' }, '已下线')), h('td', { class: 'num' }, String(i.weight)), h('td', null, i.cluster),
          h('td', { class: 'mono d', style: { maxWidth: '320px', overflow: 'hidden', textOverflow: 'ellipsis' }, title: JSON.stringify(i.metadata) }, Object.entries(i.metadata).map(([k, v]) => `${k}=${v}`).join(' ')),
          h('td', { class: 'acts' }, this.conn.readOnly ? null : barBtn(i.enabled ? 'ban' : 'check', i.enabled ? '下线' : '上线', () => this.toggleInstance(s, i), i.enabled ? 'dan' : '')))),
        !ins.length ? h('tr', null, h('td', { class: 'd', colspan: '7' }, '没有实例')) : null),
        h('div', { class: 'd', style: { fontSize: '12px', padding: '8px 16px' } }, '下线只是让调用方不再路由到这个实例，进程不会停止；排查完点「上线」恢复'));
    } catch (e: any) {
      clear(body, h('div', { class: 'r' }, e.message));
    }
  }

  private async toggleInstance(s: NService, i: NInstance) {
    try {
      const r = await guarded(this.conn.name, `${i.enabled ? '下线' : '上线'} ${s.name} ${i.ip}:${i.port}`,
        (confirm) => call('ncInstanceEnabled', this.sid, this.ns, s.group, s.name, i.ip, i.port, !i.enabled, i.ephemeral, i.cluster, confirm));
      if (r === undefined) return;
      toast(i.enabled ? '已下线' : '已上线', 'ok');
      this.renderService();
    } catch (e: any) {
      toast(e.message, 'err');
    }
  }
}
