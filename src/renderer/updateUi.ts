import { h, clear, toast, modal, type UpdateInfoT, type UpdateStateT, type UpdateOffer } from './util';

/**
 * Update UI (design/v23-update.html):
 * - title-bar pill: 有新版本 / 下载中 x% / 可以升级 / 需要升级
 * - bottom-right card for available / downloading / downloaded (installed and portable variants)
 * - non-closable dialog for a mandatory update
 * State comes from the main process ('update:state'); this module only renders and forwards clicks.
 */
let state: UpdateStateT = { phase: 'idle' };
let info: UpdateInfoT | undefined;
let pill: HTMLElement | null = null;
let card: HTMLElement | null = null;
let cardHidden = false;
let mandatoryOpen = false;
const subs = new Set<(s: UpdateStateT, i?: UpdateInfoT) => void>();
export const onUpdate = (f: (s: UpdateStateT, i?: UpdateInfoT) => void) => { subs.add(f); return () => subs.delete(f); };
export const updateInfo = () => info;
export const updateState = () => state;

const mb = (n: number) => `${(n / 1048576).toFixed(1)} MB`;
const notesEl = (o: UpdateOffer) => h('div', { class: 'up-notes' }, o.notes ? o.notes.split('\n').map((l) => h('div', null, l)) : h('span', { class: 'd' }, '（没有填写更新说明）'));

export async function initUpdateUi(titleBar: HTMLElement) {
  pill = h('span', { class: 'up-pill', style: { display: 'none' }, onclick: () => { cardHidden = false; render(); } });
  titleBar.append(pill);
  window.sd.on('update:state', (s: UpdateStateT) => { state = s; if (s.phase === 'available') cardHidden = false; render(); });
  try { info = await window.sd.update.info(); state = info.state; } catch { /* old preload in tests */ }
  render();
  // This start moved the data from the old portable folder (main/datadir.ts): say so once.
  const moved = (info as any)?.migratedFrom as string | undefined;
  if (moved) {
    modal('数据位置已统一', h('div', { style: { lineHeight: '1.8', fontSize: '13px' } },
      h('div', null, '安装版和便携版现在使用同一个数据位置，升级、换版本都不会再「丢数据」。'),
      h('div', { class: 'd', style: { marginTop: '8px' } }, '已从'), h('div', { class: 'mono', style: { wordBreak: 'break-all' } }, moved),
      h('div', { class: 'd' }, '复制到'), h('div', { class: 'mono', style: { wordBreak: 'break-all' } }, (info as any).dataDir),
      h('div', { class: 'd', style: { marginTop: '8px' } }, '原来的文件夹保留作为备份，里面放了一个「已迁移-MOVED.txt」说明。')),
      [{ label: '知道了', kind: 'pri' }], 520);
  }
}

export async function refreshInfo() { info = await window.sd.update.info(); state = info.state; render(); return info; }

function render() {
  for (const f of subs) f(state, info);
  if (!pill) return;
  const s = state;
  const offer = 'info' in s ? s.info : undefined;
  // Pill
  const pillText = s.phase === 'available' ? (offer!.mandatory ? '需要升级' : `有新版本 ${offer!.version}`)
    : s.phase === 'downloading' ? `下载中 ${Math.floor(s.percent)}%`
      : s.phase === 'downloaded' ? (offer!.portable ? `新版 ${offer!.version} 已下载` : `可以升级到 ${offer!.version}`)
        : s.phase === 'error' && offer ? '升级出错' : '';
  pill.style.display = pillText ? '' : 'none';
  pill.className = `up-pill ${offer?.mandatory || s.phase === 'error' ? 'warn' : ''}`;
  clear(pill, h('i'), pillText);
  // Mandatory: blocking dialog until downloaded (then it asks to restart).
  if (offer?.mandatory && !mandatoryOpen && s.phase !== 'downloaded') { mandatoryDialog(offer); return; }
  if (offer?.mandatory) { if (s.phase === 'downloaded') restartPrompt(offer, true); return; }
  // Card
  if (cardHidden || !offer || s.phase === 'checking' || s.phase === 'none' || s.phase === 'idle') { card?.remove(); card = null; return; }
  const body = cardBody(s, offer);
  if (!body) { card?.remove(); card = null; return; }
  if (!card) { card = h('div', { class: 'up-card', role: 'dialog' }); document.body.append(card); }
  clear(card, body);
}

function cardBody(s: UpdateStateT, o: UpdateOffer): Node[] | null {
  const close = (label = '✕') => h('span', { class: 'x', title: '关闭', onclick: () => { cardHidden = true; render(); } }, label);
  if (s.phase === 'available') return [
    h('h4', null, o.portable ? `有新版本 ${o.version}（便携版）` : `有新版本 ${o.version}`, close()),
    h('div', { class: 'up-sub' }, o.portable ? '便携版不能自动替换，下载新的 exe 后换着用就行' : `当前 ${info?.version ?? ''} · 安装包 ${mb(o.size)}（增量下载会更小）`),
    notesEl(o),
    h('div', { class: 'up-acts' },
      h('button', { class: 'btn ghost', onclick: () => window.sd.update.skip(o.version) }, '跳过这个版本'),
      h('button', { class: 'btn', onclick: () => { cardHidden = true; render(); } }, '稍后'),
      h('button', { class: 'btn pri', onclick: () => window.sd.update.download() }, o.portable ? '下载新版' : '下载')),
  ];
  if (s.phase === 'downloading') return [
    h('h4', null, `正在下载 ${o.version}`, close('—')),
    h('div', { class: 'up-prog' }, h('b', { style: { width: `${Math.min(100, s.percent).toFixed(1)}%` } })),
    h('div', { class: 'up-pmeta' }, h('span', null, `${mb(s.transferred)} / ${mb(s.total || o.size)}`),
      h('span', null, s.bytesPerSecond ? `${mb(s.bytesPerSecond)}/s · 剩 ${Math.max(1, Math.round(((s.total || o.size) - s.transferred) / s.bytesPerSecond))} 秒` : '')),
    h('div', { class: 'up-acts' }, o.portable && h('button', { class: 'btn', onclick: () => window.sd.update.cancel() }, '取消'),
      h('button', { class: 'btn', onclick: () => { cardHidden = true; render(); } }, '后台下载')),
  ];
  if (s.phase === 'downloaded') {
    if (o.portable) return [
      h('h4', null, h('span', { class: 'ok' }, '✓ '), `${o.version} 已下载并校验`, close()),
      h('div', { class: 'up-sub', 'data-busy': '' }, '点下面这个就会自动关掉当前版本、打开新版本，数据和快捷方式都不变，大约 5 秒。'),
      h('div', { class: 'up-acts' },
        h('button', { class: 'btn', onclick: () => window.sd.update.showFile() }, '打开所在文件夹'),
        h('button', { class: 'btn pri', onclick: () => restartPrompt(o, false) }, '立即重启到新版')),
    ];
    return [
      h('h4', null, h('span', { class: 'ok' }, '✓ '), `${o.version} 已下载并校验`, close()),
      h('div', { class: 'up-sub', 'data-busy': '' }, '重启后完成升级，大约 10 秒。'),
      h('div', { class: 'up-acts' },
        h('button', { class: 'btn', onclick: () => { cardHidden = true; render(); toast('关闭 ShellDeck 时会自动安装', 'ok'); } }, '关闭软件时再装'),
        h('button', { class: 'btn pri', onclick: () => restartPrompt(o, false) }, '立即重启升级')),
    ];
  }
  if (s.phase === 'error') return [
    h('h4', null, '升级出错', close()),
    h('div', { class: 'up-sub bad' }, s.error),
    h('div', { class: 'up-acts' }, h('button', { class: 'btn pri', onclick: () => window.sd.update.download() }, '重试')),
  ];
  return null;
}

/** Confirm restart; warns about sessions / transfers that would be cut. */
let restartOpen = false;
async function restartPrompt(o: UpdateOffer, forced: boolean) {
  if (restartOpen) return;
  restartOpen = true;
  try { await restartDialog(o, forced); } finally { restartOpen = false; }
}
async function restartDialog(o: UpdateOffer, forced: boolean) {
  const b = await window.sd.update.busy().catch(() => ({ sessions: 0, transfers: 0 }));
  const busy = b.sessions || b.transfers;
  const label = o.portable ? '立即重启到新版' : '立即重启升级';
  const ok = await modal<boolean>(forced ? `升级到 ${o.version}` : `${o.portable ? '重启到' : '重启升级到'} ${o.version}？`, h('div', { class: forced ? 'up-forced-body' : '' },
    busy ? h('div', { class: 'up-warn' }, `⚠ 现在有 ${b.sessions} 个连接${b.transfers ? `、${b.transfers} 个文件传输` : ''}进行中，重启会断开。`) : null,
    h('div', null, o.portable
      ? '新版本会放到当前 exe 的位置（桌面快捷方式不用改），然后自动打开，大约 5 秒。旧版本会留一份 .old.exe，下次升级时自动删掉。'
      : '软件会关闭、静默安装新版本并自动重新打开，大约 10 秒。'),
    forced && h('div', { class: 'd', style: { marginTop: '6px' } }, '这个版本是必须升级的。')),
  forced ? [{ label, kind: 'pri', value: true }] : [{ label: '取消' }, { label, kind: 'pri', value: true }], 440);
  if (!ok) {
    // Mandatory: closing it isn't an option, so ask again (next tick, so the mask is gone first).
    if (forced) setTimeout(() => restartDialog(o, true), 0);
    return;
  }
  if (o.portable) {
    const r = await window.sd.update.restartPortable();
    // Couldn't swap the exe (read-only folder, file in use): fall back to doing it by hand.
    if (!r?.ok) {
      toast(r?.error ?? '切换到新版本失败', 'err');
      manualPortable(o, r?.error);
      if (forced) setTimeout(() => restartDialog(o, true), 0);
    }
    return;
  }
  const started = await window.sd.update.install();
  if (!started) toast('安装没有启动，请重试', 'err');
}

/** Portable fallback: tell the user exactly what to do, and open the folder for them. */
function manualPortable(o: UpdateOffer, error?: string) {
  modal('请手动切换到新版本', h('div', null,
    error && h('div', { class: 'up-warn' }, error),
    h('div', null, `新版本 ${o.version} 已经下载好并校验过了，就在当前程序所在的文件夹里。`),
    h('div', { class: 'd', style: { marginTop: '6px', lineHeight: '1.8' } },
      '1. 关掉现在这个窗口和程序', h('br'),
      '2. 打开文件夹里新的那个 exe', h('br'),
      '3. 数据都在 ShellDeckData 文件夹里，新版本直接能用；确认没问题后旧的 exe 可以删掉'),
  ), [{ label: '关闭' }, { label: '打开所在文件夹', kind: 'pri', act: () => { window.sd.update.showFile(); return true; } }], 460);
}

/** Mandatory update: no close button, no Esc; download progress inside. */
function mandatoryDialog(o: UpdateOffer) {
  mandatoryOpen = true;
  const prog = h('b', { style: { width: '0%' } });
  const meta = h('span', null, mb(o.size));
  const btn = h('button', { class: 'btn pri', onclick: () => { btn.disabled = true; btn.textContent = '下载中…'; window.sd.update.download(); } }, o.portable ? '下载新版' : '下载并升级') as HTMLButtonElement;
  const errEl = h('div', { class: 'up-sub bad' });
  const mask = h('div', { class: 'mask up-force' }, h('div', { class: 'dlg', style: { width: '440px' } },
    h('div', { class: 'dlg-head' }, h('b', null, `需要升级到 ${o.version}`)),
    h('div', { class: 'dlg-body' },
      h('div', { class: 'up-warn' }, `⚠ 当前版本 ${info?.version ?? ''} 已停止支持${o.minVersion ? `，低于 ${o.minVersion} 的版本` : ''}必须升级后才能继续使用。`),
      h('b', { style: { color: 'var(--text-hi)' } }, `${o.version} 更新内容`), notesEl(o),
      h('div', { class: 'up-prog' }, prog), h('div', { class: 'up-pmeta' }, meta), errEl),
    h('div', { class: 'dlg-foot' }, btn)));
  document.body.append(mask);
  const off = onUpdate((s) => {
    if (s.phase === 'downloading') { prog.style.width = `${s.percent.toFixed(1)}%`; meta.textContent = `${mb(s.transferred)} / ${mb(s.total || o.size)}`; }
    if (s.phase === 'error') { errEl.textContent = s.error; btn.disabled = false; btn.textContent = '重试'; }
    // Downloaded: both builds now continue the same way (portable swaps its exe, installed runs the
    // installer), so hand over to the restart dialog instead of asking the user to do it by hand.
    if (s.phase === 'downloaded') { mask.remove(); off(); mandatoryOpen = false; restartPrompt(o, true); }
  });
}
