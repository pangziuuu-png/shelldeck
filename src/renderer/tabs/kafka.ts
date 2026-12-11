import { h, clear, call, toast, guarded, modal, contextMenu } from '../util';
import { split } from '../splitter';
import { Conn } from '../state';
import { pickCommand } from '../commandPicker';
import { icon } from '../icons';
import { connBar, barBtn, barIcon, roBar } from '../connBar';

interface KBroker { nodeId: number; host: string; port: number; controller: boolean }
interface KTopic { name: string; partitions: number; replicas: number; internal: boolean; underReplicated: number }
interface KGroup { groupId: string; state: string; members: number; protocolType: string }
interface KLagRow { topic: string; partition: number; offset: string; high: string; low: string; lag: number; consumer?: string }
interface KGroupDetail { groupId: string; state: string; members: { memberId: string; clientId: string; host: string }[]; rows: KLagRow[]; totalLag: number; at: number }
interface KPart { partition: number; leader: number; replicas: number[]; isr: number[]; low: string; high: string }
interface KMessage { partition: number; offset: string; timestamp: string; key: string | null; value: string | null; headers: Record<string, string>; size: number; truncated: boolean }
interface ResetPlan { partition: number; from: string; to: string; lagBefore: number; lagAfter: number }
type ResetTarget = { kind: 'earliest' } | { kind: 'latest' } | { kind: 'datetime'; ts: number } | { kind: 'offset'; partition: number; offset: string };

type Sel = { kind: 'group'; id: string } | { kind: 'topic'; id: string } | null;

const num = (n: number | string) => Number(n).toLocaleString('en-US');
const STATE_CN: Record<string, string> = { Stable: '运行中', Empty: '无成员', PreparingRebalance: '重平衡中', CompletingRebalance: '重平衡中', Dead: '已删除', Unknown: '未知' };

function pretty(s: string | null): string {
  if (s === null) return '(null)';
  const t = s.trim();
  if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) {
    try { return JSON.stringify(JSON.parse(t), null, 2); } catch { /* not JSON */ }
  }
  return s;
}

function localDateTime(ms: number) {
  const d = new Date(ms - new Date().getTimezoneOffset() * 60000);
  return d.toISOString().slice(0, 19);
}

export class KafkaTab {
  el: HTMLElement;
  private sid?: string;
  private side = h('div', { class: 'kf-side brw-l' });
  private main = h('div', { class: 'kf-main' });
  /** Header-strip right side: broker count · Kafka version (design). */
  private status = h('span', { class: 'cb-srv' }, '连接中…');
  /** Left list mode (design): 主题 / 消费组 segmented switch. */
  private mode: 'topic' | 'group' = 'topic';
  private brokers: KBroker[] = [];
  private topics: KTopic[] = [];
  private groups: KGroup[] = [];
  private sel: Sel = null;
  private filter = '';
  private showInternal = false;
  private timer?: ReturnType<typeof setInterval>;
  /** Per-group lag history for the trend bars: [time, totalLag]. */
  private trend = new Map<string, [number, number][]>();
  private disposed = false;
  onTitle?: (s: 'ok' | 'off' | 'warn') => void;

  constructor(readonly conn: Conn) {
    // Design (2026-11-30): header strip, then 主题 / 消费组 list on the left and the selected item on
    // the right. New topic / group, CLI command library are in the header and right-click menus.
    const row = h('div', { class: 'kf-row' });
    split(row, this.side, h('div', { class: 'kf-right' }, this.main), { axis: 'x', key: 'kafka.side', sized: 'a', def: 250, min: 160, max: () => Math.max(200, row.clientWidth - 420) });
    const bar = connBar(conn, [this.status,
      !conn.readOnly && barBtn('plus', '新建', () => (this.mode === 'group' ? this.createGroup() : this.createTopic()), 'ghost'),
      barIcon('cmdlist', 'Kafka 命令库（复制到 Broker 终端执行）', () => this.commandLib()),
      barIcon('refresh', '刷新', () => this.refresh())]);
    this.el = h('div', { class: 'pane kafka-pane conn' }, bar, roBar(conn), row);
    clear(this.main, h('div', { class: 'kf-empty d' }, '连接中…'));
    this.connect();
  }

  focus() {}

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
      const sasl = this.conn.kafka?.sasl && this.conn.kafka.sasl !== 'none' ? `SASL ${this.conn.kafka.sasl.toUpperCase()}` : '';
      this.srvInfo = r.info;
      this.status.title = [r.info, this.conn.tls?.enabled ? 'TLS' : '明文', sasl, r.hops.length ? `经 ${r.hops.join(' → ')}` : ''].filter(Boolean).join(' · ');
      this.onTitle?.('ok');
      await this.loadAll();
      this.renderMain();
    } catch (e: any) {
      this.onTitle?.('warn');
      clear(this.main, h('div', { class: 'kf-empty' }, h('div', { class: 'r' }, e.message), h('button', { class: 'btn', style: { marginTop: '10px' }, onclick: () => this.connect() }, '重新连接')));
    }
  }

  private async loadAll() {
    if (!this.sid) return;
    const [b, t, g] = await Promise.all([
      call<{ brokers: KBroker[] }>('kfBrokers', this.sid),
      call<KTopic[]>('kfTopics', this.sid),
      call<KGroup[]>('kfGroups', this.sid),
    ]);
    this.brokers = b.brokers;
    this.topics = t;
    this.groups = g;
    // Header strip (design): "brokers 3 · <version>"; broker list is in the tooltip.
    // The driver's info is "Kafka · N Broker"; only a real version string adds anything here.
    const ver = /\d+\.\d+/.test(this.srvInfo) ? ` · ${this.srvInfo.replace(/\s*·\s*\d+\s*Broker/i, '')}` : '';
    this.status.textContent = `brokers ${this.brokers.length}${ver}`;
    this.status.title = [this.status.title.split('\n')[0], ...this.brokers.map((x) => `${x.nodeId} · ${x.host}:${x.port}${x.controller ? '（控制器）' : ''}`)].join('\n');
    this.renderSide();
  }
  private srvInfo = '';
  /** Lag per group, for the 积压 figure in the 消费组 list (design). Filled when a group is opened. */
  private groupLag = new Map<string, number>();

  // ---------- left tree ----------
  /** Design (2026-11-30): 主题 / 消费组 switch, one filter box, a flat list, a count at the bottom. */
  private renderSide() {
    const f = this.filter.toLowerCase();
    const match = (s: string) => !f || s.toLowerCase().includes(f);
    const topics = this.topics.filter((t) => (this.showInternal || !t.internal) && match(t.name));
    const groups = this.groups.filter((g) => match(g.groupId));
    const segBtn = (m: 'topic' | 'group', label: string) => h('button', { type: 'button', 'aria-pressed': String(this.mode === m), onclick: () => { if (this.mode === m) return; this.mode = m; this.filter = ''; this.renderSide(); } }, label);
    const search = h('input', { class: 'in', placeholder: this.mode === 'topic' ? '筛选主题' : '筛选消费组', value: this.filter,
      oninput: (e: any) => { const pos = e.target.selectionStart; this.filter = e.target.value; this.renderSide(); const n = this.side.querySelector('.searchbox input') as HTMLInputElement; n?.focus(); n?.setSelectionRange(pos, pos); } }) as HTMLInputElement;
    const li = (on: boolean, onclick: () => void, menu: (e: MouseEvent) => void, ...kids: any[]) =>
      h('button', { type: 'button', class: 'li', role: 'option', 'aria-selected': String(on), onclick, oncontextmenu: menu }, ...kids);
    const list = this.mode === 'topic'
      ? topics.map((t) => li(this.sel?.kind === 'topic' && this.sel.id === t.name, () => this.select({ kind: 'topic', id: t.name }), (e) => this.topicMenu(e, t.name),
        h('span', { class: 'ic' }, icon('stream')), h('span', { class: 'k' }, t.name),
        t.underReplicated ? h('span', { class: 'm exp-warn', title: `${t.underReplicated} 个分区副本不同步` }, icon('alert')) : null,
        h('span', { class: 'm' }, `${t.partitions} 分区`)))
      : groups.map((g) => {
        const lag = this.groupLag.get(g.groupId);
        return li(this.sel?.kind === 'group' && this.sel.id === g.groupId, () => this.select({ kind: 'group', id: g.groupId }), (e) => this.groupMenu(e, g),
          h('span', { class: 'ic' }, icon('group')), h('span', { class: 'k' }, g.groupId),
          h('span', { class: `m ${lag === undefined ? '' : lag > 10000 ? 'exp-bad' : lag ? 'exp-warn' : ''}` },
            lag === undefined ? (g.state === 'Stable' ? `${g.members} 成员` : STATE_CN[g.state] ?? g.state) : lag ? `积压 ${num(lag)}` : '无积压'));
      });
    const internal = this.topics.filter((t) => t.internal).length;
    // The list is rebuilt on every click; keep its scroll position, or picking a topic far down the
    // list jumps back to the top (user report 2026-12-11). Switching 主题/消费组 starts at the top.
    const old = this.side.querySelector('.lst') as HTMLElement | null;
    const keep = old && this.sideMode === this.mode ? old.scrollTop : 0;
    this.sideMode = this.mode;
    clear(this.side,
      h('div', { class: 'hd' }, h('div', { class: 'seg', role: 'group', 'aria-label': '切换列表' }, segBtn('topic', '主题'), segBtn('group', '消费组'))),
      h('div', { class: 'fl' }, h('div', { class: 'searchbox' }, icon('search'), search)),
      h('div', { class: 'lst', role: 'listbox' }, ...(list.length ? list : [h('div', { class: 'd', style: { padding: '12px' } }, f ? '没有匹配' : this.mode === 'topic' ? '没有主题' : '没有消费组')])),
      h('div', { class: 'ft' }, this.mode === 'topic' ? `${topics.length} 个主题` : `${groups.length} 个消费组`,
        this.mode === 'topic' && internal ? h('label', { class: 'kf-int', title: '__consumer_offsets 等内部主题' }, h('input', { type: 'checkbox', checked: this.showInternal || undefined, onchange: (e: any) => { this.showInternal = e.target.checked; this.renderSide(); } }), '内部') : null));
    if (keep) (this.side.querySelector('.lst') as HTMLElement).scrollTop = keep;
  }
  private sideMode = '';

  private async refresh() {
    try {
      await this.loadAll();
      this.renderMain();
    } catch (e: any) {
      toast(e.message, 'err');
    }
  }

  private select(s: Sel) {
    this.sel = s;
    this.subTab = s?.kind === 'group' ? 'lag' : 'msgs';
    this.renderSide();
    this.renderMain();
  }

  private subTab = 'lag';

  // ---------- main area ----------
  private renderMain() {
    if (this.timer) { clearInterval(this.timer); this.timer = undefined; }
    const s = this.sel;
    if (!s) return this.renderOverview();
    if (s.kind === 'group') return this.renderGroup(s.id);
    return this.renderTopic(s.id);
  }

  /** The design always has something selected: open the first topic (or show an empty note). */
  private renderOverview() {
    const first = this.topics.find((t) => !t.internal) ?? this.topics[0];
    if (first) { this.sel = { kind: 'topic', id: first.name }; this.subTab = 'msgs'; this.renderSide(); return this.renderTopic(first.name); }
    const under = this.topics.reduce((n, t) => n + t.underReplicated, 0);
    clear(this.main, h('div', { class: 'rk-empty' }, h('b', null, '还没有主题'),
      h('span', { class: 'd' }, `${this.brokers.length} 个 Broker${under ? ` · ${under} 个分区副本不同步` : ''}`),
      !this.conn.readOnly ? barBtn('plus', '新建主题', () => this.createTopic()) : null));
  }

  private subTabs(items: [string, string][]) {
    return h('div', { class: 'subtabs', role: 'tablist' }, ...items.map(([k, l]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(this.subTab === k), onclick: () => { this.subTab = k; this.renderMain(); } }, l)));
  }

  /** Detail header as designed: name · meta figures ... actions (secondary ones under 更多). */
  private detHead(name: string, meta: [string, string, string?][], actions: Node[], more: { label: string; act: () => void; danger?: boolean; disabled?: boolean }[]) {
    const mBtn = more.length ? barIcon('more', '更多', () => { const r = mBtn!.getBoundingClientRect(); contextMenu(r.right - 180, r.bottom + 4, more); }) : null;
    return h('div', { class: 'dh' }, h('span', { class: 'k mono', title: name }, name),
      h('span', { class: 'meta' }, ...meta.map(([l, v, cls]) => h('span', null, `${l} `, h('b', { class: cls ?? '' }, v)))),
      h('span', { class: 'r' }, ...actions, mBtn));
  }

  private async renderGroup(id: string) {
    const body = h('div', { class: 'kf-body' }, h('div', { class: 'd' }, '加载中…'));
    let head: HTMLElement = h('div', { class: 'dh' }, h('span', { class: 'k mono' }, id));
    clear(this.main, head, this.subTabs([['lag', '消费积压'], ['members', '成员']]), body);
    const load = async () => {
      if (!this.sid || this.sel?.kind !== 'group' || this.sel.id !== id) return;
      let g: KGroupDetail;
      try { g = await call<KGroupDetail>('kfGroup', this.sid, id); } catch (e: any) { clear(body, h('div', { class: 'r' }, e.message)); return; }
      const tr = this.trend.get(id) ?? [];
      tr.push([g.at, g.totalLag]);
      while (tr.length > 30) tr.shift();
      this.trend.set(id, tr);
      const prev = tr.length > 1 ? tr[0] : undefined;
      const rate = prev && g.at > prev[0] ? (g.totalLag - prev[1]) / ((g.at - prev[0]) / 1000) : 0;
      this.groupLag.set(id, g.totalLag);
      if (this.mode === 'group') this.renderSide();
      const lagCls = g.totalLag > 10000 ? 'exp-bad' : g.totalLag ? 'exp-warn' : '';
      const ro = this.conn.readOnly;
      const idle = g.state === 'Empty' || g.state === 'Dead';
      head.replaceWith(head = this.detHead(id,
        [['状态', STATE_CN[g.state] ?? g.state], ['成员', String(g.members.length)], ['总积压', num(g.totalLag), lagCls]],
        [!ro ? barBtn('history', '重置 offset…', () => this.resetDialog(id, g)) : null].filter(Boolean) as Node[],
        [{ label: '复制名称', act: () => navigator.clipboard.writeText(id) },
          { label: '删除消费组…', danger: true, disabled: ro || !idle, act: () => this.deleteGroup(id) }]));
      if (this.subTab === 'members') {
        // Design: 成员 ID / 客户端 / 主机 / 分配的分区; empty state when nobody is consuming.
        const parts = (cid: string) => g.rows.filter((r) => r.consumer === cid || r.consumer?.includes(cid)).map((r) => `${r.topic}-${r.partition}`).join(', ');
        clear(body, g.members.length ? h('table', { class: 'tbl' },
          h('tr', null, h('th', null, '成员 ID'), h('th', null, '客户端'), h('th', null, '主机'), h('th', null, '分配的分区')),
          ...g.members.map((m) => h('tr', null, h('td', { class: 'mono od-truncate', style: { maxWidth: '220px' }, title: m.memberId }, m.memberId), h('td', { class: 'mono' }, m.clientId), h('td', { class: 'mono' }, m.host), h('td', { class: 'mono' }, parts(m.clientId) || '—'))))
          : h('div', { class: 'rk-empty' }, h('b', null, '这个消费组当前没有成员'), h('span', { class: 'd' }, '没有消费者在线时积压会一直增长')));
        return;
      }
      const max = Math.max(1, ...g.rows.map((r) => r.lag));
      const hot = [...g.rows].sort((a, b) => b.lag - a.lag)[0];
      const share = hot && g.totalLag ? hot.lag / g.totalLag : 0;
      const trendMax = Math.max(1, ...tr.map((x) => x[1]));
      // Trend and ETA ride in the header meta (design has no KPI cards); the table is the design's.
      const eta = g.totalLag === 0 ? '已追平' : g.members.length === 0 ? '无消费者' : rate < 0 ? `约 ${Math.ceil(g.totalLag / -rate / 60)} 分钟` : '没有在下降';
      const metaEl = head.querySelector('.meta');
      if (metaEl && prev) metaEl.append(h('span', { title: `近 ${Math.round((g.at - prev[0]) / 1000)} 秒，${rate >= 0 ? '+' : '-'}${num(Math.abs(Math.round(rate)))} 条/秒` }, '预计追平 ', h('b', { class: eta === '没有在下降' || eta === '无消费者' ? 'exp-bad' : '' }, eta)));
      void trendMax;
      clear(body,
        h('table', { class: 'tbl' },
          h('tr', null, h('th', null, '主题'), h('th', null, '分区'), h('th', { class: 'num' }, '已提交'), h('th', { class: 'num' }, '最新'), h('th', { style: { width: '40%' } }, '积压'), h('th', null, '消费者')),
          ...g.rows.map((r) => h('tr', { class: r === hot && share > 0.5 && g.rows.length > 1 ? 'sel' : '' },
            h('td', { class: 'mono' }, r.topic), h('td', null, String(r.partition)),
            h('td', { class: 'num' }, Number(r.offset) < 0 ? '—' : num(r.offset)), h('td', { class: 'num' }, num(r.high)),
            h('td', null, h('div', { class: 'lagbar' }, h('span', { class: 'b' }, h('i', { class: r.lag > 5000 ? 'r' : r.lag ? 'y' : '', style: { width: `${(r.lag / max) * 100}%` } })), h('span', { class: 'v' }, num(r.lag)))),
            h('td', { class: r.consumer ? 'd mono' : 'y' }, r.consumer ?? '未分配')))),
        share > 0.5 && g.rows.length > 1 && g.totalLag > 100 ? h('div', { class: 'kf-tip' }, icon('alert'), h('b', { class: 'y' }, ' 诊断提示 '),
          `${Math.round(share * 100)}% 的积压集中在 ${hot.topic} 分区 ${hot.partition}`, hot.consumer ? `，由 ${hot.consumer} 消费，可能这个消费者处理卡住了。` : '，这个分区当前没有消费者。',
          h('span', { class: 'b', style: { cursor: 'pointer', marginLeft: '8px' }, onclick: () => { this.sel = { kind: 'topic', id: hot.topic }; this.subTab = 'msgs'; this.browsePart = hot.partition; this.renderSide(); this.renderMain(); } }, '查看该分区最近消息')) : null,
      );
    };
    await load();
    this.timer = setInterval(load, 5000);
  }

  private browsePart = 0;

  private async renderTopic(name: string) {
    const body = h('div', { class: 'kf-body' }, h('div', { class: 'd' }, '加载中…'));
    const t = this.topics.find((x) => x.name === name);
    const ro = this.conn.readOnly;
    const internal = name.startsWith('__');
    const msgsB = h('b', null, '…');
    const head = this.detHead(name,
      [['分区', String(t?.partitions ?? '—')], ['副本', String(t?.replicas ?? '—')]],
      [t?.underReplicated ? h('span', { class: 'tag t-ro', title: '副本不同步的分区数' }, icon('alert'), `${t.underReplicated} 个分区不同步`) : null,
        !ro ? barBtn('send', '发送消息', () => this.produceDialog(name)) : null].filter(Boolean) as Node[],
      [{ label: '修改配置…', disabled: ro || internal, act: () => this.alterConfig(name) },
        { label: '扩分区…', disabled: ro || internal, act: () => this.addPartitions(name) },
        { label: '用这个主题新建消费组…', disabled: ro, act: () => this.createGroup(name) },
        { label: '复制名称', act: () => navigator.clipboard.writeText(name) },
        { label: '清空消息…', danger: true, disabled: ro || internal, act: () => this.purgeTopic(name) },
        { label: '删除主题…', danger: true, disabled: ro || internal, act: () => this.deleteTopic(name) }]);
    head.querySelector('.meta')!.append(h('span', null, '消息 ', msgsB));
    clear(this.main, head, this.subTabs([['msgs', '消息浏览'], ['parts', '分区'], ['config', '配置']]), body);
    if (!this.sid) return;
    // 消息 total (design) = sum of high - low over partitions.
    call<{ partitions: KPart[] }>('kfTopic', this.sid, name).then((d) => { msgsB.textContent = num(d.partitions.reduce((n, p) => n + Number(p.high) - Number(p.low), 0)); }).catch(() => (msgsB.textContent = '—'));
    try {
      if (this.subTab === 'parts') {
        const d = await call<{ partitions: KPart[] }>('kfTopic', this.sid, name);
        // Design: 分区 / Leader / 副本 / ISR (完整 or n/m) / 起始 offset / 最新 offset. Click a row to browse it.
        clear(body, h('table', { class: 'tbl' },
          h('tr', null, h('th', null, '分区'), h('th', null, 'Leader'), h('th', null, '副本'), h('th', null, 'ISR'), h('th', { class: 'num' }, '起始 offset'), h('th', { class: 'num' }, '最新 offset')),
          ...d.partitions.map((p) => h('tr', { style: { cursor: 'pointer' }, title: `查看分区 ${p.partition} 的消息（${num(Number(p.high) - Number(p.low))} 条）`, onclick: () => { this.browsePart = p.partition; this.subTab = 'msgs'; this.renderMain(); } },
            h('td', null, String(p.partition)), h('td', { class: `mono ${p.leader < 0 ? 'r' : ''}` }, p.leader < 0 ? '无' : `broker-${p.leader}`), h('td', { class: 'mono' }, p.replicas.join(', ')),
            h('td', null, p.isr.length < p.replicas.length ? h('span', { class: 'tag t-ro', title: `ISR ${p.isr.join(', ')}` }, icon('alert'), `${p.isr.length}/${p.replicas.length}`) : h('span', { class: 'ok-t' }, '完整')),
            h('td', { class: 'num' }, num(p.low)), h('td', { class: 'num' }, num(p.high))))));
      } else if (this.subTab === 'config') {
        const cfg = await call<{ name: string; value: string; isDefault: boolean; sensitive: boolean }[]>('kfTopicConfig', this.sid, name);
        // Design: 配置项 / 值 / 来源 (默认 in grey, 主题覆盖 as a tag); overrides first.
        const sorted = [...cfg].sort((a, b) => Number(a.isDefault) - Number(b.isDefault));
        clear(body, h('table', { class: 'tbl' },
          h('tr', null, h('th', null, '配置项'), h('th', null, '值'), h('th', null, '来源')),
          ...sorted.map((c) => h('tr', null, h('td', { class: 'mono' }, c.name), h('td', { class: 'mono' }, c.sensitive ? '******' : c.value ?? ''),
            h('td', null, c.isDefault ? h('span', { class: 'd' }, '默认') : h('span', { class: 'tag t-muted' }, '主题覆盖'))))),
          !this.conn.readOnly && !name.startsWith('__') ? h('div', { style: { padding: '8px 16px' } }, barBtn('edit', '修改配置…', () => this.alterConfig(name))) : null);
      } else this.renderBrowse(name, body);
    } catch (e: any) {
      clear(body, h('div', { class: 'r' }, e.message));
    }
  }

  private renderBrowse(topic: string, body: HTMLElement) {
    const parts = this.topics.find((x) => x.name === topic)?.partitions ?? 1;
    if (this.browsePart >= parts) this.browsePart = 0;
    const partSel = h('select', { class: 'in', id: `kp-${this.conn.id}`, onchange: (e: any) => { this.browsePart = Number(e.target.value); } },
      ...Array.from({ length: parts }, (_, i) => h('option', { value: String(i), selected: i === this.browsePart || undefined }, String(i)))) as HTMLSelectElement;
    const from = h('input', { class: 'in mono', id: `ko-${this.conn.id}`, placeholder: '留空看最新' }) as HTMLInputElement;
    const limit = h('input', { class: 'in mono', id: `kn-${this.conn.id}`, value: '50', inputmode: 'numeric' }) as HTMLInputElement;
    const grep = h('input', { class: 'in', placeholder: '在结果中搜索 key / value' }) as HTMLInputElement;
    const list = h('div', { class: 'kf-msgs' });
    const meta = h('span', { class: 'd' });
    let msgs: KMessage[] = [];
    let open: string | undefined;
    // Design: a table of offset / 时间 / key / value. Clicking a row shows the full value, headers, size.
    const draw = () => {
      const q = grep.value.trim().toLowerCase();
      const shown = q ? msgs.filter((m) => (m.key ?? '').toLowerCase().includes(q) || (m.value ?? '').toLowerCase().includes(q)) : msgs;
      const ts = (m: KMessage) => { const d = new Date(Number(m.timestamp)); const p = (x: number) => String(x).padStart(2, '0'); return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };
      clear(list, shown.length ? h('table', { class: 'tbl' },
        h('tr', null, h('th', { class: 'num', style: { textAlign: 'left' } }, 'offset'), h('th', null, '时间'), h('th', null, 'key'), h('th', null, 'value')),
        ...[...shown].reverse().flatMap((m) => {
          const row = h('tr', { style: { cursor: 'pointer' }, class: open === m.offset ? 'sel' : '', title: '点击查看完整内容', onclick: () => { open = open === m.offset ? undefined : m.offset; draw(); } },
            h('td', { class: 'num', style: { textAlign: 'left' } }, m.offset), h('td', { class: 'mono' }, ts(m)), h('td', { class: 'mono' }, m.key ?? ''),
            h('td', { class: 'mono od-truncate', style: { maxWidth: '520px' } }, m.value ?? '(null)'));
          if (open !== m.offset) return [row];
          const hdr = Object.entries(m.headers);
          return [row, h('tr', { class: 'kf-open' }, h('td', { colspan: '4' },
            h('div', { class: 'kf-mh' }, h('span', { class: 'd' }, new Date(Number(m.timestamp)).toLocaleString()),
              hdr.length ? h('span', { class: 'd mono' }, hdr.map(([k, v]) => `${k}=${v}`).join(' ')) : null,
              h('span', { class: 'd', style: { marginLeft: 'auto' } }, `${m.size} 字节${m.truncated ? ' · 只显示前 64KB' : ''}`),
              barBtn('copy', '复制', () => { navigator.clipboard.writeText(m.value ?? ''); toast('已复制', 'ok'); }, 'ghost')),
            h('pre', { class: 'kf-val mono' }, pretty(m.value))))];
        })) : h('div', { class: 'd', style: { padding: '12px' } }, msgs.length ? '没有匹配的消息' : '该范围内没有消息'));
    };
    const load = async () => {
      if (!this.sid) return;
      clear(meta, '读取中…');
      try {
        const r = await call<{ messages: KMessage[]; low: string; high: string }>('kfBrowse', this.sid, topic, Number(partSel.value), { from: from.value.trim(), limit: Math.min(500, Math.max(1, Number(limit.value) || 50)) });
        msgs = r.messages;
        clear(meta, `分区 ${partSel.value} · Offset 范围 ${num(r.low)} ~ ${num(r.high)} · 读到 ${msgs.length} 条`);
        draw();
      } catch (e: any) {
        clear(meta, h('span', { class: 'r' }, e.message));
      }
    };
    grep.oninput = draw;
    from.onkeydown = (e: KeyboardEvent) => { if (e.key === 'Enter') load(); };
    limit.onkeydown = from.onkeydown;
    const field = (label: string, el: HTMLElement, w: string) => h('div', { class: 'field', style: { width: w } }, h('label', { class: 'fl', for: el.id }, label), el);
    // The bar + range line stay put; only the message list scrolls (user request 2026-12-11).
    clear(body, h('div', { class: 'db pad kf-browse' },
      h('div', { class: 'kf-bhead' },
        h('div', { class: 'kf-bar' }, field('分区', partSel, '110px'), field('起始 offset', from, '140px'), field('条数', limit, '100px'),
          h('button', { class: 'btn pri', onclick: load }, '读取'),
          !this.conn.readOnly ? barBtn('send', '发送消息', () => this.produceDialog(topic)) : null,
          h('span', { class: 'grow' }), h('div', { class: 'field kf-grep' }, h('label', { class: 'fl' }, '搜索'), grep)),
        h('div', { class: 'kf-meta' }, meta, h('span', { class: 'd', style: { marginLeft: 'auto' } }, '只读取，不会提交消费 offset，也不影响任何消费组'))),
      list));
    load();
  }

  // ---------- dialogs ----------
  private async resetDialog(groupId: string, g: KGroupDetail) {
    if (!this.sid) return;
    const topics = [...new Set(g.rows.map((r) => r.topic))];
    if (!topics.length) return toast('这个消费组还没有消费过任何 Topic', 'info');
    const topicSel = h('select', { class: 'in' }, ...topics.map((t) => h('option', { value: t }, t))) as HTMLSelectElement;
    const kind = h('select', { class: 'in' },
      h('option', { value: 'datetime' }, '到指定时间'), h('option', { value: 'earliest' }, '到最早（重新消费全部）'),
      h('option', { value: 'latest' }, '到最新（跳过积压）'), h('option', { value: 'offset' }, '单个分区到指定 Offset')) as HTMLSelectElement;
    const time = h('input', { class: 'in mono', type: 'datetime-local', step: '1', value: localDateTime(Date.now() - 3600e3) }) as HTMLInputElement;
    const part = h('input', { class: 'in mono', type: 'number', min: '0', value: '0', style: { width: '90px' } }) as HTMLInputElement;
    const off = h('input', { class: 'in mono', placeholder: 'Offset' }) as HTMLInputElement;
    const extra = h('div', { class: 'row' });
    const preview = h('div', { class: 'kf-plan' }, h('span', { class: 'd' }, '先点「预览影响」，看每个分区会怎么变'));
    const warn = g.state !== 'Empty' && g.state !== 'Dead'
      ? h('div', { class: 'kf-tip y', style: { marginTop: '10px' } }, `当前状态 ${g.state}，有 ${g.members.length} 个在线成员。Kafka 只允许对空闲的消费组重置，执行前请先停掉消费者。`) : null;
    const target = (): ResetTarget => {
      const k = kind.value;
      if (k === 'earliest' || k === 'latest') return { kind: k };
      if (k === 'offset') return { kind: 'offset', partition: Number(part.value), offset: off.value.trim() };
      const ts = new Date(time.value).getTime();
      if (!Number.isFinite(ts)) throw new Error('请填写时间');
      return { kind: 'datetime', ts };
    };
    const drawExtra = () => clear(extra, kind.value === 'datetime' ? [h('label', null, '时间'), time] : kind.value === 'offset' ? [h('label', null, '分区'), part, off] : []);
    kind.onchange = () => { drawExtra(); clear(preview, h('span', { class: 'd' }, '条件变了，请重新预览')); planned = undefined; };
    topicSel.onchange = kind.onchange;
    drawExtra();
    let planned: string | undefined;
    const doPreview = async () => {
      const t = target();
      const plan = await call<ResetPlan[]>('kfResetPlan', this.sid, groupId, topicSel.value, t);
      planned = JSON.stringify([topicSel.value, t]);
      const before = plan.reduce((n, p) => n + p.lagBefore, 0), after = plan.reduce((n, p) => n + p.lagAfter, 0);
      clear(preview, h('table', null,
        h('tr', null, h('th', null, '分区'), h('th', null, '当前'), h('th', null, '重置到'), h('th', null, '积压变化')),
        ...plan.map((p) => h('tr', null, h('td', null, String(p.partition)), h('td', { class: 'mono' }, Number(p.from) < 0 ? '—' : num(p.from)), h('td', { class: 'mono b' }, num(p.to)),
          h('td', { class: `mono ${p.lagAfter > p.lagBefore ? 'y' : 'g'}` }, `${num(p.lagBefore)} → ${num(p.lagAfter)}`)))),
        h('div', { style: { marginTop: '8px' } }, after > before ? h('span', { class: 'y' }, `将重复消费约 ${num(after - before)} 条消息`) : after < before ? h('span', { class: 'y' }, `将跳过约 ${num(before - after)} 条未消费的消息`) : h('span', { class: 'd' }, '积压不变')));
    };
    const body = h('div', null,
      h('div', { class: 'row' }, h('label', null, '消费组'), h('span', { class: 'mono' }, groupId)),
      h('div', { class: 'row' }, h('label', null, 'Topic'), topicSel),
      h('div', { class: 'row' }, h('label', null, '方式'), kind),
      extra, warn, preview);
    await modal('重置消费组 Offset', body, [
      { label: '取消' },
      { label: '预览影响', act: async () => { await doPreview(); return undefined; } },
      {
        label: '执行重置', kind: 'dan', act: async () => {
          const t = target();
          if (planned !== JSON.stringify([topicSel.value, t])) { await doPreview(); throw new Error('已更新预览，确认无误后再点一次执行'); }
          const cmd = `kafka-consumer-groups --group ${groupId} --topic ${topicSel.value} --reset-offsets ${kind.options[kind.selectedIndex].text} --execute`;
          const r = await guarded(this.conn.name, cmd, (confirm) => call<ResetPlan[]>('kfResetApply', this.sid, groupId, topicSel.value, t, confirm));
          if (r === undefined) return undefined;
          toast(`已重置 ${r.length} 个分区`, 'ok');
          this.renderMain();
          return true;
        },
      },
    ], 640);
  }

  private async produceDialog(topic: string) {
    if (!this.sid) return;
    const parts = this.topics.find((x) => x.name === topic)?.partitions ?? 1;
    const key = h('input', { class: 'in mono', placeholder: '可选' }) as HTMLInputElement;
    const part = h('select', { class: 'in' }, h('option', { value: '' }, '按 key 自动分配'), ...Array.from({ length: parts }, (_, i) => h('option', { value: String(i) }, `分区 ${i}`))) as HTMLSelectElement;
    const hdr = h('input', { class: 'in mono', placeholder: '可选，如 source=shelldeck,env=test' }) as HTMLInputElement;
    const val = h('textarea', { class: 'in mono', rows: '8', placeholder: '{"deviceId":"CAM-01","level":"INFO"}' }) as HTMLTextAreaElement;
    await modal(`发送消息到 ${topic}`, h('div', null,
      h('div', { class: 'row' }, h('label', null, 'Key'), key), h('div', { class: 'row' }, h('label', null, '分区'), part),
      h('div', { class: 'row' }, h('label', null, 'Header'), hdr), h('div', { class: 'row' }, h('label', null, '内容'), val),
      h('div', { class: 'd', style: { fontSize: '12px' } }, '会被真实消费者收到，生产环境请谨慎')), [
      { label: '取消' },
      {
        label: '发送', kind: 'pri', act: async () => {
          if (!val.value) throw new Error('内容不能为空');
          const headers: Record<string, string> = {};
          for (const kv of hdr.value.split(',').map((x) => x.trim()).filter(Boolean)) {
            const i = kv.indexOf('=');
            if (i <= 0) throw new Error(`Header 格式应为 name=value：${kv}`);
            headers[kv.slice(0, i)] = kv.slice(i + 1);
          }
          const r = await call<{ partition: number; offset: string }>('kfProduce', this.sid, topic, { key: key.value, value: val.value, partition: part.value === '' ? undefined : Number(part.value), headers });
          toast(`已发送到分区 ${r.partition}，Offset ${r.offset}`, 'ok');
          return true;
        },
      },
    ], 560);
  }

  /** Retention presets plus free-form key/value rows; shared by create and alter. */
  private configEditor(init: Record<string, string>) {
    const RET: [string, string][] = [['86400000', '1 天'], ['604800000', '7 天'], ['2592000000', '30 天'], ['-1', '永久']];
    let rows: [string, string][] = Object.entries(init).filter(([k]) => k !== 'retention.ms');
    let ret = init['retention.ms'] ?? '';
    const retIn = h('input', { class: 'in mono', placeholder: '毫秒，留空用 Broker 默认', style: { width: '200px' }, value: ret }) as HTMLInputElement;
    const seg = h('div', { class: 'rk-seg' });
    const drawSeg = () => clear(seg, ...RET.map(([v, l]) => h('span', { class: ret === v ? 'on' : '', onclick: () => { ret = v; retIn.value = v; drawSeg(); } }, l)));
    retIn.oninput = () => { ret = retIn.value.trim(); drawSeg(); };
    drawSeg();
    const list = h('div');
    const COMMON = ['cleanup.policy', 'max.message.bytes', 'min.insync.replicas', 'retention.bytes', 'segment.ms', 'compression.type'];
    const drawRows = () => clear(list, h('table', { class: 'rk-tbl' },
      ...rows.map((r, i) => h('tr', null,
        h('td', null, h('input', { class: 'in mono', value: r[0], placeholder: '配置项，如 cleanup.policy', list: 'kf-cfg-names', oninput: (e: any) => (r[0] = e.target.value.trim()) })),
        h('td', null, h('input', { class: 'in mono', value: r[1], placeholder: '值', oninput: (e: any) => (r[1] = e.target.value) })),
        h('td', { style: { width: '30px' } }, barIcon('x', '移除这一项', () => { rows.splice(i, 1); drawRows(); }))))),
      h('datalist', { id: 'kf-cfg-names' }, ...COMMON.map((c) => h('option', { value: c }))),
      h('div', { style: { marginTop: '6px' } }, barBtn('plus', '添加配置项', () => { rows.push(['', '']); drawRows(); })));
    drawRows();
    const el = h('div', null,
      h('div', { class: 'row' }, h('label', null, '保留时间'), h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } }, seg, retIn)),
      h('div', { class: 'row', style: { alignItems: 'start' } }, h('label', { style: { paddingTop: '6px' } }, '其他配置'), list));
    const value = () => {
      const out: Record<string, string> = {};
      if (ret) { if (!/^-?\d+$/.test(ret)) throw new Error('保留时间必须是毫秒数'); out['retention.ms'] = ret; }
      for (const [k, v] of rows) if (k) out[k] = v;
      return out;
    };
    return { el, value };
  }

  private async createTopic() {
    if (!this.sid) return;
    const name = h('input', { class: 'in mono', placeholder: 'liteaiss.event.alarm' }) as HTMLInputElement;
    const p = h('input', { class: 'in', type: 'number', min: '1', value: '3', style: { width: '90px' } }) as HTMLInputElement;
    const r = h('input', { class: 'in', type: 'number', min: '1', value: String(Math.min(3, this.brokers.length || 1)), style: { width: '90px' } }) as HTMLInputElement;
    const cfg = this.configEditor({});
    await modal(`新建 Topic · ${this.conn.name}`, h('div', null,
      h('div', { class: 'row' }, h('label', null, '名称'), name),
      h('div', { class: 'row' }, h('label', null, '分区数'), h('div', { style: { display: 'flex', gap: '10px', alignItems: 'center' } }, p, h('span', { class: 'd' }, '副本数'), r,
        h('span', { class: 'd', style: { fontSize: '12px' } }, `（${this.brokers.length} 个 Broker，副本数最多 ${this.brokers.length}）`))),
      cfg.el), [
      { label: '取消' },
      {
        label: '创建', kind: 'pri', act: async () => {
          const n = name.value.trim();
          if (Number(r.value) > this.brokers.length) throw new Error(`副本数不能超过 Broker 数 ${this.brokers.length}`);
          await call('kfCreateTopic', this.sid, n, Number(p.value), Number(r.value), cfg.value());
          toast('已创建', 'ok');
          await this.loadAll();
          this.select({ kind: 'topic', id: n });
          return true;
        },
      },
    ], 640);
  }

  private topicMenu(e: MouseEvent, topic: string) {
    e.preventDefault();
    const ro = this.conn.readOnly;
    const internal = topic.startsWith('__');
    contextMenu(e.clientX, e.clientY, [
      { label: '查看消息', act: () => { this.sel = { kind: 'topic', id: topic }; this.subTab = 'msgs'; this.renderSide(); this.renderMain(); } },
      { label: '发送消息…', disabled: ro, act: () => this.produceDialog(topic) },
      '-',
      { label: '修改配置…', disabled: ro || internal, act: () => this.alterConfig(topic) },
      { label: '扩分区…', disabled: ro || internal, act: () => this.addPartitions(topic) },
      { label: '新建 Topic…', disabled: ro, act: () => this.createTopic() },
      { label: '用这个 Topic 新建消费组…', disabled: ro, act: () => this.createGroup(topic) },
      '-',
      { label: '复制名称', act: () => navigator.clipboard.writeText(topic) },
      '-',
      { label: '清空消息…', danger: true, disabled: ro || internal, act: () => this.purgeTopic(topic) },
      { label: '删除 Topic…', danger: true, disabled: ro || internal, act: () => this.deleteTopic(topic) },
    ]);
  }

  private groupMenu(e: MouseEvent, g: KGroup) {
    e.preventDefault();
    const ro = this.conn.readOnly;
    const idle = g.state === 'Empty' || g.state === 'Dead';
    contextMenu(e.clientX, e.clientY, [
      { label: '查看积压', act: () => this.select({ kind: 'group', id: g.groupId }) },
      { label: '重置 Offset…', disabled: ro, act: async () => { this.select({ kind: 'group', id: g.groupId }); const d = await call<KGroupDetail>('kfGroup', this.sid, g.groupId); this.resetDialog(g.groupId, d); } },
      { label: '新建消费组…', disabled: ro, act: () => this.createGroup() },
      '-',
      { label: '复制名称', act: () => navigator.clipboard.writeText(g.groupId) },
      '-',
      { label: '删除消费组…', danger: true, disabled: ro || !idle, hint: idle ? undefined : '有在线成员', act: () => this.deleteGroup(g.groupId) },
    ]);
  }

  private async alterConfig(topic: string) {
    if (!this.sid) return;
    const cur = await call<{ name: string; value: string; isDefault: boolean; sensitive: boolean }[]>('kfTopicConfig', this.sid, topic);
    const init = Object.fromEntries(cur.filter((c) => !c.isDefault && !c.sensitive).map((c) => [c.name, c.value ?? '']));
    const cfg = this.configEditor(init);
    const defaults = h('details', { class: 'd', style: { fontSize: '12px', marginTop: '6px' } }, h('summary', null, `其余 ${cur.filter((c) => c.isDefault).length} 项使用 Broker 默认值`),
      h('div', { class: 'mono', style: { maxHeight: '160px', overflow: 'auto', marginTop: '4px' } }, ...cur.filter((c) => c.isDefault).map((c) => h('div', null, `${c.name} = ${c.sensitive ? '******' : c.value}`))));
    const want = await modal(`修改配置 · ${topic}`, h('div', null, cfg.el, defaults,
      h('div', { class: 'y', style: { fontSize: '12px', marginTop: '6px' } }, '缩短保留时间后，超过时间的消息会在下次清理时被删除')), [
      { label: '取消' }, { label: '保存', kind: 'pri', act: () => cfg.value() }], 680);
    if (!want) return;
    const reset = Object.keys(init).filter((k) => !(k in want));
    const set = Object.fromEntries(Object.entries(want).filter(([k, v]) => init[k] !== v));
    if (!Object.keys(set).length && !reset.length) return toast('没有改动', 'info');
    try {
      const r = await guarded(this.conn.name, `kafka-configs --alter --topic ${topic} ${Object.entries(set).map(([k, v]) => `${k}=${v}`).join(',')}`,
        (c) => call('kfAlterTopicConfig', this.sid, topic, set, reset, c));
      if (r === undefined) return;
      toast('配置已更新', 'ok');
      if (this.sel?.kind === 'topic' && this.sel.id === topic) { this.subTab = 'config'; this.renderMain(); }
    } catch (e: any) {
      toast(e.message, 'err');
    }
  }

  private async purgeTopic(topic: string) {
    if (!this.sid) return;
    try {
      const n = await guarded(this.conn.name, `清空 Topic ${topic} 的全部消息`, (c) => call<number>('kfPurgeTopic', this.sid, topic, c));
      if (n === undefined) return;
      toast(`已清空，删除了约 ${num(n)} 条消息`, 'ok');
      this.renderMain();
    } catch (e: any) {
      toast(e.message, 'err');
    }
  }

  private async createGroup(topic?: string) {
    if (!this.sid) return;
    const name = h('input', { class: 'in mono', placeholder: 'alarm-service' }) as HTMLInputElement;
    const tSel = h('select', { class: 'in' }, ...this.topics.filter((t) => !t.internal).map((t) => h('option', { value: t.name, selected: t.name === topic || undefined }, t.name))) as HTMLSelectElement;
    const from = h('select', { class: 'in' }, h('option', { value: 'latest' }, '从最新开始（只消费以后的消息）'), h('option', { value: 'earliest' }, '从最早开始（消费全部历史消息）')) as HTMLSelectElement;
    await modal('新建消费组', h('div', null,
      h('div', { class: 'row' }, h('label', null, '消费组'), name), h('div', { class: 'row' }, h('label', null, 'Topic'), tSel), h('div', { class: 'row' }, h('label', null, '起始位置'), from),
      h('div', { class: 'd', style: { fontSize: '12px' } }, '先把消费组的起始 Offset 设好，消费者启动后就从这里开始，不会因为 auto.offset.reset 配置不同而跳过或重复消费')), [
      { label: '取消' },
      { label: '创建', kind: 'pri', act: async () => {
        const g = name.value.trim();
        await call('kfCreateGroup', this.sid, g, tSel.value, from.value);
        toast('已创建消费组', 'ok');
        await this.loadAll();
        this.select({ kind: 'group', id: g });
        return true;
      } },
    ], 560);
  }

  private async deleteGroup(groupId: string) {
    if (!this.sid) return;
    try {
      const r = await guarded(this.conn.name, `kafka-consumer-groups --delete --group ${groupId}`, (c) => call('kfDeleteGroup', this.sid, groupId, c));
      if (r === undefined) return;
      toast('已删除消费组', 'ok');
      if (this.sel?.kind === 'group' && this.sel.id === groupId) this.sel = null;
      await this.loadAll();
      this.renderMain();
    } catch (e: any) {
      toast(e.message, 'err');
    }
  }

  private async addPartitions(topic: string) {
    if (!this.sid) return;
    const cur = this.topics.find((x) => x.name === topic)?.partitions ?? 1;
    const n = h('input', { class: 'in', type: 'number', min: String(cur + 1), value: String(cur * 2) }) as HTMLInputElement;
    const ok = await modal(`扩分区 · ${topic}`, h('div', null, h('div', { class: 'row' }, h('label', null, '当前'), h('span', null, `${cur} 个分区`)),
      h('div', { class: 'row' }, h('label', null, '扩到'), n), h('div', { class: 'y', style: { fontSize: '12px' } }, '分区只能增加不能减少；按 key 发送的消息会落到不同分区，依赖分区内顺序的业务要先确认')), [
      { label: '取消' }, { label: '下一步', kind: 'pri', value: true }], 460);
    if (!ok) return;
    const count = Number(n.value);
    if (!(count > cur)) return toast(`需要大于当前的 ${cur}`, 'err');
    try {
      const r = await guarded(this.conn.name, `kafka-topics --alter --topic ${topic} --partitions ${count}`, (c) => call('kfAddPartitions', this.sid, topic, count, c));
      if (r === undefined) return;
      toast(`已扩到 ${count} 个分区`, 'ok');
      await this.loadAll();
      this.renderMain();
    } catch (e: any) {
      toast(e.message, 'err');
    }
  }

  private async deleteTopic(topic: string) {
    if (!this.sid) return;
    try {
      const r = await guarded(this.conn.name, `kafka-topics --delete --topic ${topic}`, (c) => call('kfDeleteTopic', this.sid, topic, c));
      if (r === undefined) return;
      toast(`已删除 ${topic}`, 'ok');
      this.sel = null;
      await this.loadAll();
      this.renderMain();
    } catch (e: any) {
      toast(e.message, 'err');
    }
  }

  /** Kafka CLI snippets run on a broker host; copied for pasting into its terminal. */
  private async commandLib() {
    const c = await pickCommand(['kafka']);
    if (!c) return;
    await navigator.clipboard.writeText(c);
    toast('已复制，可粘贴到 Broker 机器的终端执行', 'ok');
  }
}
