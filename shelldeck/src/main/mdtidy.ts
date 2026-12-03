/**
 * Markdown tidy-up (design/v31-markdown.html 图 2). Pure, no I/O; shared with the renderer.
 * Never touches the inside of fenced code blocks.
 */

/** Display width: CJK and full-width characters count 2, so tables line up in a monospace font. */
export function textWidth(s: string): number {
  let w = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    w += (c >= 0x1100 && (c <= 0x115f || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6) || (c >= 0x1f300 && c <= 0x1faff) || (c >= 0x20000 && c <= 0x3fffd))) ? 2 : 1;
  }
  return w;
}
const padTo = (s: string, w: number, align: Align) => {
  const gap = Math.max(0, w - textWidth(s));
  if (align === 'right') return ' '.repeat(gap) + s;
  if (align === 'center') return ' '.repeat(Math.floor(gap / 2)) + s + ' '.repeat(Math.ceil(gap / 2));
  return s + ' '.repeat(gap);
};
type Align = 'left' | 'right' | 'center' | 'none';

/** Split a table row on unescaped pipes (not inside `code`). */
export function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const out: string[] = [];
  let cur = '', code = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\' && s[i + 1] === '|') { cur += '\\|'; i++; continue; }
    if (c === '`') code = !code;
    if (c === '|' && !code) { out.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  out.push(cur.trim());
  return out;
}
const SEP_CELL = /^:?-+:?$/;
const isSepRow = (line: string) => line.includes('-') && splitRow(line).every((c) => SEP_CELL.test(c.replace(/\s/g, '')));
const looksRow = (line: string) => /\|/.test(line) && line.trim() !== '';

/** Re-render a table (header + separator + rows) with aligned columns. */
export function formatTable(lines: string[]): string[] {
  const rows = lines.map(splitRow);
  const sep = rows[1];
  const n = Math.max(...rows.map((r) => r.length));
  const aligns: Align[] = Array.from({ length: n }, (_, i) => {
    const c = (sep[i] ?? '').replace(/\s/g, '');
    return c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : 'none';
  });
  const body = rows.filter((_, i) => i !== 1).map((r) => Array.from({ length: n }, (_, i) => r[i] ?? ''));
  const widths = Array.from({ length: n }, (_, i) => Math.max(3, ...body.map((r) => textWidth(r[i]))));
  const line = (r: string[]) => `| ${r.map((c, i) => padTo(c, widths[i], aligns[i])).join(' | ')} |`;
  const sepLine = `| ${widths.map((w, i) => {
    const a = aligns[i];
    return a === 'center' ? `:${'-'.repeat(w - 2)}:` : a === 'right' ? `${'-'.repeat(w - 1)}:` : a === 'left' ? `:${'-'.repeat(w - 1)}` : '-'.repeat(w);
  }).join(' | ')} |`;
  return [line(body[0]), sepLine, ...body.slice(1).map(line)];
}

export interface TidyChange { kind: 'table' | 'list' | 'heading' | 'blank' | 'trailing' | 'fence'; text: string }
export interface TidyResult { text: string; changes: TidyChange[] }

const KIND_TEXT: Record<TidyChange['kind'], string> = {
  table: '表格列已对齐', list: '列表符号统一成 -', heading: '标题 # 后面补上空格（不然不会变成标题）',
  blank: '多余空行合并，标题前后补空行', trailing: '去掉行尾空格', fence: '代码块补上结束的 ```',
};
/** One-line summaries, one per kind of change, with counts. */
export function summarize(changes: TidyChange[]): string[] {
  const n = new Map<TidyChange['kind'], number>();
  for (const c of changes) n.set(c.kind, (n.get(c.kind) ?? 0) + 1);
  return [...n].map(([k, v]) => `${KIND_TEXT[k]}${v > 1 ? `（${v} 处）` : ''}`);
}

/**
 * Tidy a document: align tables, unify bullets to "-", "##x" -> "## x", trim trailing spaces,
 * collapse 3+ blank lines to 1, blank line around headings, close an unterminated code fence.
 */
export function tidy(src: string): TidyResult {
  const changes: TidyChange[] = [];
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let fence: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    let l = lines[i];
    const fm = /^(\s*)(`{3,}|~{3,})/.exec(l);
    if (fence) {
      out.push(l);
      if (fm && fm[2][0] === fence[0] && fm[2].length >= fence.length && l.trim() === fm[2]) fence = null;
      continue;
    }
    if (fm) { fence = fm[2]; out.push(l.replace(/\s+$/, '')); continue; }
    // Trailing whitespace goes, except exactly two spaces after text (a Markdown hard line break).
    const hardBreak = /\S {2}$/.test(l);
    const t = hardBreak ? l : l.replace(/\s+$/, '');
    if (t !== l) { changes.push({ kind: 'trailing', text: `第 ${i + 1} 行` }); l = t; }
    // table block
    if (looksRow(l) && i + 1 < lines.length && isSepRow(lines[i + 1])) {
      const block = [l, lines[i + 1]];
      let j = i + 2;
      while (j < lines.length && looksRow(lines[j]) && !/^\s*$/.test(lines[j])) block.push(lines[j++].replace(/\s+$/, ''));
      const f = formatTable(block);
      if (f.join('\n') !== block.join('\n')) changes.push({ kind: 'table', text: `第 ${i + 1} 行的表格` });
      if (out.length && out[out.length - 1].trim() !== '') out.push('');
      out.push(...f);
      i = j - 1;
      if (i + 1 < lines.length && lines[i + 1].trim() !== '') out.push('');
      continue;
    }
    // headings: "##x" -> "## x" (but not "#123" issue refs or "#!/bin/bash")
    const hm = /^(#{1,6})([^#\s!\d].*)$/.exec(l);
    if (hm) { l = `${hm[1]} ${hm[2]}`; changes.push({ kind: 'heading', text: `第 ${i + 1} 行` }); }
    // bullets: * or + -> -
    const bm = /^(\s*)[*+](\s+)(.*)$/.exec(l);
    if (bm && !/^\s*\*\s*\*\s*\*/.test(l)) { l = `${bm[1]}-${bm[2]}${bm[3]}`; changes.push({ kind: 'list', text: `第 ${i + 1} 行` }); }
    if (/^#{1,6}\s/.test(l)) {
      if (out.length && out[out.length - 1].trim() !== '') { out.push(''); changes.push({ kind: 'blank', text: `第 ${i + 1} 行前` }); }
      out.push(l);
      if (i + 1 < lines.length && lines[i + 1].trim() !== '') { out.push(''); changes.push({ kind: 'blank', text: `第 ${i + 1} 行后` }); }
      continue;
    }
    if (l.trim() === '' && out.length && out[out.length - 1].trim() === '') { changes.push({ kind: 'blank', text: `第 ${i + 1} 行` }); continue; }
    out.push(l);
  }
  if (fence) { out.push(fence); changes.push({ kind: 'fence', text: '文末' }); }
  // No blank lines at the very start; exactly one newline at the end.
  while (out.length && out[0].trim() === '') { out.shift(); changes.push({ kind: 'blank', text: '开头' }); }
  while (out.length > 1 && out[out.length - 1].trim() === '' && out[out.length - 2].trim() === '') out.pop();
  const text = out.join('\n').replace(/\n*$/, '\n');
  return { text, changes };
}

/**
 * Spreadsheet paste -> Markdown table. Excel / WPS put tab-separated text on the clipboard (and
 * an HTML table); we use the text. Returns null unless it's clearly a grid (2+ rows, 2+ columns,
 * same column count on every row).
 */
export function tsvToTable(text: string): { md: string; rows: number; cols: number } | null {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n');
  if (lines.length < 2 || !lines.every((l) => l.includes('\t'))) return null;
  const rows = lines.map((l) => l.split('\t').map((c) => c.trim().replace(/\|/g, '\\|').replace(/^"(.*)"$/s, '$1').replace(/\n/g, ' ')));
  const n = rows[0].length;
  if (n < 2 || !rows.every((r) => r.length === n)) return null;
  const md = formatTable([rows[0].join(' | '), Array(n).fill('---').join(' | '), ...rows.slice(1).map((r) => r.join(' | '))]).join('\n');
  return { md, rows: rows.length, cols: n };
}

/** Word / line counts for the status line: CJK characters count one each, other words by spaces. */
export function countText(src: string): { chars: number; lines: number } {
  const plain = src.replace(/```[\s\S]*?```/g, '').replace(/[#>*_`~\-|[\]()!]/g, ' ');
  const cjk = (plain.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) ?? []).length;
  const words = plain.replace(/[\u4e00-\u9fff\u3400-\u4dbf]/g, ' ').split(/\s+/).filter(Boolean).length;
  return { chars: cjk + words, lines: src ? src.split('\n').length : 0 };
}
