import { h, clear, toast, fmtTime, type UpdateInfoT } from './util';
import { refreshInfo, onUpdate } from './updateUi';

/**
 * Settings -> 升级与服务器 (design/v23-update.html, 图 3).
 * The server can be changed only after 测试连接; a self-signed server shows its fingerprint and is saved
 * only when the user clicks 信任并保存 (the main process re-probes and compares the fingerprint).
 */
const fpShort = (fp: string) => (fp.length > 30 ? `${fp.slice(0, 14)}…${fp.slice(-14)}` : fp);
const SOURCE = { user: '自己设置的', deploy: '部署配置文件（shelldeck.config.json）', builtin: '打包内置', none: '' } as const;

export function updateSection(redraw: () => void): HTMLElement {
  const el = h('div', { class: 'ups' }, h('div', { class: 'd' }, '加载中…'));
  let editing = false;
  let off: (() => void) | undefined;
  const paint = (i: UpdateInfoT) => {
    const c = i.config;
    const st = i.state;
    const status = st.phase === 'checking' ? h('span', { class: 'd' }, '正在检查…')
      : st.phase === 'none' ? h('span', { class: 'ok' }, `✓ 已是最新版本（${fmtTime(st.lastCheck)}）`)
        : st.phase === 'available' ? h('span', { class: 'ok' }, `有新版本 ${st.info.version}，右下角可以下载`)
          : st.phase === 'downloading' ? h('span', { class: 'd' }, `正在下载 ${st.info.version}：${Math.floor(st.percent)}%`)
            : st.phase === 'downloaded' ? h('span', { class: 'ok' }, `${st.info.version} 已下载${st.info.portable ? '' : '，重启后升级'}`)
              : st.phase === 'error' ? h('span', { class: 'bad' }, st.error)
                : st.phase === 'idle' && st.error ? h('span', { class: 'd' }, st.error) : null;
    const checkBtn = h('button', { class: 'btn pri', disabled: !c.server || st.phase === 'checking' || st.phase === 'downloading', onclick: async () => {
      try { paint(await window.sd.update.check()); } catch (e: any) { toast(e.message, 'err'); }
    } }, '检查更新');
    const ck = (label: string, on: boolean, f: (v: boolean) => void) => h('label', { class: 'ck-row' },
      h('input', { type: 'checkbox', checked: on, onchange: (e: Event) => f((e.target as HTMLInputElement).checked) }), label);
    clear(el,
      h('h3', null, '升级与服务器'),
      h('div', { class: 'sub' }, `当前版本 ${i.version}（${i.portable ? '便携版' : '安装版'}）`),
      h('div', { class: 'ups-row' }, checkBtn, status),
      h('div', { class: 'sec' }, '自动检查'),
      ck('启动时和每 4 小时检查一次', c.autoCheck, async (v) => { paint(await window.sd.update.prefs({ autoCheck: v })); }),
      ck('接收测试版（beta 渠道）', c.channel === 'beta', async (v) => { paint(await window.sd.update.prefs({ channel: v ? 'beta' : 'stable' })); }),
      h('div', { class: 'sec' }, '服务器'),
      editing ? editor(i) : [
        h('div', { class: 'ups-row' }, h('span', { class: 'ups-srv mono' }, c.server || '（未设置，不检查更新）'),
          c.server && st.phase !== 'error' && h('span', { class: 'pill-ok' }, st.phase === 'none' || st.phase === 'available' || st.phase === 'downloading' || st.phase === 'downloaded' ? '✓ 已连接' : '已配置')),
        h('div', { class: 'ups-kv' },
          c.server && [h('span', { class: 'k' }, '来源'), h('span', null, SOURCE[c.source])],
          c.server && [h('span', { class: 'k' }, '证书'), h('span', null, c.pins.length ? (c.source === 'builtin' ? '打包内置（自签，只信任这一张）' : '自签，已确认指纹') : '正式证书（按正常 HTTPS 校验）')],
          c.pins[0] && [h('span', { class: 'k' }, '指纹'), h('span', { class: 'mono fp', title: c.pins[0] }, `SHA256 ${fpShort(c.pins[0])}`)],
          [h('span', { class: 'k' }, '设备 ID'), h('span', { class: 'mono fp' }, `${c.deviceId}（匿名，只用于灰度和统计）`)]),
        h('div', { class: 'ups-row', style: { marginTop: '12px' } },
          h('button', { class: 'btn', onclick: () => { editing = true; paint(i); } }, '修改服务器…'),
          c.source === 'user' && h('button', { class: 'btn ghost', onclick: async () => { paint(await window.sd.update.resetServer()); toast('已恢复默认服务器'); } }, '恢复默认')),
        h('div', { class: 'hint' }, '地址为空或连不上时，只是不检查更新，其他功能照常用。升级包只从这里下载，只信任你确认过的服务器。'),
      ]);
  };

  /** Address input + 测试连接 + (self-signed) fingerprint confirmation. */
  const editor = (i: UpdateInfoT) => {
    const inp = h('input', { class: 'in mono', value: i.config.server, placeholder: 'https://172.16.28.99:8443', spellcheck: false, style: { width: '320px' } }) as HTMLInputElement;
    const result = h('div');
    let probed: { server: string; fingerprint: string; selfSigned: boolean } | null = null;
    const save = h('button', { class: 'btn pri', disabled: true, onclick: async () => {
      if (!probed) return;
      save.disabled = true;
      try { const ni = await window.sd.update.setServer(probed.server, probed.fingerprint); editing = false; paint(ni); toast('服务器已保存'); } catch (e: any) { toast(e.message, 'err'); save.disabled = false; }
    } }, '保存') as HTMLButtonElement;
    const test = h('button', { class: 'btn', onclick: async () => {
      probed = null; save.disabled = true; save.textContent = '保存';
      clear(result, h('div', { class: 'd' }, '正在连接…'));
      try {
        const r = await window.sd.update.probe(inp.value);
        if (!r.ok) { clear(result, h('div', { class: 'bad' }, `✕ ${r.error ?? '连不上'}`)); return; }
        probed = r;
        if (r.selfSigned) {
          clear(result, h('div', { class: 'ups-trust' }, '⚠ 这台服务器用的是自签证书，请和服务器管理员核对指纹一致后再信任：',
            h('div', { class: 'mono fp' }, `SHA256 ${r.fingerprint}`), '升级包会从这个地址下载，只信任你确认过的服务器。'));
          save.textContent = '信任并保存';
        } else clear(result, h('div', { class: 'ok' }, '✓ 连接正常，证书由正式机构签发'));
        save.disabled = false;
      } catch (e: any) { clear(result, h('div', { class: 'bad' }, `✕ ${e.message}`)); }
    } }, '测试连接');
    inp.addEventListener('input', () => { probed = null; save.disabled = true; clear(result); });
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') test.click(); });
    setTimeout(() => inp.focus(), 0);
    return [
      h('div', { class: 'ups-row' }, inp, test), result,
      h('div', { class: 'ups-row', style: { marginTop: '12px' } },
        h('button', { class: 'btn', onclick: () => { editing = false; paint(i); } }, '取消'), save,
        h('button', { class: 'btn ghost', title: '清空地址，不再检查更新', onclick: async () => { const ni = await window.sd.update.setServer('', ''); editing = false; paint(ni); toast('已关闭检查更新'); } }, '不使用服务器')),
    ];
  };

  refreshInfo().then((i) => {
    paint(i);
    // Live status while the page is open (skip while editing so typing isn't interrupted).
    let last = '';
    off = onUpdate((s, ni) => {
      if (!el.isConnected) { off?.(); return; }
      // Repaint only when the phase changes (not on every progress tick), and never while editing.
      const key = `${s.phase}:${'info' in s && s.info ? s.info.version : ''}`;
      if (editing || !ni || key === last) return;
      last = key;
      paint({ ...ni, state: s });
    });
  }).catch((e) => clear(el, h('div', { class: 'bad' }, e.message)));
  void redraw;
  return el;
}
