/**
 * Toolbox batch 2 (design/v29-tools2.html): encoding repair, JSON <-> XML, CSV -> SQL, regex test.
 * Pure functions, no I/O. Shared with the renderer (imported as '../main/tools2'), tested by the
 * main test runner. 国密 is deferred (user, 2026-11-27); certificates live in certparse.ts.
 */

// =============================================================== encoding
export type Enc = 'utf-8' | 'gbk' | 'gb18030' | 'big5' | 'latin1' | 'utf-16le';
export const ENCODINGS: { id: Enc; label: string }[] = [
  { id: 'utf-8', label: 'UTF-8' }, { id: 'gbk', label: 'GBK' }, { id: 'gb18030', label: 'GB18030' },
  { id: 'big5', label: 'Big5' }, { id: 'latin1', label: 'Latin-1' }, { id: 'utf-16le', label: 'UTF-16' },
];

/** Decode bytes; `fatal` makes invalid sequences throw instead of becoming U+FFFD. */
export function decodeBytes(b: Uint8Array, enc: Enc, fatal = false): string {
  // TextDecoder('latin1') is really windows-1252, which maps 0x80-0x9F to curly quotes etc. Real
  // ISO-8859-1 (what Java / iconv mean by Latin-1, and what mojibake comes from) maps every byte to
  // the code point of the same value: do that directly so encode/decode round-trip exactly.
  if (enc === 'latin1') { let s = ''; for (const x of b) s += String.fromCharCode(x); return s; }
  return new TextDecoder(enc, { fatal }).decode(b);
}

/**
 * How "normal" a decoded string looks, 0..1. Rewards common CJK and ASCII text; punishes U+FFFD,
 * control characters, private-use and rare CJK Extension/compatibility ranges that typical mojibake
 * (UTF-8 bytes shown as GBK, and vice versa) is full of.
 */
export function plausibility(s: string): number {
  if (!s) return 0;
  let good = 0, bad = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (c === 0xfffd) { bad += 3; continue; }
    if (c < 0x20 && c !== 9 && c !== 10 && c !== 13) { bad += 2; continue; }
    if (c < 0x7f) { good += 1; continue; }
    // CJK unified: common characters count as good; rare ones count partly as bad. Mojibake decoded
    // as Chinese is all valid CJK but almost never the common characters real text is made of, so
    // without the penalty two all-CJK readings would tie.
    if (c >= 0x4e00 && c <= 0x9fff) { if (COMMON.has(ch)) good += 2; else { good += 0.3; bad += 0.7; } continue; }
    if ((c >= 0x3000 && c <= 0x303f) || (c >= 0xff00 && c <= 0xffef)) { good += 1; continue; } // CJK punctuation / full-width
    if (c >= 0x80 && c <= 0xff) { bad += 0.8; continue; }   // Latin-1 supplement: typical of UTF-8 read as Latin-1
    if (c >= 0xe000 && c <= 0xf8ff) { bad += 2; continue; } // private use
    bad += 1;
  }
  return good / (good + bad || 1);
}
// The ~300 most frequent Chinese characters: real text hits these far more often than mojibake.
const COMMON = new Set([...'的一是在不了有和人这中大为上个国我以要他时来用们生到作地于出就分对成会可主发年动同工也能下过子说产种面而方后多定行学法所民得经十三之进着等部度家电力里如水化高自二理起小物现实加量都两体制机当使点从业本去把性好应开它合还因由其些然前外天政四日那社义事平形相全表间样与关各重新线内数正心反你明看原又么利比或但质气第向道命此变条只没结解问意建月公无系军很情者最立代想已通并提直题党程展五果料象员革位入常文总次品式活设及管特件长求老头基资边流路级少图山统接知较将组见计别她手角期根论运农指几九区强放决西被干做必战先回则任取据处理府研质政导务电服员事表业定数报利保务产政项系统账号密码登录连接失败错误成功设备地址端口服务器数据库日志用户网络配置文件时间状态信息检查测试运维部署环境生产版本更新安装下载上传']);

export interface Repair { why: string; text: string; score: number; enc: string }

/**
 * Mojibake repair. Takes garbled text as SHOWN, and tries the usual mistakes: the original bytes were
 * in encoding A but displayed as B. Re-encode the shown text with B to get the bytes back, decode
 * with A. `encodeAs` is injected (iconv-lite in the app) because TextEncoder only does UTF-8.
 */
export function repairMojibake(shown: string, encodeAs: (s: string, enc: Enc) => Uint8Array): Repair[] {
  // A route is only valid if the shown text survives being re-encoded with the "shown as" encoding
  // losslessly; otherwise characters got replaced by '?' and the "repair" is garbage that merely
  // looks like clean ASCII.
  const lossless = (bytes: Uint8Array, enc: Enc) => decodeBytes(bytes, enc) === shown;
  const pairs: [Enc, Enc, string][] = [
    ['utf-8', 'gbk', 'UTF-8 的内容被当成 GBK 显示了'],
    ['gbk', 'utf-8', 'GBK 的内容被当成 UTF-8 显示了'],
    ['utf-8', 'latin1', 'UTF-8 的内容被当成 Latin-1 显示了'],
    ['gbk', 'latin1', 'GBK 的内容被当成 Latin-1 显示了'],
    ['big5', 'gbk', 'Big5（繁体）的内容被当成 GBK 显示了'],
    ['utf-8', 'big5', 'UTF-8 的内容被当成 Big5 显示了'],
  ];
  const out: Repair[] = [];
  for (const [orig, shownAs, why] of pairs) {
    let bytes: Uint8Array;
    try { bytes = encodeAs(shown, shownAs); } catch { continue; }
    if (!lossless(bytes, shownAs)) continue;
    let text: string;
    try { text = decodeBytes(bytes, orig, true); } catch {
      try { text = decodeBytes(bytes, orig, false); } catch { continue; }
    }
    if (text === shown) continue;
    out.push({ why, text, score: plausibility(text), enc: orig });
  }
  out.push({ why: '原样（不需要还原）', text: shown, score: plausibility(shown) * 0.98, enc: 'as-is' });
  // Same text from two routes: keep the better-explained (first) one.
  const seen = new Set<string>();
  return out.filter((r) => (seen.has(r.text) ? false : (seen.add(r.text), true))).sort((a, b) => b.score - a.score);
}

/** Guess the encoding of raw file bytes: BOM, then strict UTF-8, then the most plausible of the rest. */
export function guessEncoding(b: Uint8Array): { enc: Enc; bom: number; text: string } {
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return { enc: 'utf-8', bom: 3, text: decodeBytes(b.subarray(3), 'utf-8') };
  if (b[0] === 0xff && b[1] === 0xfe) return { enc: 'utf-16le', bom: 2, text: decodeBytes(b.subarray(2), 'utf-16le') };
  try { return { enc: 'utf-8', bom: 0, text: decodeBytes(b, 'utf-8', true) }; } catch { /* not UTF-8 */ }
  let best: { enc: Enc; bom: number; text: string; s: number } = { enc: 'gb18030', bom: 0, text: decodeBytes(b, 'gb18030'), s: -1 };
  for (const enc of ['gb18030', 'big5', 'latin1'] as Enc[]) {
    const text = decodeBytes(b, enc);
    const s = plausibility(text.slice(0, 4000));
    if (s > best.s) best = { enc, bom: 0, text, s };
  }
  return { enc: best.enc, bom: 0, text: best.text };
}

export function toHex(b: Uint8Array, sep = ' '): string {
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join(sep);
}
/** "e4 bd a0", "e4bda0", "0xe4,0xbd" and "\xe4\xbd" all parse. */
export function parseHex(s: string): Uint8Array | null {
  const t = s.replace(/0x|\\x|[\s,:;-]/gi, '');
  if (!t || t.length % 2 || /[^0-9a-f]/i.test(t)) return null;
  return Uint8Array.from(t.match(/../g)!.map((x) => parseInt(x, 16)));
}

// =============================================================== JSON <-> XML
export interface XmlOpts { attrs: 'at' | 'obj' | 'drop'; arrays: boolean; keepNs: boolean; types: boolean; indent: number }
/** arrays: also wrap a child that appears only once (repeated children are always arrays). */
export const XML_DEFAULTS: XmlOpts = { attrs: 'at', arrays: false, keepNs: false, types: false, indent: 2 };

export class XmlError extends Error { constructor(msg: string, readonly line: number, readonly col: number) { super(msg); } }

interface XNode { name: string; attrs: [string, string][]; kids: (XNode | string)[] }

const ENT: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
function unescapeXml(s: string, at: () => [number, number]): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (!(n >= 0 && n <= 0x10ffff)) { const [l, c] = at(); throw new XmlError(`实体 ${m} 不合法`, l, c); }
      return String.fromCodePoint(n);
    }
    if (e in ENT) return ENT[e];
    const [l, c] = at(); throw new XmlError(`不认识的实体 ${m}（XML 里只有 &lt; &gt; &amp; &quot; &apos;）`, l, c);
  });
}

/**
 * Small, strict XML parser (elements, attributes, text, CDATA, comments, PIs, a DOCTYPE without an
 * internal subset). No external entities are ever resolved: there's nothing to fetch, so no XXE.
 */
export function parseXml(src: string): XNode {
  let i = 0;
  const pos = (at = i): [number, number] => { const before = src.slice(0, at); const l = before.split('\n').length; return [l, at - before.lastIndexOf('\n')]; };
  const fail = (m: string, at = i): never => { const [l, c] = pos(at); throw new XmlError(m, l, c); };
  const skipMisc = () => {
    for (;;) {
      while (i < src.length && /\s/.test(src[i])) i++;
      if (src.startsWith('<?', i)) { const e = src.indexOf('?>', i); if (e < 0) fail('<? 没有结束'); i = e + 2; continue; }
      if (src.startsWith('<!--', i)) { const e = src.indexOf('-->', i); if (e < 0) fail('注释 <!-- 没有结束'); i = e + 3; continue; }
      if (src.startsWith('<!DOCTYPE', i)) { if (src.indexOf('[', i) >= 0 && src.indexOf('[', i) < src.indexOf('>', i)) fail('不支持带内部定义的 DOCTYPE'); const e = src.indexOf('>', i); if (e < 0) fail('DOCTYPE 没有结束'); i = e + 1; continue; }
      return;
    }
  };
  const NAME = /[A-Za-z_À-￿][\w.\-:·À-￿]*/y;
  const name = () => { NAME.lastIndex = i; const m = NAME.exec(src); if (!m) fail('这里应该是标签名'); i += m![0].length; return m![0]; };
  const element = (): XNode => {
    if (src[i] !== '<') fail('这里应该是 <');
    const start = i; i++;
    const n = name();
    const attrs: [string, string][] = [];
    for (;;) {
      while (/\s/.test(src[i] ?? '')) i++;
      if (src.startsWith('/>', i)) { i += 2; return { name: n, attrs, kids: [] }; }
      if (src[i] === '>') { i++; break; }
      if (i >= src.length) fail(`<${n}> 没有结束`, start);
      const an = name();
      while (/\s/.test(src[i] ?? '')) i++;
      if (src[i] !== '=') fail(`属性 ${an} 后面应该是 =`);
      i++;
      while (/\s/.test(src[i] ?? '')) i++;
      const q = src[i];
      if (q !== '"' && q !== "'") fail(`属性 ${an} 的值要用引号括起来`);
      const e = src.indexOf(q, i + 1);
      if (e < 0) fail(`属性 ${an} 的引号没有结束`);
      const at = i;
      if (attrs.some(([k]) => k === an)) fail(`属性 ${an} 重复了`);
      attrs.push([an, unescapeXml(src.slice(i + 1, e), () => pos(at))]);
      i = e + 1;
    }
    const kids: (XNode | string)[] = [];
    for (;;) {
      if (i >= src.length) fail(`<${n}> 没有对应的 </${n}>`, start);
      if (src.startsWith('</', i)) {
        const at = i; i += 2;
        const close = name();
        if (close !== n) fail(`结束标签不配对：前面是 <${n}>，这里是 </${close}>`, at);
        while (/\s/.test(src[i] ?? '')) i++;
        if (src[i] !== '>') fail(`</${close} 后面应该是 >`);
        i++;
        return { name: n, attrs, kids };
      }
      if (src.startsWith('<!--', i)) { const e = src.indexOf('-->', i); if (e < 0) fail('注释没有结束'); i = e + 3; continue; }
      if (src.startsWith('<![CDATA[', i)) { const e = src.indexOf(']]>', i); if (e < 0) fail('CDATA 没有结束'); kids.push(src.slice(i + 9, e)); i = e + 3; continue; }
      if (src.startsWith('<?', i)) { const e = src.indexOf('?>', i); if (e < 0) fail('<? 没有结束'); i = e + 2; continue; }
      if (src[i] === '<') { kids.push(element()); continue; }
      const e = src.indexOf('<', i);
      const at = i;
      const raw = src.slice(i, e < 0 ? src.length : e);
      kids.push(unescapeXml(raw, () => pos(at)));
      i = e < 0 ? src.length : e;
    }
  };
  skipMisc();
  if (i >= src.length) fail('内容是空的');
  const root = element();
  skipMisc();
  if (i < src.length) fail('根元素后面还有多余内容（XML 只能有一个根元素）');
  return root;
}

const localName = (n: string, keepNs: boolean) => (keepNs ? n : n.slice(n.indexOf(':') + 1));
const typed = (s: string, on: boolean): unknown => {
  if (!on) return s;
  if (/^-?(0|[1-9]\d{0,14})(\.\d+)?$/.test(s)) return Number(s);
  if (s === 'true') return true;
  if (s === 'false') return false;
  return s;
};

function nodeToJson(n: XNode, o: XmlOpts): unknown {
  const els = n.kids.filter((k): k is XNode => typeof k !== 'string');
  const text = n.kids.filter((k): k is string => typeof k === 'string').join('');
  const attrs = n.attrs.filter(([k]) => o.keepNs || !(k === 'xmlns' || k.startsWith('xmlns:')));
  const hasAttrs = o.attrs !== 'drop' && attrs.length > 0;
  if (!els.length && !hasAttrs) return typed(text.trim(), o.types);
  const obj: Record<string, unknown> = {};
  if (hasAttrs) {
    if (o.attrs === 'at') for (const [k, v] of attrs) obj[`@${localName(k, o.keepNs)}`] = typed(v, o.types);
    else obj._attr = Object.fromEntries(attrs.map(([k, v]) => [localName(k, o.keepNs), typed(v, o.types)]));
  }
  // Group children by name first. A name seen more than once becomes an array, so no element is ever
  // lost. With `arrays` on, a name seen once is also wrapped in an array, for consumers that always
  // expect a list there (e.g. a <device> list that sometimes has just one entry).
  const byName = new Map<string, unknown[]>();
  for (const e of els) {
    const k = localName(e.name, o.keepNs);
    if (!byName.has(k)) byName.set(k, []);
    byName.get(k)!.push(nodeToJson(e, o));
  }
  for (const [k, vs] of byName) obj[k] = vs.length > 1 || o.arrays ? vs : vs[0];
  if (text.trim()) obj['#text'] = typed(text.trim(), o.types);
  return obj;
}

export function xmlToJson(src: string, o: XmlOpts = XML_DEFAULTS): string {
  const root = parseXml(src);
  return JSON.stringify({ [localName(root.name, o.keepNs)]: nodeToJson(root, o) }, null, o.indent);
}

const escText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s: string) => escText(s).replace(/"/g, '&quot;');
const XML_NAME_RE = /^[A-Za-z_À-￿][\w.\-:·À-￿]*$/;

export function jsonToXml(src: string, o: XmlOpts = XML_DEFAULTS): string {
  let v: unknown;
  try { v = JSON.parse(src); } catch (e: any) { throw new XmlError(`JSON 格式不对：${e.message}`, 1, 1); }
  const pad = (d: number) => ' '.repeat(o.indent * d);
  const checkName = (k: string) => { if (!XML_NAME_RE.test(k)) throw new XmlError(`「${k}」不能当 XML 标签名（不能以数字开头，不能有空格和特殊符号）`, 1, 1); return k; };
  const el = (k: string, val: unknown, d: number): string => {
    if (Array.isArray(val)) return val.map((x) => el(k, x, d)).join('');
    checkName(k);
    if (val === null || val === undefined) return `${pad(d)}<${k}/>\n`;
    if (typeof val !== 'object') return `${pad(d)}<${k}>${escText(String(val))}</${k}>\n`;
    const ent = Object.entries(val as Record<string, unknown>);
    const attrs = ent.filter(([kk]) => kk.startsWith('@')).map(([kk, vv]) => ` ${checkName(kk.slice(1))}="${escAttr(String(vv))}"`);
    const attrObj = (val as any)._attr && typeof (val as any)._attr === 'object' ? Object.entries((val as any)._attr).map(([kk, vv]) => ` ${checkName(kk)}="${escAttr(String(vv))}"`) : [];
    const text = (val as any)['#text'];
    const kids = ent.filter(([kk]) => !kk.startsWith('@') && kk !== '#text' && kk !== '_attr');
    const open = `<${k}${attrs.join('')}${attrObj.join('')}`;
    if (!kids.length) return text === undefined ? `${pad(d)}${open}/>\n` : `${pad(d)}${open}>${escText(String(text))}</${k}>\n`;
    return `${pad(d)}${open}>${text !== undefined ? escText(String(text)) : ''}\n${kids.map(([kk, vv]) => el(kk, vv, d + 1)).join('')}${pad(d)}</${k}>\n`;
  };
  const top = v && typeof v === 'object' && !Array.isArray(v) ? Object.entries(v as object) : [];
  const body = top.length === 1 ? el(top[0][0], top[0][1], 0) : el('root', v, 0);
  return `<?xml version="1.0" encoding="UTF-8"?>\n${body}`.trimEnd();
}

// =============================================================== CSV -> SQL
export type Dialect = 'mysql' | 'pg' | 'oracle';
export type ColType = 'int' | 'decimal' | 'datetime' | 'date' | 'bool' | 'text';
export const COL_LABEL: Record<ColType, string> = { int: '整数', decimal: '小数', datetime: '时间', date: '日期', bool: '是/否', text: '文本' };

/** RFC 4180 CSV: quoted fields, "" escapes, newlines inside quotes, CRLF. Delimiter auto-detected. */
export function parseCsv(src: string, delim?: string): { rows: string[][]; delim: string } {
  const text = src.replace(/^﻿/, '');
  const d = delim ?? detectDelim(text);
  const rows: string[][] = [];
  let row: string[] = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; }
      else f += c;
      continue;
    }
    if (c === '"' && f === '') { q = true; continue; }
    if (c === d) { row.push(f); f = ''; continue; }
    if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(f); f = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
      continue;
    }
    f += c;
  }
  if (f !== '' || row.length) { row.push(f); if (row.length > 1 || row[0] !== '') rows.push(row); }
  return { rows, delim: d };
}
function detectDelim(text: string): string {
  const head = text.split(/\r?\n/).slice(0, 5).join('\n');
  const score = (d: string) => { const counts = head.split('\n').map((l) => l.split(d).length - 1); return counts.every((n) => n === counts[0]) ? counts[0] * 2 : Math.min(...counts); };
  return [',', '\t', ';', '|'].reduce((best, d) => (score(d) > score(best) ? d : best), ',');
}

const RE_INT = /^-?(0|[1-9]\d*)$/;
const RE_DEC = /^-?(0|[1-9]\d*)\.\d+$/;
const RE_DT = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;
const RE_D = /^\d{4}-\d{2}-\d{2}$/;
export function guessType(values: string[]): ColType {
  const v = values.filter((x) => x !== '');
  if (!v.length) return 'text';
  // Leading zeros (phone numbers, codes like 000123) stay text: as a number they'd lose the zeros.
  // 16+ digit integers (ID numbers, bank cards, snowflake IDs) don't fit a JS number or many DB
  // numeric columns exactly: keep them text, never int or decimal.
  if (v.some((x) => RE_INT.test(x) && x.replace('-', '').length >= 16)) return 'text';
  if (v.every((x) => RE_INT.test(x))) return 'int';
  if (v.every((x) => RE_INT.test(x) || RE_DEC.test(x))) return 'decimal';
  if (v.every((x) => RE_DT.test(x))) return 'datetime';
  if (v.every((x) => RE_D.test(x))) return 'date';
  if (v.every((x) => /^(true|false)$/i.test(x))) return 'bool';
  return 'text';
}

export function quoteIdent(name: string, d: Dialect): string {
  if (!name.trim()) throw new Error('列名或表名不能为空');
  return d === 'mysql' ? `\`${name.replace(/`/g, '``')}\`` : `"${name.replace(/"/g, '""')}"`;
}
export function sqlLiteral(v: string, t: ColType, d: Dialect, emptyAs: 'null' | 'empty'): string {
  if (v === '') return emptyAs === 'null' || t !== 'text' ? 'NULL' : "''";
  if (t === 'int' || t === 'decimal') return v;
  if (t === 'bool') return d === 'pg' ? (/^true$/i.test(v) ? 'TRUE' : 'FALSE') : (/^true$/i.test(v) ? '1' : '0');
  const s = `'${v.replace(/'/g, "''")}'`;
  if (d === 'oracle' && t === 'datetime') return `TO_TIMESTAMP(${s}, 'YYYY-MM-DD HH24:MI:SS')`;
  if (d === 'oracle' && t === 'date') return `TO_DATE(${s}, 'YYYY-MM-DD')`;
  // MySQL needs backslashes doubled too (NO_BACKSLASH_ESCAPES is off by default).
  return d === 'mysql' ? s.replace(/\\/g, '\\\\') : s;
}
const SQL_TYPE: Record<Dialect, Record<ColType, string>> = {
  mysql: { int: 'BIGINT', decimal: 'DECIMAL(20,6)', datetime: 'DATETIME', date: 'DATE', bool: 'TINYINT(1)', text: 'VARCHAR(255)' },
  pg: { int: 'BIGINT', decimal: 'NUMERIC(20,6)', datetime: 'TIMESTAMP', date: 'DATE', bool: 'BOOLEAN', text: 'VARCHAR(255)' },
  oracle: { int: 'NUMBER(19)', decimal: 'NUMBER(20,6)', datetime: 'TIMESTAMP', date: 'DATE', bool: 'NUMBER(1)', text: 'VARCHAR2(255)' },
};

/** Column type for CREATE TABLE. Text columns longer than 255 chars get a long-text type. */
function columnType(t: ColType, d: Dialect, maxLen: number): string {
  if (t !== 'text' || maxLen <= 255) return SQL_TYPE[d][t];
  return d === 'mysql' ? 'TEXT' : d === 'pg' ? 'TEXT' : 'VARCHAR2(4000)';
}

export interface CsvSqlOpts { table: string; dialect: Dialect; mode: 'insert' | 'create' | 'update'; batch: number; emptyAs: 'null' | 'empty'; types: ColType[]; key?: number }
export function csvToSql(header: string[], rows: string[][], o: CsvSqlOpts): string {
  const t = quoteIdent(o.table, o.dialect);
  const cols = header.map((h) => quoteIdent(h, o.dialect));
  const lit = (r: string[], i: number) => sqlLiteral(r[i] ?? '', o.types[i] ?? 'text', o.dialect, o.emptyAs);
  const out: string[] = [];
  if (o.mode === 'create') {
    const w = header.map((_, i) => `  ${cols[i]} ${columnType(o.types[i] ?? 'text', o.dialect, Math.max(1, ...rows.map((r) => (r[i] ?? '').length)))}`);
    out.push(`CREATE TABLE ${t} (\n${w.join(',\n')}\n);`);
  }
  if (o.mode === 'update') {
    const k = o.key ?? 0;
    if (k < 0 || k >= header.length) throw new Error('请选择按哪一列匹配（主键）');
    for (const r of rows) {
      const sets = header.map((_, i) => i).filter((i) => i !== k).map((i) => `${cols[i]} = ${lit(r, i)}`);
      if (!sets.length) throw new Error('只有一列，没有可以更新的字段');
      out.push(`UPDATE ${t} SET ${sets.join(', ')} WHERE ${cols[k]} = ${lit(r, k)};`);
    }
    return out.join('\n');
  }
  const head = `INSERT INTO ${t} (${cols.join(', ')}) VALUES`;
  const n = o.dialect === 'oracle' ? 1 : Math.max(1, o.batch); // Oracle has no multi-row VALUES before 23c
  for (let i = 0; i < rows.length; i += n) {
    const vals = rows.slice(i, i + n).map((r) => `(${header.map((_, j) => lit(r, j)).join(', ')})`);
    out.push(n === 1 ? `${head} ${vals[0]};` : `${head}\n  ${vals.join(',\n  ')};`);
  }
  return out.join('\n');
}

// =============================================================== regex
export interface RxMatch { index: number; end: number; text: string; groups: (string | undefined)[]; named?: Record<string, string | undefined> }
export interface RxResult { ok: true; matches: RxMatch[]; truncated: boolean; replaced?: string }
export type RxOut = RxResult | { ok: false; error: string };

const RX_MAX = 2000;
/** Run a regex safely-ish: capped matches, and zero-width matches don't loop forever. */
export function runRegex(pattern: string, flags: string, text: string, replace?: string): RxOut {
  if (!pattern) return { ok: true, matches: [], truncated: false };
  let re: RegExp;
  const f = [...new Set(flags.replace(/[^gimsuy]/g, '') + 'g')].join('');
  try { re = new RegExp(pattern, f); } catch (e: any) { return { ok: false, error: zhRegexError(e.message) }; }
  const matches: RxMatch[] = [];
  let m: RegExpExecArray | null;
  let truncated = false;
  while ((m = re.exec(text))) {
    matches.push({ index: m.index, end: m.index + m[0].length, text: m[0], groups: m.slice(1), ...(m.groups ? { named: { ...m.groups } } : {}) });
    if (m[0] === '') re.lastIndex++;
    if (matches.length >= RX_MAX) { truncated = true; break; }
  }
  const out: RxResult = { ok: true, matches, truncated };
  if (replace !== undefined) {
    const g = flags.includes('g') ? f : f.replace('g', '');
    out.replaced = text.replace(new RegExp(pattern, g), replace);
  }
  return out;
}
function zhRegexError(msg: string): string {
  const m = msg.replace(/^Invalid regular expression: \/.*\/[a-z]*: /, '');
  const map: [RegExp, string][] = [
    [/Unterminated group/i, '括号 ( 没有配对的 )'], [/Unmatched '\)'/i, '多了一个 )'], [/Unterminated character class/i, '方括号 [ 没有结束'],
    [/Nothing to repeat/i, '量词（* + ? {n}）前面没有内容'], [/Invalid group/i, '分组写法不对'], [/Lone quantifier brackets/i, '花括号 { } 写法不对'],
    [/Invalid escape/i, '转义写法不对'], [/numbers out of order/i, '{n,m} 里 n 比 m 大'], [/Range out of order/i, '字符范围写反了，比如 [z-a]'],
  ];
  for (const [re, zh] of map) if (re.test(m)) return `${zh}（${m}）`;
  return m;
}

/** Notes where JS regex differs from what people paste from Java / Python. */
export function regexCompatNotes(pattern: string): string[] {
  const n: string[] = [];
  if (/\(\?P<\w+>/.test(pattern)) n.push('Python 的命名分组 (?P<名字>…) 在 JavaScript 里写成 (?<名字>…)');
  if (/\\[AZz]/.test(pattern)) n.push('\\A \\Z 是 Java / Python 的写法，JavaScript 里用 ^ 和 $（多行时配合 m 标记）');
  if (/\(\?[imsx]+\)/.test(pattern)) n.push('行内标记 (?i) 这种写法 JavaScript 不支持，请用右边的 i / m / s 开关');
  if (/\\p\{/.test(pattern)) n.push('\\p{…} 需要打开 u 标记');
  if (/[*+?}]\+/.test(pattern)) n.push('占有量词 *+ ++ 是 Java 的写法，JavaScript 不支持');
  return n;
}

export const REGEX_SNIPPETS: { label: string; re: string }[] = [
  { label: 'IPv4', re: '\\b(?:(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)\\.){3}(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)\\b' },
  { label: '手机号', re: '\\b1[3-9]\\d{9}\\b' },
  { label: '身份证', re: '\\b\\d{17}[\\dXx]\\b' },
  { label: '日期时间', re: '\\d{4}-\\d{2}-\\d{2}[ T]\\d{2}:\\d{2}:\\d{2}' },
  { label: '日志级别', re: '\\b(ERROR|WARN|INFO|DEBUG|TRACE|FATAL)\\b' },
  { label: '邮箱', re: '[\\w.+-]+@[\\w-]+(?:\\.[\\w-]+)+' },
  { label: 'URL', re: 'https?://[^\\s"\'<>]+' },
  { label: '端口', re: ':(\\d{2,5})\\b' },
];
