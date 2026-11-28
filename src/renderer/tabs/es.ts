import { h, clear, call, toast, guarded, fmtBytes, contextMenu } from '../util';
import { split } from '../splitter';
import { Conn } from '../state';

import { EsFieldPicker, EsField } from '../esFieldPicker';
interface Example { title: string; path?: string; body?: string; method?: string }
const Q = (b: string) => JSON.stringify(JSON.parse(b), null, 2);
// Starter bodies per method; ${index} is replaced with the selected index. First item is the default on method switch.
const ES_EXAMPLES: Record<string, Example[]> = {
  GET: [
    { title: '查询前 20 条', path: '${index}/_search', body: Q('{"size":20,"query":{"match_all":{}},"sort":[{"_doc":"asc"}]}') },
    { title: '索引列表', path: '_cat/indices?v&s=index', body: '' },
    { title: '集群健康', path: '_cluster/health', body: '' },
    { title: '看 mapping', path: '${index}/_mapping', body: '' },
    { title: '统计条数', path: '${index}/_count', body: '' },
  ],
  POST: [
    { title: '按字段匹配', path: '${index}/_search', body: Q('{"size":20,"query":{"bool":{"filter":[{"term":{"字段":"值"}}]}},"sort":[{"_score":"desc"}]}') },
    { title: '多值 in（terms）', path: '${index}/_search', body: Q('{"size":50,"query":{"terms":{"字段":["值1","值2"]}}}') },
    { title: '时间范围 + 排序', path: '${index}/_search', body: Q('{"size":20,"query":{"range":{"created_at":{"gte":"now-7d"}}},"sort":[{"created_at":"desc"}]}') },
    { title: '聚合统计（分组计数）', path: '${index}/_search', body: Q('{"size":0,"aggs":{"by_field":{"terms":{"field":"字段","size":10}}}}') },
    { title: '全文搜索（match）', path: '${index}/_search', body: Q('{"size":20,"query":{"match":{"字段":"关键词"}}}') },
    { title: '写入一条文档', path: '${index}/_doc', body: Q('{"字段":"值"}') },
  ],
  PUT: [
    { title: '新建索引（分片/副本/字段）', path: '${index}', body: Q('{"settings":{"number_of_shards":1,"number_of_replicas":1},"mappings":{"properties":{"name":{"type":"keyword"},"created_at":{"type":"date"}}}}') },
    { title: '改副本数', path: '${index}/_settings', body: Q('{"index":{"number_of_replicas":1}}') },
    { title: '按 id 写文档', path: '${index}/_doc/1', body: Q('{"字段":"值"}') },
  ],
  DELETE: [
    { title: '删除索引', path: '${index}', body: '' },
    { title: '按条件删除文档', method: 'POST', path: '${index}/_delete_by_query', body: Q('{"query":{"term":{"字段":"值"}}}') },
  ],
};

interface Overview { cluster: string; status: string; nodes: number; activeShards: number; unassigned: number; relocating: number; initializing: number; indices: number; docs: number; store: number; unassignedReason?: string }
interface EsIndex { index: string; health: string; status: string; pri: number; rep: number; docs: number; size: number; aliases: string[] }
interface EsNode { name: string; ip: string; master: boolean; roles: string; heap: number; disk: number; diskUsed: number; cpu: number; load: string }
interface Shard { index: string; shard: number; primary: boolean; state: string; docs: number; size: number; node: string; reason: string }
interface Resp { status: number; ms: number; body: any; text: string }

const HC: Record<string, string> = { green: 'var(--accent)', yellow: 'var(--yellow)', red: 'var(--red)' };
const num = (n: number) => n.toLocaleString('en-US');
const yi = (n: number) => (n >= 1e8 ? `${(n / 1e8).toFixed(1)} 亿` : n >= 1e4 ? `${(n / 1e4).toFixed(1)} 万` : num(n));
const HIST_KEY = 'sd.es.history';

function csvCell(v: unknown) {
  if (v === null || v === undefined) return '';
  const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Flattens hits/_source into columns: _id first, then source fields in first-seen order. */
function hitsTable(body: any): { cols: string[]; rows: unknown[][] } | null {
  const hits = body?.hits?.hits;
  if (Array.isArray(hits)) {
    const cols: string[] = ['_id'];
    const flat = hits.map((x: any) => {
      const o: Record<string, unknown> = { _id: x._id };
      const walk = (v: any, pre: string) => {
        if (v && typeof v === 'object' && !Array.isArray(v)) for (const [k, w] of Object.entries(v)) walk(w, pre ? `${pre}.${k}` : k);
        else o[pre] = v;
      };
      walk(x._source ?? x.fields ?? {}, '');
      for (const k of Object.keys(o)) if (!cols.includes(k)) cols.push(k);
      return o;
    });
    return { cols, rows: flat.map((o) => cols.map((c) => o[c])) };
  }
  // _cat with format=json, or any array of flat objects.
  if (Array.isArray(body) && body.length && typeof body[0] === 'object') {
    const cols = [...new Set(body.flatMap((o: any) => Object.keys(o)))];
    return { cols, rows: body.map((o: any) => cols.map((c) => o[c])) };
  }
  // Aggregation buckets of the first agg.
  const aggs = body?.aggregations;
  if (aggs) {
    const first = Object.entries<any>(aggs)[0];
    if (first && Array.isArray(first[1]?.buckets)) {
      return { cols: ['key', 'doc_count'], rows: first[1].buckets.map((b: any) => [b.key_as_string ?? b.key, b.doc_count]) };
    }
  }
  return null;
}

export class EsTab {
  el: HTMLElement;
  private sid?: string;
  private side = h('div', { class: 'kf-side' });
  private main = h('div', { class: 'kf-main' });
  private q = h('div', { class: 'es-q' });
  private status = h('div', { class: 'kf-status' });
  private ov?: Overview;
  private indices: EsIndex[] = [];
  private nodes: EsNode[] = [];
  private sub: 'indices' | 'shards' | 'nodes' = 'indices';
  private filter = '';
  private onlyBad = false;
  private sortBy: 'name' | 'size' = 'name';
  private showSystem = false;
  private sel?: string;
  private timer?: ReturnType<typeof setInterval>;
  private disposed = false;
  private method!: HTMLSelectElement;
  private path!: HTMLInputElement;
  private editor!: HTMLTextAreaElement;
  private result = h('div', { class: 'es-res' });
  private resMeta = h('span', { class: 'd' });
  private view: 'table' | 'json' = 'table';
  private last?: Resp;
  private fields: EsField[] = [];
  private fieldPicker?: EsFieldPicker;
  onTitle?: (s: 'ok' | 'off' | 'warn') => void;

  private midWrap = h('div', { class: 'es-mid' });
  private midCollapsed = localStorage.getItem('sd.es.midCollapsed') === '1';

  constructor(readonly conn: Conn) {
    this.buildConsole();
    // Cluster info (middle) collapses to a thin strip so the console gets the width.
    const strip = h('div', { class: 'es-strip', title: '展开集群信息', onclick: () => this.setMid(true) }, h('span', null, '▸ 集群信息'));
    clear(this.midWrap, strip, this.main);
    const work = h('div', { class: 'es-work' });
    this.consoleSplit = split(work, this.midWrap, this.q, { axis: 'x', key: 'es.console', sized: 'a', def: 440, min: 260, max: () => Math.max(300, work.clientWidth - 360) });
    this.el = h('div', { class: 'pane es-pane' });
    split(this.el, this.side, h('div', { class: 'kf-right' }, work, this.status), { axis: 'x', key: 'es.side', sized: 'a', def: 240, min: 150, max: () => Math.max(200, this.el.clientWidth - 560) });
    clear(this.main, h('div', { class: 'kf-empty d' }, '连接中…'));
    this.applyMid();
    this.connect();
  }

  private consoleSplit?: HTMLElement;
  private setMid(open: boolean) {
    this.midCollapsed = !open;
    localStorage.setItem('sd.es.midCollapsed', open ? '0' : '1');
    this.applyMid();
  }
  private applyMid() {
    this.midWrap.classList.toggle('collapsed', this.midCollapsed);
    // The divider between cluster info and console is pointless when collapsed.
    if (this.consoleSplit) this.consoleSplit.style.display = this.midCollapsed ? 'none' : '';
    window.dispatchEvent(new Event('resize'));
  }

  focus() {
    this.editor?.focus();
  }

  dispose() {
    this.disposed = true;
    if (this.timer) clearInterval(this.timer);
    if (this.sid) call('closeSession', this.sid).catch(() => undefined);
  }

  private async connect() {
    try {
      const r = await call<{ sid: string; info: string; hops: string[] }>('openSession', this.conn.id);
      if (this.disposed) { call('closeSession', r.sid); return; }
      this.sid = r.sid;
      this.onTitle?.('ok');
      await this.load();
      const auth = this.conn.es?.auth === 'apikey' ? 'API Key' : this.conn.username ? '用户名密码' : '无认证';
      clear(this.status, h('span', { class: 'g' }, '● 已连接'), h('span', null, `${r.info} · ${this.ov?.nodes ?? 0} 节点`),
        h('span', null, `${this.conn.tls?.enabled ? 'HTTPS' : 'HTTP'} · ${auth}`), r.hops.length ? h('span', null, `经 ${r.hops.join(' → ')}`) : null,
        this.conn.readOnly ? h('span', { class: 'y' }, '只读 · 只允许查询') : h('span', { style: { marginLeft: 'auto' }, class: 'd' }, '删除索引、按条件删除、改集群设置需确认'));
      this.timer = setInterval(() => this.load().catch(() => undefined), 10000);
    } catch (e: any) {
      this.onTitle?.('warn');
      clear(this.main, h('div', { class: 'kf-empty' }, h('div', { class: 'r' }, e.message), h('button', { class: 'btn', style: { marginTop: '10px' }, onclick: () => this.connect() }, '重新连接')));
    }
  }

  private async load() {
    if (!this.sid) return;
    [this.ov, this.indices, this.nodes] = await Promise.all([call<Overview>('esOverview', this.sid), call<EsIndex[]>('esIndices', this.sid), call<EsNode[]>('esNodes', this.sid)]);
    this.onTitle?.(this.ov.status === 'green' ? 'ok' : 'warn');
    this.renderSide();
    this.renderMain();
  }

  // ---------- left tree ----------
  private renderSide() {
    const user = this.indices.filter((i) => this.showSystem || !i.index.startsWith('.'));
    const aliases = user.flatMap((i) => i.aliases.map((a) => [a, i.index] as const));
    const maxNodes = 8, maxIdx = 40;
    clear(this.side,
      h('div', { class: 'kf-sh' }, h('span', { class: 'mono', style: { fontWeight: '600', padding: '4px' } }, this.conn.name), h('span', { class: 'kf-mini', style: { marginLeft: 'auto' }, title: '刷新', onclick: () => this.load() }, '⟳')),
      h('div', { class: 'grp' }, '▾ 节点', h('small', { class: 'd', style: { marginLeft: 'auto' } }, String(this.nodes.length))),
      ...this.nodes.slice(0, maxNodes).map((n) => h('div', { class: 'h i1', title: `${n.roles} · 堆 ${n.heap}% · CPU ${n.cpu}% · 负载 ${n.load}` },
        h('span', { class: `dot ${n.diskUsed >= 85 || n.heap >= 90 ? 'warn' : ''}` }), h('span', { class: 'nm' }, `${n.name} · ${n.ip}`),
        n.diskUsed >= 85 ? h('small', { class: 'y' }, `磁盘 ${n.diskUsed}%`) : n.master ? h('small', null, '主') : null)),
      h('div', { class: 'grp' }, '▾ 索引', h('small', { class: 'd', style: { marginLeft: 'auto' } }, String(user.length))),
      ...user.slice(0, maxIdx).map((i) => h('div', { class: `h i1 ${this.sel === i.index ? 'sel' : ''}`, onclick: () => this.pick(i.index) },
        h('span', { class: 'dot', style: { background: HC[i.health] ?? 'var(--line-4)' } }), h('span', { class: 'nm' }, i.index), h('small', null, `${i.pri}P·${i.rep}R`))),
      user.length > maxIdx ? h('div', { class: 'h i1 d' }, `… 还有 ${user.length - maxIdx} 个，在右侧列表里过滤`) : null,
      h('label', { class: 'kf-int d' }, h('input', { type: 'checkbox', checked: this.showSystem || undefined, onchange: (e: any) => { this.showSystem = e.target.checked; this.renderSide(); this.renderMain(); } }), ' 显示系统索引（. 开头）'),
      aliases.length ? h('div', { class: 'grp' }, '▾ 别名', h('small', { class: 'd', style: { marginLeft: 'auto' } }, String(aliases.length))) : null,
      ...aliases.slice(0, 20).map(([a, i]) => h('div', { class: 'h i1', onclick: () => this.pick(a) }, h('span', { class: 'nm' }, `${a} → ${i}`))),
    );
  }

  /** Selecting an index fills the console path and loads its fields for autocomplete. */
  private async pick(index: string) {
    this.sel = index;
    this.path.value = `${index}/_search`;
    this.method.value = 'POST';
    this.renderSide();
    this.renderMain();
    if (this.sid) this.fields = await call<EsField[]>('esFields', this.sid, index).catch(() => []);
  }

  // ---------- center: health + lists ----------
  private renderMain() {
    const o = this.ov;
    if (!o) return;
    const diskHot = this.nodes.filter((n) => n.diskUsed >= 85);
    const head = h('div', { class: 'ghd' }, h('span', { class: 'es-collapse', title: '收起集群信息', onclick: () => this.setMid(false) }, '◂'), h('span', { class: 'd' }, '集群 /'), h('span', { class: 'nm' }, o.cluster),
      h('span', { class: 'pill', style: { background: 'var(--bg-4)', color: HC[o.status] } }, `● ${o.status[0].toUpperCase()}${o.status.slice(1)}`),
      h('span', { class: 'pill p-ok' }, `${o.nodes} 节点`), h('span', { style: { marginLeft: 'auto' }, class: 'd' }, '每 10 秒刷新'));
    const kpis = h('div', { class: 'kpis' },
      this.kpi('集群状态', o.status === 'green' ? 'Green' : o.status === 'yellow' ? 'Yellow' : 'Red',
        o.unassigned ? `${o.unassigned} 个分片未分配` : o.relocating || o.initializing ? `${o.relocating} 迁移中 · ${o.initializing} 初始化中` : `${num(o.activeShards)} 个分片正常`, o.status === 'green' ? 'g' : o.status === 'yellow' ? 'y' : 'r'),
      this.kpi('文档总数', yi(o.docs), `${o.indices} 个索引`),
      this.kpi('存储', fmtBytes(o.store), diskHot.length ? `${diskHot.map((n) => `${n.name} 磁盘 ${n.diskUsed}%`).join('，')}，超过 85% 水位` : '各节点磁盘正常', diskHot.length ? 'y' : ''),
      this.kpi('堆内存最高', `${Math.max(0, ...this.nodes.map((n) => n.heap))}%`, `CPU 最高 ${Math.max(0, ...this.nodes.map((n) => n.cpu))}%`));
    const tabs = h('div', { class: 'kf-sub' }, ...([['indices', '索引'], ['shards', '分片'], ['nodes', '节点']] as const).map(([k, l]) =>
      h('span', { class: this.sub === k ? 'on' : '', onclick: () => { this.sub = k; this.renderMain(); } }, l)));
    const body = h('div', { class: 'kf-body' });
    const tip = this.diagnosis(o, diskHot);
    // Keep the filter input focused across 10s refreshes.
    const had = document.activeElement?.classList.contains('es-filter');
    clear(this.main, head, kpis, tabs, body, tip);
    if (this.sub === 'indices') this.renderIndices(body);
    else if (this.sub === 'nodes') this.renderNodes(body);
    else this.renderShards(body);
    if (had) (this.main.querySelector('.es-filter') as HTMLInputElement | null)?.focus();
  }

  private kpi(label: string, value: string, sub: string, cls = '') {
    return h('div', { class: 'card kpi' }, h('small', null, label), h('b', { class: cls }, value), h('div', { class: `s ${cls === 'y' || cls === 'r' ? cls : 'd'}`, title: sub }, sub));
  }

  private diagnosis(o: Overview, diskHot: EsNode[]) {
    if (o.status === 'green' && !diskHot.length) return null;
    const lines: (Node | string)[] = [];
    if (o.unassigned) lines.push(`${o.unassigned} 个分片未分配`, o.unassignedReason ? h('div', { class: 'mono', style: { fontSize: '12px', margin: '4px 0' } }, `原因：${o.unassignedReason}`) : '');
    if (o.nodes === 1 && o.unassigned) lines.push(h('div', null, '单节点集群放不下副本分片，可以把这些索引的副本数改成 0，或者加节点。'));
    if (diskHot.length) lines.push(h('div', null, `${diskHot.map((n) => n.name).join('、')} 磁盘超过 85% 低水位，集群不会再往上面分配分片。`));
    const act = (label: string, fn: () => void) => h('span', { class: 'b', style: { cursor: 'pointer', marginRight: '14px' }, onclick: fn }, label);
    return h('div', { class: 'card kf-tip' }, h('b', { class: 'y' }, '💡 诊断提示 '), ...lines,
      h('div', { style: { marginTop: '4px' } },
        act('查看分配原因 _cluster/allocation/explain', () => this.preset('GET', '_cluster/allocation/explain', '')),
        act('查看未分配分片', () => { this.sub = 'shards'; this.renderMain(); }),
        diskHot.length ? act('按日期列出旧索引', () => this.preset('GET', '_cat/indices?v&s=creation.date&h=index,creation.date.string,docs.count,store.size', '')) : null));
  }

  private renderIndices(body: HTMLElement) {
    const f = this.filter.trim();
    const re = f ? new RegExp('^' + f.replace(/[.+^${}()|[\]\\?]/g, '\\$&').replace(/\*/g, '.*') + (f.includes('*') ? '$' : ''), 'i') : null;
    let list = this.indices.filter((i) => (this.showSystem || !i.index.startsWith('.')) && (!re || re.test(i.index)) && (!this.onlyBad || i.health !== 'green'));
    list = this.sortBy === 'size' ? [...list].sort((a, b) => b.size - a.size) : list;
    const shown = list.slice(0, 500);
    const filter = h('input', { class: 'in mono es-filter', placeholder: '索引名过滤，支持 *，如 park-*', value: this.filter, style: { flex: '1' },
      oninput: (e: any) => { this.filter = e.target.value; this.renderMain(); } }) as HTMLInputElement;
    clear(body,
      h('div', { class: 'kf-bar' }, filter,
        h('button', { class: `btn ${this.onlyBad ? 'pri' : ''}`, onclick: () => { this.onlyBad = !this.onlyBad; this.renderMain(); } }, '只看异常'),
        h('button', { class: 'btn', onclick: () => { this.sortBy = this.sortBy === 'size' ? 'name' : 'size'; this.renderMain(); } }, this.sortBy === 'size' ? '⇅ 按名称' : '⇅ 按大小')),
      h('div', { class: 'card', style: { overflow: 'auto', minHeight: '0', flex: '1' } }, h('table', null,
        h('tr', null, h('th', null, '索引'), h('th', null, '健康'), h('th', null, '状态'), h('th', null, '主/副'), h('th', null, '文档数'), h('th', null, '大小'), h('th', null, '别名')),
        ...shown.map((i) => h('tr', { class: this.sel === i.index ? 'sel' : '', style: { cursor: 'pointer' }, onclick: () => this.pick(i.index) },
          h('td', null, i.index), h('td', null, h('span', { class: 'hc', style: { background: HC[i.health] ?? 'var(--line-4)' } }), h('span', { style: { color: HC[i.health] ?? '' } }, i.health || '—')),
          h('td', { class: i.status === 'close' ? 'd' : '' }, i.status), h('td', { class: 'mono' }, `${i.pri} / ${i.rep}`),
          h('td', { class: 'mono' }, i.status === 'close' ? '—' : num(i.docs)), h('td', { class: 'mono' }, i.status === 'close' ? '—' : fmtBytes(i.size)), h('td', { class: 'd' }, i.aliases.join(', ') || '—'))),
        !shown.length ? h('tr', null, h('td', { class: 'd', colspan: '7' }, '没有匹配的索引')) : null)),
      list.length > shown.length ? h('div', { class: 'd', style: { fontSize: '12px' } }, `显示前 ${shown.length} 个，共 ${list.length} 个，请用过滤缩小范围`) : null);
  }

  private renderNodes(body: HTMLElement) {
    clear(body, h('div', { class: 'card', style: { overflow: 'auto', minHeight: '0' } }, h('table', null,
      h('tr', null, h('th', null, '节点'), h('th', null, 'IP'), h('th', null, '角色'), h('th', null, '堆内存'), h('th', null, 'CPU'), h('th', null, '负载'), h('th', null, '磁盘')),
      ...this.nodes.map((n) => h('tr', null, h('td', null, n.name + (n.master ? '（主）' : '')), h('td', { class: 'mono' }, n.ip), h('td', { class: 'mono d' }, n.roles),
        h('td', { class: n.heap >= 90 ? 'r' : '' }, `${n.heap}%`), h('td', null, `${n.cpu}%`), h('td', { class: 'mono' }, n.load),
        h('td', null, h('div', { class: 'lagc' }, h('div', { class: 'bar' }, h('i', { style: { width: `${n.diskUsed}%`, background: n.diskUsed >= 85 ? 'var(--yellow)' : '' } })), h('span', { class: `mono ${n.diskUsed >= 85 ? 'y' : ''}` }, `${n.diskUsed}% / ${fmtBytes(n.disk)}`))))))));
  }

  private async renderShards(body: HTMLElement) {
    clear(body, h('div', { class: 'd' }, '加载中…'));
    try {
      const all = await call<Shard[]>('esShards', this.sid, this.sel);
      const bad = all.filter((s) => s.state !== 'STARTED');
      const list = [...bad, ...all.filter((s) => s.state === 'STARTED')].slice(0, 500);
      clear(body, h('div', { class: 'd', style: { fontSize: '12px' } }, `${this.sel ? `索引 ${this.sel} · ` : '全部索引 · '}${all.length} 个分片，${bad.length} 个异常${this.sel ? '' : '（在左侧选索引可只看它）'}`),
        h('div', { class: 'card', style: { overflow: 'auto', minHeight: '0', flex: '1' } }, h('table', null,
          h('tr', null, h('th', null, '索引'), h('th', null, '分片'), h('th', null, '类型'), h('th', null, '状态'), h('th', null, '文档'), h('th', null, '大小'), h('th', null, '节点'), h('th', null, '未分配原因')),
          ...list.map((s) => h('tr', null, h('td', null, s.index), h('td', null, String(s.shard)), h('td', null, s.primary ? '主' : '副本'),
            h('td', { class: s.state === 'STARTED' ? '' : s.state === 'UNASSIGNED' ? 'r' : 'y' }, s.state), h('td', { class: 'mono' }, num(s.docs)), h('td', { class: 'mono' }, fmtBytes(s.size)),
            h('td', { class: 'mono' }, s.node || '—'), h('td', { class: 'mono d' }, s.reason || ''))))));
    } catch (e: any) {
      clear(body, h('div', { class: 'r' }, e.message));
    }
  }

  // ---------- right: query console ----------
  private fieldHint = h('div', { class: 'es-fieldpop' });

  private buildConsole() {
    this.method = h('select', { class: 'in es-meth', onchange: () => this.onMethodChange() }, ...['GET', 'POST', 'PUT', 'DELETE', 'HEAD'].map((m) => h('option', { value: m }, m))) as HTMLSelectElement;
    // Start on the POST search example so the editor shows the DSL format, not a blank box.
    const first = ES_EXAMPLES.POST[0];
    this.method.value = 'POST';
    this.path = h('input', { class: 'in mono', value: first.path!.replace('${index}', '索引名'), placeholder: '路径，如 park-alarm/_search', style: { flex: '1', minWidth: '0' },
      onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') this.run(); } }) as HTMLInputElement;
    this.editor = h('textarea', { class: 'es-ed mono', spellcheck: 'false', placeholder: '请求体（JSON），Ctrl+Enter 执行。切换方法会给示例；打字时下拉补全字段，Tab 接受' }) as HTMLTextAreaElement;
    this.editor.value = first.body!.replace('${index}', '索引名');
    this.lastExampleBody = this.editor.value;
    this.editor.onkeydown = (e: KeyboardEvent) => {
      if (this.fieldPicker?.onKey(e)) return;
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); this.run(); }
      else if (e.key === 'Tab') { e.preventDefault(); this.editor.setRangeText('  ', this.editor.selectionStart, this.editor.selectionEnd, 'end'); }
    };
    this.editor.oninput = () => this.updateFieldPicker();
    this.editor.onclick = () => this.fieldPicker?.close();
    const histBtn = h('span', { class: 'es-mini', onclick: () => this.showHistory(histBtn) }, '历史 ▾');
    const egBtn = h('span', { class: 'es-mini', onclick: () => this.exampleMenu(egBtn) }, '示例 ▾');
    const fieldBtn = h('span', { class: 'es-mini', onclick: () => this.allFieldsMenu(fieldBtn) }, '字段 ▾');
    const fmt = h('button', { class: 'btn', title: '格式化 JSON', onclick: () => { try { this.editor.value = JSON.stringify(JSON.parse(this.editor.value), null, 2); } catch { toast('不是合法的 JSON', 'err'); } } }, '{ } 格式化');
    const edWrap = h('div', { class: 'es-edw' }, this.editor, this.fieldHint);
    clear(this.q,
      h('div', { class: 'es-qh' }, h('b', null, '⌕ 查询控制台'), fieldBtn, egBtn, histBtn),
      h('div', { class: 'es-qbar' }, this.method, this.path, h('button', { class: 'btn pri', onclick: () => this.run() }, '▶ 执行')),
      edWrap,
      h('div', { class: 'es-hdrag', title: '拖动调整编辑区高度，双击恢复', onpointerdown: (e: PointerEvent) => this.dragEditor(e), ondblclick: () => { localStorage.removeItem('sd.es.edh'); (this.q.querySelector('.es-edw') as HTMLElement).style.flex = ''; } }),
      h('div', { class: 'es-rh' }, fmt,
        h('span', { class: this.view === 'table' ? 'on' : '', onclick: (e: any) => this.setView('table', e.target) }, '表格'),
        h('span', { class: this.view === 'json' ? 'on' : '', onclick: (e: any) => this.setView('json', e.target) }, 'JSON'),
        h('span', { style: { marginLeft: 'auto' } }, this.resMeta),
        h('span', { class: 'b', style: { cursor: 'pointer' }, onclick: () => this.exportCsv() }, '导出 CSV')),
      this.result);
    const eh = Number(localStorage.getItem('sd.es.edh'));
    if (eh > 0) edWrap.style.flex = `0 0 ${eh}px`;
    this.fieldPicker = new EsFieldPicker(edWrap, this.editor, () => this.fields);
    clear(this.result, h('div', { class: 'd', style: { padding: '12px', fontSize: '12px', lineHeight: '1.8' } },
      this.conn.readOnly ? '只读连接：只放行 GET 和 _search / _count / _sql 等查询请求' : '删除索引、_delete_by_query、关闭索引、修改集群设置时，需要输入连接名确认'));
  }

  /** The index in the path, for examples; defaults to a placeholder when none is chosen. */
  private curIndex() {
    const p = this.path.value.trim().replace(/^\//, '');
    const m = /^([^/_?][^/?]*)/.exec(p);
    return this.sel ?? (m ? m[1] : '索引名');
  }

  /** The exact example text last inserted, so we can tell "untouched example" from "user's own". */
  private lastExampleBody = '';

  /**
   * On method change, swap in that method's starter example — unless the user has
   * typed their own body. An empty body or an unchanged previous example both count
   * as "not the user's", so switching GET→POST→PUT keeps showing fresh examples.
   */
  private onMethodChange() {
    this.fieldPicker?.close();
    const cur = this.editor.value.trim();
    if (cur && cur !== this.lastExampleBody.trim()) return; // user edited it; leave alone
    const eg = ES_EXAMPLES[this.method.value]?.[0];
    if (!eg) { this.editor.value = ''; this.lastExampleBody = ''; return; }
    // A bare method switch only replaces the body; keep whatever path the user has.
    this.applyExample(eg, false);
  }

  private applyExample(eg: Example, setPath = true) {
    const idx = this.curIndex();
    if (setPath && eg.path) this.path.value = eg.path.replace(/\$\{index\}/g, idx);
    this.editor.value = eg.body ? eg.body.replace(/\$\{index\}/g, idx) : '';
    this.lastExampleBody = this.editor.value;
    this.editor.focus();
  }

  private exampleMenu(anchor: HTMLElement) {
    const r = anchor.getBoundingClientRect();
    contextMenu(r.left, r.bottom + 2, ES_EXAMPLES[this.method.value === 'HEAD' ? 'GET' : this.method.value]?.map((eg) => ({
      label: eg.title, hint: eg.method ?? this.method.value,
      act: () => { if (eg.method) this.method.value = eg.method; this.applyExample(eg); },
    })) ?? [{ label: '这个方法没有示例', act: () => undefined, disabled: true }]);
  }

  private allFieldsMenu(anchor: HTMLElement) {
    if (!this.fields.length) return toast(this.sel ? '这个索引没有字段信息' : '先在左侧选一个索引', 'info');
    const r = anchor.getBoundingClientRect();
    contextMenu(r.left, r.bottom + 2, this.fields.slice(0, 200).map((f) => ({
      label: f.name, hint: f.type,
      act: () => { this.editor.setRangeText(`"${f.name}"`, this.editor.selectionStart, this.editor.selectionEnd, 'end'); this.editor.focus(); },
    })));
  }

  private updateFieldPicker() {
    this.fieldPicker?.update();
  }

  private dragEditor(e: PointerEvent) {
    const box = this.q.querySelector('.es-edw') as HTMLElement;
    const h0 = box.getBoundingClientRect().height, y0 = e.clientY, el = e.target as HTMLElement;
    el.setPointerCapture(e.pointerId);
    el.ownerDocument.body.classList.add('sd-dragging-y');
    const move = (ev: PointerEvent) => { box.style.flex = `0 0 ${Math.max(70, Math.min(h0 + ev.clientY - y0, this.q.clientHeight - 160))}px`; };
    const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.ownerDocument.body.classList.remove('sd-dragging-y'); localStorage.setItem('sd.es.edh', String(Math.round(box.getBoundingClientRect().height))); };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  }

  private preset(method: string, path: string, body: string) {
    this.method.value = method;
    this.path.value = path;
    this.editor.value = body;
    this.lastExampleBody = body;
    this.run();
  }

  private setView(v: 'table' | 'json', el: HTMLElement) {
    this.view = v;
    el.parentElement?.querySelectorAll('span').forEach((s) => s.classList.remove('on'));
    el.classList.add('on');
    if (this.last) this.drawResult(this.last);
  }

  private async run() {
    if (!this.sid) return;
    const method = this.method.value, path = this.path.value.trim(), body = this.editor.value.trim();
    if (!path && method !== 'GET') return toast('请填写路径', 'err');
    const isNd = /(^|\/)_(bulk|msearch)(\/|\?|$)/.test(path);
    if (body && !isNd) {
      try { JSON.parse(body); } catch (e: any) { return toast(`请求体不是合法 JSON：${e.message}`, 'err'); }
    }
    clear(this.resMeta, '执行中…');
    try {
      const r = await guarded(this.conn.name, `${method} ${path}${body ? '\n' + body : ''}`, (confirm) => call<Resp>('esRequest', this.sid, method, path, body || undefined, confirm));
      if (r === undefined) { clear(this.resMeta, '已取消'); return; }
      this.last = r;
      this.saveHistory(method, path, body);
      this.drawResult(r);
      if (method !== 'GET' && r.status < 300) this.load().catch(() => undefined);
    } catch (e: any) {
      clear(this.resMeta, h('span', { class: 'r' }, '失败'));
      clear(this.result, h('pre', { class: 'es-json r' }, e.message));
    }
  }

  private drawResult(r: Resp) {
    const hits = r.body?.hits;
    const total = hits?.total ? (typeof hits.total === 'number' ? hits.total : `${num(hits.total.value)}${hits.total.relation === 'gte' ? '+' : ''}`) : undefined;
    clear(this.resMeta, h('span', { class: r.status >= 400 ? 'r' : 'g' }, `HTTP ${r.status}`),
      ` · ${r.ms}ms`, total !== undefined ? ` · 命中 ${total} · 显示 ${hits.hits.length} 条` : '', r.body?.took !== undefined ? ` · ES 用时 ${r.body.took}ms` : '');
    const tbl = this.view === 'table' && r.status < 400 ? hitsTable(r.body) : null;
    if (tbl) {
      clear(this.result, h('table', { class: 'es-tbl' }, h('tr', null, ...tbl.cols.map((c) => h('th', null, c))),
        ...tbl.rows.slice(0, 1000).map((row) => h('tr', null, ...row.map((v) => {
          const s = v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
          return h('td', { class: 'mono', title: s.length > 60 ? s : undefined }, s.length > 200 ? s.slice(0, 200) + '…' : s);
        })))));
    } else {
      const text = r.body !== undefined ? JSON.stringify(r.body, null, 2) : r.text;
      clear(this.result, h('pre', { class: `es-json ${r.status >= 400 ? 'r' : ''}` }, text.length > 2_000_000 ? text.slice(0, 2_000_000) + '\n…（结果太大，只显示前 2MB）' : text));
    }
  }

  private exportCsv() {
    const tbl = this.last ? hitsTable(this.last.body) : null;
    if (!tbl) return toast('当前结果不是表格，没法导出 CSV', 'info');
    const csv = '﻿' + [tbl.cols, ...tbl.rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
    const a = h('a', { href: URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })), download: `${this.conn.name}-${Date.now()}.csv` }) as HTMLAnchorElement;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  private hist(): { m: string; p: string; b: string; at: number }[] {
    try { return JSON.parse(localStorage.getItem(`${HIST_KEY}.${this.conn.id}`) ?? '[]'); } catch { return []; }
  }

  private saveHistory(m: string, p: string, b: string) {
    const list = this.hist().filter((x) => !(x.m === m && x.p === p && x.b === b));
    list.unshift({ m, p, b, at: Date.now() });
    localStorage.setItem(`${HIST_KEY}.${this.conn.id}`, JSON.stringify(list.slice(0, 50)));
  }

  private showHistory(anchor: HTMLElement) {
    const list = this.hist();
    if (!list.length) return toast('还没有执行过请求', 'info');
    const r = anchor.getBoundingClientRect();
    // Open in the window the tab is in (main window or a tab pop-out).
    const doc = anchor.ownerDocument, view = doc.defaultView ?? window;
    const box = h('div', { class: 'es-hist', style: { top: `${r.bottom + 4}px`, right: `${view.innerWidth - r.right}px` } },
      ...list.map((x) => h('div', { class: 'es-hi', onclick: () => { this.method.value = x.m; this.path.value = x.p; this.editor.value = x.b; box.remove(); } },
        h('span', { class: 'meth-s mono' }, x.m), h('span', { class: 'mono' }, x.p), h('small', { class: 'd' }, new Date(x.at).toLocaleString()))));
    const off = (e: MouseEvent) => { if (!box.contains(e.target as Node)) { box.remove(); doc.removeEventListener('mousedown', off); } };
    doc.addEventListener('mousedown', off);
    doc.body.appendChild(doc.adoptNode(box));
  }
}
