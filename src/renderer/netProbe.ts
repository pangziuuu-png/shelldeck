import { h, clear, call, toast } from './util';

/**
 * 网络探测 (design/v27-net.html). One view used in two places:
 *  - the toolbox tab (wide: ping stats + chart, port table, DNS)
 *  - the SSH terminal side panel (compact: same engine, narrower layout)
 *
 * "From" is either this PC or an open SSH session; the main process runs the
 * probe and validates every target, so nothing here builds a command.
 */

// Mirrors main/netprobe.ts
type PingFail = 'timeout' | 'unreachable' | 'dns' | 'other';
type PingOne = { ok: true; ms: number; under?: boolean; ttl?: number; from?: string } | { ok: false; reason: PingFail; text: string };
type PortState = 'open' | 'refused' | 'timeout' | 'unreachable' | 'error';
interface PortRow { host: string; port: number; state: PortState; ms?: number; name: string; note: string }
interface ListenRow { proto: string; addr: string; port: number; proc: string; name: string }
interface Source { sid: string; name: string; host: string }
type Mode = 'ping' | 'port' | 'dns';

/** Header cells must be elements, not bare strings: a string isn't a grid item. */
const th = (labels: string[]) => labels.map((l) => h('span', null, l));

const stateText: Record<PortState, string> ={ open: '通', refused: '拒绝', timeout: '超时', unreachable: '不可达', error: '出错' };
const stateCls: Record<PortState, string> = { open: 'ok', refused: 'bad', timeout: 'wait', unreachable: 'bad', error: 'bad' };

export interface NetProbeOpts {
  /** Pre-fill the target (right-click 探测这台机器 / the SSH panel's own host). */
  host?: string;
  ports?: string;
  mode?: Mode;
  /** Probe from this SSH session by default; '' = this PC. */
  sid?: string;
  /** Compact layout for the terminal side panel. */
  compact?: boolean;
  /** Continue with the same target in the toolbox's full-size tool (side panel only). */
  onToToolbox?: (p: NetProbeOpts) => void;
}

export function netProbeView(o: NetProbeOpts = {}): HTMLElement {
  let mode: Mode = o.mode ?? 'ping';
  let sid = o.sid ?? '';
  let sources: Source[] = [];
  const compact = !!o.compact;

  const host = h('input', { class: 'in mono np-host', placeholder: '172.16.28.131 或 nacos.example.com', spellcheck: false, value: o.host ?? '' }) as HTMLInputElement;
  const ports = h('input', { class: 'in mono np-ports', placeholder: '22, 3306, 6379 或 8000-8010', spellcheck: false, value: o.ports ?? '' }) as HTMLInputElement;
  const out = h('div', { class: 'np-out' });
  const fromBar = h('div', { class: 'np-fromwrap' });
  const modeBar = h('div', { class: 'np-seg' });
  const inputBar = h('div', { class: 'np-bar' });
  const err = h('div', { class: 'np-err' });

  // ---- ping loop state
  let running = false;
  let stopFlag = false;
  let samples: (number | null)[] = [];
  let logRows: { t: string; text: string; cls: string }[] = [];

  const setErr = (m: string | null) => { clear(err); if (m) { err.append(m); err.classList.add('on'); } else err.classList.remove('on'); };
  const srcLabel = () => (sid ? sources.find((s) => s.sid === sid)?.name ?? '服务器' : '我这台电脑');

  // ---------------------------------------------------------------- from / mode bars
  const drawFrom = () => {
    const seg = h('span', { class: 'tl-seg' },
      h('span', { class: sid ? '' : 'on', onclick: () => { sid = ''; stop(); draw(); } }, '我这台电脑'),
      sources.map((s) => h('span', { class: sid === s.sid ? 'on' : '', title: `${s.name} (${s.host})`, onclick: () => { sid = s.sid; stop(); draw(); } }, compact ? s.name : `服务器 ${s.name}`)));
    const note = sid
      ? h('div', { class: 'np-from' }, '⇨ 从 ', h('b', null, `${srcLabel()}`), ' 发起探测 · 只执行只读命令，不会改服务器任何东西')
      : null;
    clear(fromBar, h('div', { class: 'np-bar' }, h('span', { class: 'd' }, '从'), seg,
      !sources.length && h('span', { class: 'd np-hint' }, '（打开一个 SSH 连接后，这里可以选从那台服务器探测）')), note);
  };
  const drawMode = () => clear(modeBar, h('span', { class: 'tl-seg' },
    ([['ping', 'Ping'], ['port', '端口'], ['dns', 'DNS']] as [Mode, string][]).map(([m, l]) =>
      h('span', { class: mode === m ? 'on' : '', onclick: () => { if (mode === m) return; mode = m; stop(); draw(); clear(out); } }, l))));

  // ---------------------------------------------------------------- ping
  const kpi = h('div', { class: 'np-kpi' });
  const chart = h('div', { class: 'np-chart' });
  const log = h('div', { class: 'np-log mono' });

  const drawPing = () => {
    const got = samples.filter((x): x is number => x !== null);
    const sent = samples.length;
    const loss = sent ? Math.round(((sent - got.length) / sent) * 1000) / 10 : 0;
    const avg = got.length ? Math.round((got.reduce((a, b) => a + b, 0) / got.length) * 10) / 10 : null;
    const cell = (l: string, v: Node | string, cls = '') => h('div', null, h('div', { class: 'l' }, l), h('div', { class: `v ${cls}` }, v));
    clear(kpi,
      cell('已发送 / 回复', h('span', null, String(sent), h('small', null, ` / ${got.length}`))),
      cell('丢包', h('span', null, String(loss), h('small', null, '%')), loss === 0 && sent ? 'ok' : loss > 0 ? 'bad' : ''),
      cell('平均延迟', avg === null ? '—' : h('span', null, String(avg), h('small', null, 'ms'))),
      cell('最小 / 最大', got.length ? h('span', null, String(Math.min(...got)), h('small', null, ` / ${Math.max(...got)} ms`)) : '—'));
    drawChart();
    clear(log, logRows.slice(-(compact ? 6 : 40)).reverse().map((r) =>
      h('div', null, h('span', { class: 'd' }, r.t), ' ', h('span', { class: r.cls }, r.text))));
  };

  /** Latency sparkline; lost packets show as a red tick at the top. */
  const drawChart = () => {
    const W = 1000, H = compact ? 52 : 92, pad = 6;
    const pts = samples.slice(-120);
    const got = pts.filter((x): x is number => x !== null);
    // Scale to the data, not to a fixed ceiling: on a LAN every reply is 1-2 ms and a
    // 10 ms axis would flatten the line onto the floor.
    const top = got.length ? Math.max(2, Math.ceil(Math.max(...got) * 1.3)) : 10;
    const x = (i: number) => pad + (pts.length < 2 ? 0 : (i * (W - pad * 2)) / (pts.length - 1));
    const y = (v: number) => H - pad - (Math.min(v, top) / top) * (H - pad * 2);
    const mk = (tag: string, attrs: Record<string, string | number>) => {
      const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
      for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
      return e;
    };
    const svg = mk('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', width: '100%', height: H });
    const line: { x: number; y: number }[] = [];
    pts.forEach((v, i) => {
      if (v === null) svg.append(mk('line', { x1: x(i), y1: pad, x2: x(i), y2: H - pad, stroke: '#ef6b6b', 'stroke-width': 2, opacity: 0.55 }));
      else line.push({ x: x(i), y: y(v) });
    });
    if (line.length > 1) svg.append(mk('polyline', { fill: 'none', stroke: '#3987e5', 'stroke-width': 2, points: line.map((p) => `${p.x},${p.y}`).join(' ') }));
    else if (line.length === 1) svg.append(mk('circle', { cx: line[0].x, cy: line[0].y, r: 2.5, fill: '#3987e5' }));
    clear(chart, h('span', { class: 'yl' }, `${top} ms`), h('span', { class: 'yb' }, '0'), svg);
  };

  const stop = () => { stopFlag = true; running = false; drawBtns(); };
  const resetPing = () => { samples = []; logRows = []; };

  const pingLoop = async (limit: number | null) => {
    running = true; stopFlag = false; drawBtns();
    const target = host.value.trim();
    while (!stopFlag && (limit === null || samples.length < limit)) {
      let r: PingOne;
      try {
        r = sid ? await call<PingOne>('netRemotePing', sid, target, 2000) : await call<PingOne>('netPing', target, 2000);
      } catch (e: any) { setErr(e.message); break; }
      const t = new Date().toLocaleTimeString('zh-CN', { hour12: false });
      if (r.ok) {
        samples.push(r.ms);
        logRows.push({ t, text: `回复 ${r.under ? '<' : ''}${r.ms} ms${r.ttl ? `  TTL ${r.ttl}` : ''}`, cls: r.ms < 50 ? 'ok' : r.ms < 200 ? 'y' : 'bad' });
      } else {
        samples.push(null);
        logRows.push({ t, text: r.text, cls: 'bad' });
        // A name that doesn't resolve won't start resolving: stop rather than spin.
        if (r.reason === 'dns') { drawPing(); break; }
      }
      drawPing();
      if (stopFlag) break;
      await new Promise((res) => setTimeout(res, 1000));
    }
    running = false; drawBtns();
  };

  // ---------------------------------------------------------------- ports
  const portTable = (rows: PortRow[], note?: string, mo?: string) => {
    const cols = compact ? '1fr 92px' : '160px 90px 120px 1fr';
    const row = (cells: (Node | false)[], cls = '') => h('div', { class: `np-tr ${cls}`, style: { gridTemplateColumns: cols } }, cells.filter(Boolean) as Node[]);
    clear(out,
      note && h('div', { class: 'np-note' }, '⚠ ', note),
      h('div', { class: 'np-tbl' },
        row(th(compact ? ['端口', '结果'] : ['目标', '端口', '结果', '说明']), 'np-th'),
        rows.map((r) => row(compact
          ? [h('span', { class: 'mono' }, String(r.port), r.name && h('span', { class: 'd' }, ` ${r.name}`)), h('span', { class: `np-pill ${stateCls[r.state]}` }, stateText[r.state])]
          : [h('span', { class: 'mono' }, r.host), h('span', { class: 'mono' }, String(r.port)),
            h('span', { class: `np-pill ${stateCls[r.state]}` }, `${stateText[r.state]}${r.state === 'open' && r.ms !== undefined ? ` · ${r.ms} ms` : ''}`),
            h('span', { class: 'd' }, [r.name, r.note].filter(Boolean).join(' · '))]))),
      h('div', { class: 'np-bar' },
        h('button', { class: 'btn', onclick: () => listen() }, sid ? '查这台服务器在监听哪些端口' : '查本机在监听哪些端口'),
        h('button', { class: 'btn', onclick: () => copyOut(portText(rows, mo)) }, '复制结果')),
      !compact && h('div', { class: 'np-tip' }, '「拒绝」说明网络通但服务没起；「超时」多半是防火墙 / 安全组。'));
  };
  const portText = (rows: PortRow[], mo?: string) =>
    [`网络探测 · 端口 · 从${srcLabel()}${mo ? `（${mo}）` : ''} · ${new Date().toLocaleString()}`,
      ...rows.map((r) => `${r.host}:${r.port}\t${stateText[r.state]}${r.ms !== undefined ? `\t${r.ms} ms` : ''}\t${[r.name, r.note].filter(Boolean).join(' · ')}`)].join('\n');

  const runPorts = async () => {
    const target = host.value.trim();
    setErr(null);
    clear(out, h('div', { class: 'np-wait' }, `探测中…（从${srcLabel()}）`));
    try {
      if (sid) {
        const r = await call<{ rows: PortRow[]; mode: string; note?: string }>('netRemotePorts', sid, target, ports.value, 3);
        portTable(r.rows, r.note, r.mode === 'nc' ? 'nc' : r.mode === 'devtcp' ? '/dev/tcp' : undefined);
      } else {
        const r = await call<{ rows: PortRow[] }>('netPorts', target, ports.value, 3000);
        portTable(r.rows);
      }
    } catch (e: any) { clear(out); setErr(e.message); }
  };

  const listen = async () => {
    setErr(null);
    clear(out, h('div', { class: 'np-wait' }, '读取监听端口…'));
    try {
      const rows = sid ? await call<ListenRow[]>('netRemoteListen', sid) : await call<ListenRow[]>('netListen');
      const cols = compact ? '70px 1fr' : '90px 130px 1fr 160px';
      const row = (cells: Node[], cls = '') => h('div', { class: `np-tr ${cls}`, style: { gridTemplateColumns: cols } }, cells);
      clear(out,
        h('div', { class: 'np-lab' }, `${srcLabel()} 正在监听 ${rows.length} 个端口`),
        h('div', { class: 'np-tbl' }, row(th(compact ? ['端口', '进程'] : ['端口', '监听地址', '服务 / 进程', '常见用途']), 'np-th'),
          rows.map((r) => row(compact
            ? [h('span', { class: 'mono' }, String(r.port)), h('span', null, r.proc || '—')]
            : [h('span', { class: 'mono' }, String(r.port)), h('span', { class: 'd' }, r.addr), h('span', null, r.proc || '—'), h('span', { class: 'd' }, r.name || '')]))),
        !rows.length && h('div', { class: 'np-wait' }, '没读到监听端口（可能没有权限，或者这台机器上没有 ss / netstat）'),
        h('div', { class: 'np-bar' }, h('button', { class: 'btn', onclick: () => copyOut(rows.map((r) => `${r.port}\t${r.addr}\t${r.proc}\t${r.name}`).join('\n')) }, '复制结果')));
    } catch (e: any) { clear(out); setErr(e.message); }
  };

  // ---------------------------------------------------------------- dns
  const runDns = async () => {
    const target = host.value.trim();
    setErr(null);
    clear(out, h('div', { class: 'np-wait' }, '解析中…'));
    try {
      if (sid) {
        const r = await call<{ ok: boolean; host: string; addrs: string[]; servers: string[]; error?: string }>('netRemoteDns', sid, target);
        clear(out, dnsBox(r.ok, r.addrs.map((a) => ({ address: a })), r.servers, r.error));
      } else {
        const r = await call<{ ok: boolean; addrs: { address: string; family: number }[]; servers: string[]; reverse?: string[]; ms: number; error?: string }>('netDns', target);
        clear(out, dnsBox(r.ok, r.addrs, r.servers, r.error, r.ms, r.reverse));
      }
    } catch (e: any) { clear(out); setErr(e.message); }
  };
  const dnsBox = (ok: boolean, addrs: { address: string; family?: number }[], servers: string[], error?: string, ms?: number, reverse?: string[]) => {
    if (!ok) return h('div', { class: 'np-err on' }, `✕ ${error ?? '解析失败'}`);
    const kvRow = (k: string, v: Node | string) => h('div', { class: 'np-kvr' }, h('span', { class: 'k' }, k), h('span', { class: 'v' }, v));
    return h('div', null,
      h('div', { class: 'np-lab' }, `解析成功${ms !== undefined ? ` · ${ms} ms` : ''}`),
      h('div', { class: 'np-kv' },
        kvRow('IP 地址', h('span', { class: 'mono' }, addrs.map((a) => a.address).join('、'))),
        reverse?.length ? kvRow('反查到的名字', h('span', { class: 'mono' }, reverse.join('、'))) : h('span'),
        kvRow('用的 DNS 服务器', servers.length ? h('span', { class: 'mono d' }, servers.join('、')) : h('span', { class: 'd' }, '读不到')),
      ),
      h('div', { class: 'np-bar' },
        h('button', { class: 'btn', onclick: () => { host.value = addrs[0]?.address ?? host.value; mode = 'ping'; resetPing(); draw(); clear(out); drawPing(); pingLoop(null); } }, 'Ping 第一个 IP'),
        h('button', { class: 'btn', onclick: () => copyOut(addrs.map((a) => a.address).join('\n')) }, '复制 IP')));
  };

  // ---------------------------------------------------------------- buttons / layout
  const btns = h('span', { class: 'np-btns' });
  const drawBtns = () => {
    if (mode === 'ping') {
      clear(btns, running
        ? h('button', { class: 'btn dan', onclick: stop }, '■ 停止')
        : [h('button', { class: 'btn pri', onclick: () => { if (!host.value.trim()) return setErr('请填目标 IP 或域名'); setErr(null); resetPing(); drawPing(); pingLoop(null); } }, '▶ 开始 Ping'),
          h('button', { class: 'btn', onclick: () => { if (!host.value.trim()) return setErr('请填目标 IP 或域名'); setErr(null); resetPing(); drawPing(); pingLoop(4); } }, 'Ping 4 次')]);
    } else if (mode === 'port') {
      clear(btns, h('button', { class: 'btn pri', onclick: runPorts }, '开始探测'));
    } else {
      clear(btns, h('button', { class: 'btn pri', onclick: runDns }, '解析'));
    }
  };

  const draw = () => {
    drawFrom(); drawMode(); drawBtns();
    clear(inputBar, host, mode === 'port' && ports, btns,
      !compact && mode === 'port' && h('span', { class: 'd np-hint' }, '超时 3 秒 · 一次最多 64 个端口'),
      // Side panel is narrow; hand the same target to the full toolbox tool.
      compact && o.onToToolbox && h('button', { class: 'btn', title: '在工具箱里用大窗口继续', onclick: () => o.onToToolbox!({ host: host.value.trim(), ports: ports.value, mode, sid }) }, '送到工具箱'));
    clear(out);
    if (mode === 'ping') {
      clear(out, kpi, chart, log);
      drawPing();
    }
  };

  const copyOut = async (text: string) => { if (!text) return; await navigator.clipboard.writeText(text); toast('已复制'); };

  host.addEventListener('keydown', (e) => { if (e.key === 'Enter') (btns.querySelector('.pri') as HTMLElement | null)?.click(); });
  ports.addEventListener('keydown', (e) => { if (e.key === 'Enter') (btns.querySelector('.pri') as HTMLElement | null)?.click(); });

  const root = h('div', { class: `np ${compact ? 'np-compact' : ''}` }, fromBar, modeBar, inputBar, err, out);
  // Stop the ping loop when the view goes away (tab closed, panel switched).
  const watch = setInterval(() => { if (!root.isConnected) { stopFlag = true; clearInterval(watch); } }, 2000);

  // Load the SSH sessions we can probe from; refresh while the view is open.
  const loadSources = async () => {
    try {
      const list = await call<Source[]>('netSources');
      if (list.length === sources.length && list.every((s, i) => s.sid === sources[i].sid)) return;
      sources = list;
      if (sid && !list.some((s) => s.sid === sid)) { sid = ''; stop(); }
      drawFrom();
    } catch { /* ignore */ }
  };
  loadSources();
  const poll = setInterval(() => { if (!root.isConnected) return clearInterval(poll); loadSources(); }, 4000);

  draw();
  if (o.host && o.mode === 'port' && o.ports) setTimeout(runPorts, 60);
  return root;
}
