import { h, clear } from './util';

/**
 * A small code editor for request bodies: line numbers, JSON colouring, {variable} highlight,
 * auto-indent, Tab / Shift+Tab, and a live "JSON 格式" check. It's a transparent <textarea>
 * over a coloured <pre> (same font, line height and padding), so typing, selection, undo and
 * IME input are the browser's own. Very large text (over 200 KB) skips colouring to stay fast.
 */
const BIG = 200_000;
const VAR = /\{[a-zA-Z_][\w.-]*\}/g;
const TOK = /("(?:[^"\\\n]|\\.)*")(\s*:)?|\b(true|false|null)\b|(?<![\w.])(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|(\{[a-zA-Z_][\w.-]*\})/g;

/** Append text with {variables} marked (used for strings and plain text). */
function withVars(parent: HTMLElement, text: string, cls?: string) {
  let last = 0;
  const host = cls ? h('span', { class: cls }) : parent;
  for (const m of text.matchAll(VAR)) {
    if (m.index! > last) host.append(text.slice(last, m.index));
    host.append(h('span', { class: 'cv' }, m[0]));
    last = m.index! + m[0].length;
  }
  host.append(text.slice(last));
  if (cls) parent.append(host);
}

export function paintJson(parent: HTMLElement, text: string) {
  let last = 0;
  for (const m of text.matchAll(TOK)) {
    if (m.index! > last) parent.append(text.slice(last, m.index));
    if (m[1]) { withVars(parent, m[1], m[2] ? 'ck' : 'cs'); if (m[2]) parent.append(m[2]); }
    else if (m[3]) parent.append(h('span', { class: 'cb' }, m[3]));
    else if (m[4]) parent.append(h('span', { class: 'cn' }, m[4]));
    else parent.append(h('span', { class: 'cv' }, m[5]));
    last = m.index! + m[0].length;
  }
  parent.append(text.slice(last));
}

/** Validate JSON that may contain unquoted {variables}: they're swapped for a same-length number. */
export function checkJson(text: string): { ok: true } | { ok: false; line: number; msg: string } {
  if (!text.trim()) return { ok: true };
  const probe = text.replace(VAR, (m) => '0' + ' '.repeat(m.length - 1));
  try { JSON.parse(probe); return { ok: true }; } catch (e: any) {
    const pos = Number(/position (\d+)/.exec(e.message)?.[1]);
    const line = Number.isFinite(pos) ? probe.slice(0, pos).split('\n').length : Number(/line (\d+)/.exec(e.message)?.[1]) || 1;
    const raw = String(e.message).replace(/\s*\(line \d+ column \d+\)/, '').replace(/,?\s*("[^"]*" )?(is not valid JSON|in JSON at position \d+|at position \d+).*$/, '');
    return { ok: false, line, msg: zhJsonError(raw) };
  }
}

/** V8's JSON.parse messages in plain Chinese. */
function zhJsonError(m: string): string {
  if (/Unexpected end/i.test(m)) return '内容不完整，可能少了 } 或 ]';
  if (/after JSON/i.test(m)) return '结尾多了内容';
  if (/Expected property name|Expected double-quoted/i.test(m)) return '字段名要用双引号，或者多了逗号';
  if (/Expected ',' or '}'/i.test(m)) return '少了逗号或 }';
  if (/Expected ',' or ']'/i.test(m)) return '少了逗号或 ]';
  if (/Bad control character|Unterminated string/i.test(m)) return '字符串没有闭合';
  const t = /Unexpected token '?(.)'?/i.exec(m);
  if (t) return `这里不该出现 ${t[1]}`;
  return m;
}

export function codeEditor(o: { value: string; json: boolean; placeholder?: string; onInput: (v: string) => void; onSubmit?: () => void }) {
  const gin = h('div', { class: 'ce-gin' });
  const gutter = h('div', { class: 'ce-gut' }, gin);
  const hl = h('pre', { class: 'ce-hl', 'aria-hidden': 'true' });
  const ta = h('textarea', { class: 'ce-ta', spellcheck: false, placeholder: o.placeholder ?? '' }) as HTMLTextAreaElement;
  ta.wrap = 'off';
  ta.setAttribute('spellcheck', 'false');
  ta.setAttribute('autocomplete', 'off');
  ta.value = o.value;
  const status = h('div', { class: 'ce-st' });
  const body = h('div', { class: 'ce-body' }, hl, ta);
  const el = h('div', { class: 'ce' }, h('div', { class: 'ce-main' }, gutter, body), o.json ? status : null);

  let lines = 0;
  const paint = () => {
    const v = ta.value;
    const big = v.length > BIG;
    el.classList.toggle('plain', big);
    if (!big) {
      clear(hl);
      if (o.json) paintJson(hl, v); else withVars(hl, v);
      hl.append('\n');
    }
    const n = v.split('\n').length;
    if (n !== lines) {
      lines = n;
      clear(gin, Array.from({ length: n }, (_, i) => h('div', null, String(i + 1))));
      gutter.style.width = `${String(n).length + 3}ch`;
    }
    sync();
  };
  const sync = () => {
    hl.style.transform = `translate(${-ta.scrollLeft}px, ${-ta.scrollTop}px)`;
    gin.style.transform = `translateY(${-ta.scrollTop}px)`;
  };
  let checkTimer: ReturnType<typeof setTimeout> | undefined;
  const check = () => {
    if (!o.json) return;
    clearTimeout(checkTimer);
    checkTimer = setTimeout(() => {
      const r = checkJson(ta.value);
      if (!ta.value.trim()) { clear(status); status.className = 'ce-st'; return; }
      status.className = `ce-st ${r.ok ? 'ok' : 'bad'}`;
      clear(status, r.ok ? '✓ JSON 格式正确' : `⚠ 第 ${r.line} 行附近格式不对：${r.msg}`);
      for (const d of gin.children) d.classList.remove('err');
      if (!r.ok) gin.children[r.line - 1]?.classList.add('err');
    }, 200);
  };

  /** Insert via execCommand so Ctrl+Z works; falls back to setRangeText. */
  const insert = (text: string, from = ta.selectionStart, to = ta.selectionEnd) => {
    ta.setSelectionRange(from, to);
    if (!document.execCommand('insertText', false, text)) { ta.setRangeText(text, from, to, 'end'); ta.dispatchEvent(new Event('input', { bubbles: true })); }
  };
  const lineStart = (pos: number) => ta.value.lastIndexOf('\n', pos - 1) + 1;

  ta.addEventListener('input', () => { o.onInput(ta.value); paint(); check(); });
  ta.addEventListener('scroll', sync);
  ta.addEventListener('keydown', (e) => {
    if (e.defaultPrevented) return; // the autocomplete dropdown handled it
    const v = ta.value, s = ta.selectionStart, en = ta.selectionEnd;
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); o.onSubmit?.(); return; }
    if (e.key === 'Tab') {
      e.preventDefault();
      const ls = lineStart(s);
      if (s === en && !e.shiftKey) return insert('  ');
      // Indent / outdent every selected line.
      const block = v.slice(ls, en);
      const out = e.shiftKey ? block.replace(/^ {1,2}/gm, '') : block.replace(/^/gm, '  ');
      insert(out, ls, en);
      ta.setSelectionRange(ls, ls + out.length);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      const ls = lineStart(s);
      const indent = /^[ \t]*/.exec(v.slice(ls, s))![0];
      const prev = v.slice(0, s).trimEnd().slice(-1);
      const next = v.slice(en).match(/^[ \t]*(.)?/)?.[1];
      const opens = prev === '{' || prev === '[';
      if (opens && ((prev === '{' && next === '}') || (prev === '[' && next === ']'))) {
        insert(`\n${indent}  \n${indent}`);
        const c = s + 1 + indent.length + 2;
        ta.setSelectionRange(c, c);
      } else insert(`\n${indent}${opens ? '  ' : ''}`);
      return;
    }
    // Typing a closer on a blank line: dedent it to match its opener.
    if ((e.key === '}' || e.key === ']') && s === en) {
      const ls = lineStart(s);
      const before = v.slice(ls, s);
      if (/^ {2,}$/.test(before)) { e.preventDefault(); insert(before.slice(2) + e.key, ls, s); }
    }
  });
  paint();
  check();
  return { el, ta };
}
