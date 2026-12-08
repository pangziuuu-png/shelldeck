/**
 * API client (Postman-like) — pure helpers: variable substitution, curl import/export,
 * request validation. Network sending lives in api.ts (direct or through an SSH tunnel).
 */
import { randomUUID } from 'node:crypto';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';
export const METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
/** Methods that change data: confirmed before sending to a production environment. */
export const WRITE_METHODS = new Set<HttpMethod>(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Value type for a field (params / headers / form fields). 'file' means `value` holds a local file
 * path, used only in form-data rows. The others are string/number/bool for validation and a hint of
 * intent; on the wire everything is text, but we check the value matches before sending.
 */
export type ValType = 'string' | 'integer' | 'number' | 'boolean' | 'file';
export interface KV { key: string; value: string; on: boolean; desc?: string; type?: ValType; filename?: string; contentType?: string }

/** Check one typed value; returns an error message or null. {vars} are left to runtime, not checked here. */
export function checkType(type: ValType | undefined, value: string): string | null {
  if (!type || type === 'string' || type === 'file') return null;
  if (/\{[a-zA-Z_][\w.-]*\}/.test(value)) return null; // has a variable, checked after substitution
  if (value.trim() === '') return null;
  if (type === 'integer') return /^[+-]?\d+$/.test(value.trim()) ? null : '要整数';
  if (type === 'number') return Number.isFinite(Number(value.trim())) ? null : '要数字';
  if (type === 'boolean') return /^(true|false)$/i.test(value.trim()) ? null : '要 true 或 false';
  return null;
}
/**
 * After a successful (2xx) response, copy a value into a variable for the environment that was used,
 * e.g. login's data.token -> {token}, so later requests pick it up without copy/paste.
 */
export interface ExtractRule { var: string; from: 'json' | 'header'; path: string; on: boolean }
/**
 * 'form' = application/x-www-form-urlencoded (urlencoded, text only).
 * 'multipart' = multipart/form-data (text + file fields).
 * 'binary' = one file sent as the whole body.
 * 'raw' with rawType choosing the Content-Type.
 */
export type BodyKind = 'none' | 'json' | 'form' | 'multipart' | 'binary' | 'raw' | 'graphql';
export type RawType = 'text' | 'json' | 'xml' | 'html' | 'javascript';
export const RAW_CONTENT_TYPE: Record<RawType, string> = {
  text: 'text/plain', json: 'application/json', xml: 'application/xml', html: 'text/html', javascript: 'application/javascript',
};
export type AuthKind = 'none' | 'basic' | 'bearer';
export type Route = 'auto' | 'direct' | 'ssh';

export interface ApiRequest {
  id: string;
  projectId: string;
  /** Folder name in the saved list; '' = top level. */
  folder: string;
  name: string;
  method: HttpMethod;
  /** May contain {vars}; {ip} = the environment's SSH host. */
  url: string;
  params: KV[];
  headers: KV[];
  bodyKind: BodyKind;
  body: string;
  /** raw sub-type (Content-Type); only meaningful when bodyKind === 'raw'. */
  rawType?: RawType;
  /** urlencoded ('form') and multipart ('multipart') fields. File rows (type 'file') belong to multipart. */
  form: KV[];
  /** binary body: a local file path. */
  binaryPath?: string;
  /** GraphQL variables JSON (the query goes in `body`). */
  graphqlVars?: string;
  auth: { kind: AuthKind; user?: string; pass?: string; token?: string };
  route: Route;
  insecure: boolean;
  extract: ExtractRule[];
  updatedAt: number;
}

export interface ApiVar { name: string; secret: boolean; values: Record<string, string> }

export interface HistoryEntry {
  id: string; projectId: string; envId: string; at: number;
  method: HttpMethod; url: string; status?: number; ms?: number; error?: string;
  /** Snapshot so a history item can be reopened. Secret values are never stored here. */
  req: Omit<ApiRequest, 'id' | 'updatedAt'>;
}

export const HISTORY_LIMIT = 100;
export const RESPONSE_SHOW_LIMIT = 5 * 1024 * 1024;

export function blankRequest(projectId: string): ApiRequest {
  return {
    id: '', projectId, folder: '', name: '新请求', method: 'GET', url: 'http://{ip}:8080/', params: [], headers: [],
    bodyKind: 'none', body: '', rawType: 'json', form: [], auth: { kind: 'none' }, route: 'auto', insecure: false, extract: [], updatedAt: 0,
  };
}

/**
 * Read a value from parsed JSON by a simple path: data.token, data.list[0].id, $.data.token.
 * Objects/arrays come back as JSON text.
 */
export function jsonPath(root: unknown, path: string): { ok: true; value: string } | { ok: false; error: string } {
  const p = path.trim().replace(/^\$\.?/, '');
  if (!p) return { ok: false, error: '路径是空的' };
  const parts: (string | number)[] = [];
  for (const seg of p.split('.')) {
    const m = /^([^[\]]*)((?:\[\d+\])*)$/.exec(seg);
    if (!m) return { ok: false, error: `路径写法不对：${seg}` };
    if (m[1]) parts.push(/^\d+$/.test(m[1]) ? Number(m[1]) : m[1]);
    for (const i of m[2].matchAll(/\[(\d+)\]/g)) parts.push(Number(i[1]));
  }
  let cur: any = root;
  for (const k of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return { ok: false, error: `找不到 ${path}` };
    cur = cur[k as any];
  }
  if (cur === undefined) return { ok: false, error: `找不到 ${path}` };
  return { ok: true, value: typeof cur === 'string' ? cur : JSON.stringify(cur) };
}

export interface ExtractResult { var: string; ok: boolean; value?: string; error?: string }
/** Run a request's extraction rules against a response. Nothing is extracted from non-2xx responses. */
export function runExtract(rules: ExtractRule[], status: number, headers: [string, string][], body: string): ExtractResult[] {
  const active = rules.filter((r) => r.on && r.var && r.path);
  if (!active.length) return [];
  if (status < 200 || status >= 300) return active.map((r) => ({ var: r.var, ok: false, error: `响应是 ${status}，没有提取` }));
  let parsed: unknown, parseErr = '';
  try { parsed = JSON.parse(body); } catch { parseErr = '响应不是 JSON'; }
  return active.map((r) => {
    if (r.from === 'header') {
      const v = headers.find(([k]) => k.toLowerCase() === r.path.trim().toLowerCase())?.[1];
      return v === undefined ? { var: r.var, ok: false, error: `响应头里没有 ${r.path}` } : { var: r.var, ok: true, value: v };
    }
    if (parseErr) return { var: r.var, ok: false, error: parseErr };
    const x = jsonPath(parsed, r.path);
    return x.ok ? { var: r.var, ok: true, value: x.value } : { var: r.var, ok: false, error: x.error };
  });
}

const VAR = /\{([a-zA-Z_][\w.-]*)\}/g;

/** Names of {vars} used anywhere in a request. */
export function usedVars(r: Pick<ApiRequest, 'url' | 'params' | 'headers' | 'body' | 'form' | 'auth'>): string[] {
  const text = [r.url, r.body, r.auth.user ?? '', r.auth.pass ?? '', r.auth.token ?? '',
    ...[...r.params, ...r.headers, ...r.form].filter((x) => x.on).flatMap((x) => [x.key, x.value])].join('\n');
  return [...new Set([...text.matchAll(VAR)].map((m) => m[1]))];
}

/** Replace {vars}; unknown ones are left as-is and reported. */
export function fill(text: string, vars: Record<string, string>, missing?: Set<string>): string {
  return text.replace(VAR, (m, n: string) => {
    if (n in vars) return vars[n];
    missing?.add(n);
    return m;
  });
}

/** A multipart field after variable substitution; api.ts reads files and assembles the body. */
export type Part =
  | { kind: 'text'; name: string; value: string }
  | { kind: 'file'; name: string; path: string; filename?: string; contentType?: string };
export interface Built {
  method: HttpMethod;
  url: string;
  headers: [string, string][];
  /** Inline body (json / urlencoded / raw / graphql). */
  body?: Buffer;
  /** multipart/form-data fields; the sender builds the body and sets Content-Type with the boundary. */
  multipart?: Part[];
  /** binary body: a single file path the sender streams. */
  filePath?: string;
  missing: string[];
  /** Type-check failures found while building (e.g. an integer field holding "abc"). */
  typeErrors: string[];
}

/** Turn a saved request + variables into what goes on the wire. */
export function build(r: ApiRequest, vars: Record<string, string>): Built {
  const miss = new Set<string>();
  const f = (s: string) => fill(s, vars, miss);
  let u: URL;
  const rawUrl = f(r.url.trim());
  try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(rawUrl) ? rawUrl : `http://${rawUrl}`); } catch { throw new Error(`地址格式不对：${rawUrl}`); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('只支持 http / https');
  const typeErrors: string[] = [];
  const checkRow = (x: KV, where: string) => { const e = checkType(x.type, f(x.value)); if (e) typeErrors.push(`${where}「${x.key}」${e}`); };
  for (const p of r.params) if (p.on && p.key) { checkRow(p, '参数'); u.searchParams.append(f(p.key), f(p.value)); }
  const headers: [string, string][] = [];
  const has = (n: string) => headers.some(([k]) => k.toLowerCase() === n.toLowerCase());
  for (const h of r.headers) if (h.on && h.key) { checkRow(h, 'Header'); headers.push([f(h.key), f(h.value)]); }
  if (r.auth.kind === 'basic' && !has('authorization')) headers.push(['Authorization', `Basic ${Buffer.from(`${f(r.auth.user ?? '')}:${f(r.auth.pass ?? '')}`).toString('base64')}`]);
  if (r.auth.kind === 'bearer' && !has('authorization')) headers.push(['Authorization', `Bearer ${f(r.auth.token ?? '')}`]);
  let body: Buffer | undefined;
  let multipart: Part[] | undefined;
  let filePath: string | undefined;
  const withBody = r.method !== 'GET' && r.method !== 'HEAD';
  if (withBody) {
    if (r.bodyKind === 'json') {
      body = Buffer.from(f(r.body), 'utf8');
      if (!has('content-type')) headers.push(['Content-Type', 'application/json']);
    } else if (r.bodyKind === 'graphql') {
      // GraphQL POST: { query, variables }. Variables may be blank.
      let variables: unknown = undefined;
      const vtext = f(r.graphqlVars ?? '').trim();
      if (vtext) { try { variables = JSON.parse(vtext); } catch { throw new Error('GraphQL 变量不是合法 JSON'); } }
      body = Buffer.from(JSON.stringify({ query: f(r.body), variables }), 'utf8');
      if (!has('content-type')) headers.push(['Content-Type', 'application/json']);
    } else if (r.bodyKind === 'form') {
      const sp = new URLSearchParams();
      for (const x of r.form) if (x.on && x.key && x.type !== 'file') { checkRow(x, '表单字段'); sp.append(f(x.key), f(x.value)); }
      body = Buffer.from(sp.toString(), 'utf8');
      if (!has('content-type')) headers.push(['Content-Type', 'application/x-www-form-urlencoded']);
    } else if (r.bodyKind === 'multipart') {
      multipart = [];
      for (const x of r.form) {
        if (!x.on || !x.key) continue;
        if (x.type === 'file') { if (x.value.trim()) multipart.push({ kind: 'file', name: f(x.key), path: x.value, filename: x.filename, contentType: x.contentType }); }
        else { checkRow(x, '表单字段'); multipart.push({ kind: 'text', name: f(x.key), value: f(x.value) }); }
      }
      // Content-Type (with boundary) is set by the sender, which knows the boundary it generated.
    } else if (r.bodyKind === 'binary') {
      if (r.binaryPath?.trim()) filePath = r.binaryPath;
      // Content-Type: whatever the user set in headers, else the sender guesses from the extension.
    } else if (r.bodyKind === 'raw') {
      body = Buffer.from(f(r.body), 'utf8');
      if (!has('content-type')) headers.push(['Content-Type', RAW_CONTENT_TYPE[r.rawType ?? 'text']]);
    }
  }
  return { method: r.method, url: u.toString(), headers, body, multipart, filePath, missing: [...miss], typeErrors };
}

// ---------------- curl ----------------

/** Split a shell command line into words (single/double quotes, backslash escapes, line continuations). */
export function shellWords(s: string): string[] {
  const out: string[] = [];
  let cur = '', inWord = false, q: '"' | "'" | '' = '';
  const src = s.replace(/\\\r?\n/g, ' ').replace(/\^\r?\n/g, ' ');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q === "'") { if (c === "'") q = ''; else cur += c; continue; }
    if (q === '"') {
      if (c === '"') q = '';
      else if (c === '\\' && i + 1 < src.length && '"\\$`'.includes(src[i + 1])) cur += src[++i];
      else cur += c;
      continue;
    }
    if (c === "'" || c === '"') { q = c; inWord = true; continue; }
    if (c === '\\' && i + 1 < src.length) { cur += src[++i]; inWord = true; continue; }
    if (/\s/.test(c)) { if (inWord) { out.push(cur); cur = ''; inWord = false; } continue; }
    cur += c; inWord = true;
  }
  if (q) throw new Error('curl 命令里的引号没有配对');
  if (inWord) out.push(cur);
  return out;
}

/**
 * Parse a curl command (as copied from a browser's DevTools or written by hand) into a request.
 * `envHost` (the env SSH host) is turned back into {ip} so the request works in every environment.
 */
export function fromCurl(cmd: string, projectId: string, envHost?: string): ApiRequest {
  const w = shellWords(cmd.trim());
  if (!w.length || !/^curl(\.exe)?$/i.test(w[0].split(/[\\/]/).pop()!)) throw new Error('不是 curl 命令（要以 curl 开头）');
  const r = blankRequest(projectId);
  r.url = '';
  let method: string | undefined;
  const data: string[] = [];
  let isForm = false, getMode = false;
  let binaryFile: string | undefined;
  for (let i = 1; i < w.length; i++) {
    const a = w[i];
    const next = () => { if (i + 1 >= w.length) throw new Error(`${a} 后面缺参数`); return w[++i]; };
    if (a === '-X' || a === '--request') method = next().toUpperCase();
    else if (a.startsWith('-X') && a.length > 2) method = a.slice(2).toUpperCase();
    else if (a === '-H' || a === '--header') {
      const h = next(); const k = h.indexOf(':');
      if (k > 0) r.headers.push({ key: h.slice(0, k).trim(), value: h.slice(k + 1).trim(), on: true });
    } else if (a === '--data-binary' || a === '-d' || a === '--data') {
      // "@file" sends the file's bytes: that's a binary body here.
      const v = next();
      if (v.startsWith('@') && v.length > 1) binaryFile = v.slice(1); else data.push(v);
    } else if (['--data-raw', '--data-ascii', '--data-urlencode'].includes(a)) data.push(next());
    else if (a === '-F' || a === '--form' || a === '--form-string') {
      // -F name=value (text), -F name=@path[;type=…][;filename=…] (file), -F name=<path (text read from file: kept as a path note)
      isForm = true;
      const v = next(); const k = v.indexOf('=');
      const key = k > 0 ? v.slice(0, k) : v;
      const val = k > 0 ? v.slice(k + 1) : '';
      if (a !== '--form-string' && val.startsWith('@')) {
        const [p, ...opts] = val.slice(1).split(';');
        const opt = (n: string) => opts.map((o) => /^\s*(\w+)=(.*)$/.exec(o)).find((m) => m && m[1].toLowerCase() === n)?.[2]?.replace(/^"|"$/g, '');
        r.form.push({ key, value: p.replace(/^"|"$/g, ''), on: true, type: 'file', ...(opt('filename') ? { filename: opt('filename') } : {}), ...(opt('type') ? { contentType: opt('type') } : {}) });
      } else r.form.push({ key, value: val, on: true });
    }
    else if (a === '-u' || a === '--user') { const v = next(); const k = v.indexOf(':'); r.auth = { kind: 'basic', user: k >= 0 ? v.slice(0, k) : v, pass: k >= 0 ? v.slice(k + 1) : '' }; }
    else if (a === '-k' || a === '--insecure') r.insecure = true;
    else if (a === '-G' || a === '--get') getMode = true;
    else if (a === '-I' || a === '--head') method = 'HEAD';
    else if (a === '--url') r.url = next();
    else if (['-o', '--output', '-A', '--user-agent', '-e', '--referer', '-b', '--cookie', '-x', '--proxy', '-m', '--max-time', '--connect-timeout', '-w', '--write-out', '--resolve', '--cacert', '--cert', '--key'].includes(a)) {
      const v = next();
      if (a === '-A' || a === '--user-agent') r.headers.push({ key: 'User-Agent', value: v, on: true });
      else if (a === '-e' || a === '--referer') r.headers.push({ key: 'Referer', value: v, on: true });
      else if (a === '-b' || a === '--cookie') r.headers.push({ key: 'Cookie', value: v, on: true });
    } else if (a.startsWith('-')) { /* flags without arguments we don't need: -s -v -L --compressed -i … */ }
    else if (!r.url) r.url = a;
  }
  if (!r.url) throw new Error('curl 命令里没有找到地址');
  if (getMode && data.length) { r.url += (r.url.includes('?') ? '&' : '?') + data.join('&'); data.length = 0; }
  r.method = (METHODS.includes(method as HttpMethod) ? method : data.length || isForm || binaryFile ? 'POST' : 'GET') as HttpMethod;
  // -F means multipart/form-data in curl, whether or not a file is attached.
  if (isForm) { r.bodyKind = 'multipart'; r.headers = r.headers.filter((h) => !(h.key.toLowerCase() === 'content-type' && /multipart\/form-data/i.test(h.value))); }
  else if (binaryFile) { r.bodyKind = 'binary'; r.binaryPath = binaryFile; }
  else if (data.length) {
    const body = data.join('&');
    const ct = r.headers.find((h) => h.key.toLowerCase() === 'content-type')?.value ?? '';
    const looksJson = /json/i.test(ct) || /^\s*[[{]/.test(body);
    if (looksJson) { r.bodyKind = 'json'; r.body = prettyJson(body) ?? body; }
    else if (/x-www-form-urlencoded/i.test(ct) || (!ct && /^[^=&\s]+=/.test(body))) {
      r.bodyKind = 'form';
      for (const [k, v] of new URLSearchParams(body)) r.form.push({ key: k, value: v, on: true });
      // The header is regenerated from bodyKind.
      r.headers = r.headers.filter((h) => h.key.toLowerCase() !== 'content-type');
    } else { r.bodyKind = 'raw'; r.body = body; }
    if (r.bodyKind === 'json') r.headers = r.headers.filter((h) => !(h.key.toLowerCase() === 'content-type' && /^application\/json\b/i.test(h.value)));
  }
  // A Bearer header becomes the auth setting so it's easy to swap per environment.
  const authIdx = r.headers.findIndex((h) => h.key.toLowerCase() === 'authorization' && /^bearer\s/i.test(h.value));
  if (authIdx >= 0 && r.auth.kind === 'none') { r.auth = { kind: 'bearer', token: r.headers[authIdx].value.replace(/^bearer\s+/i, '') }; r.headers.splice(authIdx, 1); }
  // Move the query string into Params, and the env host into {ip}.
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(r.url) ? r.url : `http://${r.url}`);
    for (const [k, v] of u.searchParams) r.params.push({ key: k, value: v, on: true });
    u.search = '';
    let s = u.toString();
    if (envHost && u.hostname === envHost) s = s.replace(`//${envHost}`, '//{ip}');
    r.url = s;
  } catch { /* keep as typed; build() will report */ }
  const path = r.url.replace(/^[a-z]+:\/\/[^/]+/i, '') || '/';
  r.name = `${r.method} ${path.length > 40 ? path.slice(0, 40) + '…' : path}`;
  return r;
}

/** Quote one word for a POSIX shell. */
const sq = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/** The built request as a curl command (copy to a colleague or paste into a terminal). */
export function toCurl(b: Built, insecure = false): string {
  const parts = ['curl'];
  if (b.method !== 'GET' || b.body) parts.push('-X', b.method);
  parts.push(sq(b.url));
  // curl writes its own multipart Content-Type (with boundary), so leave that header out there.
  for (const [k, v] of b.headers) if (!(b.multipart && k.toLowerCase() === 'content-type')) parts.push('-H', sq(`${k}: ${v}`));
  if (b.multipart) {
    for (const p of b.multipart) {
      if (p.kind === 'text') parts.push('-F', sq(`${p.name}=${p.value}`));
      else parts.push('-F', sq(`${p.name}=@${p.path}${p.filename ? `;filename=${p.filename}` : ''}${p.contentType ? `;type=${p.contentType}` : ''}`));
    }
  } else if (b.filePath) parts.push('--data-binary', sq(`@${b.filePath}`));
  else if (b.body?.length) parts.push('--data-raw', sq(b.body.toString('utf8')));
  if (insecure) parts.push('-k');
  return parts.join(' ');
}

export function prettyJson(s: string): string | undefined {
  try { return JSON.stringify(JSON.parse(s), null, 2); } catch { return undefined; }
}

/** Validate and normalise a request coming from the renderer. */
export function cleanRequest(r: ApiRequest): ApiRequest {
  if (!r.projectId) throw new Error('缺少项目');
  if (!METHODS.includes(r.method)) throw new Error(`不支持的方法：${r.method}`);
  const TYPES: ValType[] = ['string', 'integer', 'number', 'boolean', 'file'];
  const kv = (a: KV[] | undefined) => (Array.isArray(a) ? a : []).map((x) => ({
    key: String(x.key ?? ''), value: String(x.value ?? ''), on: x.on !== false,
    ...(x.desc ? { desc: String(x.desc).slice(0, 200) } : {}),
    ...(x.type && TYPES.includes(x.type) && x.type !== 'string' ? { type: x.type } : {}),
    ...(x.filename ? { filename: String(x.filename).slice(0, 200) } : {}),
    ...(x.contentType ? { contentType: String(x.contentType).slice(0, 120) } : {}),
  })).slice(0, 200);
  const extract = (Array.isArray(r.extract) ? r.extract : []).slice(0, 20).map((x) => ({
    var: String(x.var ?? '').trim(), from: x.from === 'header' ? 'header' as const : 'json' as const, path: String(x.path ?? '').trim().slice(0, 300), on: x.on !== false,
  }));
  for (const x of extract) if (x.var && (!/^[a-zA-Z_][\w.-]*$/.test(x.var) || x.var === 'ip')) throw new Error(`提取到的变量名不对：${x.var}（不能用 ip，只能用字母、数字、下划线）`);
  return {
    id: r.id || randomUUID(), projectId: r.projectId, folder: String(r.folder ?? '').trim().slice(0, 60), name: (String(r.name ?? '').trim() || '未命名').slice(0, 120),
    method: r.method, url: String(r.url ?? '').slice(0, 8000), params: kv(r.params), headers: kv(r.headers),
    bodyKind: (['none', 'json', 'form', 'multipart', 'binary', 'raw', 'graphql'] as BodyKind[]).includes(r.bodyKind) ? r.bodyKind : 'none',
    body: String(r.body ?? '').slice(0, 2 * 1024 * 1024), form: kv(r.form),
    rawType: (['text', 'json', 'xml', 'html', 'javascript'] as RawType[]).includes(r.rawType as RawType) ? r.rawType : 'json',
    ...(r.binaryPath ? { binaryPath: String(r.binaryPath).slice(0, 4000) } : {}),
    ...(r.graphqlVars ? { graphqlVars: String(r.graphqlVars).slice(0, 100000) } : {}),
    auth: { kind: (['none', 'basic', 'bearer'] as AuthKind[]).includes(r.auth?.kind) ? r.auth.kind : 'none', user: r.auth?.user, pass: r.auth?.pass, token: r.auth?.token },
    route: (['auto', 'direct', 'ssh'] as Route[]).includes(r.route) ? r.route : 'auto',
    insecure: !!r.insecure, extract, updatedAt: Date.now(),
  };
}

/** A history snapshot never keeps values of secret variables or inline auth secrets. */
export function historySnapshot(r: ApiRequest): HistoryEntry['req'] {
  const { id: _i, updatedAt: _u, ...rest } = r;
  return { ...rest, auth: { kind: r.auth.kind, user: r.auth.user, pass: r.auth.pass ? '••••' : undefined, token: r.auth.token ? (/^\{[\w.-]+\}$/.test(r.auth.token) ? r.auth.token : '••••') : undefined } };
}
