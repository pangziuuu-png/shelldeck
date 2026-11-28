import { h, clear, call, toast, guarded, modal, fmtTime } from '../util';
import { split } from '../splitter';
import { Conn, S } from '../state';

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
  private side = h('div', { class: 'nc-side' });
  private list = h('div', { class: 'nc-list' });
  private main = h('div', { class: 'nc-main' });
  private status = h('div', { class: 'kf-status' });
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
    // Namespaces/nodes stack above the list so the editor keeps most of the width.
    this.el = h('div', { class: 'pane nacos-pane' });
    split(this.el, h('div', { class: 'nc-left' }, this.side, this.list), h('div', { class: 'kf-right' }, this.main, this.status), { axis: 'x', key: 'nacos.left', sized: 'a', def: 300, min: 200, max: () => Math.max(240, this.el.clientWidth - 420) });
    clear(this.main, h('div', { class: 'kf-empty d' }, '连接中…'));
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
      clear(this.status, h('span', { class: 'g' }, '● 已连接'), h('span', null, r.info + (this.nodes.length > 1 ? ` · 集群 ${this.nodes.length} 节点` : '')),
        h('span', null, (this.conn.tls?.enabled ? 'HTTPS' : 'HTTP') + (this.conn.username ? ' · 用户名密码' : ' · 未开启鉴权')),
        r.hops.length ? h('span', null, `经 ${r.hops.join(' → ')}`) : null,
        this.conn.readOnly ? h('span', { class: 'y' }, '只读') : null,
        h('span', { style: { marginLeft: 'auto' }, class: this.envProd ? 'r' : 'd' }, this.envProd ? '生产环境 · 发布需确认' : ''));
      this.renderSide();
      await this.loadList();
      this.renderMain();
    } catch (e: any) {
      this.onTitle?.('warn');
      clear(this.main, h('div', { class: 'kf-empty' }, h('div', { class: 'r' }, e.message), h('button', { class: 'btn', style: { marginTop: '10px' }, onclick: () => this.connect() }, '重新连接')));
    }
  }

  private nsName(id = this.ns) {
    return this.nss.find((n) => n.id === id)?.name || 'public';
  }

  private renderSide() {
    const it = (on: boolean, onclick: () => void, ...kids: any[]) => h('div', { class: `h i1 ${on ? 'sel' : ''}`, onclick }, ...kids);
    void it;
    // Namespace ids are unique; names may repeat, so show the id when a name is shared.
    const dupe = (n: NNamespace) => this.nss.filter((x) => x.name === n.name).length > 1;
    const nsSel = h('select', { class: 'in', onchange: (e: any) => this.switchNs(e.target.value) },
      ...this.nss.map((n) => h('option', { value: n.id, selected: n.id === this.ns || undefined }, `${n.name}${dupe(n) ? ` (${n.id || 'public'})` : ''} · ${n.count}`))) as HTMLSelectElement;
    const down = this.nodes.filter((n) => n.state !== 'UP');
    clear(this.side,
      h('div', { class: 'nc-ns' }, h('span', { class: 'd' }, '命名空间'), nsSel, h('span', { class: 'kf-mini', title: '刷新', onclick: () => this.connect() }, '⟳')),
      h('div', { class: 'nc-modes' },
        h('span', { class: this.mode === 'configs' ? 'on' : '', onclick: () => this.switchMode('configs') }, `配置 ${this.mode === 'configs' ? this.total : ''}`),
        h('span', { class: this.mode === 'services' ? 'on' : '', onclick: () => this.switchMode('services') }, `服务 ${this.mode === 'services' ? this.services.length : ''}`),
        h('span', { onclick: () => this.compareDialog(), title: '同一个配置在不同环境间对比' }, '⇄ 对比')),
      down.length ? h('div', { class: 'y', style: { fontSize: '12px', padding: '0 10px 6px' } }, `⚠ 集群节点异常：${down.map((n) => `${n.address} ${n.state}`).join('，')}`) : null,
    );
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

  private renderList() {
    const grp = h('input', { class: 'in mono', placeholder: '分组，留空为全部', value: this.group, onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') { this.group = (e.target as HTMLInputElement).value.trim(); this.loadList(); } } });
    const q = h('input', { class: 'in', placeholder: this.mode === 'configs' ? '搜索 Data ID，回车' : '服务名过滤', value: this.q,
      onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') { this.q = (e.target as HTMLInputElement).value.trim(); if (this.mode === 'configs') this.loadList(); else this.renderList(); } } });
    const top = h('div', { class: 'nc-lt' }, grp, h('div', { style: { display: 'flex', gap: '6px' } }, q,
      this.mode === 'configs' && h('button', { class: 'btn', title: '新建配置', onclick: () => this.newConfig() }, '＋')));
    if (this.mode === 'configs') {
      clear(this.list, top, h('div', { class: 'nc-items' },
        ...this.items.map((c) => h('div', { class: `nc-it ${this.cur && this.cur.dataId === c.dataId && this.cur.group === c.group ? 'on' : ''}`, onclick: () => this.openConfig(c.group, c.dataId) },
          h('div', { class: 'n' }, h('span', { class: 'nm' }, c.dataId),
            this.cur && this.cur.dataId === c.dataId && this.cur.group === c.group && this.draft !== undefined && this.draft !== this.cur.content ? h('span', { class: 'y', style: { fontSize: '11px' } }, '● 未发布') : null,
            h('span', { class: 'fmt' }, c.type.toUpperCase().slice(0, 4))),
          h('small', null, c.group + (c.modified ? ' · ' + fmtTime(c.modified) : '')))),
        this.total > this.items.length ? h('div', { class: 'd', style: { padding: '10px', textAlign: 'center', fontSize: '12px' } }, `显示 ${this.items.length} / 共 ${this.total} 个，用搜索缩小范围`) : null,
        !this.items.length ? h('div', { class: 'd', style: { padding: '12px' } }, '没有配置') : null));
    } else {
      const f = this.q.toLowerCase();
      const list = this.services.filter((s) => !f || s.name.toLowerCase().includes(f));
      clear(this.list, top, h('div', { class: 'nc-items' },
        ...list.map((s) => h('div', { class: `nc-it ${this.curService?.name === s.name ? 'on' : ''}`, onclick: () => { this.curService = s; this.renderList(); this.renderMain(); } },
          h('div', { class: 'n' }, h('span', { class: `dot ${s.instances === 0 ? 'off' : s.healthy < s.instances ? 'warn' : ''}` }), h('span', { class: 'nm' }, s.name)),
          h('small', null, `${s.group} · ${s.healthy}/${s.instances} 健康`))),
        !list.length ? h('div', { class: 'd', style: { padding: '12px' } }, '没有服务') : null));
    }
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
    if (!c) return clear(this.main, h('div', { class: 'kf-empty d' }, '在左侧选择一个配置'));
    const dirty = this.draft !== undefined && this.draft !== c.content;
    const tabs: [typeof this.sub, string][] = [['edit', '编辑'], ['diff', dirty ? '发布前对比 ●' : '发布前对比'], ['history', '历史版本'], ['listeners', '监听者']];
    const body = h('div', { class: 'nc-body' });
    clear(this.main,
      h('div', { class: 'nc-eh' }, h('span', { class: 'ty ty-nc' }, 'NC'), h('span', { class: 'k mono' }, c.dataId),
        h('span', { class: 'd' }, `${this.nsName()} / ${c.group}`), c.modified ? h('span', { class: 'd' }, '更新于 ' + fmtTime(c.modified)) : null,
        h('span', { style: { marginLeft: 'auto' }, class: 'btn', onclick: () => this.compareDialog() }, '跨环境对比'),
        h('span', { class: 'btn dan', onclick: () => this.deleteConfig() }, '删除')),
      h('div', { class: 'kf-sub' }, ...tabs.map(([k, l]) => h('span', { class: this.sub === k ? 'on' : '', onclick: () => { this.sub = k; this.renderMain(); } }, l))),
      body);
    if (this.sub === 'edit') this.renderEdit(body);
    else if (this.sub === 'diff') this.renderDiff(body);
    else if (this.sub === 'history') this.renderHistory(body);
    else this.renderListeners(body);
  }

  private renderEdit(body: HTMLElement) {
    const c = this.cur!;
    const ta = h('textarea', { class: 'nc-ta mono', spellcheck: 'false', readonly: this.conn.readOnly || undefined }) as HTMLTextAreaElement;
    ta.value = this.draft ?? c.content;
    const chk = h('span', { class: 'd' });
    const typeSel = h('select', { class: 'in', style: { width: '120px' } }, ...['yaml', 'properties', 'json', 'text', 'xml', 'html'].map((t) => h('option', { value: t, selected: t === c.type || undefined }, t.toUpperCase()))) as HTMLSelectElement;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      const r = await call<Check>('cfgCheck', typeSel.value, ta.value);
      clear(chk, h('span', { class: r.ok ? 'g' : 'r' }, (r.ok ? '✓ ' : '✗ ') + r.message + (r.line ? `（第 ${r.line} 行）` : '')));
      return r;
    };
    ta.oninput = () => {
      this.draft = ta.value;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { check(); this.renderList(); }, 300);
    };
    ta.onkeydown = (e: KeyboardEvent) => {
      if (e.key === 'Tab') { e.preventDefault(); ta.setRangeText('  ', ta.selectionStart, ta.selectionEnd, 'end'); ta.dispatchEvent(new Event('input')); }
      if (e.key === 's' && e.ctrlKey) { e.preventDefault(); this.sub = 'diff'; this.renderMain(); }
    };
    typeSel.onchange = () => { c.type = typeSel.value; check(); };
    clear(body, ta,
      h('div', { class: 'nc-ef' }, typeSel, chk,
        this.conn.readOnly ? h('span', { class: 'y', style: { marginLeft: 'auto' } }, '只读连接，不能修改') : [
          h('span', { style: { marginLeft: 'auto' }, class: 'btn', onclick: () => { this.draft = undefined; this.renderList(); this.renderMain(); } }, '放弃修改'),
          h('span', { class: 'btn pri', onclick: () => { this.draft = ta.value; this.sub = 'diff'; this.renderMain(); } }, '对比后发布 (Ctrl+S)')]));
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
        h('span', { class: chk.ok ? 'g' : 'r' }, (chk.ok ? '✓ ' : '✗ ') + chk.message),
        h('span', { class: 'd' }, d.lines ? `改动 ${d.hunks} 处 · ${d.lines} 行` : '没有改动'),
        h('span', { style: { marginLeft: 'auto' }, class: 'btn', onclick: () => { this.sub = 'edit'; this.renderMain(); } }, '返回编辑'),
        !this.conn.readOnly && d.lines > 0 && chk.ok ? h('span', { class: 'btn pri', onclick: () => this.publish(next, d) }, this.envProd ? '发布到生产…' : '发布') : null));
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
    const view = h('div', { class: 'nc-hv' }, h('div', { class: 'kf-empty d' }, '选择一个历史版本，查看它和当前线上版本的差异'));
    const show = async (x: NHistory, row: HTMLElement) => {
      list.querySelectorAll('.on').forEach((e) => e.classList.remove('on'));
      row.classList.add('on');
      const old = await call<string>('ncHistoryDetail', this.sid, this.ns, c.group, c.dataId, x.nid);
      const d = await call<Diff>('cfgDiff', old, c.content);
      clear(view, diffView(d.ops, h('span', null, h('b', null, `历史 #${x.nid}`), ` · ${fmtTime(x.modified)} · ${x.srcUser || '未知'}`), h('span', null, h('b', null, '当前线上'))),
        h('div', { class: 'nc-ef' }, h('span', { class: 'd' }, d.lines ? `与当前相差 ${d.hunks} 处 · ${d.lines} 行` : '与当前内容相同'),
          !this.conn.readOnly && d.lines ? h('span', { style: { marginLeft: 'auto' }, class: 'btn dan', onclick: () => this.rollback(x) }, `回滚到这个版本`) : null));
    };
    // Each history row is the content *before* that change; for "U" it is the previous version.
    const list = h('div', { class: 'nc-hl' }, ...hs.map((x) => {
      const row = h('div', { class: 'nc-it', onclick: () => show(x, row) },
        h('div', { class: 'n' }, h('span', { class: 'mono' }, `#${x.nid}`), h('span', { class: 'fmt' }, OP_CN[x.opType] ?? x.opType)),
        h('small', null, `${fmtTime(x.modified)} · ${x.srcUser || '未知'}`));
      return row;
    }), !hs.length ? h('div', { class: 'd', style: { padding: '12px' } }, '没有历史记录') : null);
    clear(body, h('div', { class: 'nc-hist' }, list, view));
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
      clear(body, h('div', { class: 'card', style: { overflow: 'auto', margin: '12px' } }, h('table', null,
        h('tr', null, h('th', null, '客户端'), h('th', null, '持有的版本'), h('th', null, '')),
        ...ls.map((l) => h('tr', null, h('td', { class: 'mono' }, l.ip), h('td', { class: 'mono d' }, l.md5), h('td', { class: l.md5 === c.md5 ? 'g' : 'y' }, l.md5 === c.md5 ? '已是最新' : '还是旧版本'))),
        !ls.length ? h('tr', null, h('td', { class: 'd', colspan: '3' }, '没有客户端在监听这个配置')) : null)));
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
      return clear(this.main, h('div', { class: 'kf-empty' },
        h('div', { class: 'd' }, `共 ${this.services.length} 个服务`),
        bad.length ? h('div', { class: 'y', style: { marginTop: '8px' } }, `有不健康实例或无实例的服务：${bad.map((b) => b.name).join('、')}`) : h('div', { class: 'g', style: { marginTop: '8px' } }, '所有服务实例都健康')));
    }
    const body = h('div', { class: 'nc-body', style: { padding: '12px', overflow: 'auto' } }, h('div', { class: 'd' }, '加载中…'));
    clear(this.main, h('div', { class: 'nc-eh' }, h('span', { class: 'k mono' }, s.name), h('span', { class: 'd' }, `${this.nsName()} / ${s.group}`),
      h('span', { class: `pill ${s.healthy < s.instances ? 'p-w' : 'p-ok'}` }, `${s.healthy}/${s.instances} 健康`),
      h('span', { style: { marginLeft: 'auto' }, class: 'btn', onclick: () => this.renderService() }, '⟳ 刷新')), body);
    try {
      const ins = await call<NInstance[]>('ncInstances', this.sid, this.ns, s.group, s.name);
      clear(body, h('div', { class: 'card', style: { overflow: 'auto' } }, h('table', null,
        h('tr', null, h('th', null, '实例'), h('th', null, '健康'), h('th', null, '上线'), h('th', null, '权重'), h('th', null, '集群'), h('th', null, '元数据'), h('th', null, '')),
        ...ins.map((i) => h('tr', null,
          h('td', { class: 'mono' }, `${i.ip}:${i.port}`), h('td', { class: i.healthy ? 'g' : 'r' }, i.healthy ? '健康' : '不健康'),
          h('td', { class: i.enabled ? '' : 'y' }, i.enabled ? '在线' : '已下线'), h('td', null, String(i.weight)), h('td', null, i.cluster),
          h('td', { class: 'd mono', style: { maxWidth: '320px', overflow: 'hidden', textOverflow: 'ellipsis' }, title: JSON.stringify(i.metadata) }, Object.entries(i.metadata).map(([k, v]) => `${k}=${v}`).join(' ')),
          h('td', null, this.conn.readOnly ? null : h('span', { class: `btn ${i.enabled ? 'dan' : ''}`, style: { cursor: 'pointer' }, onclick: () => this.toggleInstance(s, i) }, i.enabled ? '下线' : '上线')))),
        !ins.length ? h('tr', null, h('td', { class: 'd', colspan: '7' }, '没有实例')) : null)),
        h('div', { class: 'd', style: { fontSize: '12px', marginTop: '8px' } }, '下线只是让调用方不再路由到这个实例，进程不会停止；排查完点「上线」恢复'));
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
