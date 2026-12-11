/** Mirrors main/updater.ts UpdateState + config (deviceId is shortened for display). */
export interface UpdateOffer { version: string; notes: string; mandatory: boolean; minVersion: string | null; size: number; portable: boolean; fileName?: string }
export type UpdateStateT =
  | { phase: 'idle'; lastCheck?: number; error?: string }
  | { phase: 'checking' }
  | { phase: 'none'; lastCheck: number }
  | { phase: 'available'; info: UpdateOffer }
  | { phase: 'downloading'; info: UpdateOffer; percent: number; transferred: number; total: number; bytesPerSecond: number }
  | { phase: 'downloaded'; info: UpdateOffer; file?: string }
  | { phase: 'error'; error: string; info?: UpdateOffer };
export interface UpdateInfoT {
  version: string; portable: boolean; state: UpdateStateT;
  config: { server: string; pins: string[]; channel: 'stable' | 'beta'; autoCheck: boolean; skipped?: string; deviceId: string; source: 'user' | 'deploy' | 'builtin' | 'none' };
  builtin: { server: string; pins: string[] };
}

export interface CallResult<T> {
  ok: boolean;
  value?: T;
  error?: string;
  guard?: { readOnly: boolean; reason?: string };
  /** The call needs this locked project's password first. */
  projectLocked?: string;
  /** openSession of a 每次连接时输入 connection without the password. */
  needPassword?: boolean;
}

declare global {
  interface Window {
    sd: {
      call: <T = any>(method: string, ...args: unknown[]) => Promise<CallResult<T>>;
      dlg: {
        openFiles: () => Promise<string[]>;
        openText: () => Promise<{ name: string; text: string } | null>;
        saveDir: () => Promise<string | null>;
        showItem: (p: string) => Promise<void>;
        openLocal: (url: string) => Promise<void>;
      };
      update: {
        info: () => Promise<UpdateInfoT>;
        check: () => Promise<UpdateInfoT>;
        download: () => Promise<boolean>;
        cancel: () => Promise<boolean>;
        skip: (v: string) => Promise<boolean>;
        busy: () => Promise<{ sessions: number; transfers: number }>;
        install: () => Promise<boolean>;
        /** Portable only: swap the exe and relaunch; { ok: false } means do it by hand. */
        restartPortable: () => Promise<{ ok: true } | { ok: false; error: string }>;
        showFile: () => Promise<boolean>;
        prefs: (p: { channel?: 'stable' | 'beta'; autoCheck?: boolean }) => Promise<UpdateInfoT>;
        probe: (server: string) => Promise<{ server: string; ok: boolean; fingerprint: string; selfSigned: boolean; error?: string }>;
        setServer: (server: string, fingerprint: string) => Promise<UpdateInfoT>;
        resetServer: () => Promise<UpdateInfoT>;
      };
      bg: {
        pick: (slot?: 'bg' | 'lk') => Promise<CallResult<string | null>>;
        read: (name: string) => Promise<string | null>;
        clear: (slot?: 'bg' | 'lk') => Promise<void>;
      };
      idleSeconds: () => Promise<number>;
      pathOf: (f: File) => string;
      on: (channel: string, fn: (...args: any[]) => void) => () => void;
    };
  }
}

export class ApiError extends Error {
  constructor(message: string, readonly guard?: CallResult<unknown>['guard']) {
    super(message);
  }
}

/**
 * Project lock / 每次连接时输入密码 (main/projectlock.ts). Set by main.ts: shows the password
 * prompt, resolves true once unlocked / with the password, false if the user cancels.
 */
let unlockPrompt: ((projectId: string) => Promise<boolean>) | undefined;
let connPasswordPrompt: ((connId: string) => Promise<string | undefined>) | undefined;
export function setLockPrompts(p: { project: (projectId: string) => Promise<boolean>; conn: (connId: string) => Promise<string | undefined> }) {
  unlockPrompt = p.project;
  connPasswordPrompt = p.conn;
}

export async function call<T = any>(method: string, ...args: unknown[]): Promise<T> {
  let r = await window.sd.call<T>(method, ...args);
  // A locked project: ask for its password once, then retry the same call.
  if (!r.ok && r.projectLocked && unlockPrompt && method !== 'unlockProject') {
    if (await unlockPrompt(r.projectLocked)) r = await window.sd.call<T>(method, ...args);
  }
  // A connection that asks for its password every time. The first argument is the connection id;
  // the password goes where that method expects it (openSession takes cols/rows in between).
  const PW_AT: Record<string, number> = { openSession: 3, jdOpen: 1 };
  if (!r.ok && r.needPassword && connPasswordPrompt && PW_AT[method] !== undefined) {
    const pw = await connPasswordPrompt(String(args[0]));
    if (pw === undefined) r = { ok: false, error: '已取消' };
    else {
      const next = [...args];
      if (method === 'openSession') { next[1] ??= 120; next[2] ??= 32; }
      next[PW_AT[method]] = pw;
      r = await window.sd.call<T>(method, ...next);
    }
  }
  if (!r.ok) throw new ApiError(r.error ?? '未知错误', r.guard);
  return r.value as T;
}

/** Tiny hyperscript. Strings are always text nodes, never HTML, so remote data can't inject markup. */
type Child = Node | string | number | null | undefined | false | Child[];
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, any> | null = null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    // Enumerated attributes where "false" is a real value, not "leave it out": skipping them would
    // keep the browser default (spell-check underlines all over URLs, JSON and commands).
    if (v === false && (k === 'spellcheck' || k === 'draggable' || k === 'contenteditable' || k === 'translate')) { el.setAttribute(k, 'false'); continue; }
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'value') (el as any).value = v;
    else if (k === 'checked') (el as any).checked = !!v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  append(el, children);
  return el;
}
function append(el: Node, children: Child[]) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c)));
  }
}

export function clear(el: Element, ...children: Child[]) {
  el.replaceChildren();
  append(el, children);
}

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const u = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  do {
    n /= 1024;
    i++;
  } while (n >= 1024 && i < u.length - 1);
  return `${n.toFixed(n < 10 ? 1 : 0)} ${u[i]}`;
}

export function fmtTime(ms: number): string {
  const d = new Date(ms);
  const p = (x: number) => String(x).padStart(2, '0');
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return `${p(d.getHours())}:${p(d.getMinutes())}`;
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function fmtTtl(s: number): string {
  if (s === -1) return '永不过期';
  if (s === -2) return '已过期';
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
}

/**
 * The document the user is working in: the main window or a tab pop-out window
 * (renderer/popout.ts). Menus, dialogs and toasts open there, not always in the main window.
 */
let activeDoc: Document = document;
export const uiDoc = () => (activeDoc.defaultView && !activeDoc.defaultView.closed ? activeDoc : document);
export const uiWin = () => uiDoc().defaultView as Window;
/** Track pointer / key activity in `d` (called for the main document and each pop-out). */
export function trackDoc(d: Document) {
  const mark = () => { activeDoc = d; };
  d.addEventListener('pointerdown', mark, true);
  d.addEventListener('keydown', mark, true);
  d.defaultView?.addEventListener('focus', mark);
}
trackDoc(document);

/** Per-document toast stacks. */
const toastBoxes = new WeakMap<Document, HTMLElement>();
export function toast(msg: string, kind: 'ok' | 'err' | 'info' = 'info') {
  const d = uiDoc();
  let box = toastBoxes.get(d);
  if (!box || !box.isConnected) {
    box = d.adoptNode(h('div', { class: 'toasts' }));
    d.body.appendChild(box);
    toastBoxes.set(d, box);
  }
  const t = d.adoptNode(h('div', { class: `toast ${kind}` }, msg));
  box.appendChild(t);
  setTimeout(() => t.remove(), kind === 'err' ? 6000 : 3000);
}

/** Modal with a resolve-on-close promise. */
export function modal<T>(title: string, body: Node, buttons: { label: string; kind?: string; value?: T; act?: () => Promise<T | undefined> | T | undefined }[], width = 520): Promise<T | undefined> {
  return new Promise((resolve) => {
    const d = uiDoc();
    const close = (v?: T) => {
      mask.remove();
      d.removeEventListener('keydown', onKey);
      resolve(v);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    const footer = h(
      'div',
      { class: 'dlg-foot' },
      buttons.map((b) =>
        h(
          'button',
          {
            class: `btn ${b.kind ?? ''}`,
            onclick: async () => {
              if (!b.act) return close(b.value);
              try {
                const v = await b.act();
                if (v !== undefined) close(v);
              } catch (e: any) {
                toast(e.message, 'err');
              }
            },
          },
          b.label,
        ),
      ),
    );
    const mask = h('div', { class: 'mask' }, h('div', { class: 'dlg', style: { width: `${width}px` } }, h('div', { class: 'dlg-head' }, h('b', null, title), h('span', { class: 'x', onclick: () => close() }, '✕')), h('div', { class: 'dlg-body' }, body), footer));
    d.body.appendChild(d.adoptNode(mask));
    d.addEventListener('keydown', onKey);
    (mask.querySelector('input,textarea,select') as HTMLElement | null)?.focus();
  });
}

/**
 * Plain delete confirmation: one click on 删除. `facts` are label/value rows shown
 * in a box so the user sees exactly what goes; `warn` is an extra consequence line.
 */
export async function confirmDelete(title: string, question: string, facts: [string, string][] = [], warn?: string): Promise<boolean> {
  const body = h('div', { class: 'del-box' },
    h('div', null, question),
    facts.length ? h('div', { class: 'del-kv' }, ...facts.flatMap(([k, v]) => [h('span', null, k), h('span', null, v)])) : null,
    warn ? h('div', { class: 'y', style: { fontSize: '12.5px' } }, warn) : null);
  return !!(await modal<boolean>(title, body, [{ label: '取消' }, { label: '删除', kind: 'dan', value: true }], 460));
}

/**
 * Danger confirmation: user must type the connection name. Returns the typed
 * name for the main process to verify, or undefined if cancelled.
 */
export async function confirmDanger(connName: string, reason: string, command: string): Promise<string | undefined> {
  const input = h('input', { class: 'in', placeholder: connName }) as HTMLInputElement;
  const body = h(
    'div',
    { class: 'danger-box' },
    h('div', { class: 'r', style: { fontWeight: '600', marginBottom: '8px' } }, `⚠ ${reason}`),
    h('pre', { class: 'mono cmd-preview' }, command.length > 400 ? command.slice(0, 400) + '…' : command),
    h('div', { class: 'd', style: { margin: '10px 0 6px' } }, '请输入连接名确认执行：', h('span', { class: 'mono hl' }, connName)),
    input,
  );
  return modal<string>('确认危险操作', body, [
    { label: '取消' },
    {
      label: '确认执行',
      kind: 'dan',
      act: () => {
        if (input.value !== connName) throw new Error('连接名不一致');
        return input.value;
      },
    },
  ]);
}

/** Run a guarded call; on a danger block, prompt and retry with confirmation. */
export async function guarded<T>(connName: string, command: string, run: (confirm?: string) => Promise<T>): Promise<T | undefined> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof ApiError && e.guard && !e.guard.readOnly) {
      const name = await confirmDanger(connName, e.guard.reason ?? '危险操作', command);
      if (name === undefined) return undefined;
      return run(name);
    }
    throw e;
  }
}

export const TYPE_LABEL: Record<string, [string, string]> = {
  ssh: ['SSH', 'ty-ssh'],
  redis: ['RDS', 'ty-rds'],
  mysql: ['MY', 'ty-my'],
  pg: ['PG', 'ty-pg'],
  kafka: ['KFK', 'ty-kfk'],
  nacos: ['NC', 'ty-nc'],
  es: ['ES', 'ty-es'],
  zk: ['ZK', 'ty-zk'],
};
export function typeTag(t: string) {
  const [l, c] = TYPE_LABEL[t] ?? [t.toUpperCase(), 'ty-ssh'];
  return h('span', { class: `ty ${c}` }, l);
}
export const ENV_CLASS: Record<string, string> = { prod: 't-prod', test: 't-test', dev: 't-dev' };

/** `act` may be omitted for a disabled item (it's never called then); its `hint` should say why. */
export type MenuItem = '-' | { label: string; act?: () => unknown; disabled?: boolean; hint?: string; danger?: boolean };

/** Floating context menu at (x, y). Closes on click, Escape, scroll or blur. */
export function contextMenu(x: number, y: number, items: MenuItem[]) {
  // The menu opens in the window of the event that asked for it (a right-click in the main window
  // never opens in a pop-out, whatever was used last). Falls back to the last-used window.
  const evDoc = ((globalThis as any).event?.target as Node | undefined)?.ownerDocument;
  const d = evDoc ?? uiDoc(), w = d.defaultView ?? window;
  d.querySelector('.ctxmenu')?.remove();
  // Menus are built from conditional items, so separators can end up first, last or doubled
  // (the 工具箱 tab's menu opened with an empty band on top): drop those.
  items = items.filter((it, i, a) => it !== '-' || (i > 0 && a[i - 1] !== '-' && a.slice(i + 1).some((x) => x !== '-')));
  const menu = h('div', { class: 'ctxmenu' },
    items.map((it) => (it === '-'
      ? h('hr')
      : h('div', {
          class: `mi ${it.disabled ? 'dis' : ''} ${it.danger ? 'danger' : ''}`,
          onclick: (e: Event) => { e.stopPropagation(); if (it.disabled || !it.act) return; close(); it.act(); },
        }, it.label, it.hint && h('kbd', null, it.hint)))));
  d.body.appendChild(d.adoptNode(menu));
  // Keep inside the viewport.
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(x, w.innerWidth - r.width - 6)}px`;
  menu.style.top = `${Math.min(y, w.innerHeight - r.height - 6)}px`;
  const close = () => {
    menu.remove();
    d.removeEventListener('mousedown', onDown, true);
    d.removeEventListener('keydown', onKey, true);
    w.removeEventListener('blur', onBlur);
  };
  const onDown = (e: MouseEvent) => { if (!menu.contains(e.target as Node)) close(); };
  // Only the window losing focus closes the menu, not a focused element blurring.
  const onBlur = (e: FocusEvent) => { if (e.target === w) close(); };
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
  setTimeout(() => {
    d.addEventListener('mousedown', onDown, true);
    d.addEventListener('keydown', onKey, true);
    w.addEventListener('blur', onBlur);
  });
}
