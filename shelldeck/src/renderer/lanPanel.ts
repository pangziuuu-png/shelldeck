import { h, clear, call, toast } from './util';

interface Status {
  running: boolean; port: number; code: string; saveDir: string; stopAt: number; fails: number; sending: boolean;
  addrs: { ip: string; iface: string }[];
  lastTarget?: { ip: string; port: number };
  received: { name: string; first: string; from: string; total: number; at: number; kind: 'files' | 'pack' }[];
}
interface Offer { id: string; from: { name: string; host: string; ip: string }; files: { rel: string; size: number }[]; total: number; kind: 'files' | 'pack' }
interface SendItem { path: string; name: string; folder: boolean; files: number; size: number }

export function fmtSize(n: number) {
  if (n < 1024) return `${n} B`;
  const u = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024, i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${u[i]}`;
}
const fmtEta = (s: number) => (s < 60 ? `${Math.ceil(s)} 秒` : s < 3600 ? `${Math.ceil(s / 60)} 分钟` : `${(s / 3600).toFixed(1)} 小时`);
/** Friendlier labels for common Windows interface names. */
const ifaceLabel = (n: string) => (/vpn|tap|tun|wireguard|openvpn|anyconnect|forti/i.test(n) ? 'VPN' : /wi-?fi|wlan|无线/i.test(n) ? '无线' : /以太网|ethernet|eth/i.test(n) ? '以太网' : n);

export function lanPanel(): HTMLElement {
  let st: Status | undefined;
  let offers: Offer[] = [];
  let recvProg: { done: number; total: number; file: string; bps: number } | undefined;
  let sendProg: { done: number; total: number; file: string; bps: number } | undefined;
  let sendState: 'idle' | 'connecting' | 'waiting' | 'sending' = 'idle';
  let sendMsg: { kind: 'ok' | 'err'; text: string } | undefined;
  let recvMsg: string | undefined;
  let items: SendItem[] = [];
  let mode: 'files' | 'pack' = 'files';

  const portIn = h('input', { class: 'in mono', style: { width: '110px' } }) as HTMLInputElement;
  const ip = h('input', { class: 'in mono', placeholder: '如 192.168.1.40' }) as HTMLInputElement;
  const tport = h('input', { class: 'in mono' }) as HTMLInputElement;
  const code = h('input', { class: 'in mono', placeholder: '6 位数字', maxlength: 6, inputmode: 'numeric' }) as HTMLInputElement;
  code.oninput = () => { code.value = code.value.replace(/\D/g, '').slice(0, 6); };

  const recvEl = h('div', { class: 'lan-col' });
  const sendEl = h('div', { class: 'lan-col' });
  const root = h('div', { class: 'panel lan-panel' },
    h('div', { class: 'panel-h' }, h('b', null, '⇵ 局域网传输'), h('span', { class: 'd', style: { fontSize: '12px' } }, '点对点直连，加密传输，不经过任何服务器；不广播、不扫描')),
    h('div', { class: 'lan-two' }, recvEl, sendEl));

  /** Last receiver state that was actually drawn; the 1 s tick only redraws when this changes. */
  let drawnKey = '';
  const stateKey = (s: Status) => JSON.stringify([s.running, s.port, s.code, s.saveDir, s.fails, s.sending, s.addrs, s.received.length, s.received[0]?.at]);
  const refresh = async (force = true) => {
    st = await call<Status>('lanStatus');
    if (!portIn.value) portIn.value = String(st.port);
    if (!tport.value) tport.value = String(st.lastTarget?.port ?? 47321);
    if (!ip.value && st.lastTarget) ip.value = st.lastTarget.ip;
    if (force || stateKey(st) !== drawnKey) draw();
    else tickCountdown();
  };
  /** Update only the countdown text, so nothing else is rebuilt every second. */
  const tickCountdown = () => {
    const el = recvEl.querySelector('.lan-on');
    if (!el || !st?.running) return;
    const left = Math.max(0, Math.round((st.stopAt - Date.now()) / 1000));
    el.textContent = `● 接收中 · ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} 后自动关闭`;
  };

  // ---------- receive ----------
  const drawRecv = () => {
    if (!st) return;
    const s = st;
    const left = Math.max(0, Math.round((s.stopAt - Date.now()) / 1000));
    clear(recvEl,
      h('div', { class: 'lan-ct' }, '接收',
        s.running && h('span', { class: 'lan-on' }, `● 接收中 · ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} 后自动关闭`),
        h('span', { style: { marginLeft: 'auto' } }, s.running
          ? h('button', { class: 'btn dan', onclick: () => call('lanStop').then(refresh) }, '停止接收')
          : h('button', { class: 'btn pri', onclick: start }, '开启接收'))),
      h('div', { class: 'lan-cd' }, s.running ? '把下面的地址、端口和配对码告诉发送方（比如飞书发给他）。配对码用一次就换新的。' : '开启后才监听端口，10 分钟没动静、传完或者锁定软件会自动停止。第一次开启时 Windows 防火墙会问是否允许，点「允许」。'),
      h('div', { class: 'lan-card' }, h('div', { class: 'lan-kv' },
        h('span', { class: 'k' }, '本机地址'),
        h('div', { class: 'lan-ips' }, s.addrs.length ? s.addrs.map((a) => h('div', null, a.ip, h('small', null, ifaceLabel(a.iface)))) : h('span', { class: 'r' }, '没有可用的网卡')),
        h('span', { class: 'k' }, '端口'),
        s.running ? h('div', null, h('span', { class: 'lan-big' }, String(s.port))) : h('div', null, portIn, h('span', { class: 'd', style: { fontSize: '11.5px', marginLeft: '8px' } }, '默认 47321，被占用或被禁时换一个')),
        h('span', { class: 'k' }, '配对码'),
        s.running ? h('div', null, h('span', { class: 'lan-code' }, s.code),
          h('span', { class: 'lan-copy', onclick: copyInvite }, '⧉ 复制地址和码')) : h('div', { class: 'd' }, '开启后显示'),
        h('span', { class: 'k' }, '保存到'),
        h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', minWidth: '0' } },
          h('span', { class: 'in mono lan-dir', title: s.saveDir }, s.saveDir),
          h('button', { class: 'btn', disabled: s.running, title: s.running ? '先停止接收再改' : '', onclick: pickSave }, '更改…')))),
      offers.map((o) => h('div', { class: 'lan-card lan-req' },
        h('b', { class: 'hi' }, `${o.from.name || '对方'}（${o.from.host ? o.from.host + ' · ' : ''}${o.from.ip}）想发给你`),
        h('div', { class: 'lan-fl' }, summarizeOffer(o).map(([n, extra, size]) => h('div', null, n, h('span', { class: 'd' }, extra), h('span', null, size)))),
        h('div', { class: 'd', style: { fontSize: '11.5px' } }, `共 ${o.files.length} 个文件 · ${fmtSize(o.total)} · 保存到 ${s.saveDir}`),
        h('div', { style: { display: 'flex', gap: '8px', justifyContent: 'flex-end', marginTop: '8px' } },
          h('button', { class: 'btn', onclick: () => decide(o, false) }, '拒绝'),
          h('button', { class: 'btn pri', onclick: () => decide(o, true) }, '接收')))),
      recvProg && progressCard('正在接收', recvProg),
      recvMsg && h('div', { class: 'lan-msg err' }, recvMsg),
      h('div', { class: 'lan-lab' }, '最近收到'),
      s.received.length
        ? h('div', { class: 'lan-hist' }, s.received.slice(0, 8).map((r) => h('div', null,
            h('b', null, r.kind === 'pack' ? '📦 ' + r.name : r.name), h('span', null, `来自 ${r.from} · ${fmtSize(r.total)}`),
            h('span', { style: { marginLeft: 'auto' } }, new Date(r.at).toLocaleString()),
            h('span', { class: 'lan-copy', title: '打开所在文件夹', onclick: () => call('lanShowFile', r.first).catch((e) => toast(e.message, 'err')) }, '📂'))))
        : h('div', { class: 'd', style: { fontSize: '12px' } }, '还没有收到过文件'));
  };

  /** Group an offer's files by top-level folder for display. */
  function summarizeOffer(o: Offer): [string, string, string][] {
    const groups = new Map<string, { n: number; size: number; folder: boolean }>();
    for (const f of o.files) {
      const top = f.rel.split('/')[0];
      const g = groups.get(top) ?? { n: 0, size: 0, folder: f.rel.includes('/') };
      g.n++; g.size += f.size;
      groups.set(top, g);
    }
    return [...groups].slice(0, 8).map(([k, g]) => [g.folder ? `📁 ${k}\\` : k.endsWith('.sdpack') ? `📦 ${k}` : `📄 ${k}`, g.folder ? ` ${g.n} 个文件` : k.endsWith('.sdpack') ? ' 项目包' : '', fmtSize(g.size)]);
  }

  async function start() {
    recvMsg = undefined;
    try { st = await call<Status>('lanStart', Number(portIn.value), st!.saveDir); draw(); } catch (e: any) { recvMsg = e.message; draw(); }
  }
  async function pickSave() {
    const d = await call<string | null>('lanPickSaveDir');
    if (d && st) { st.saveDir = d; draw(); }
  }
  async function decide(o: Offer, accept: boolean) {
    offers = offers.filter((x) => x.id !== o.id);
    try { await call('lanDecide', o.id, accept); } catch (e: any) { toast(e.message, 'err'); }
    draw();
  }
  function copyInvite() {
    if (!st) return;
    const text = `ShellDeck 局域网传输\n地址：${st.addrs.map((a) => a.ip).join(' 或 ')}\n端口：${st.port}\n配对码：${st.code}`;
    navigator.clipboard.writeText(text).then(() => toast('已复制，可以直接粘贴到飞书', 'ok'));
  }

  // ---------- send ----------
  const drawSend = () => {
    const busy = sendState !== 'idle';
    const total = items.reduce((a, b) => a + b.size, 0), count = items.reduce((a, b) => a + b.files, 0);
    const dz = h('div', { class: 'lan-dz' },
      mode === 'files' ? ['把要发的', h('b', null, '文件'), '或', h('b', null, '文件夹'), '拖到这里，或 ',
        h('span', { class: 'lan-link', onclick: () => pick(false) }, '选择文件…'), ' ',
        h('span', { class: 'lan-link', onclick: () => pick(true) }, '选择文件夹…')]
        : ['把 ', h('b', null, '.sdpack'), ' 项目包拖到这里，或 ', h('span', { class: 'lan-link', onclick: () => pick(false) }, '选择项目包…'),
           h('div', { class: 'd', style: { fontSize: '11.5px', marginTop: '6px' } }, '也可以在导出项目时直接发送。项目包本身是加密的，对方导入时要输导出口令。')]);
    dz.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); dz.classList.add('drop'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('drop'));
    dz.addEventListener('drop', async (e) => {
      e.preventDefault(); e.stopPropagation(); dz.classList.remove('drop');
      const paths = [...(e.dataTransfer?.files ?? [])].map((f) => window.sd.pathOf(f)).filter(Boolean);
      if (paths.length) addItems(await call<SendItem[]>('lanDescribe', paths));
    });
    clear(sendEl,
      h('div', { class: 'lan-ct' }, '发送'),
      h('div', { class: 'lan-cd' }, '填对方屏幕上显示的地址、端口和配对码。'),
      h('div', { class: 'lan-row3' },
        h('div', null, h('div', { class: 'lan-lab' }, '对方 IP'), ip),
        h('div', null, h('div', { class: 'lan-lab' }, '端口'), tport),
        h('div', null, h('div', { class: 'lan-lab' }, '配对码'), code)),
      h('div', { class: 'lan-seg' },
        h('span', { class: mode === 'files' ? 'on' : '', onclick: () => { mode = 'files'; items = []; draw(); } }, '文件 / 文件夹'),
        h('span', { class: mode === 'pack' ? 'on' : '', onclick: () => { mode = 'pack'; items = []; draw(); } }, '项目包')),
      dz,
      items.length > 0 && h('div', { class: 'lan-fl' }, items.map((it, i) => h('div', null,
        `${it.folder ? '📁' : it.name.endsWith('.sdpack') ? '📦' : '📄'} ${it.name}${it.folder ? '\\' : ''}`,
        it.folder && h('span', { class: 'd' }, ` ${it.files} 个文件`),
        h('span', null, fmtSize(it.size)),
        !busy && h('span', { class: 'lan-x', title: '移除', onclick: () => { items.splice(i, 1); draw(); } }, '✕')))),
      h('div', { style: { display: 'flex', justifyContent: 'flex-end', marginTop: '12px' } },
        h('button', { class: 'btn pri', disabled: busy || !items.length, onclick: send },
          busy ? '发送中…' : items.length ? `发送 ${count} 个文件（${fmtSize(total)}）` : '发送')),
      sendState === 'connecting' && h('div', { class: 'lan-msg' }, `正在连接 ${ip.value}:${tport.value} 并配对…`),
      sendState === 'waiting' && h('div', { class: 'lan-msg' }, '已配对，等对方点「接收」…', h('span', { class: 'lan-link', style: { marginLeft: '10px' }, onclick: () => call('lanCancelSend') }, '取消')),
      sendState === 'sending' && sendProg && progressCard(`正在发送给 ${ip.value}`, sendProg, () => call('lanCancelSend')),
      sendMsg && h('div', { class: `lan-msg ${sendMsg.kind}` }, sendMsg.text));
  };

  function addItems(list: SendItem[]) {
    for (const it of list) {
      if (mode === 'pack' && (it.folder || !/\.sdpack$/i.test(it.name))) { toast(`${it.name} 不是项目包（.sdpack）`, 'err'); continue; }
      if (!items.some((x) => x.path === it.path)) items.push(it);
    }
    sendMsg = undefined;
    draw();
  }
  async function pick(folder: boolean) {
    try { addItems(await call<SendItem[]>('lanPickFiles', folder)); } catch (e: any) { toast(e.message, 'err'); }
  }
  async function send() {
    sendMsg = undefined;
    if (!ip.value.trim()) { sendMsg = { kind: 'err', text: '请填对方 IP' }; return draw(); }
    if (!/^\d{6}$/.test(code.value)) { sendMsg = { kind: 'err', text: '配对码是 6 位数字' }; return draw(); }
    sendState = 'connecting'; sendProg = undefined; draw();
    try {
      const r = await call<{ files: number; total: number }>('lanSend', { ip: ip.value.trim(), port: Number(tport.value), code: code.value, paths: items.map((x) => x.path), kind: mode });
      sendMsg = { kind: 'ok', text: `✓ 已发送 ${r.files} 个文件（${fmtSize(r.total)}），对方已确认收到` };
      items = [];
      code.value = ''; // single-use on the receiver side anyway
    } catch (e: any) {
      sendMsg = { kind: 'err', text: `发送失败：${e.message}` };
    }
    sendState = 'idle'; sendProg = undefined;
    draw();
  }

  function progressCard(title: string, p: { done: number; total: number; file: string; bps: number }, onCancel?: () => void) {
    const pct = p.total ? Math.floor((p.done / p.total) * 100) : 100;
    const eta = p.bps > 0 ? (p.total - p.done) / p.bps : 0;
    return h('div', { class: 'lan-card' },
      h('div', { style: { display: 'flex', fontSize: '12.5px' } }, h('b', { class: 'hi' }, title),
        h('span', { class: 'd', style: { marginLeft: 'auto' } }, `${pct}% · ${fmtSize(p.done)} / ${fmtSize(p.total)}` + (p.bps > 0 ? ` · ${fmtSize(p.bps)}/s · 剩 ${fmtEta(eta)}` : ''))),
      h('div', { class: 'lan-prog' }, h('i', { style: { width: `${pct}%` } })),
      h('div', { style: { display: 'flex', fontSize: '11.5px' }, class: 'd' }, p.file,
        onCancel && h('span', { class: 'lan-link r', style: { marginLeft: 'auto' }, onclick: onCancel }, '取消')));
  }

  /**
   * Redraw without losing what the user is doing: rebuilding a column detaches the inputs in it,
   * which drops focus and the caret. Remember the focused input and restore it after the rebuild.
   */
  const keepFocus = (fn: () => void) => {
    const a = document.activeElement as HTMLInputElement | null;
    const inPanel = a && root.contains(a) && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA');
    const sel = inPanel ? [a!.selectionStart, a!.selectionEnd] as const : undefined;
    fn();
    if (inPanel && a!.isConnected && document.activeElement !== a) {
      a!.focus({ preventScroll: true });
      if (sel && sel[0] !== null) try { a!.setSelectionRange(sel[0], sel[1]); } catch { /* number inputs */ }
    }
  };
  const draw = () => keepFocus(() => {
    drawRecv(); drawSend();
    if (st) drawnKey = stateKey(st);
  });
  /** Progress ticks only repaint the column that changed. */
  const drawOnly = (side: 'recv' | 'send') => keepFocus(() => (side === 'recv' ? drawRecv() : drawSend()));

  window.sd.on('lan:event', (ev: any) => {
    if (ev.t === 'offer') { offers.push(ev); recvMsg = undefined; toast(`${ev.from.name || ev.from.ip} 想发 ${ev.files.length} 个文件给你`, 'info'); }
    else if (ev.t === 'progress' && ev.dir === 'recv') { recvProg = ev; return drawOnly('recv'); }
    else if (ev.t === 'progress' && ev.dir === 'send') { sendState = 'sending'; sendProg = ev; return drawOnly('send'); }
    else if (ev.t === 'waiting') sendState = 'waiting';
    else if (ev.t === 'done') { recvProg = undefined; toast(`已收到 ${ev.files.length} 个文件，来自 ${ev.from}`, 'ok'); refresh(); return; }
    else if (ev.t === 'error') { if (ev.id) { offers = offers.filter((o) => o.id !== ev.id); recvProg = undefined; } recvMsg = ev.message; refresh(); return; }
    else if (ev.t === 'stopped') { offers = []; recvProg = undefined; recvMsg = ev.reason; refresh(); return; }
    draw();
  });
  // Every second: update the countdown text in place; full redraw only if the state changed
  // (e.g. the code rotated after a pairing).
  setInterval(() => { if (st?.running && root.isConnected) refresh(false).catch(() => undefined); }, 1000);
  refresh().catch((e) => toast(e.message, 'err'));
  return root;
}
