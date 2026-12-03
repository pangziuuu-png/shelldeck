import { h, clear, call } from './util';
import { gridify } from './gridTable';

/** Mirrors main/monitor.ts Sample (+ findings). */
interface Proc { pid: number; cpu: number; rssKb: number; name: string }
interface Disk { mount: string; dev: string; sizeKb: number; usedKb: number; availKb: number; pct: number; inodePct?: number }
interface Listen { port: number; proto: string; addr: string; proc?: string; conns?: number }
type Level = 'ok' | 'warn' | 'crit';
interface Sample {
  ok: true; at: number;
  host: { name: string; os: string; kernel: string; cores: number; uptimeSec: number };
  load: [number, number, number]; cpuPct?: number;
  mem: { totalKb: number; availKb: number; usedPct: number; swapTotalKb: number; swapUsedKb: number };
  net: { iface: string; rxBps?: number; txBps?: number }[];
  disks: Disk[]; procsCpu: Proc[]; procsMem: Proc[];
  tcp: { total: number; estab: number; timeWait: number };
  listen: Listen[];
  findings: { level: Level; text: string }[];
}
type Result = Sample | { ok: false; reason: string };

const INTERVAL = 3000;
/** Starting column widths (px) of the monitor tables; the last column also takes any spare room. */
const MON_COLS: Record<string, number[]> = {
  'mon-proc': [72, 140, 62, 76],
  'mon-disk': [96, 124, 76, 54],
  'mon-listen': [58, 110, 126, 52],
};
const HISTORY = 100; // 5 minutes at 3 s

const kb = (k: number) => (k >= 1048576 ? `${(k / 1048576).toFixed(k >= 10485760 ? 0 : 1)} GB` : k >= 1024 ? `${Math.round(k / 1024)} MB` : `${k} KB`);
/** Bytes/sec, with the unit chosen per value. */
const rate = (b?: number) => (b === undefined ? '—' : b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB/s` : b >= 1024 ? `${Math.round(b / 1024)} KB/s` : `${Math.round(b)} B/s`);
const uptime = (s: number) => { const d = Math.floor(s / 86400), hh = Math.floor((s % 86400) / 3600); return d ? `${d} 天 ${hh} 小时` : `${hh} 小时 ${Math.floor((s % 3600) / 60)} 分`; };
const pctLevel = (p: number, warn: number, crit: number): Level => (p >= crit ? 'crit' : p >= warn ? 'warn' : 'ok');
/** Status always ships with an icon + word, never colour alone. */
const badge = (lv: Level, word: string) => (lv === 'ok' ? null : h('span', { class: `mn-st mn-${lv}` }, lv === 'crit' ? '⚠ ' : '⚠ ', word));

/**
 * The monitor panel for one shell session. Polls only while `visible()` is true; the caller
 * tells it the session id when connected. The sample is read-only: see main/monitor.ts.
 */
export class MonitorPanel {
  readonly el = h('div', { class: 'mon' });
  private body = h('div', { class: 'mon-body' });
  private status = h('span', { class: 'mon-live' });
  private timer?: ReturnType<typeof setTimeout>;
  private sid?: string;
  private last?: Sample;
  private rx: (number | undefined)[] = [];
  private tx: (number | undefined)[] = [];
  private sort: 'cpu' | 'mem' = 'cpu';
  private busy = false;
  private stopped = true;

  constructor(private visible: () => boolean, header: Node) {
    clear(this.el, h('div', { class: 'sh' }, header, this.status), this.body);
    this.showMessage('连接后显示服务器的 CPU、内存、磁盘、网络');
    // Window minimised or restored.
    document.addEventListener('visibilitychange', () => this.kick());
  }

  /** New session (or reconnect): rate history restarts. */
  setSession(sid: string | undefined) {
    this.sid = sid;
    this.last = undefined;
    this.rx = []; this.tx = [];
    if (sid) call('monitorReset', sid).catch(() => undefined);
    this.kick();
  }

  /** Start or stop polling to match visibility. Call when the panel or tab is shown/hidden. */
  kick() {
    const want = !!this.sid && this.visible();
    if (want && this.stopped) { this.stopped = false; this.tick(); }
    else if (!want && !this.stopped) { this.stopped = true; if (this.timer) clearTimeout(this.timer); this.status.textContent = this.sid ? '⏸ 已暂停（面板不可见）' : ''; }
  }

  /**
   * Visibility is re-checked before every sample, so polling stops even if a hide
   * notification was missed (window minimised, tab switched by a code path that didn't call kick()).
   */
  private stillVisible() {
    if (this.visible() && document.visibilityState !== 'hidden') return true;
    this.stopped = true;
    this.status.textContent = '⏸ 已暂停（面板不可见）';
    return false;
  }

  dispose() { this.stopped = true; if (this.timer) clearTimeout(this.timer); }

  private async tick() {
    if (this.stopped || !this.sid) return;
    if (!this.stillVisible()) return;
    if (this.busy) { this.timer = setTimeout(() => this.tick(), INTERVAL); return; }
    this.busy = true;
    const sid = this.sid;
    try {
      const r = await call<Result>('monitorSample', sid);
      if (sid !== this.sid) return; // session changed meanwhile
      if (!r.ok) { this.showMessage(r.reason, true); this.status.textContent = ''; }
      else {
        this.last = r;
        this.push(this.rx, r.net[0]?.rxBps);
        this.push(this.tx, r.net[0]?.txBps);
        this.render(r);
        this.status.textContent = `● 每 ${INTERVAL / 1000} 秒刷新`;
      }
    } catch (e: any) {
      this.status.textContent = '';
      this.showMessage(`读取失败：${e.message}`, true);
    } finally {
      this.busy = false;
      if (!this.stopped) this.timer = setTimeout(() => this.tick(), INTERVAL);
    }
  }

  private push(a: (number | undefined)[], v: number | undefined) { a.push(v); while (a.length > HISTORY) a.shift(); }

  private showMessage(text: string, warn = false) {
    clear(this.body, h('div', { class: `mon-msg ${warn ? 'y' : 'd'}` }, text));
  }

  private tile(label: Node | string, value: Node | string | (Node | string)[], meterPct: number | undefined, lv: Level, sub: string, extra?: Node | null) {
    return h('div', { class: 'mon-tile' },
      h('div', { class: 'l' }, label, extra),
      h('div', { class: 'v' }, ...(Array.isArray(value) ? value : [value])),
      meterPct !== undefined && h('div', { class: `mon-meter ${lv}` }, h('i', { style: { width: `${Math.max(0, Math.min(100, meterPct))}%` } })),
      h('div', { class: 's' }, sub));
  }

  /** Network sparkline: 2 lines (in/out), one shared axis, 2px strokes, gridlines recessive. */
  private chart() {
    const W = 330, H = 84, pad = 6;
    const vals = [...this.rx, ...this.tx].filter((v): v is number => v !== undefined);
    const max = Math.max(1024, ...vals) * 1.15;
    // Until the window fills (5 min), stretch what we have across the full width, so the first
    // minute isn't a sliver at the right edge; afterwards the window scrolls.
    const span = Math.max(1, Math.max(this.rx.length, this.tx.length) - 1);
    const x = (i: number, _n: number) => (span <= 0 ? W : (i / span) * W);
    const y = (v: number) => H - pad - (v / max) * (H - pad * 2);
    const line = (a: (number | undefined)[]) => {
      // Gaps (undefined) break the line rather than dropping to zero.
      const segs: string[] = []; let cur: string[] = [];
      a.forEach((v, i) => { if (v === undefined) { if (cur.length) segs.push(cur.join(' ')); cur = []; } else cur.push(`${x(i, a.length).toFixed(1)},${y(v).toFixed(1)}`); });
      if (cur.length) segs.push(cur.join(' '));
      return segs;
    };
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('class', 'mon-svg');
    svg.setAttribute('role', 'img');
    const now = this.last?.net[0];
    svg.setAttribute('aria-label', `网络带宽最近 5 分钟：当前入 ${rate(now?.rxBps)}，出 ${rate(now?.txBps)}，图内最高 ${rate(Math.max(0, ...vals))}`);
    for (const f of [0.25, 0.5, 0.75]) {
      const g = document.createElementNS(ns, 'line');
      g.setAttribute('x1', '0'); g.setAttribute('x2', String(W)); g.setAttribute('y1', String(H * f)); g.setAttribute('y2', String(H * f));
      g.setAttribute('class', 'mon-grid');
      svg.appendChild(g);
    }
    for (const [series, cls] of [[this.rx, 'mon-rx'], [this.tx, 'mon-tx']] as const) {
      for (const pts of line(series)) {
        const p = document.createElementNS(ns, 'polyline');
        p.setAttribute('points', pts);
        p.setAttribute('class', cls);
        p.setAttribute('vector-effect', 'non-scaling-stroke');
        svg.appendChild(p);
      }
    }
    return h('div', { class: 'mon-chart' },
      h('div', { class: 'ct' }, `网络带宽 · ${now?.iface ?? ''}`,
        h('span', { class: 'lg' }, h('span', null, h('i', { class: 'sw-rx' }), '入'), h('span', null, h('i', { class: 'sw-tx' }), '出'))),
      h('div', { class: 'mon-axis' }, h('span', null, rate(max / 1.15)), h('span', null, '0')),
      svg,
      h('div', { class: 'mon-x' }, h('span', null, this.rangeLabel()), h('span', null, '现在')));
  }

  /** Left edge of the chart: how far back the drawn history actually goes. */
  private rangeLabel() {
    const n = Math.max(this.rx.length, this.tx.length);
    const sec = Math.max(0, (n - 1) * (INTERVAL / 1000));
    return sec >= 60 ? `${Math.round(sec / 60)} 分钟前` : `${sec} 秒前`;
  }

  private render(s: Sample) {
    const t = (n: number) => String(Math.round(n));
    const memLv = pctLevel(s.mem.usedPct, 85, 95);
    const loadLv: Level = s.load[0] > s.host.cores * 2 ? 'crit' : s.load[0] > s.host.cores ? 'warn' : 'ok';
    const top = s.disks[0];
    const diskLv = top ? pctLevel(top.pct, 85, 95) : 'ok';
    const n = s.net[0];
    const procs = this.sort === 'cpu' ? s.procsCpu : s.procsMem;
    clear(this.body,
      h('div', { class: 'mon-sys' },
        h('b', null, s.host.name), ` · ${s.host.os} · 内核 ${s.host.kernel}`, h('br'),
        `${s.host.cores} 核 · ${kb(s.mem.totalKb)} 内存 · 运行 `, h('b', null, uptime(s.host.uptimeSec))),
      s.findings.length > 0 && h('div', { class: 'mon-alerts' }, s.findings.map((f) => h('div', { class: `mon-al mon-${f.level}` }, f.level === 'crit' ? '⚠ ' : '⚠ ', f.text))),
      h('div', { class: 'mon-tiles' },
        this.tile('CPU', s.cpuPct === undefined ? h('span', { class: 'd', style: { fontSize: '13px' } }, '计算中…') : [t(s.cpuPct), h('small', null, '%')],
          s.cpuPct, loadLv, `负载 ${s.load.map((x) => x.toFixed(2)).join(' / ')}（${s.host.cores} 核）`, badge(loadLv, '负载高')),
        this.tile('内存', [t(s.mem.usedPct), h('small', null, '%')], s.mem.usedPct, memLv,
          `${kb(s.mem.totalKb - s.mem.availKb)} / ${kb(s.mem.totalKb)} · 可用 ${kb(s.mem.availKb)}` + (s.mem.swapUsedKb > 0 ? ` · Swap ${kb(s.mem.swapUsedKb)}` : ''), badge(memLv, '偏高')),
        top ? this.tile('磁盘（最满的）', [String(top.pct), h('small', null, '%')], top.pct, diskLv, `${top.mount} · 剩 ${kb(top.availKb)}`, badge(diskLv, diskLv === 'crit' ? '快满' : '偏高'))
          : this.tile('磁盘', '—', undefined, 'ok', '读不到挂载点'),
        h('div', { class: 'mon-tile' },
          h('div', { class: 'l' }, `网络 ${n?.iface ?? ''}`),
          h('div', { class: 'v sm' }, h('span', { class: 'arr-rx' }, '↓ '), rate(n?.rxBps)),
          h('div', { class: 'v sm' }, h('span', { class: 'arr-tx' }, '↑ '), rate(n?.txBps)),
          h('div', { class: 's' }, `连接 ${s.tcp.estab.toLocaleString()} · TIME_WAIT ${s.tcp.timeWait.toLocaleString()}`))),
      this.chart(),
      h('div', { class: 'mon-sec' }, '进程',
        h('span', { class: 'mon-sort' },
          h('span', { class: this.sort === 'cpu' ? 'on' : '', onclick: () => { this.sort = 'cpu'; this.render(s); } }, '按 CPU'),
          h('span', { class: this.sort === 'mem' ? 'on' : '', onclick: () => { this.sort = 'mem'; this.render(s); } }, '按内存'))),
      h('table', { class: 'mon-tbl', 'data-grid-key': 'mon-proc' },
        h('thead', null, h('tr', null, h('th', null, 'PID'), h('th', null, '进程'), h('th', { class: 'n' }, 'CPU'), h('th', { class: 'n' }, '内存'))),
        h('tbody', null, procs.map((p) => h('tr', null, h('td', { class: 'mono' }, String(p.pid)), h('td', { title: p.name }, p.name), h('td', { class: 'n' }, `${p.cpu.toFixed(1)}%`), h('td', { class: 'n' }, kb(p.rssKb)))))),
      h('div', { class: 'mon-sec' }, '磁盘'),
      h('table', { class: 'mon-tbl disk', 'data-grid-key': 'mon-disk' },
        h('thead', null, h('tr', null, h('th', null, '挂载点'), h('th', null, '使用'), h('th', { class: 'n' }, '剩余'), h('th', { class: 'n' }, 'inode'))),
        h('tbody', null, s.disks.map((d) => {
          const lv = pctLevel(d.pct, 85, 95);
          const ilv = pctLevel(d.inodePct ?? 0, 85, 95);
          return h('tr', null,
            h('td', { class: 'mono', title: d.dev }, d.mount),
            h('td', null, h('span', { class: `mon-dbar ${lv}` }, h('i', { style: { width: `${d.pct}%` } })), `${d.pct}%`, lv !== 'ok' && h('span', { class: `mon-st mon-${lv}`, title: lv === 'crit' ? '快满了' : '偏高' }, '⚠')),
            h('td', { class: 'n' }, kb(d.availKb)),
            h('td', { class: `n ${ilv !== 'ok' ? 'y' : 'd'}` }, d.inodePct === undefined ? '—' : `${d.inodePct}%`));
        }))),
      s.listen.length > 0 && [h('div', { class: 'mon-sec' }, '监听端口'),
        h('table', { class: 'mon-tbl', 'data-grid-key': 'mon-listen' },
          h('thead', null, h('tr', null, h('th', null, '端口'), h('th', null, '进程'), h('th', null, '地址'), h('th', { class: 'n' }, '连接'))),
          h('tbody', null, s.listen.slice(0, 20).map((l) => h('tr', null,
            h('td', { class: 'mono' }, String(l.port)), h('td', null, l.proc ?? h('span', { class: 'd', title: '没有权限看进程名（需要 root）' }, '—')),
            h('td', { class: 'mono d' }, l.addr), h('td', { class: 'n' }, String(l.conns ?? 0))))))]);
    // Data grids with fixed starting widths: columns can be dragged (saved per table), cut-off text
    // shows in full on hover, and widths never follow the numbers, which change every refresh.
    for (const t of this.body.querySelectorAll<HTMLTableElement>('table.mon-tbl')) {
      // Own scroll box, so a column dragged wider scrolls sideways instead of being cut off, and
      // the grid's "fill the pane" uses this box's width.
      const box = h('div', { class: 'mon-tw' });
      t.replaceWith(box); box.append(t);
      gridify(t, t.dataset.gridKey, { defaults: MON_COLS[t.dataset.gridKey!] });
    }
  }
}
