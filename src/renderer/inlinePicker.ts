import { h, clear } from './util';
import { S, Cmd } from './state';
import { vars, fill } from './commandPicker';

/**
 * Inline command picker: a dropdown above an input instead of modal dialogs.
 *
 * Variables the context can supply (selected key, current dir) are filled in.
 * Remaining ones stay in the input as ${name} tokens; the first is selected so
 * typing replaces it, Tab moves to the next, and the caller refuses to run a
 * line that still contains a token.
 */
export const TOKEN = /\$\{([a-zA-Z_]\w*)\}/g;

export function hasToken(s: string) {
  TOKEN.lastIndex = 0;
  return TOKEN.test(s);
}

/** Select the next ${...} token at or after the caret. Returns false when there is none. */
export function selectNextToken(input: HTMLInputElement | HTMLTextAreaElement, from = input.selectionEnd ?? 0) {
  const v = input.value;
  TOKEN.lastIndex = 0;
  let m: RegExpExecArray | null;
  let first: RegExpExecArray | null = null;
  while ((m = TOKEN.exec(v))) {
    if (!first) first = m;
    if (m.index >= from) { input.setSelectionRange(m.index, m.index + m[0].length); return true; }
  }
  // Wrap around to the first remaining token.
  if (first) { input.setSelectionRange(first.index, first.index + first[0].length); return true; }
  return false;
}

/** Replace the selected ${token} (if one is selected) with text. */
export function fillSelectedToken(input: HTMLInputElement, text: string) {
  const s = input.selectionStart ?? 0, e = input.selectionEnd ?? 0;
  const sel = input.value.slice(s, e);
  if (/^\$\{\w+\}$/.test(sel)) {
    input.setRangeText(text, s, e, 'end');
    if (!selectNextToken(input)) input.setSelectionRange(input.value.length, input.value.length);
    input.focus();
    return true;
  }
  return false;
}

export interface PickerOpts {
  categories: string[];
  /** Values known from context. Recomputed each time the list opens. */
  ctx: () => Record<string, string>;
  /** Label for the context group, e.g. "当前 key · cart:U00001". */
  ctxLabel?: () => string | undefined;
  /** Called with the chosen command text; tokens may remain. */
  onPick: (text: string) => void;
}

export class InlinePicker {
  private el = h('div', { class: 'ip' });
  private list = h('div', { class: 'ip-list' });
  private head = h('div', { class: 'ip-head' });
  private items: { cmd: Cmd; text: string; ctxHit: boolean }[] = [];
  private idx = 0;
  private q = '';
  open = false;

  constructor(private host: HTMLElement, private input: HTMLInputElement, private o: PickerOpts) {
    this.el.append(this.head, this.list);
    this.el.style.display = 'none';
    host.appendChild(this.el);
    // Outside click closes it. Armed on the document the picker is in when it opens (the tab may
    // be in a pop-out window).
    this.outside = (e: MouseEvent) => { if (this.open && !this.el.contains(e.target as Node) && e.target !== this.input) this.close(); };
  }

  /** Open with an optional filter; called by the ⌘ button or when the user types "/". */
  show(q = '') {
    this.q = q;
    this.open = true;
    this.el.style.display = '';
    this.arm();
    this.render();
  }

  close() {
    this.open = false;
    this.el.style.display = 'none';
    this.armedOn?.removeEventListener('mousedown', this.outside);
    this.armedOn = undefined;
  }

  private outside: (e: MouseEvent) => void;
  private armedOn?: Document;
  private arm() {
    const d = this.el.ownerDocument;
    if (this.armedOn === d) return;
    this.armedOn?.removeEventListener('mousedown', this.outside);
    d.addEventListener('mousedown', this.outside);
    this.armedOn = d;
  }

  filter(q: string) {
    this.q = q;
    this.idx = 0;
    this.render();
  }

  private render() {
    const ctx = this.o.ctx();
    const q = this.q.trim().toLowerCase();
    const all = S.data.commands.filter((c) => this.o.categories.includes(c.category));
    this.items = all
      .map((cmd) => {
        const names = vars(cmd.body);
        const known: Record<string, string> = {};
        for (const n of names) if (ctx[n]) known[n] = ctx[n];
        return { cmd, text: fill(cmd.body, known), ctxHit: names.length > 0 && names.some((n) => ctx[n]) };
      })
      .filter((x) => !q || (x.cmd.title + ' ' + x.cmd.body).toLowerCase().includes(q))
      .sort((a, b) => Number(b.ctxHit) - Number(a.ctxHit) || Number(b.cmd.favorite) - Number(a.cmd.favorite));
    if (this.idx >= this.items.length) this.idx = Math.max(0, this.items.length - 1);
    clear(this.head, h('span', null, q ? `过滤：${this.q}` : '命令库'), h('span', { class: 'd', style: { marginLeft: 'auto' } }, '↑↓ 选择　回车填入　Esc 关闭'));
    const label = this.o.ctxLabel?.();
    const ctxItems = this.items.filter((x) => x.ctxHit);
    const rest = this.items.filter((x) => !x.ctxHit);
    const row = (x: typeof this.items[number]) => {
      const i = this.items.indexOf(x);
      return h('div', { class: `ip-it ${i === this.idx ? 'on' : ''}`, onmousedown: (e: MouseEvent) => { e.preventDefault(); this.idx = i; this.choose(); }, onmousemove: () => { if (this.idx !== i) { this.idx = i; this.mark(); } } },
        h('span', { class: 'ip-t' }, x.cmd.favorite ? '★ ' : '', x.cmd.title),
        h('span', { class: 'ip-c mono' }, ...this.highlight(x.text)));
    };
    clear(this.list,
      ctxItems.length && label ? h('div', { class: 'ip-grp' }, label) : null, ...ctxItems.map(row),
      ctxItems.length && rest.length ? h('div', { class: 'ip-grp' }, '全局') : null, ...rest.map(row),
      !this.items.length ? h('div', { class: 'd', style: { padding: '8px 12px' } }, '没有匹配的命令') : null);
    this.mark();
  }

  /** Show unfilled ${tokens} as chips in the preview. */
  private highlight(text: string): (Node | string)[] {
    const out: (Node | string)[] = [];
    let last = 0;
    TOKEN.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = TOKEN.exec(text))) {
      out.push(text.slice(last, m.index), h('span', { class: 'ip-tok' }, m[1]));
      last = m.index + m[0].length;
    }
    out.push(text.slice(last));
    return out;
  }

  private mark() {
    const rows = this.list.querySelectorAll('.ip-it');
    rows.forEach((r, i) => r.classList.toggle('on', i === this.idxInDom()));
    (rows[this.idxInDom()] as HTMLElement | undefined)?.scrollIntoView({ block: 'nearest' });
  }

  /** Context items render first, so DOM order equals the sorted order. */
  private idxInDom() {
    return this.idx;
  }

  private choose() {
    const x = this.items[this.idx];
    if (!x) return;
    this.close();
    this.o.onPick(x.text);
  }

  /** Returns true when the key was handled by the picker. */
  onKey(e: KeyboardEvent): boolean {
    if (!this.open) return false;
    if (e.key === 'ArrowDown') { this.idx = Math.min(this.items.length - 1, this.idx + 1); this.mark(); e.preventDefault(); return true; }
    if (e.key === 'ArrowUp') { this.idx = Math.max(0, this.idx - 1); this.mark(); e.preventDefault(); return true; }
    if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); this.choose(); return true; }
    if (e.key === 'Escape') {
      e.preventDefault();
      this.close();
      // Drop the "/filter" the user typed to open the list.
      if (this.input.value.startsWith('/')) this.input.value = '';
      return true;
    }
    return false;
  }
}

/** Put text into an input and select the first unfilled token, or move the caret to the end. */
export function placeCommand(input: HTMLInputElement, text: string) {
  input.value = text;
  input.focus();
  if (!selectNextToken(input, 0)) input.setSelectionRange(text.length, text.length);
}
