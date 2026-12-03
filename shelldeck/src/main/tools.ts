/**
 * Pure logic for the toolbox (design/v26-tools.html). No DOM, no Node: runs in the renderer and is
 * unit-tested from the main-process test runner. Nothing here touches the network or disk.
 */

// ---------------------------------------------------------------- JSON
export interface JsonError { line: number; col: number; message: string }

/** V8 messages -> Chinese, with a 1-based line/col from the reported position. */
export function jsonError(text: string, e: unknown): JsonError {
  const m = String((e as Error)?.message ?? e);
  let pos = Number(/position (\d+)/.exec(m)?.[1]);
  const lc = /line (\d+) column (\d+)/.exec(m);
  let line = 1, col = 1;
  if (lc) { line = Number(lc[1]); col = Number(lc[2]); }
  else if (Number.isFinite(pos)) {
    const before = text.slice(0, pos);
    line = before.split('\n').length;
    col = pos - before.lastIndexOf('\n');
  } else pos = NaN;
  let message = '格式不对';
  // An error reported at the very end means the text stopped early (V8 says "Expected ',' or '}'").
  const atEnd = Number.isFinite(pos) && pos >= text.trimEnd().length;
  if (/Unexpected end/i.test(m) || (atEnd && /Expected ',' or '[}\]]'/i.test(m))) message = '内容不完整，可能少了 } 或 ]';
  else if (/after JSON/i.test(m) || /Unexpected non-whitespace/i.test(m)) message = '结尾多了内容';
  else if (/Expected property name|Expected double-quoted/i.test(m)) message = '字段名要用双引号，或者多了逗号';
  else if (/Expected ',' or '}'/i.test(m)) message = '少了逗号或 }';
  else if (/Expected ',' or ']'/i.test(m)) message = '少了逗号或 ]';
  else if (/Bad control character|Unterminated string/i.test(m)) message = '字符串没有闭合，或者里面有换行';
  else if (/Bad escaped/i.test(m)) message = '字符串里的转义写法不对';
  else { const t = /Unexpected token '?(.)'?/i.exec(m); if (t) message = `这里不该出现 ${t[1]}`; }
  return { line, col, message };
}

export function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, sortKeys((v as any)[k])]));
  return v;
}

export type JsonMode = 'format' | 'minify' | 'escape' | 'unescape';
export function jsonTool(text: string, mode: JsonMode, indent: number | '\t' = 2, sort = false): { ok: true; out: string; depth: number } | { ok: false; error: JsonError } {
  const t = text.trim();
  if (!t) return { ok: true, out: '', depth: 0 };
  if (mode === 'escape') return { ok: true, out: JSON.stringify(text), depth: 0 };
  if (mode === 'unescape') {
    // Accept with or without surrounding quotes.
    const src = /^".*"$/s.test(t) ? t : `"${t.replace(/(?<!\\)"/g, '\\"')}"`;
    try { const s = JSON.parse(src); return { ok: true, out: typeof s === 'string' ? s : JSON.stringify(s), depth: 0 }; } catch (e) { return { ok: false, error: jsonError(src, e) }; }
  }
  let v: unknown;
  try { v = JSON.parse(t); } catch (e) { return { ok: false, error: jsonError(t, e) }; }
  if (sort) v = sortKeys(v);
  const depth = (x: unknown): number => (x && typeof x === 'object' ? 1 + Math.max(0, ...Object.values(x as object).map(depth)) : 0);
  return { ok: true, out: mode === 'minify' ? JSON.stringify(v) : JSON.stringify(v, null, indent), depth: depth(v) };
}

/** Numbers that look like unix timestamps (2001..2100) -> local date string. */
export function timestampHint(n: number): string | null {
  if (!Number.isFinite(n) || !Number.isInteger(n)) return null;
  const ms = n > 1e12 && n < 4.2e12 ? n : n > 1e9 && n < 4.2e9 ? n * 1000 : NaN;
  if (!Number.isFinite(ms)) return null;
  return fmtDate(new Date(ms), ms % 1000 !== 0);
}

// ---------------------------------------------------------------- Base64 / URL
const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true });

export function b64encode(text: string, urlSafe = false): string {
  const bytes = enc.encode(text);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  const s = btoa(bin);
  return urlSafe ? s.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : s;
}

export type B64Result = { ok: true; text: string; isJson: boolean } | { ok: true; binary: Uint8Array; hex: string } | { ok: false; error: string };
export function b64decode(input: string): B64Result {
  let s = input.replace(/\s+/g, '');
  if (!s) return { ok: true, text: '', isJson: false };
  // Accept URL-safe and missing padding.
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(s)) return { ok: false, error: '里面有 Base64 不允许的字符' };
  if (s.length % 4 === 1) return { ok: false, error: '长度不对，可能被截断了' };
  s += '='.repeat((4 - (s.length % 4)) % 4);
  let bin: string;
  try { bin = atob(s); } catch { return { ok: false, error: '不是合法的 Base64' }; }
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  try {
    const text = dec.decode(bytes);
    // Treat as binary if it has control characters other than tab/newline.
    if (/[\x00-\x08\x0E-\x1F]/.test(text)) throw new Error('binary');
    let isJson = false;
    try { const v = JSON.parse(text); isJson = typeof v === 'object' && v !== null; } catch { /* not json */ }
    return { ok: true, text, isJson };
  } catch {
    return { ok: true, binary: bytes, hex: hexDump(bytes) };
  }
}

export function hexDump(bytes: Uint8Array, max = 512): string {
  const out: string[] = [];
  for (let i = 0; i < Math.min(bytes.length, max); i += 16) {
    const row = [...bytes.subarray(i, i + 16)];
    out.push(`${i.toString(16).padStart(8, '0')}  ${row.map((b) => b.toString(16).padStart(2, '0')).join(' ').padEnd(47)}  ${row.map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join('')}`);
  }
  if (bytes.length > max) out.push(`… 共 ${bytes.length} 字节`);
  return out.join('\n');
}

export function urlEncode(s: string, component = true) { return component ? encodeURIComponent(s) : encodeURI(s); }
export function urlDecode(s: string): { ok: true; text: string; params: [string, string][] } | { ok: false; error: string } {
  let text: string;
  try { text = decodeURIComponent(s.replace(/\+/g, ' ')); } catch { return { ok: false, error: '里面有不完整的 %XX 编码' }; }
  const q = s.includes('?') ? s.slice(s.indexOf('?') + 1) : /^[^=&\s]+=/.test(s) ? s : '';
  const params: [string, string][] = [];
  if (q) for (const part of q.split('#')[0].split('&')) {
    if (!part) continue;
    const i = part.indexOf('=');
    const k = i < 0 ? part : part.slice(0, i), v = i < 0 ? '' : part.slice(i + 1);
    try { params.push([decodeURIComponent(k.replace(/\+/g, ' ')), decodeURIComponent(v.replace(/\+/g, ' '))]); } catch { params.push([k, v]); }
  }
  return { ok: true, text, params };
}

// ---------------------------------------------------------------- JWT
export interface JwtInfo { header: any; payload: any; signature: string; alg?: string; exp?: number; iat?: number; nbf?: number }
export function jwtDecode(token: string): { ok: true; info: JwtInfo } | { ok: false; error: string } {
  const t = token.trim().replace(/^Bearer\s+/i, '');
  const parts = t.split('.');
  if (parts.length < 2 || parts.length > 3) return { ok: false, error: 'JWT 应该是用 . 分开的 3 段' };
  const part = (s: string, what: string) => {
    const r = b64decode(s);
    if (!r.ok || !('text' in r)) throw new Error(`${what}不是合法的 Base64`);
    try { return JSON.parse(r.text); } catch { throw new Error(`${what}不是 JSON`); }
  };
  try {
    const header = part(parts[0], '头部');
    const payload = part(parts[1], '内容');
    const num = (v: unknown) => (typeof v === 'number' ? v : undefined);
    return { ok: true, info: { header, payload, signature: parts[2] ?? '', alg: header?.alg, exp: num(payload?.exp), iat: num(payload?.iat), nbf: num(payload?.nbf) } };
  } catch (e: any) { return { ok: false, error: e.message }; }
}

/** "还剩 1 小时 52 分" / "已过期 3 天". */
export function remaining(expSec: number, now = Date.now()): { expired: boolean; text: string } {
  const diff = expSec * 1000 - now;
  return { expired: diff <= 0, text: `${diff <= 0 ? '已过期 ' : '还剩 '}${humanDuration(Math.abs(diff))}` };
}

// ---------------------------------------------------------------- time
const pad = (n: number, w = 2) => String(n).padStart(w, '0');
/** Local wall time as YYYY-MM-DD HH:mm:ss[.SSS]. */
export function fmtDate(d: Date, withMs = false): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${withMs ? `.${pad(d.getMilliseconds(), 3)}` : ''}`;
}
export function fmtUtc(d: Date, withMs = false): string {
  return d.toISOString().replace('T', ' ').replace(withMs ? /Z$/ : /\.\d{3}Z$/, 'Z');
}
export function humanDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} 分`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} 小时${m % 60 ? ` ${m % 60} 分` : ''}`;
  const d = Math.floor(h / 24);
  return d < 365 ? `${d} 天${h % 24 ? ` ${h % 24} 小时` : ''}` : `${Math.floor(d / 365)} 年`;
}
export function relative(ms: number, now = Date.now()): string {
  const diff = now - ms;
  if (Math.abs(diff) < 1000) return '刚刚';
  return diff > 0 ? `${humanDuration(diff)}前` : `${humanDuration(-diff)}后`;
}

export type TsParse = { ok: true; ms: number; unit: 's' | 'ms' | 'date' } | { ok: false; error: string };
/** A timestamp (s / ms, auto-detected) or a date string ("2026-11-26 11:01:36", ISO, log formats). */
export function parseTime(input: string): TsParse {
  const s = input.trim();
  if (!s) return { ok: false, error: '' };
  if (/^-?\d+(\.\d+)?$/.test(s)) {
    const n = Number(s);
    // >= 1e11 is milliseconds (year 1973+ in ms; year 5138+ in s).
    if (Math.abs(n) >= 1e11) return { ok: true, ms: Math.round(n), unit: 'ms' };
    return { ok: true, ms: Math.round(n * 1000), unit: 's' };
  }
  // 2026-11-26 11:01:36(.123) / 2026/11/26 11:01:36 / with T, optional zone.
  const m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,3}))?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i.exec(s);
  if (m) {
    const [, y, mo, d, h = '0', mi = '0', se = '0', msS = '0', zone] = m;
    const msv = Number(msS.padEnd(3, '0'));
    if (zone) {
      const iso = `${y}-${pad(+mo)}-${pad(+d)}T${pad(+h)}:${mi}:${pad(+se)}.${pad(msv, 3)}${zone.toUpperCase() === 'Z' ? 'Z' : zone.replace(/^([+-]\d{2})(\d{2})$/, '$1:$2')}`;
      const t = Date.parse(iso);
      return Number.isFinite(t) ? { ok: true, ms: t, unit: 'date' } : { ok: false, error: '看不懂这个时间' };
    }
    const dt = new Date(+y, +mo - 1, +d, +h, +mi, +se, msv);
    if (dt.getMonth() !== +mo - 1 || dt.getDate() !== +d) return { ok: false, error: '日期不存在' };
    return { ok: true, ms: dt.getTime(), unit: 'date' };
  }
  const t = Date.parse(s);
  return Number.isFinite(t) ? { ok: true, ms: t, unit: 'date' } : { ok: false, error: '看不懂这个时间，试试 2026-11-26 11:01:36 或数字时间戳' };
}

// ---------------------------------------------------------------- subnet (IPv4)
export const ipToInt = (s: string): number | null => {
  const p = s.trim().split('.');
  if (p.length !== 4 || p.some((x) => !/^\d{1,3}$/.test(x) || Number(x) > 255)) return null;
  return p.reduce((a, b) => a * 256 + Number(b), 0);
};
export const intToIp = (n: number) => [24, 16, 8, 0].map((sh) => Math.floor(n / 2 ** sh) % 256).join('.');

export interface Subnet { network: string; broadcast: string; firstHost: string; lastHost: string; hosts: number; mask: string; wildcard: string; prefix: number; netInt: number; size: number }
/** "172.16.28.0/22", "172.16.28.5/22", "172.16.28.0 255.255.252.0". */
export function subnet(input: string): { ok: true; s: Subnet } | { ok: false; error: string } {
  const t = input.trim();
  let ipS: string, prefix: number;
  const cidr = /^([\d.]+)\s*\/\s*(\d{1,2})$/.exec(t);
  const withMask = /^([\d.]+)\s+([\d.]+)$/.exec(t);
  if (cidr) { ipS = cidr[1]; prefix = Number(cidr[2]); }
  else if (withMask) {
    ipS = withMask[1];
    const mk = ipToInt(withMask[2]);
    if (mk === null) return { ok: false, error: '掩码格式不对' };
    const bits = mk.toString(2).padStart(32, '0');
    if (!/^1*0*$/.test(bits)) return { ok: false, error: '掩码不连续，不是合法的子网掩码' };
    prefix = bits.indexOf('0') < 0 ? 32 : bits.indexOf('0');
  } else if (ipToInt(t) !== null) { ipS = t; prefix = 32; }
  else return { ok: false, error: '写成 172.16.28.0/22 或 172.16.28.0 255.255.252.0' };
  if (prefix < 0 || prefix > 32) return { ok: false, error: '前缀要在 0～32 之间' };
  const ip = ipToInt(ipS);
  if (ip === null) return { ok: false, error: 'IP 地址格式不对' };
  const size = 2 ** (32 - prefix);
  const net = Math.floor(ip / size) * size;
  const bcast = net + size - 1;
  const maskInt = 2 ** 32 - size;
  const hosts = prefix >= 31 ? size : size - 2;
  return { ok: true, s: {
    network: intToIp(net), broadcast: intToIp(bcast),
    firstHost: intToIp(prefix >= 31 ? net : net + 1), lastHost: intToIp(prefix >= 31 ? bcast : bcast - 1),
    hosts, mask: intToIp(maskInt), wildcard: intToIp(size - 1), prefix, netInt: net, size,
  } };
}
export function inSubnet(s: Subnet, ip: string): boolean | null {
  const n = ipToInt(ip);
  return n === null ? null : n >= s.netInt && n < s.netInt + s.size;
}

// ---------------------------------------------------------------- diff (line LCS)
export type DiffLine = { op: ' ' | '-' | '+'; text: string; a?: number; b?: number };
export function diffLines(a: string, b: string, ignoreSpace = false): { lines: DiffLine[]; added: number; removed: number; tooBig?: boolean } {
  const A = a.split(/\r?\n/), B = b.split(/\r?\n/);
  const norm = (s: string) => (ignoreSpace ? s.replace(/\s+/g, ' ').trim() : s);
  const n = A.length, m = B.length;
  if (n * m > 4_000_000) return { lines: [], added: 0, removed: 0, tooBig: true };
  // LCS table (lengths), then walk.
  const L: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = norm(A[i]) === norm(B[j]) ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out: DiffLine[] = [];
  let i = 0, j = 0, added = 0, removed = 0;
  while (i < n && j < m) {
    if (norm(A[i]) === norm(B[j])) { out.push({ op: ' ', text: B[j], a: i + 1, b: j + 1 }); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) { out.push({ op: '-', text: A[i], a: i + 1 }); i++; removed++; }
    else { out.push({ op: '+', text: B[j], b: j + 1 }); j++; added++; }
  }
  for (; i < n; i++, removed++) out.push({ op: '-', text: A[i], a: i + 1 });
  for (; j < m; j++, added++) out.push({ op: '+', text: B[j], b: j + 1 });
  return { lines: out, added, removed };
}

// ---------------------------------------------------------------- hash compare
export function sameHash(a: string, b: string) {
  const n = (s: string) => s.trim().toLowerCase().replace(/^(md5|sha1|sha256)[:=\s]+/, '').replace(/\s+/g, '');
  return !!n(a) && n(a) === n(b);
}

// ---------------------------------------------------------------- MD5 (WebCrypto has no MD5)
/** Compact RFC 1321 MD5 over bytes. */
export function md5Hex(data: Uint8Array): string {
  const K = new Uint32Array(64), S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
  for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0;
  const len = data.length, n = ((len + 8) >>> 6) + 1;
  const w = new Uint32Array(n * 16);
  for (let i = 0; i < len; i++) w[i >> 2] |= data[i] << ((i % 4) * 8);
  w[len >> 2] |= 0x80 << ((len % 4) * 8);
  w[n * 16 - 2] = (len * 8) >>> 0;
  w[n * 16 - 1] = Math.floor(len / 0x20000000);
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  for (let c = 0; c < n; c++) {
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i++) {
      let F: number, g: number;
      if (i < 16) { F = (B & C) | (~B & D); g = i; }
      else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
      else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
      else { F = C ^ (B | ~D); g = (7 * i) % 16; }
      const t = D; D = C; C = B;
      const x = (A + F + K[i] + w[c * 16 + g]) >>> 0;
      const s = S[(i >> 4) * 4 + (i % 4)];
      B = (B + ((x << s) | (x >>> (32 - s)))) >>> 0;
      A = t;
    }
    a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
  }
  return [a0, b0, c0, d0].map((v) => [0, 8, 16, 24].map((s) => ((v >>> s) & 255).toString(16).padStart(2, '0')).join('')).join('');
}
