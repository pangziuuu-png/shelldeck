import { h, clear } from './util';

export interface EsField { name: string; type: string }

/**
 * Field autocomplete inside the DSL editor: when the caret is in a word, show a
 * dropdown of matching field names with their type. ArrowUp/Down to move, Tab or
 * Enter to accept, Esc to dismiss. Positioned under the caret via a mirror div.
 */
export class EsFieldPicker {
  private box = h('div', { class: 'es-fieldpop' });
  open = false;
  private items: EsField[] = [];
  private idx = 0;
  private wordStart = 0;

  constructor(private host: HTMLElement, private ta: HTMLTextAreaElement, private fields: () => EsField[]) {
    this.box.style.display = 'none';
    host.appendChild(this.box);
    // Outside click closes it; armed on the picker's current document when it opens (pop-outs).
    this.outside = (e: MouseEvent) => { if (this.open && !this.box.contains(e.target as Node)) this.close(); };
  }

  close() {
    this.open = false;
    this.box.style.display = 'none';
    this.armedOn?.removeEventListener('mousedown', this.outside);
    this.armedOn = undefined;
  }

  private outside: (e: MouseEvent) => void;
  private armedOn?: Document;
  private arm() {
    const d = this.box.ownerDocument;
    if (this.armedOn === d) return;
    this.armedOn?.removeEventListener('mousedown', this.outside);
    d.addEventListener('mousedown', this.outside);
    this.armedOn = d;
  }

  /** The identifier immediately before the caret. */
  private word() {
    const v = this.ta.value, c = this.ta.selectionStart ?? 0;
    let s = c;
    while (s > 0 && /[\w.*]/.test(v[s - 1])) s--;
    return { text: v.slice(s, c), start: s };
  }

  update() {
    const all = this.fields();
    const w = this.word();
    if (!all.length || w.text.length < 1 || this.ta.selectionStart !== this.ta.selectionEnd) return this.close();
    const q = w.text.toLowerCase();
    this.items = all.filter((f) => f.name.toLowerCase().includes(q)).slice(0, 12);
    if (!this.items.length) return this.close();
    if (this.items.length === 1 && this.items[0].name === w.text) return this.close();
    this.wordStart = w.start;
    this.idx = 0;
    this.open = true;
    this.arm();
    this.render();
    this.position();
  }

  private render() {
    clear(this.box, ...this.items.map((f, i) => h('div', {
      class: `es-fp-it ${i === this.idx ? 'on' : ''}`,
      onmousedown: (e: MouseEvent) => { e.preventDefault(); this.idx = i; this.accept(); },
      onmousemove: () => { if (this.idx !== i) { this.idx = i; this.mark(); } },
    }, h('span', { class: 'mono' }, f.name), h('span', { class: 'd' }, f.type))));
    this.box.style.display = '';
  }

  private mark() {
    this.box.querySelectorAll('.es-fp-it').forEach((e, i) => e.classList.toggle('on', i === this.idx));
  }

  /** Place the dropdown near the caret using a hidden mirror of the textarea. */
  private position() {
    const mirror = h('div', { class: 'es-mirror' }) as HTMLDivElement;
    const cs = (this.ta.ownerDocument.defaultView ?? window).getComputedStyle(this.ta);
    for (const p of ['fontFamily', 'fontSize', 'lineHeight', 'paddingTop', 'paddingLeft', 'paddingRight', 'whiteSpace', 'wordWrap', 'letterSpacing'] as const) (mirror.style as any)[p] = cs[p];
    mirror.style.width = `${this.ta.clientWidth}px`;
    mirror.textContent = this.ta.value.slice(0, this.ta.selectionStart ?? 0);
    const marker = h('span', null, '​');
    mirror.appendChild(marker);
    this.host.appendChild(mirror);
    const lh = parseFloat(cs.lineHeight) || 16;
    const top = marker.offsetTop - this.ta.scrollTop + lh + 2;
    const left = Math.min(marker.offsetLeft, this.ta.clientWidth - 220);
    mirror.remove();
    this.box.style.top = `${Math.max(0, top)}px`;
    this.box.style.left = `${Math.max(4, left)}px`;
  }

  private accept() {
    const f = this.items[this.idx];
    if (!f) return;
    const c = this.ta.selectionStart ?? 0;
    this.ta.setRangeText(f.name, this.wordStart, c, 'end');
    this.close();
    this.ta.focus();
  }

  onKey(e: KeyboardEvent): boolean {
    if (!this.open) return false;
    if (e.key === 'ArrowDown') { this.idx = Math.min(this.items.length - 1, this.idx + 1); this.mark(); e.preventDefault(); return true; }
    if (e.key === 'ArrowUp') { this.idx = Math.max(0, this.idx - 1); this.mark(); e.preventDefault(); return true; }
    if (e.key === 'Tab' || e.key === 'Enter') { e.preventDefault(); this.accept(); return true; }
    if (e.key === 'Escape') { e.preventDefault(); this.close(); return true; }
    return false;
  }
}
