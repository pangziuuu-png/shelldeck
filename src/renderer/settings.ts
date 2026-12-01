/** UI preferences. Not secret, so stored in localStorage rather than the vault. */

export type ThemeMode = 'dark' | 'light' | 'system';

export const ACTIONS = {
  copy: '复制',
  paste: '粘贴',
  dupSession: '复制当前会话',
  toggleSync: '开关多会话同步',
  search: '终端内搜索',
  closeTab: '关闭标签',
  nextTab: '下一个标签',
  prevTab: '上一个标签',
  toggleSide: '收起 / 展开项目栏',
  findConn: '搜索连接 / 控制台',
} as const;
export type Action = keyof typeof ACTIONS;

export const DEFAULT_KEYS: Record<Action, string> = {
  copy: 'Ctrl+Shift+C',
  paste: 'Ctrl+Shift+V',
  dupSession: 'Ctrl+Shift+D',
  toggleSync: 'Ctrl+Shift+S',
  search: 'Ctrl+Shift+F',
  closeTab: 'Ctrl+W',
  nextTab: 'Ctrl+Tab',
  prevTab: 'Ctrl+Shift+Tab',
  toggleSide: 'Ctrl+B',
  // Ctrl+K is readline's kill-to-end-of-line in the terminal, so the default avoids it.
  // Global search (title bar). Ctrl+H chosen by the user 2026-11-30; it replaces the terminal's
  // Ctrl+H = backspace (the Backspace key itself is unaffected).
  findConn: 'Ctrl+H',
};

export interface Settings {
  theme: ThemeMode;
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  copyOnSelect: boolean;
  rightClick: 'paste' | 'menu';
  autoReconnect: boolean;
  /** Auto-save terminal output of every SSH session to a log file. */
  autoLog: boolean;
  logDir: string;
  keys: Record<Action, string>;
  /** Stored background image name (main/appearance.ts), '' = none. */
  bgImage: string;
  /** How visible the image is, 5..60 (%); panels get 100 - this as opacity. */
  bgShow: number;
  bgBlur: number;
  bgFit: 'cover' | 'contain' | 'tile';
  /** Let the image show through terminals too (off by default for readability). */
  bgTerm: boolean;
  /** Lock screen picture (stored name, 'lk-…'), '' = theme-coloured backdrop. */
  lockBg: string;
  /** Auto-lock: never, when Windows locks, or after autoLockMin minutes without input. */
  autoLock: 'off' | 'os' | 'idle';
  autoLockMin: number;
}

const DEFAULTS: Settings = {
  theme: 'dark',
  fontFamily: 'Consolas, "Cascadia Mono", "Microsoft YaHei", monospace',
  fontSize: 14,
  lineHeight: 1.2,
  copyOnSelect: true,
  rightClick: 'paste',
  autoReconnect: true,
  autoLog: false,
  logDir: '',
  keys: { ...DEFAULT_KEYS },
  bgImage: '',
  bgShow: 28,
  bgBlur: 0,
  bgFit: 'cover',
  bgTerm: false,
  lockBg: '',
  // User decision 2026-12-01: lock together with the computer by default.
  autoLock: 'os',
  autoLockMin: 10,
};

const KEY = 'sd.settings';
let cur: Settings = load();
const subs: ((s: Settings) => void)[] = [];

function load(): Settings {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    // The old default search key moves to the new default; a key the user set themselves stays.
    if (raw.keys?.findConn === 'Ctrl+Shift+K') delete raw.keys.findConn;
    return { ...DEFAULTS, ...raw, keys: { ...DEFAULT_KEYS, ...(raw.keys ?? {}) } };
  } catch {
    return { ...DEFAULTS, keys: { ...DEFAULT_KEYS } };
  }
}

export function settings(): Settings {
  return cur;
}

export function update(patch: Partial<Settings>) {
  cur = { ...cur, ...patch, keys: { ...cur.keys, ...(patch.keys ?? {}) } };
  localStorage.setItem(KEY, JSON.stringify(cur));
  applyTheme();
  for (const f of subs) f(cur);
}

export function onSettings(f: (s: Settings) => void) {
  subs.push(f);
}

/** Canonical "Ctrl+Shift+X" string for a keyboard event, or '' for bare modifiers. */
export function comboOf(e: KeyboardEvent): string {
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return '';
  const parts: string[] = [];
  if (e.ctrlKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  if (e.metaKey) parts.push('Meta');
  let k = e.code.startsWith('Key') ? e.code.slice(3) : e.code.startsWith('Digit') ? e.code.slice(5) : e.key;
  if (k === ' ') k = 'Space';
  if (k.length === 1) k = k.toUpperCase();
  parts.push(k);
  return parts.join('+');
}

export function matches(e: KeyboardEvent, action: Action): boolean {
  const want = cur.keys[action];
  return !!want && comboOf(e) === want;
}

/** Actions whose binding equals `combo`, excluding `except`. */
export function conflicts(combo: string, except?: Action): Action[] {
  return (Object.keys(cur.keys) as Action[]).filter((a) => a !== except && cur.keys[a] === combo);
}

/** Combos the terminal must keep for itself; binding them would break the shell. */
export const RESERVED = new Set(['Ctrl+C', 'Ctrl+D', 'Ctrl+Z', 'Ctrl+L', 'Ctrl+R', 'Ctrl+A', 'Ctrl+E', 'Ctrl+U', 'Ctrl+K']);

const mq = window.matchMedia('(prefers-color-scheme: light)');
mq.addEventListener('change', () => cur.theme === 'system' && applyTheme());

export function effectiveTheme(): 'dark' | 'light' {
  return cur.theme === 'system' ? (mq.matches ? 'light' : 'dark') : cur.theme;
}

export function applyTheme() {
  document.documentElement.dataset.theme = effectiveTheme();
  applyBackground();
}

// ---------------- background image ----------------
/** Surface colours made translucent when a background image is set. */
const SURFACES = ['--bg', '--bg-1', '--bg-2', '--bg-3', '--bg-4', '--bg-deep', '--bg-term', '--status-bg'];
let bgUrl = '';
let bgLoaded = '';
let bgEl: HTMLElement | null = null;
let tintEl: HTMLElement | null = null;
/** Extra opacity (%) surfaces add on top of the shared tint. */
const LAYER = 30;

/** Panel opacity for the current setting (0..1). */
export function panelAlpha() {
  return cur.bgImage && bgUrl ? 1 - Math.min(60, Math.max(5, cur.bgShow)) / 100 : 1;
}

function applyBackground() {
  const root = document.documentElement;
  const want = cur.bgImage;
  if (want && want !== bgLoaded) {
    bgLoaded = want;
    window.sd?.bg?.read(want).then((u) => {
      if (cur.bgImage !== want) return;
      bgUrl = u ?? '';
      applyBackground();
      for (const f of subs) f(cur);
    }).catch(() => {});
  }
  if (!want) { bgUrl = ''; bgLoaded = ''; }
  for (const v of SURFACES) { root.style.removeProperty(v); root.style.removeProperty(`--solid${v.slice(1)}`); }
  root.classList.toggle('has-bg', !!(want && bgUrl));
  root.classList.toggle("bg-term", !!(want && bgUrl && cur.bgTerm));
  if (!want || !bgUrl) { bgEl?.remove(); tintEl?.remove(); bgEl = tintEl = null; return; }
  // One tint layer over the image gives every page the same base (many pages have no background of
  // their own and used to inherit body's). Surfaces then add a light extra layer on top, so bars,
  // sidebars and cards stay a bit more solid than the content area. --bg itself becomes transparent
  // to avoid doubling the tint where a pane sets background:var(--bg).
  const cs = getComputedStyle(root);
  for (const v of SURFACES) {
    const base = cs.getPropertyValue(v).trim();
    if (!base) continue;
    root.style.setProperty(`--solid${v.slice(1)}`, base);
    root.style.setProperty(v, v === '--bg' ? 'transparent' : `color-mix(in srgb, ${base} ${LAYER}%, transparent)`);
  }
  if (!bgEl) {
    bgEl = document.createElement('div');
    bgEl.id = 'sd-bg';
    bgEl.setAttribute('aria-hidden', 'true');
    tintEl = document.createElement('div');
    tintEl.id = 'sd-tint';
    tintEl.setAttribute('aria-hidden', 'true');
    document.body.prepend(bgEl, tintEl);
  }
  tintEl!.style.background = `color-mix(in srgb, ${cs.getPropertyValue('--solid-bg').trim() || '#000'} ${Math.round(panelAlpha() * 100)}%, transparent)`;
  const fit = cur.bgFit;
  Object.assign(bgEl.style, {
    backgroundImage: `url("${bgUrl}")`,
    backgroundSize: fit === 'tile' ? 'auto' : fit,
    backgroundRepeat: fit === 'tile' ? 'repeat' : 'no-repeat',
    backgroundPosition: 'center',
    filter: cur.bgBlur ? `blur(${cur.bgBlur}px)` : '',
    inset: cur.bgBlur ? `-${cur.bgBlur * 2}px` : '0',
  });
}

/** True when terminals should be transparent too. */
export function termSeeThrough() {
  return !!(cur.bgImage && bgUrl && cur.bgTerm);
}

/** xterm color theme for the current UI theme. */
export function termTheme() {
  const t = baseTermTheme();
  if (!termSeeThrough()) return t;
  // xterm needs an rgba background (with allowTransparency) to let the image through.
  const hex = t.background.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return { ...t, background: `rgba(${r},${g},${b},${(LAYER / 100).toFixed(2)})` };
}

function baseTermTheme() {
  return effectiveTheme() === 'light'
    ? { background: '#ffffff', foreground: '#24292f', cursor: '#1a7f4b', cursorAccent: '#ffffff', selectionBackground: '#b6e3ff', black: '#24292f', red: '#cf222e', green: '#1a7f4b', yellow: '#9a6700', blue: '#0969da', magenta: '#8250df', cyan: '#1b7c83', white: '#6e7781', brightBlack: '#57606a', brightRed: '#a40e26', brightGreen: '#116329', brightYellow: '#7d4e00', brightBlue: '#0550ae', brightMagenta: '#6639ba', brightCyan: '#1b7c83', brightWhite: '#8c959f' }
    : { background: '#0b0d11', foreground: '#c9d1d9', cursor: '#4cc38a', selectionBackground: '#2a4a3a', green: '#4cc38a', blue: '#5aa9ff', yellow: '#e0a84a', red: '#ef6b6b' };
}

applyTheme();
