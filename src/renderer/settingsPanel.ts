import { h, clear, toast, call } from './util';
import { updateSection } from './updateSettings';
import { ACTIONS, Action, DEFAULT_KEYS, RESERVED, comboOf, conflicts, settings, update, ThemeMode, type Settings } from './settings';

const FONTS = [
  'Consolas, "Cascadia Mono", "Microsoft YaHei", monospace',
  '"Cascadia Mono", Consolas, "Microsoft YaHei", monospace',
  '"JetBrains Mono", Consolas, "Microsoft YaHei", monospace',
  '"Courier New", "Microsoft YaHei", monospace',
];

const fontLabel = (f: string) => f.split(',')[0].replace(/"/g, '');

/** Theme preview swatch mirroring each palette. */
function swatch(mode: ThemeMode) {
  const dark = { bg: '#0b0d11', side: '#14181e', line: '#232a34', fg: '#c9d1d9', g: '#4cc38a', b: '#5aa9ff' };
  const light = { bg: '#ffffff', side: '#f3f5f8', line: '#dde2e8', fg: '#24292f', g: '#1a7f4b', b: '#0b5cad' };
  if (mode === 'system') {
    return h('div', { class: 'pv', style: { background: `linear-gradient(90deg,${dark.bg} 50%,${light.bg} 50%)`, border: `1px solid ${dark.line}` } });
  }
  const p = mode === 'dark' ? dark : light;
  return h('div', { class: 'pv', style: { background: p.bg, border: `1px solid ${p.line}` } },
    h('div', { style: { background: p.side, borderRight: `1px solid ${p.line}` } }),
    h('div', { class: 't', style: { color: p.fg } }, h('span', { style: { color: p.g } }, 'deploy@app'), ':~$ ls', h('br'), h('span', { style: { color: p.b } }, 'logs releases')));
}

/** Background image: pick / replace / remove, visibility, blur, fit, terminal see-through. */
function bgSection(s: Settings, redraw: () => void) {
  const pvw = h('div', { class: 'pvw' }, s.bgImage ? '' : '未设置');
  if (s.bgImage) window.sd.bg.read(s.bgImage).then((u) => { if (u) pvw.style.backgroundImage = `url("${u}")`; else pvw.textContent = '图片丢失，请重新选择'; });
  const pick = async () => {
    const r = await window.sd.bg.pick();
    if (!r.ok) return toast(r.error ?? '选择失败', 'err');
    if (!r.value) return;
    update({ bgImage: r.value });
    redraw();
  };
  // Sliders update live; the label next to each shows the value.
  const slider = (label: string, key: 'bgShow' | 'bgBlur', min: number, max: number, unit: string) => {
    const v = h('span', { class: 'v' }, `${s[key]}${unit}`);
    const r = h('input', { type: 'range', min, max, value: s[key], disabled: !s.bgImage }) as HTMLInputElement;
    r.addEventListener('input', () => { v.textContent = `${r.value}${unit}`; update({ [key]: Number(r.value) } as Partial<Settings>); });
    return h('div', { class: 'bgr' }, h('span', null, label), r, v);
  };
  const fits: [Settings['bgFit'], string][] = [['cover', '铺满'], ['contain', '完整显示'], ['tile', '平铺']];
  return h('div', { class: 'bgset' },
    pvw,
    h('div', { class: 'ctl' },
      h('div', { class: 'bgr' },
        h('button', { class: 'btn pri', onclick: pick }, s.bgImage ? '更换图片' : '选择图片'),
        s.bgImage && h('button', { class: 'btn', onclick: async () => { update({ bgImage: '' }); await window.sd.bg.clear(); redraw(); } }, '移除'),
        h('span', { class: 'd', style: { fontSize: '11.5px', width: 'auto' } }, 'png / jpg / webp，最大 30 MB')),
      slider('显示程度', 'bgShow', 5, 60, '%'),
      slider('模糊', 'bgBlur', 0, 20, 'px'),
      h('div', { class: 'bgr' }, h('span', null, '方式'),
        fits.map(([k, l]) => h('label', null, h('input', { type: 'radio', name: 'bgfit', checked: s.bgFit === k, disabled: !s.bgImage, onchange: () => update({ bgFit: k }) }), ' ', l))),
      h('div', { class: 'bgr' }, h('span', null, '终端'),
        h('label', null, h('input', { type: 'checkbox', checked: s.bgTerm, disabled: !s.bgImage, onchange: (e: any) => update({ bgTerm: e.target.checked }) }), ' 终端里也透出背景（默认不透，命令输出更清楚）')),
      h('div', { class: 'd', style: { fontSize: '11.5px' } }, '主题配色不变；弹窗和菜单保持不透明。图片只存在本机，不会进项目导出包或局域网传输。')));
}

/**
 * Lock screen picture (2026-12-01): separate from the workbench background above. Without one, the
 * lock screen uses a soft theme-coloured backdrop that follows the 主题 setting (incl. 跟随系统).
 */
function lockBgSection(s: Settings, redraw: () => void) {
  const pvw = h('div', { class: 'pvw' }, s.lockBg ? '' : '未设置（使用主题配色）');
  if (s.lockBg) window.sd.bg.read(s.lockBg).then((u) => { if (u) pvw.style.backgroundImage = `url("${u}")`; else pvw.textContent = '图片丢失，请重新选择'; });
  const pick = async () => {
    const r = await window.sd.bg.pick('lk');
    if (!r.ok) return toast(r.error ?? '选择失败', 'err');
    if (!r.value) return;
    update({ lockBg: r.value });
    redraw();
  };
  return h('div', { class: 'bgset' },
    pvw,
    h('div', { class: 'ctl' },
      h('div', { class: 'bgr' },
        h('button', { class: 'btn pri', onclick: pick }, s.lockBg ? '更换图片' : '选择图片'),
        s.lockBg && h('button', { class: 'btn', onclick: async () => { update({ lockBg: '' }); await window.sd.bg.clear('lk'); redraw(); } }, '移除'),
        h('span', { class: 'd', style: { fontSize: '11.5px', width: 'auto' } }, 'png / jpg / webp，最大 30 MB')),
      h('div', { class: 'd', style: { fontSize: '11.5px' } }, '只用于锁屏界面，和上面的工作台背景图互不影响。锁屏上的文字会按图片自动加一层主题色遮罩，保证看得清。')));
}

export function settingsPanel(): HTMLElement {
  let section: 'look' | 'keys' | 'update' = 'look';
  let recording: Action | null = null;
  const nav = h('div', { class: 'set-nav' });
  const body = h('div', { class: 'set-body' });

  const drawNav = () =>
    clear(nav,
      h('div', { class: section === 'look' ? 'on' : '', onclick: () => { section = 'look'; draw(); } }, '外观与输入'),
      h('div', { class: section === 'keys' ? 'on' : '', onclick: () => { section = 'keys'; draw(); } }, '快捷键'),
      h('div', { class: section === 'update' ? 'on' : '', onclick: () => { section = 'update'; draw(); } }, '升级与服务器'));

  // Data directory, read once from the main process (same value the lock screen used to show).
  let dataDir = '';
  const dataDirEl = h('span', { class: 'd mono', style: { fontSize: '11.5px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: '1' } }, '…');
  call<{ dir: string }>('state').then((r) => { dataDir = r.dir; dataDirEl.textContent = dataDir; dataDirEl.title = dataDir; }).catch(() => undefined);

  const radio = <T extends string>(name: string, value: T, cur: T, label: string, onPick: (v: T) => void) =>
    h('label', null, h('input', { type: 'radio', name, checked: value === cur, onchange: () => onPick(value) }), label);

  const look = () => {
    const s = settings();
    return [
      h('h3', null, '外观与输入'), h('div', { class: 'sub' }, '修改后立即生效，自动保存'),
      h('div', { class: 'sec' }, '主题'),
      h('div', { class: 'themes' },
        ([['dark', '暗色'], ['light', '亮色'], ['system', '跟随系统']] as [ThemeMode, string][]).map(([m, l]) =>
          h('div', { class: `th ${s.theme === m ? 'on' : ''}`, onclick: () => { update({ theme: m }); draw(); } },
            swatch(m), h('div', { class: 'l' }, h('input', { type: 'radio', checked: s.theme === m, style: { accentColor: 'var(--accent-strong)' } }), l)))),
      h('div', { class: 'sec' }, '背景图'),
      bgSection(s, draw),
      h('div', { class: 'sec' }, '锁屏背景图'),
      lockBgSection(s, draw),
      h('div', { class: 'sec' }, '终端字体'),
      h('div', { style: { display: 'flex', gap: '12px', marginBottom: '24px', flexWrap: 'wrap' } },
        h('select', { class: 'in', style: { width: '280px' }, onchange: (e: any) => update({ fontFamily: e.target.value }) },
          FONTS.map((f) => h('option', { value: f, selected: f === s.fontFamily ? true : undefined }, fontLabel(f)))),
        h('select', { class: 'in', style: { width: '120px' }, onchange: (e: any) => update({ fontSize: Number(e.target.value) }) },
          [11, 12, 13, 14, 15, 16, 18, 20, 22].map((n) => h('option', { value: n, selected: n === s.fontSize ? true : undefined }, `字号 ${n}`))),
        h('select', { class: 'in', style: { width: '130px' }, onchange: (e: any) => update({ lineHeight: Number(e.target.value) }) },
          [1, 1.1, 1.2, 1.3, 1.5].map((n) => h('option', { value: n, selected: n === s.lineHeight ? true : undefined }, `行高 ${n}`)))),
      h('div', { class: 'sec' }, '鼠标行为'),
      h('div', { class: 'mouse' },
        h('div', { class: 'mc' }, h('b', null, '选中文字时'),
          radio('cos', 'yes', s.copyOnSelect ? 'yes' : 'no', '自动复制到剪贴板', () => update({ copyOnSelect: true })),
          radio('cos', 'no', s.copyOnSelect ? 'yes' : 'no', '不复制，需按快捷键', () => update({ copyOnSelect: false }))),
        h('div', { class: 'mc' }, h('b', null, '在终端里右键'),
          radio('rc', 'paste', s.rightClick, '直接粘贴', () => update({ rightClick: 'paste' })),
          radio('rc', 'menu', s.rightClick, '弹出菜单（复制 / 粘贴 / 搜索…）', () => update({ rightClick: 'menu' })))),
      h('div', { class: 'd', style: { fontSize: '12px' } }, '无论哪种设置，Ctrl+Insert 复制、Shift+Insert 粘贴都始终可用。'),
      h('div', { class: 'sec', style: { marginTop: '24px' } }, '连接与日志'),
      // Data directory (moved here from the lock screen, user request 2026-12-01).
      h('div', { class: 'mc', style: { marginBottom: '10px' } }, h('b', null, '数据目录'),
        h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', marginTop: '6px' } },
          dataDirEl,
          h('button', { class: 'btn', onclick: () => dataDir && window.sd.dlg.showItem(dataDir + '\\data.json') }, '打开目录'),
          h('button', { class: 'btn', onclick: () => dataDir && navigator.clipboard.writeText(dataDir).then(() => toast('已复制路径', 'ok')) }, '复制路径')),
        h('div', { class: 'd', style: { fontSize: '11.5px', marginTop: '4px' } }, '连接、命令库、历史和加密后的密码都存在这里；免安装版就在程序旁边，整个文件夹拷走就能带到别的电脑')),
      // Auto-lock (2026-12-01; default 电脑锁屏时一起锁定 by user decision).
      h('div', { class: 'mc', style: { marginBottom: '10px' } }, h('b', null, '自动锁定'),
        radio('alk', 'off', s.autoLock, '不自动锁定，只在点左下角锁按钮时锁定', () => { update({ autoLock: 'off' }); draw(); }),
        radio('alk', 'os', s.autoLock, '电脑锁屏时一起锁定（Win+L、屏保锁屏、合盖）', () => { update({ autoLock: 'os' }); draw(); }),
        h('label', null, h('input', { type: 'radio', name: 'alk', checked: s.autoLock === 'idle', onchange: () => { update({ autoLock: 'idle' }); draw(); } }), '空闲 ',
          h('select', { class: 'in', style: { width: '80px', padding: '2px 6px', margin: '0 4px' }, disabled: s.autoLock !== 'idle', onchange: (e: any) => update({ autoLockMin: Number(e.target.value) }) },
            [5, 10, 30, 60].map((n) => h('option', { value: n, selected: n === s.autoLockMin ? true : undefined }, `${n}`))),
          ' 分钟后锁定（电脑上没有任何键盘鼠标操作）'),
        h('div', { class: 'd', style: { fontSize: '11.5px', marginTop: '4px' } }, '锁定会断开所有 SSH、数据库连接和端口转发，正在跑的命令和传输会中断。')),
      h('div', { class: 'mouse' },
        h('div', { class: 'mc' }, h('b', null, '断线自动重连'),
          h('label', null, h('input', { type: 'checkbox', checked: s.autoReconnect, onchange: (e: any) => update({ autoReconnect: e.target.checked }) }), '网络断开后自动重连，并回到原来的目录'),
          h('div', { class: 'd', style: { fontSize: '11.5px', marginTop: '4px' } }, '间隔 2、4、8 … 秒逐步拉长，最多重试 10 次；等待时按任意键立即重连')),
        h('div', { class: 'mc' }, h('b', null, '会话日志'),
          h('label', null, h('input', { type: 'checkbox', checked: s.autoLog, onchange: (e: any) => update({ autoLog: e.target.checked }) }), '所有 SSH 会话自动保存日志'),
          h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', marginTop: '6px' } },
            h('span', { class: 'd mono', style: { fontSize: '11.5px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: '1' }, title: s.logDir || '默认' }, s.logDir || '默认：程序数据目录旁的 logs 文件夹'),
            h('button', { class: 'btn', onclick: async () => { const d = await window.sd.dlg.saveDir(); if (d) { update({ logDir: d }); draw(); } } }, '选择目录'),
            s.logDir && h('button', { class: 'btn', onclick: () => { update({ logDir: '' }); draw(); } }, '恢复默认')),
          h('div', { class: 'd', style: { fontSize: '11.5px', marginTop: '4px' } }, '未开启时，也可在终端工具栏点「● 录制」单独记录某个会话'))),
    ];
  };

  const keys = () => {
    const s = settings();
    return [
      h('h3', null, '快捷键'), h('div', { class: 'sub' }, '点击一行，按下新的组合键即可修改。Esc 取消，Backspace 清除。'),
      h('div', { class: 'card', style: { overflow: 'hidden' } }, h('table', { class: 'keys-tbl' },
        h('tr', null, h('th', { style: { width: '240px' } }, '操作'), h('th', null, '快捷键'), h('th', { style: { width: '110px' } }, '')),
        (Object.keys(ACTIONS) as Action[]).map((a) => {
          const combo = s.keys[a];
          const clash = combo ? conflicts(combo, a) : [];
          return h('tr', { class: recording === a ? 'rec-row' : '', onclick: () => { recording = a; draw(); } },
            h('td', null, ACTIONS[a]),
            h('td', null,
              recording === a
                ? h('span', { class: 'rec' }, '请按下新的快捷键…')
                : combo ? combo.split('+').map((k) => h('kbd', { class: 'k' }, k)) : h('span', { class: 'd' }, '未设置'),
              clash.length > 0 && h('span', { class: 'conf' }, `⚠ 与「${clash.map((c) => ACTIONS[c]).join('、')}」冲突`)),
            h('td', null, recording === a
              ? h('span', { class: 'd' }, 'Esc 取消')
              : combo !== DEFAULT_KEYS[a] && h('span', { class: 'link', onclick: (e: Event) => { e.stopPropagation(); update({ keys: { [a]: DEFAULT_KEYS[a] } as any }); draw(); } }, '恢复默认')));
        }))),
      h('div', { style: { marginTop: '14px', display: 'flex', gap: '8px' } },
        h('button', { class: 'btn', onclick: () => { update({ keys: { ...DEFAULT_KEYS } }); draw(); toast('已恢复全部默认快捷键', 'ok'); } }, '全部恢复默认')),
    ];
  };

  const draw = () => {
    drawNav();
    clear(body, section === 'look' ? look() : section === 'keys' ? keys() : updateSection(draw));
  };

  // Capture keys while recording. Registered once; checks `recording`.
  window.addEventListener('keydown', (e) => {
    if (!recording || !document.body.contains(body)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') { recording = null; draw(); return; }
    if (e.key === 'Backspace' || e.key === 'Delete') { update({ keys: { [recording]: '' } as any }); recording = null; draw(); return; }
    const combo = comboOf(e);
    if (!combo) return; // bare modifier, keep waiting
    if (!combo.includes('+')) { toast('请使用组合键，例如 Ctrl+Shift+某键', 'err'); return; }
    if (RESERVED.has(combo)) { toast(`${combo} 是终端常用键（如中断、清屏），不能占用`, 'err'); return; }
    update({ keys: { [recording]: combo } as any });
    recording = null;
    draw();
  }, true);

  draw();
  return h('div', { class: 'pane set-pane' }, nav, body);
}
