import { h, clear } from './util';

/**
 * Autocomplete dropdown for inputs and textareas (Postman-style "type and pick").
 *
 * A field registers a source with suggest(el, source). The source gets the text and caret and
 * returns candidates plus the range [from, to) a pick replaces. One dropdown is shared by all fields.
 *
 * Fields are often rebuilt while typing (a key/value table turns its placeholder row into a real
 * row on the first keystroke), so the dropdown follows document.activeElement after each input
 * instead of holding on to one element.
 */
export interface SuggItem { value: string; hint?: string }
export interface SuggResult { items: SuggItem[]; from: number; to: number; /** text typed so far, for bolding */ q?: string }
export type SuggSource = (text: string, caret: number) => SuggResult | null;

type Field = HTMLInputElement | HTMLTextAreaElement;
const sources = new WeakMap<Element, SuggSource>();

export function suggest(el: Field, source: SuggSource) {
  sources.set(el, source);
}

/** Order: prefix matches, then substring matches; de-duplicated case-insensitively (first wins). */
export function rank(items: SuggItem[], q: string, max = 12): SuggItem[] {
  const ql = q.toLowerCase();
  const seen = new Set<string>();
  const pre: SuggItem[] = [], mid: SuggItem[] = [];
  for (const it of items) {
    const k = it.value.toLowerCase();
    // Exactly what's typed adds nothing (and it's often the field's own saved value).
    if (!it.value || seen.has(k) || (ql && k === ql)) continue;
    seen.add(k);
    if (!ql || k.startsWith(ql)) pre.push(it);
    else if (k.includes(ql)) mid.push(it);
  }
  return [...pre, ...mid].slice(0, max);
}

/**
 * A {variable} being typed right before the caret: "...{to" -> from = index of '{'.
 * The range also swallows the rest of the name and a closing '}' after the caret, so picking
 * inside an existing {token} replaces it instead of duplicating braces.
 */
export function varToken(text: string, caret: number, minQ = 0): { from: number; to: number; q: string } | null {
  const m = /\{([a-zA-Z_][\w.-]*)?$/.exec(text.slice(0, caret));
  if (!m) return null;
  const q = m[1] ?? '';
  if (q.length < minQ) return null;
  const rest = /^[\w.-]*\}?/.exec(text.slice(caret))?.[0] ?? '';
  return { from: m.index, to: caret + rest.length, q };
}

// ---------------- dropdown ----------------

let box: HTMLElement | null = null;
let cur: { el: Field; res: SuggResult; sel: number } | null = null;
let skipNext = false;

function close() {
  box?.remove();
  box = null;
  cur = null;
}

const canvas = document.createElement('canvas');
function textWidth(el: Field, s: string) {
  const cs = (el.ownerDocument.defaultView ?? window).getComputedStyle(el);
  const ctx = canvas.getContext('2d')!;
  ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  return ctx.measureText(s).width;
}

/** Screen position just below the start of the replaced range. */
function anchor(el: Field, from: number): { x: number; y: number; top: number } {
  const r = el.getBoundingClientRect();
  const cs = (el.ownerDocument.defaultView ?? window).getComputedStyle(el);
  const padL = parseFloat(cs.paddingLeft) || 0, padT = parseFloat(cs.paddingTop) || 0;
  const bl = parseFloat(cs.borderLeftWidth) || 0, bt = parseFloat(cs.borderTopWidth) || 0;
  if (el instanceof HTMLTextAreaElement) {
    const before = el.value.slice(0, from);
    const line = before.split('\n').length - 1;
    const col = before.slice(before.lastIndexOf('\n') + 1);
    const lh = parseFloat(cs.lineHeight) || 20;
    const x = r.left + bl + padL + textWidth(el, col) - el.scrollLeft;
    const top = r.top + bt + padT + line * lh - el.scrollTop;
    return { x, y: top + lh + 2, top };
  }
  const x = r.left + bl + padL + textWidth(el, el.value.slice(0, from)) - el.scrollLeft;
  return { x: Math.min(Math.max(r.left, x), r.right - 40), y: r.bottom + 2, top: r.top };
}

function render(el: Field, res: SuggResult) {
  const keepSel = cur && cur.el === el && cur.res.items.length === res.items.length && cur.res.items.every((x, i) => x.value === res.items[i].value) ? cur.sel : 0;
  cur = { el, res, sel: keepSel };
  const d = el.ownerDocument, w = d.defaultView ?? window;
  if (!box) {
    box = h('div', { class: 'sg', role: 'listbox' });
    // Keep focus in the field while clicking an item.
    box.addEventListener('mousedown', (e) => e.preventDefault());
  }
  // The dropdown goes into the window the field is in (main window or a tab pop-out).
  if (box.ownerDocument !== d || !box.isConnected) d.body.append(d.adoptNode(box));
  const q = (res.q ?? '').toLowerCase();
  clear(box, res.items.map((it, i) => {
    const v = it.value;
    const at = q ? v.toLowerCase().indexOf(q) : -1;
    const label = at >= 0 ? [v.slice(0, at), h('b', null, v.slice(at, at + q.length)), v.slice(at + q.length)] : [v];
    return h('div', { class: `sg-it ${i === cur!.sel ? 'on' : ''}`, role: 'option', onmouseenter: () => setSel(i), onclick: () => pick(i) },
      h('span', { class: 'sg-v' }, ...label), it.hint && h('span', { class: 'sg-h' }, it.hint));
  }));
  const a = anchor(el, res.from);
  box.style.left = `${Math.round(Math.max(4, Math.min(a.x, w.innerWidth - 300)))}px`;
  // Flip above the field when there's no room below.
  const below = w.innerHeight - a.y;
  if (below < 180 && a.top > below) { box.style.top = ''; box.style.bottom = `${Math.round(w.innerHeight - a.top + 2)}px`; }
  else { box.style.bottom = ''; box.style.top = `${Math.round(a.y)}px`; }
}

function setSel(i: number) {
  if (!cur || !box) return;
  cur.sel = i;
  [...box.children].forEach((c, j) => c.classList.toggle('on', j === i));
  (box.children[i] as HTMLElement | undefined)?.scrollIntoView({ block: 'nearest' });
}

function pick(i: number) {
  if (!cur) return;
  const { el, res } = cur;
  const it = res.items[i];
  if (!it) return close();
  close();
  skipNext = true;
  el.focus();
  el.setSelectionRange(res.from, res.to);
  // insertText keeps the browser's undo history and fires the field's normal input event.
  if (!el.ownerDocument.execCommand('insertText', false, it.value)) {
    el.setRangeText(it.value, res.from, res.to, 'end');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
}

function update(el: Element | null, force = false) {
  const src = el ? sources.get(el) : undefined;
  if (!src || !(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return close();
  const caret = el.selectionStart ?? el.value.length;
  const res = src(el.value, caret);
  if (!res || !res.items.length) return close();
  if (!force && res.items.length === 0) return close();
  render(el, res);
}

/**
 * Attach the dropdown to a document: the main window at load, and each tab pop-out window
 * (renderer/popout.ts) when it opens, so autocomplete works in fields shown there too.
 */
export function attachSuggest(d: Document) {
  const w = d.defaultView ?? window;
  d.addEventListener('input', () => {
    w.requestAnimationFrame(() => {
      if (skipNext) { skipNext = false; return; }
      update(d.activeElement);
    });
  }, true);
  // Capture phase: runs before the field's own key handlers (e.g. Enter = send request).
  d.addEventListener('keydown', (e) => {
    const t = e.target as Element;
    if (e.ctrlKey && e.code === 'Space' && sources.has(t)) { e.preventDefault(); update(t, true); return; }
    if (!cur || t !== cur.el) return;
    const n = cur.res.items.length;
    const stop = () => { e.preventDefault(); e.stopImmediatePropagation(); };
    if (e.key === 'ArrowDown') { stop(); setSel((cur.sel + 1) % n); }
    else if (e.key === 'ArrowUp') { stop(); setSel((cur.sel - 1 + n) % n); }
    else if (e.key === 'Enter' || e.key === 'Tab') { stop(); pick(cur.sel); }
    else if (e.key === 'Escape') { stop(); close(); }
    else if (['ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'].includes(e.key)) close();
  }, true);
  d.addEventListener('focusout', () => setTimeout(() => { if (cur && d.activeElement !== cur.el) close(); }, 0), true);
  w.addEventListener('scroll', (e) => { if (box && !box.contains(e.target as Node)) close(); }, true);
  w.addEventListener('resize', () => close());
}
attachSuggest(document);
