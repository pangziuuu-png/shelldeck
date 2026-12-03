import { h, trackDoc } from './util';
import { attachSuggest } from './suggest';
import { autoGrid } from './gridTable';

/**
 * Tab pop-out (user 2026-11-28): drag a tab out of the tab bar and it becomes its own window,
 * showing that tab exactly as it is (same live session, same state). Closing the pop-out window
 * puts the tab back into the main window; only closing the tab in the main window really closes it.
 *
 * The window is opened with window.open() from this renderer, so the tab's objects (terminal,
 * session, request editor…) are the same ones, just shown in another document. Nothing is copied.
 * Panes that bind to their window (xterm) get a `rehost()` call after each move.
 */
export interface PopTab {
  id: string;
  pane: HTMLElement;
  /** Plain text for the window title. */
  titleText: () => string;
  /** Called after the pane moved to another document (xterm rebuilds itself there). */
  rehost?: () => void;
  focus?: () => void;
  visibility?: () => void;
}

interface Pop { win: Window; tab: PopTab; slot: Comment; closing: boolean }
const pops = new Map<string, Pop>();
let onReturn: ((id: string) => void) | undefined;
/** main.ts: called when a pop-out closes and its tab is back in the main window. */
export function onPopReturn(f: (id: string) => void) { onReturn = f; }

/** main.ts: matcher for the configurable close-tab shortcut. */
let closeKey: ((e: KeyboardEvent) => boolean) | undefined;
export function setPopCloseKey(f: (e: KeyboardEvent) => boolean) { closeKey = f; }

export const isPopped = (id: string) => pops.has(id);
export const poppedIds = () => [...pops.keys()];

/** Bring a popped-out tab's window to the front. */
export function focusPop(id: string): boolean {
  const p = pops.get(id);
  if (!p || p.win.closed) return false;
  p.win.focus();
  p.tab.focus?.();
  return true;
}

/** Copy the app's stylesheets and theme attributes into a child document. */
function cloneLook(d: Document) {
  for (const s of document.querySelectorAll('link[rel=stylesheet], style')) d.head.append(d.importNode(s, true));
  for (const a of ['data-theme', 'style', 'class']) {
    const v = document.documentElement.getAttribute(a);
    if (v !== null) d.documentElement.setAttribute(a, v);
  }
}

/**
 * Move a tab's pane into a new window. `at` = screen position to open at (where the drag ended).
 * Returns false if the window couldn't be opened.
 */
export function popOut(tab: PopTab, at?: { x: number; y: number }, size?: { w: number; h: number }): boolean {
  if (pops.has(tab.id)) return focusPop(tab.id);
  const w = Math.max(640, Math.round(size?.w ?? 1000)), hh = Math.max(420, Math.round(size?.h ?? 680));
  const x = Math.round((at?.x ?? window.screenX + 80) - 120), y = Math.round((at?.y ?? window.screenY + 80) - 20);
  // A unique name per tab: main.ts's window-open handler gives it the app frame and icon.
  const win = window.open('about:blank', `sd-pop-${tab.id}`, `popup,width=${w},height=${hh},left=${x},top=${y}`);
  if (!win) return false;
  const d = win.document;
  d.open(); d.write('<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>ShellDeck</title></head><body></body></html>'); d.close();
  cloneLook(d);
  d.body.className = 'pop-body';
  // Menus, dialogs and toasts opened while working here show up in this window.
  trackDoc(d);
  // Autocomplete dropdowns, and data grids for tables the tab redraws while it's out here.
  attachSuggest(d);
  // The close-tab shortcut (Ctrl+W by default) here means "put this window back", never
  // "close whatever tab is active in the main window". Other app shortcuts stay with the main window.
  d.addEventListener('keydown', (e) => {
    if (closeKey?.(e)) { e.preventDefault(); win.close(); }
  });
  // Keep the pane's spot in the main window, so it returns exactly where it was.
  const slot = document.createComment(`pop:${tab.id}`);
  tab.pane.replaceWith(slot);
  const shell = h('div', { class: 'pop-shell' });
  const bar = h('div', { class: 'pop-bar' },
    h('span', { class: 'pop-tt' }, tab.titleText()),
    h('span', { class: 'grow' }),
    h('button', { class: 'btn sm', title: '放回主窗口（关闭这个窗口也一样，标签不会被关掉）', onclick: () => win.close() }, '⇱ 放回主窗口'));
  shell.append(d.adoptNode(bar), d.adoptNode(tab.pane));
  d.body.append(d.adoptNode(shell));
  autoGrid(shell);
  tab.pane.classList.add('on');
  d.title = `${tab.titleText()} · ShellDeck`;
  const p: Pop = { win, tab, slot, closing: false };
  pops.set(tab.id, p);
  // Theme changes in the main window follow into the pop-out.
  const mo = new MutationObserver(() => {
    for (const a of ['data-theme', 'style', 'class']) {
      const v = document.documentElement.getAttribute(a);
      if (v === null) d.documentElement.removeAttribute(a); else d.documentElement.setAttribute(a, v);
    }
  });
  mo.observe(document.documentElement, { attributes: true });
  win.addEventListener('pagehide', () => { mo.disconnect(); bringBack(tab.id); });
  tab.rehost?.();
  requestAnimationFrame(() => { tab.visibility?.(); tab.focus?.(); });
  return true;
}

/** Pane back into the main window, at its old spot. Called when the pop-out window closes. */
function bringBack(id: string) {
  const p = pops.get(id);
  if (!p || p.closing) return;
  p.closing = true;
  pops.delete(id);
  const pane = document.adoptNode(p.tab.pane);
  if (p.slot.isConnected) p.slot.replaceWith(pane); else p.slot.remove();
  p.tab.rehost?.();
  onReturn?.(id);
}

/** The tab is closed for real in the main window: close its pop-out without bringing it back. */
export function dropPop(id: string) {
  const p = pops.get(id);
  if (!p) return;
  p.closing = true;
  pops.delete(id);
  p.slot.remove();
  if (!p.win.closed) p.win.close();
}

/** Put a popped-out tab back into the main window (same as closing its window). */
export function dockPop(id: string) {
  const p = pops.get(id);
  if (!p) return;
  bringBack(id);
  if (!p.win.closed) p.win.close();
}

/** Main window is going away (lock / quit): close every pop-out, panes come home first. */
export function closeAllPops() {
  for (const id of [...pops.keys()]) { const p = pops.get(id)!; p.win.close(); bringBack(id); }
}
