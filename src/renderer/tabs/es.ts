import { h, clear, call, toast, guarded, fmtBytes, contextMenu } from '../util';
import { split } from '../splitter';
import { Conn } from '../state';

import { EsFieldPicker, EsField } from '../esFieldPicker';
import { icon } from '../icons';
import { connBar, barBtn, barIcon, roBar } from '../connBar';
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
  private main = h('div', { class: 'kf-main' });
  private q = h('div', { class: 'es-q' });
  private status = h('span', { class: 'cb-srv' }, '连接中…');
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

  private srvInfo = '';

  constructor(readonly conn: Conn) {
    this.buildConsole();
    // Design (2026-11-30): one column. Header strip (cluster health on the right), 索引 / 分片 / 节点
    // tables on top, the 查询 panel below (editor left, result right). Divider between is draggable.
    const work = h('div', { class: 'es-col' });
    split(work, this.main, this.q, { axis: 'y', key: 'es.query', sized: 'b', def: () => Math.round(work.clientHeight * 0.42), min: 160, max: () => Math.max(200, work.clientHeight - 140) });
    const bar = connBar(conn, [this.health, this.status, barIcon('refresh', '刷新', () => this.load())]);
    this.el = h('div', { class: 'pane es-pane conn' }, bar, roBar(conn), work);
    clear(this.main, h('div', { class: 'kf-empty d' }, '连接中…'));
    this.connect();
  }
  /** Header strip: "集群 yellow" with a coloured dot (design). */
  private health = h('span', { class: 'health' });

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
      this.srvInfo = r.info;
      await this.load();
      const auth = this.conn.es?.auth === 'apikey' ? 'API Key' : this.conn.username ? '用户名密码' : '无认证';
      this.status.title = [r.info, `${this.conn.tls?.enabled ? 'HTTPS' : 'HTTP'} · ${auth}`, r.hops.length ? `经 ${r.hops.join(' → ')}` : '',
        this.conn.readOnly ? '只读：只允许查询' : '删除索引、按条件删除、改集群设置需确认'].filter(Boolean).join('\n');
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
    const ver = (this.srvInfo.match(/\d+\.\d+(\.\d+)?/) ?? [''])[0];
    this.health.className = `health ${this.ov.status}`;
    this.health.textContent = `集群 ${this.ov.status}`;
    this.health.title = this.ov.unassigned ? `${this.ov.unassigned} 个分片未分配` : `${num(this.ov.activeShards)} 个分片正常`;
    this.status.textContent = `${this.ov.nodes} 节点${ver ? ` · ${ver}` : ''}`;
    this.renderMain();
  }

  /**
   * 查询 on an index row (design): fill the console with a match_all search on it and load its
   * fields for autocomplete. Nodes and aliases, which the old left tree listed, are in 节点 and
   * the index row (→ alias).
   */
  private async pick(index: string) {
    this.sel = index;
    this.path.value = `${index}/_search`;
    this.method.value = 'POST';
    const cur = this.editor.value.trim();
    if (!cur || cur === this.lastExampleBody.trim()) {
      this.editor.value = Q('{"query":{"match_all":{}},"size":10}');
      this.lastExampleBody = this.editor.value;
    }
    this.editor.focus();
    this.renderMain();
    if (this.sid) this.fields = await call<EsField[]>('esFields', this.sid, index).catch(() => []);
  }

  // ---------- center: health + lists ----------
  private renderMain() {
    const o = this.ov;
    if (!o) return;
    const diskHot = this.nodes.filter((n) => n.diskUsed >= 85);
    // Design: 索引 / 分片 / 节点 tabs then the table. Docs / storage figures sit at the right of the
    // tab strip; the diagnosis (if any) is a thin bar above the table.
    const tabs = h('div', { class: 'subtabs', role: 'tablist' }, ...([['indices', '索引'], ['shards', '分片'], ['nodes', '节点']] as const).map(([k, l]) =>
      h('button', { type: 'button', role: 'tab', 'aria-selected': String(this.sub === k), onclick: () => { this.sub = k; this.renderMain(); } }, l)),
      h('span', { class: 'es-sum d' }, `${o.indices} 个索引 · ${yi(o.docs)} 文档 · ${fmtBytes(o.store)}`));
    const body = h('div', { class: 'kf-body' });
    const tip = this.diagnosis(o, diskHot);
    // Keep the filter input focused across 10s refreshes.
    const had = document.activeElement?.classList.contains('es-filter');
    clear(this.main, tabs, tip ?? h('span'), body);
    if (this.sub === 'indices') this.renderIndices(body);
    else if (this.sub === 'nodes') this.renderNodes(body);
    else this.renderShards(body);
    if (had) (this.main.querySelector('.es-filter') as HTMLInputElement | null)?.focus();
  }

  private diagnosis(o: Overview, diskHot: EsNode[]) {
    if (o.status === 'green' && !diskHot.length) return null;
    const lines: (Node | string)[] = [];
    // One line; the long allocation reason goes into the tooltip so the table keeps its height.
    if (o.unassigned) lines.push(`${o.unassigned} 个分片未分配${o.nodes === 1 ? '（单节点放不下副本，可把副本数改成 0 或加节点）' : ''}`);
    if (diskHot.length) lines.push(`${lines.length ? '；' : ''}${diskHot.map((n) => n.name).join('、')} 磁盘超过 85% 低水位`);
    const act = (label: string, fn: () => void) => h('span', { class: 'b', style: { cursor: 'pointer', marginLeft: '12px' }, onclick: fn }, label);
    return h('div', { class: 'es-tip', title: o.unassignedReason ? `原因：${o.unassignedReason}` : undefined }, icon('alert'), h('div', null, ...lines,
      act('分配原因', () => this.preset('GET', '_cluster/allocation/explain', '')),
      this.sub !== 'shards' ? act('看未分配分片', () => { this.sub = 'shards'; this.renderMain(); }) : null,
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
    // Design table: 健康 / 索引 / 主分片 / 副本 / 文档数 / 大小 / [查询 · Mapping]. The filter, 只看异常,
    // sort and system-index toggle are a slim bar above it (only when there are enough indices).
    const many = this.indices.length > 8 || !!this.filter || this.onlyBad;
    const sys = this.indices.some((i) => i.index.startsWith('.'));
    clear(body,
      many || sys ? h('div', { class: 'es-fbar' },
        many ? h('div', { class: 'searchbox' }, icon('search'), filter) : null,
        many ? h('button', { type: 'button', class: 'chip', 'aria-pressed': String(this.onlyBad), onclick: () => { this.onlyBad = !this.onlyBad; this.renderMain(); } }, '只看异常') : null,
        many ? h('button', { type: 'button', class: 'chip', 'aria-pressed': String(this.sortBy === 'size'), onclick: () => { this.sortBy = this.sortBy === 'size' ? 'name' : 'size'; this.renderMain(); } }, '按大小') : null,
        sys ? h('label', { class: 'kf-int d' }, h('input', { type: 'checkbox', checked: this.showSystem || undefined, onchange: (e: any) => { this.showSystem = e.target.checked; this.renderMain(); } }), '系统索引') : null) : null,
      // Fixed column widths: with auto layout every column resized to the longest index name, so
      // ticking 系统索引 (long .names) made the whole table jump sideways (user report 2026-12-11).
      h('table', { class: 'tbl es-itbl' },
        h('colgroup', null, h('col', { style: { width: '96px' } }), h('col'), h('col', { style: { width: '72px' } }), h('col', { style: { width: '64px' } }),
          h('col', { style: { width: '104px' } }), h('col', { style: { width: '96px' } }), h('col', { style: { width: '190px' } })),
        h('tr', null, h('th', null, '健康'), h('th', null, '索引'), h('th', { class: 'num' }, '主分片'), h('th', { class: 'num' }, '副本'), h('th', { class: 'num' }, '文档数'), h('th', { class: 'num' }, '大小'), h('th', null)),
        ...shown.map((i) => h('tr', { class: this.sel === i.index ? 'sel' : '', title: [i.status === 'close' ? '已关闭' : '', i.aliases.length ? `别名 ${i.aliases.join(', ')}` : ''].filter(Boolean).join(' · ') || undefined },
          h('td', null, h('span', { class: `health ${i.health || 'none'}` }, i.health || i.status)),
          h('td', { class: 'mono', title: i.aliases.length ? `${i.index} → ${i.aliases.join(', ')}` : i.index }, i.index, i.aliases.length ? h('span', { class: 'd', style: { marginLeft: '6px', fontSize: '10.5px' } }, `→ ${i.aliases.join(', ')}`) : null),
          h('td', { class: 'num' }, String(i.pri)), h('td', { class: 'num' }, String(i.rep)),
          h('td', { class: 'num' }, i.status === 'close' ? '—' : num(i.docs)), h('td', { class: 'num' }, i.status === 'close' ? '—' : fmtBytes(i.size)),
          h('td', { class: 'acts' }, barBtn('search', '查询', () => this.pick(i.index)), barBtn('braces', 'Mapping', () => this.preset('GET', `${i.index}/_mapping`, ''))))),
        !shown.length ? h('tr', null, h('td', { class: 'd', colspan: '7' }, '没有匹配的索引')) : null),
      list.length > shown.length ? h('div', { class: 'd', style: { fontSize: '12px', padding: '6px 16px' } }, `显示前 ${shown.length} 个，共 ${list.length} 个，请用过滤缩小范围`) : null);
  }

  private renderNodes(body: HTMLElement) {
    // Design: 节点 / 角色 / 堆内存 / 磁盘 / CPU; IP, load and disk size in the row tooltip.
    clear(body, h('table', { class: 'tbl' },
      h('tr', null, h('th', null, '节点'), h('th', null, '角色'), h('th', { class: 'num' }, '堆内存'), h('th', { class: 'num' }, '磁盘'), h('th', { class: 'num' }, 'CPU')),
      ...this.nodes.map((n) => h('tr', { title: `${n.ip} · 负载 ${n.load} · 磁盘 ${fmtBytes(n.disk)}` },
        h('td', { class: 'mono' }, n.name, n.master ? h('span', { class: 'tag t-muted', style: { marginLeft: '6px' } }, '主') : null),
        h('td', null, n.roles), h('td', { class: `num ${n.heap >= 90 ? 'exp-bad' : ''}` }, `${n.heap}%`),
        h('td', { class: `num ${n.diskUsed >= 85 ? 'exp-bad' : ''}` }, `${n.diskUsed}%`), h('td', { class: 'num' }, `${n.cpu}%`)))));
  }

  private async renderShards(body: HTMLElement) {
    clear(body, h('div', { class: 'd' }, '加载中…'));
    try {
      const all = await call<Shard[]>('esShards', this.sid, this.sel);
      const bad = all.filter((s) => s.state !== 'STARTED');
      const list = [...bad, ...all.filter((s) => s.state === 'STARTED')].slice(0, 500);
      // Design: 索引 / 分片 / 主/副 / 状态 (STARTED green, 未分配 warning) / 节点; reason, docs, size in tooltip.
      clear(body,
        this.sel ? h('div', { class: 'es-fbar d' }, `只看索引 ${this.sel}`, h('span', { class: 'b', style: { cursor: 'pointer', marginLeft: '8px' }, onclick: () => { this.sel = undefined; this.renderMain(); } }, '看全部')) : null,
        h('table', { class: 'tbl' },
          h('tr', null, h('th', null, '索引'), h('th', null, '分片'), h('th', null, '主/副'), h('th', null, '状态'), h('th', null, '节点')),
          ...list.map((s) => h('tr', { title: [`${num(s.docs)} 文档 · ${fmtBytes(s.size)}`, s.reason ? `未分配原因：${s.reason}` : ''].filter(Boolean).join('\n') },
            h('td', { class: 'mono' }, s.index), h('td', null, String(s.shard)), h('td', null, s.primary ? '主' : '副本'),
            h('td', null, s.state === 'STARTED' ? h('span', { class: 'ok-t' }, 'STARTED') : h('span', { class: 'exp-warn' }, icon('alert'), s.state === 'UNASSIGNED' ? ' 未分配' : ` ${s.state}`)),
            h('td', { class: 'mono' }, s.node || '—')))),
        all.length > list.length ? h('div', { class: 'd', style: { fontSize: '12px', padding: '6px 16px' } }, `显示前 ${list.length} 个，共 ${all.length} 个`) : null);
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
    const histBtn = barBtn('history', '历史', () => this.showHistory(histBtn), 'ghost');
    const egBtn = barBtn('chev-d', '示例', () => this.exampleMenu(egBtn), 'ghost');
    const fieldBtn = barBtn('braces', '字段', () => this.allFieldsMenu(fieldBtn), 'ghost');
    const fmt = barBtn('braces', '格式化', () => { try { this.editor.value = JSON.stringify(JSON.parse(this.editor.value), null, 2); } catch { toast('不是合法的 JSON', 'err'); } }, 'ghost');
    const edWrap = h('div', { class: 'es-edw' }, this.editor, this.fieldHint);
    const viewSeg = h('div', { class: 'seg', role: 'group', 'aria-label': '结果显示' },
      h('button', { type: 'button', 'aria-pressed': String(this.view === 'table'), onclick: (e: any) => this.setView('table', e.currentTarget) }, '表格'),
      h('button', { type: 'button', 'aria-pressed': String(this.view === 'json'), onclick: (e: any) => this.setView('json', e.currentTarget) }, 'JSON'));
    // Design (2026-11-30): 「查询」 panel — title, 执行 + Ctrl+Enter on the right; request on the left,
    // result on the right. Method / path sit above the body; 示例 / 字段 / 历史 / 格式化 are small buttons.
    const reqRes = h('div', { class: 'es-split' });
    clear(this.q,
      h('div', { class: 'oh' }, icon('code-x'), h('span', null, '查询'), fieldBtn, egBtn, histBtn, fmt,
        h('span', { class: 'grow' }), barBtn('play', '执行', () => this.run(), 'pri'), h('span', { class: 'kbd' }, 'Ctrl+Enter')),
      reqRes);
    // Request | result divider is draggable (user request 2026-11-30); width remembered, double-click resets.
    const reqCol = h('div', { class: 'es-reqcol' }, h('div', { class: 'es-qbar' }, this.method, this.path), edWrap);
    // 复制 JSON (2026-12-02): the whole response, formatted, whichever view is showing.
    const copyJson = barBtn('copy', '复制 JSON', () => this.copyJson(), 'ghost');
    copyJson.title = '把完整的响应 JSON（格式化后）复制到剪贴板';
    const resCol = h('div', { class: 'es-rescol' }, h('div', { class: 'es-rh' }, viewSeg, h('span', { class: 'grow' }), this.resMeta, copyJson, barBtn('download', '导出 CSV', () => this.exportCsv(), 'ghost')), this.result);
    split(reqRes, reqCol, resCol, { axis: 'x', key: 'es.reqres', sized: 'a', def: () => Math.round(reqRes.clientWidth / 2), min: 220, max: () => Math.max(260, reqRes.clientWidth - 220) });
    this.fieldPicker = new EsFieldPicker(edWrap, this.editor, () => this.fields);
    clear(this.result, h('pre', { class: 'es-json d' }, `// 结果显示在这里\n// ${this.conn.readOnly ? '只读连接：只放行 GET 和 _search / _count / _sql 等查询请求' : '删除索引、_delete_by_query、关闭索引、修改集群设置时，需要输入连接名确认'}`));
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

  private preset(method: string, path: string, body: string) {
    this.method.value = method;
    this.path.value = path;
    this.editor.value = body;
    this.lastExampleBody = body;
    this.run();
  }

  private setView(v: 'table' | 'json', el: HTMLElement) {
    this.view = v;
    el.parentElement?.querySelectorAll('button').forEach((s) => s.setAttribute('aria-pressed', String(s === el)));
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

  private copyJson() {
    if (!this.last) return toast('还没有结果，先执行一次查询', 'info');
    const r = this.last;
    const text = r.body !== undefined ? JSON.stringify(r.body, null, 2) : (r.text ?? '');
    if (!text) return toast('这次响应是空的', 'info');
    navigator.clipboard.writeText(text).then(() => toast(`已复制 JSON（${text.length > 1048576 ? `${(text.length / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(text.length / 1024))} KB`}）`, 'ok'));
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
