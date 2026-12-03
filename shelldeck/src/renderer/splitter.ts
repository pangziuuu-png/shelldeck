/**
 * Drag handles between panes. A handle resizes the pane right before it (or
 * after it, with `side: 'after'`) by setting that pane's width/height in px.
 * Sizes persist per `key` in localStorage; double-click a handle to reset.
 *
 * Panes are laid out with flex (no CSS grid templates), so a handle only needs to
 * touch one element's flex-basis. Callers mark the fixed-size pane; the other
 * side should be `flex:1 1 0; min-width:0` and absorbs the change.
 */
const KEY = 'sd.split.';

export interface SplitOpts {
  /** 'x' = side by side (drag left/right), 'y' = stacked (drag up/down). */
  axis: 'x' | 'y';
  /** Persistence key, e.g. 'sql.tree'. */
  key: string;
  /** The pane being sized. */
  target: HTMLElement;
  /** Whether the target is before the handle (default) or after it. */
  side?: 'before' | 'after';
  min?: number;
  max?: number | (() => number);
  /** Default size in px, or a function (e.g. a fraction of the parent) evaluated at layout time. */
  def: number | (() => number);
  /** Called after each change, e.g. to refit a terminal. */
  onResize?: () => void;
}

function saved(key: string): number | undefined {
  const v = Number(localStorage.getItem(KEY + key));
  return Number.isFinite(v) && v > 0 ? v : undefined;
}

export function applySize(o: SplitOpts, px: number) {
  const max = typeof o.max === 'function' ? o.max() : o.max ?? Infinity;
  const v = Math.round(Math.min(Math.max(px, o.min ?? 80), Math.max(o.min ?? 80, max)));
  o.target.style.flex = `0 0 ${v}px`;
  if (o.axis === 'x') o.target.style.width = `${v}px`;
  else o.target.style.height = `${v}px`;
  return v;
}

export function makeHandle(o: SplitOpts): HTMLElement {
  const h = document.createElement('div');
  h.className = `sd-split sd-split-${o.axis}`;
  h.title = '拖动调整大小，双击恢复默认';
  const def = () => (typeof o.def === 'function' ? o.def() : o.def);
  // Apply once the target has a size: a pane created while hidden reads 0 for
  // its parent, so wait for the first real layout before using def()/max().
  let placed = false;
  const place = () => {
    if (placed) return;
    const p = o.target.parentElement;
    if (!p || (o.axis === 'x' ? p.clientWidth : p.clientHeight) === 0) return;
    placed = true;
    applySize(o, saved(o.key) ?? def());
    o.onResize?.();
  };
  // A ResizeObserver callback fires after layout, so the parent size is final.
  // (A microtask runs before the pane is laid out and would read a stale height.)
  queueMicrotask(() => {
    const p = o.target.parentElement;
    if (!p) return;
    const ro = new ResizeObserver(() => { place(); if (placed) ro.disconnect(); });
    ro.observe(p);
  });

  h.addEventListener('dblclick', () => {
    localStorage.removeItem(KEY + o.key);
    applySize(o, def());
    o.onResize?.();
  });
  h.addEventListener('pointerdown', (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    h.setPointerCapture(e.pointerId);
    const r = o.target.getBoundingClientRect();
    const from = o.axis === 'x' ? r.width : r.height;
    const p0 = o.axis === 'x' ? e.clientX : e.clientY;
    const dir = (o.side ?? 'before') === 'before' ? 1 : -1;
    // The handle may be in a tab pop-out window: style and animate in that document / window.
    const doc = h.ownerDocument, win = doc.defaultView ?? window;
    doc.body.classList.add(o.axis === 'x' ? 'sd-dragging-x' : 'sd-dragging-y');
    h.classList.add('on');
    let last = from;
    let raf = 0;
    const move = (ev: PointerEvent) => {
      const p = o.axis === 'x' ? ev.clientX : ev.clientY;
      last = from + (p - p0) * dir;
      if (!raf) raf = win.requestAnimationFrame(() => { raf = 0; last = applySize(o, last); o.onResize?.(); });
    };
    const up = () => {
      h.removeEventListener('pointermove', move);
      h.removeEventListener('pointerup', up);
      h.removeEventListener('pointercancel', up);
      doc.body.classList.remove('sd-dragging-x', 'sd-dragging-y');
      h.classList.remove('on');
      const v = applySize(o, last);
      localStorage.setItem(KEY + o.key, String(v));
      o.onResize?.();
    };
    h.addEventListener('pointermove', move);
    h.addEventListener('pointerup', up);
    h.addEventListener('pointercancel', up);
  });
  return h;
}

/**
 * Lays out `a | handle | b` (axis x) or `a / handle / b` (axis y) in `root`.
 * `sized` picks which pane gets the fixed, draggable size; the other flexes.
 */
export function split(root: HTMLElement, a: HTMLElement, b: HTMLElement, o: Omit<SplitOpts, 'target' | 'side'> & { sized: 'a' | 'b' }) {
  root.classList.add('sd-row', o.axis === 'x' ? 'sd-row-x' : 'sd-row-y');
  const fixed = o.sized === 'a' ? a : b;
  const flex = o.sized === 'a' ? b : a;
  fixed.classList.add('sd-fixed');
  flex.classList.add('sd-flex');
  const handle = makeHandle({ ...o, target: fixed, side: o.sized === 'a' ? 'before' : 'after' });
  root.replaceChildren(a, handle, b);
  return handle;
}
