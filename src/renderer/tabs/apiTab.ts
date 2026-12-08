import { h, clear, call, toast, modal, ENV_CLASS, fmtTime, contextMenu } from '../util';
import { S } from '../state';
import { split } from '../splitter';
import { codeEditor } from '../codeEditor';
import { suggest, rank, varToken, type SuggSource, type SuggItem } from '../suggest';
import { HEADER_NAMES, HEADER_VALUES } from '../httpHints';

/** Mirrors main/apiclient.ts. */
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';
const METHODS: Method[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
type ValType = 'string' | 'integer' | 'number' | 'boolean' | 'file';
interface KV { key: string; value: string; on: boolean; desc?: string; type?: ValType; filename?: string; contentType?: string }
interface Extract { var: string; from: 'json' | 'header'; path: string; on: boolean }
type BodyKind = 'none' | 'json' | 'form' | 'multipart' | 'binary' | 'raw' | 'graphql';
type RawType = 'text' | 'json' | 'xml' | 'html' | 'javascript';
interface Req {
  id: string; projectId: string; folder: string; name: string; method: Method; url: string;
  params: KV[]; headers: KV[]; bodyKind: BodyKind; body: string; form: KV[];
  rawType?: RawType; binaryPath?: string; graphqlVars?: string;
  auth: { kind: 'none' | 'basic' | 'bearer'; user?: string; pass?: string; token?: string };
  route: 'auto' | 'direct' | 'ssh'; insecure: boolean; extract: Extract[]; updatedAt: number;
}
interface Var { name: string; secret: boolean; values: Record<string, string> }
interface Hist { id: string; envId: string; at: number; method: Method; url: string; status?: number; ms?: number; error?: string; req: Omit<Req, 'id' | 'updatedAt'> }
interface Extracted { var: string; ok: boolean; value?: string; error?: string; secret?: boolean }
interface Resp { needsConfirm: false; status: number; statusText: string; ms: number; size: number; via: string; headers: [string, string][]; contentType: string; body: string; truncated: boolean; pretty?: string; url: string; extracted: Extracted[] }
interface Preview { url: string; missing: string[]; typeErrors?: string[]; curl: string; curlMasked: string; needsConfirm: boolean }
const VAL_TYPES: [ValType, string][] = [['string', 'string'], ['integer', 'integer'], ['number', 'number'], ['boolean', 'boolean']];
/** Same rule as main/apiclient.ts checkType, for the red outline while typing. */
function typeProblem(type: ValType | undefined, value: string): string | null {
  if (!type || type === 'string' || type === 'file' || /\{[a-zA-Z_][\w.-]*\}/.test(value) || !value.trim()) return null;
  if (type === 'integer') return /^[+-]?\d+$/.test(value.trim()) ? null : '要整数';
  if (type === 'number') return Number.isFinite(Number(value.trim())) ? null : '要数字';
  if (type === 'boolean') return /^(true|false)$/i.test(value.trim()) ? null : '要 true 或 false';
  return null;
}
const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;

const blank = (projectId: string): Req => ({ id: '', projectId, folder: '', name: '新请求', method: 'GET', url: 'http://{ip}:8080/', params: [], headers: [], bodyKind: 'none', body: '', form: [], auth: { kind: 'none' }, route: 'auto', insecure: false, extract: [], updatedAt: 0 });
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
const short = (m: string) => (m === 'DELETE' ? 'DEL' : m === 'OPTIONS' ? 'OPT' : m);
const mb = (m: string, extra = '') => h('span', { class: `mb mb-${m.toLowerCase()} ${extra}` }, short(m));
const size = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`);
const stClass = (s?: number) => (s === undefined ? 'bad' : s < 300 ? 'ok' : s < 400 ? 'redir' : s < 500 ? 'warn' : 'bad');
const pathOf = (u: string) => u.replace(/^[a-z]+:\/\/[^/]+/i, '') || '/';

/** Leaf paths of a JSON response ("data.token", "data.list.0.id") with a value preview, for extraction rules. */
function jsonPaths(body?: string): SuggItem[] {
  if (!body) return [];
  let root: unknown;
  try { root = JSON.parse(body); } catch { return []; }
  const out: SuggItem[] = [];
  const walk = (v: unknown, p: string, depth: number) => {
    if (out.length >= 300 || depth > 8) return;
    if (v && typeof v === 'object') {
      const entries = Array.isArray(v) ? v.slice(0, 3).map((x, i) => [String(i), x] as const) : Object.entries(v as object);
      for (const [k, c] of entries) walk(c, p ? `${p}.${k}` : k, depth + 1);
    } else if (p) out.push({ value: p, hint: String(v).slice(0, 30) });
  };
  walk(root, '', 0);
  return out;
}

/** One open request inside the tab. */
interface Open { key: string; req: Req; dirty: boolean; resp?: Resp; error?: string; sending?: boolean; sub: 'params' | 'headers' | 'body' | 'auth' | 'extract'; rsub: 'body' | 'headers'; folded: Set<number>; autoName?: boolean }

/**
 * Postman-like API client for one project. Left: search, new / import curl / variables, and a
 * 收藏 | 历史 segmented list. Right: inner request tabs, one combined request bar
 * (env | method | url | send), sub-tabs, and a response pane with a big status badge and JSON
 * with line numbers and folding. {ip} = the env's SSH host; requests go direct or through that SSH.
 */
export class ApiTab {
  readonly el: HTMLElement;
  onTitle?: (s: 'ok' | 'off' | 'warn') => void;
  private left = h('div', { class: 'ap-left' });
  private right = h('div', { class: 'ap-right' });
  private saved: Req[] = [];
  private vars: Var[] = [];
  private history: Hist[] = [];
  private open: Open[] = [];
  private cur = '';
  private q = '';
  private listMode: 'saved' | 'history' = (localStorage.getItem('sd.api.list') as 'saved' | 'history') ?? 'saved';
  private folded = new Set<string>(JSON.parse(localStorage.getItem('sd.api.folded') ?? '[]'));
  private envId: string;

  constructor(readonly projectId: string) {
    const envs = S.data.envs.filter((e) => e.projectId === projectId);
    // Default to 测试/开发 rather than 生产, so a first send never hits production by accident.
    this.envId = localStorage.getItem(`sd.api.env.${projectId}`) ?? (envs.find((e) => e.kind === 'test') ?? envs.find((e) => e.kind === 'dev') ?? envs[0])?.id ?? '';
    const row = h('div', { class: 'ap-row' });
    split(row, this.left, this.right, { axis: 'x', key: 'api.left2', sized: 'a', def: 260, min: 200, max: () => Math.max(240, row.clientWidth - 520) });
    this.el = h('div', { class: 'pane api-pane' }, row);
    this.reload().then(() => { if (!this.open.length) this.newRequest(); }).catch((e) => toast(e.message, 'err'));
    this.onTitle?.('ok');
  }

  focus() { (this.right.querySelector('.ap-url') as HTMLInputElement | null)?.focus(); }
  dispose() { /* nothing long-running */ }

  private async reload() {
    const r = await call<{ requests: Req[]; vars: Var[]; history: Hist[] }>('apiList', this.projectId);
    this.saved = r.requests.map((x) => ({ ...x, extract: x.extract ?? [] }));
    this.vars = r.vars; this.history = r.history;
    this.drawLeft();
    this.drawRight();
  }

  // ---------------- left ----------------
  private drawLeft() {
    const q = this.q.toLowerCase();
    const hit = (r: { name?: string; url: string; method: string }) => !q || `${r.name ?? ''} ${r.url} ${r.method}`.toLowerCase().includes(q);
    const search = h('input', { class: 'ap-search', placeholder: '⌕  搜索名称或路径', value: this.q }) as HTMLInputElement;
    search.oninput = () => { this.q = search.value; this.drawList(); };
    const seg = (k: 'saved' | 'history', label: string, n: number) =>
      h('span', { class: this.listMode === k ? 'on' : '', onclick: () => { this.listMode = k; localStorage.setItem('sd.api.list', k); this.drawLeft(); } }, label, h('small', null, String(n)));
    this.listEl = h('div', { class: 'ap-list' });
    clear(this.left,
      h('div', { class: 'ap-ltop' },
        search,
        h('div', { class: 'ap-newb' },
          h('span', { class: 'p', onclick: () => this.newRequest() }, '＋ 新建请求'),
          h('span', { onclick: () => this.importCurl() }, '⇩ 导入 curl'),
          h('span', { onclick: () => this.editVars() }, '{ } 变量'))),
      h('div', { class: 'ap-seg' }, seg('saved', '收藏', this.saved.length), seg('history', '历史', this.history.length)),
      this.listEl);
    this.drawList();
    void hit;
  }
  private listEl!: HTMLElement;

  /** Just the list under the segmented control (so typing in search keeps focus). */
  private drawList() {
    const q = this.q.toLowerCase();
    const hit = (r: { name?: string; url: string; method: string }) => !q || `${r.name ?? ''} ${r.url} ${r.method}`.toLowerCase().includes(q);
    const sel = this.curOpen()?.req.id;
    if (this.listMode === 'saved') {
      const folders = new Map<string, Req[]>();
      for (const r of this.saved.filter(hit).sort((a, b) => a.name.localeCompare(b.name))) folders.set(r.folder || '', [...(folders.get(r.folder || '') ?? []), r]);
      const item = (r: Req, inFolder: boolean) => h('div', { class: `ap-li ${inFolder ? 'in' : ''} ${sel === r.id ? 'sel' : ''}`, title: r.url, onclick: () => this.openSaved(r),
        oncontextmenu: (e: MouseEvent) => { e.preventDefault(); this.itemMenu(r, e.clientX, e.clientY); } },
        mb(r.method), h('span', { class: 'nm' }, r.name, h('span', { class: 'sub' }, pathOf(r.url))));
      clear(this.listEl,
        !this.saved.length ? h('div', { class: 'ap-empty' }, '还没有收藏的接口', h('br'), h('span', { class: 'd' }, '调好一个请求后，点「发送」旁边的「💾 保存」或按 Ctrl+S'))
          : !folders.size ? h('div', { class: 'ap-empty d' }, '没有匹配的接口') : null,
        [...folders].sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b))).map(([f, list]) => f
          ? [h('div', { class: 'ap-fold', onclick: () => { this.folded.has(f) ? this.folded.delete(f) : this.folded.add(f); localStorage.setItem('sd.api.folded', JSON.stringify([...this.folded])); this.drawList(); } },
              (this.folded.has(f) && !q) ? '▸' : '▾', ' 📁 ', h('span', { class: 'nm' }, f), h('small', null, String(list.length))),
             (!this.folded.has(f) || q) && list.map((r) => item(r, true))]
          : list.map((r) => item(r, false))));
    } else {
      const list = this.history.filter(hit);
      const envName = (id: string) => S.data.envs.find((e) => e.id === id)?.name ?? '?';
      // Group by day: 今天 / 昨天 / date.
      const day = (t: number) => { const d = new Date(t), n = new Date(); const k = (x: Date) => x.toDateString(); return k(d) === k(n) ? '今天' : k(d) === k(new Date(n.getTime() - 86400000)) ? '昨天' : `${d.getMonth() + 1}月${d.getDate()}日`; };
      let last = '';
      clear(this.listEl,
        !this.history.length ? h('div', { class: 'ap-empty d' }, '还没有发过请求') : null,
        list.slice(0, 100).flatMap((x) => {
          const g = day(x.at);
          const headRow = g !== last ? h('div', { class: 'ap-day' }, g) : null;
          last = g;
          const t = new Date(x.at);
          return [headRow, h('div', { class: 'ap-li', title: `${x.url}${x.error ? '\n' + x.error : ''}`, onclick: () => this.openHistory(x) },
            mb(x.method), h('span', { class: 'nm' }, pathOf(x.url), h('span', { class: 'sub' }, `${envName(x.envId)} · ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}${x.ms !== undefined ? ` · ${x.ms} ms` : ''}`)),
            h('span', { class: `stp ${stClass(x.status)}` }, x.status ? String(x.status) : '✕'))];
        }),
        this.history.length > 0 && h('div', { class: 'ap-clear', onclick: async () => {
          const ok = await modal<boolean>('清空历史', h('div', null, '清空这个项目的请求历史？收藏的接口不受影响。'), [{ label: '取消' }, { label: '清空', kind: 'dan', value: true }], 400);
          if (ok) { await call('apiClearHistory', this.projectId); await this.reload(); }
        } }, '清空历史'));
    }
  }

  private itemMenu(r: Req, x: number, y: number) {
    contextMenu(x, y, [
      { label: '打开', act: () => this.openSaved(r) },
      { label: '复制一份', act: () => this.openNew({ ...clone(r), id: '', name: `${r.name} 副本` }) },
      { label: '重命名 / 改文件夹', act: () => this.saveDialog(this.open.find((o) => o.req.id === r.id) ?? { key: '', req: clone(r), dirty: false, sub: 'params', rsub: 'body', folded: new Set() }, true) },
      '-',
      { label: '删除', danger: true, act: async () => {
        const ok = await modal<boolean>('删除接口', h('div', null, `确定删除「${r.name}」？`), [{ label: '取消' }, { label: '删除', kind: 'dan', value: true }], 400);
        if (!ok) return;
        await call('apiDelete', r.id);
        this.open = this.open.filter((o) => o.req.id !== r.id || o.dirty);
        await this.reload();
      } },
    ]);
  }

  // ---------------- open / switch ----------------
  private curOpen() { return this.open.find((o) => o.key === this.cur); }
  private openNew(req: Req) {
    const o: Open = { key: Math.random().toString(36).slice(2), req: { ...req, extract: req.extract ?? [] }, dirty: !req.id, sub: req.method === 'GET' ? 'params' : 'body', rsub: 'body', folded: new Set() };
    this.open.push(o);
    this.cur = o.key;
    this.drawList();
    this.drawRight();
  }
  private newRequest() { this.openNew(blank(this.projectId)); }
  private openSaved(r: Req) {
    const ex = this.open.find((o) => o.req.id === r.id);
    if (ex) { this.cur = ex.key; this.drawList(); return this.drawRight(); }
    this.openNew(clone(r));
  }
  private openHistory(x: Hist) {
    if (this.validEnv(x.envId)) { this.envId = x.envId; localStorage.setItem(`sd.api.env.${this.projectId}`, this.envId); }
    this.openNew({ ...clone(x.req), id: '', updatedAt: 0, extract: x.req.extract ?? [], name: x.req.name && x.req.name !== '新请求' ? x.req.name : `${x.method} ${pathOf(x.url)}` } as Req);
  }
  private validEnv(id: string) { return S.data.envs.some((e) => e.id === id && e.projectId === this.projectId); }
  private async closeOpen(key: string) {
    const o = this.open.find((x) => x.key === key);
    if (o?.dirty && o.req.id) {
      const ok = await modal<boolean>('关闭请求', h('div', null, `「${o.req.name}」有没保存的修改，关掉就丢了。`), [{ label: '取消' }, { label: '不保存，关闭', kind: 'dan', value: true }], 420);
      if (!ok) return;
    }
    this.open = this.open.filter((x) => x.key !== key);
    if (this.cur === key) this.cur = this.open[this.open.length - 1]?.key ?? '';
    if (!this.open.length) return this.newRequest();
    this.drawList();
    this.drawRight();
  }

  // ---------------- right ----------------
  private drawRight() {
    const o = this.curOpen();
    if (!o) return;
    const envs = S.data.envs.filter((e) => e.projectId === this.projectId);
    const env = envs.find((e) => e.id === this.envId);
    const tabs = h('div', { class: 'ap-tabs' },
      this.open.map((x) => h('span', { class: x.key === this.cur ? 'on' : '', title: x.req.url, onclick: () => { this.cur = x.key; this.drawList(); this.drawRight(); }, onauxclick: (e: MouseEvent) => { if (e.button === 1) this.closeOpen(x.key); } },
        mb(x.req.method, 'sm'), h('span', { class: 't' }, x.req.name), x.dirty && h('i', { class: 'dirty', title: '有修改没保存' }, '●'),
        h('i', { class: 'x', onclick: (e: Event) => { e.stopPropagation(); this.closeOpen(x.key); } }, '✕'))),
      h('span', { class: 'add', title: '新请求', onclick: () => this.newRequest() }, '＋'));

    // One combined request bar: env | method | url | send.
    const envSel = h('select', { class: 'ap-bar-env', title: '发送到哪个环境（{ip} 和变量按环境取值）', onchange: (e: Event) => { this.envId = (e.target as HTMLSelectElement).value; localStorage.setItem(`sd.api.env.${this.projectId}`, this.envId); this.drawRight(); } },
      envs.map((e) => h('option', { value: e.id, selected: e.id === this.envId }, e.name))) as HTMLSelectElement;
    const envWrap = h('label', { class: `ap-bar-envw ${env?.kind ?? ''}` }, h('span', { class: `tag ${env ? ENV_CLASS[env.kind] : ''}` }, env?.name ?? '选环境'), envSel);
    const mSel = h('select', { class: `ap-bar-m mt-${o.req.method.toLowerCase()}`, onchange: (e: Event) => { o.req.method = (e.target as HTMLSelectElement).value as Method; o.dirty = true; this.drawRight(); } },
      METHODS.map((m) => h('option', { value: m, selected: m === o.req.method }, m))) as HTMLSelectElement;
    // URL: a transparent input over a highlight layer, so {vars} show in colour while typing.
    const url = h('input', { class: 'ap-url', value: o.req.url, placeholder: 'http://{ip}:8080/api/...   也可以直接粘贴 curl 命令', spellcheck: false }) as HTMLInputElement;
    const hl = h('div', { class: 'ap-url-hl', 'aria-hidden': 'true' });
    const paintUrl = () => {
      clear(hl);
      let last = 0;
      for (const m of url.value.matchAll(/\{[a-zA-Z_][\w.-]*\}/g)) {
        if (m.index! > last) hl.append(url.value.slice(last, m.index));
        hl.append(h('span', { class: 'v' }, m[0]));
        last = m.index! + m[0].length;
      }
      hl.append(url.value.slice(last));
      hl.scrollLeft = url.scrollLeft;
    };
    url.addEventListener('input', () => {
      o.req.url = url.value; o.dirty = true; paintUrl(); this.refreshPreview(o);
      // An unsaved request is named after its path, so several open tabs are distinguishable.
      if (!o.req.id && (o.autoName ?? true)) { const p = pathOf(url.value).split('?')[0]; o.req.name = p && p !== '/' ? p : '新请求'; o.autoName = true; }
      this.drawTabsOnly();
    });
    url.addEventListener('scroll', () => (hl.scrollLeft = url.scrollLeft));
    suggest(url, this.varSource());
    url.addEventListener('paste', (e) => {
      const t = e.clipboardData?.getData('text') ?? '';
      if (/^\s*curl(\.exe)?\s/i.test(t)) { e.preventDefault(); this.applyCurl(o, t); }
    });
    url.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); this.send(o); } if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); this.save(o); } });
    paintUrl();
    const bar = h('div', { class: `ap-bar ${env?.kind === 'prod' ? 'prod' : ''}` },
      envWrap, mSel, h('div', { class: 'ap-url-wrap' }, hl, url),
      h('button', { class: 'ap-go', disabled: !!o.sending, onclick: () => this.send(o) }, o.sending ? '发送中…' : '发送 ▶'));

    const cnt = (n: number | string) => (n === 0 || n === '' ? null : h('span', { class: 'cnt' }, String(n)));
    const sub = (k: Open['sub'], label: string, n: number | string) =>
      h('span', { class: o.sub === k ? 'on' : '', onclick: () => { o.sub = k; this.drawRight(); } }, label, cnt(n));
    const bodyN = ({ none: '', json: 'JSON', form: 'urlencoded', multipart: 'form-data', binary: 'binary', graphql: 'GraphQL', raw: (o.req.rawType ?? 'text').toUpperCase() } as Record<BodyKind, string>)[o.req.bodyKind] ?? '';
    const editor = h('div', { class: 'ap-editor' });
    this.drawSub(o, editor);
    const resp = h('div', { class: 'ap-resp' });
    this.drawResp(o, resp);

    const top = h('div', { class: 'ap-top' },
      tabs,
      h('div', { class: 'ap-barrow' }, bar, h('button', { class: 'ap-save', title: '保存（Ctrl+S）', onclick: () => this.save(o) }, '💾 保存')),
      h('div', { class: 'ap-meta', 'data-k': o.key },
        h('span', { class: 'ap-real' }, h('span', { class: 'lbl' }, '实际发送 '), h('b', null, '…')),
        h('span', { class: 'ap-pills' },
          env?.kind === 'prod' && h('span', { class: 'ap-pill prod' }, '⚠ 生产环境'),
          h('label', { class: 'ap-pill', title: '自动：先直连，连不上就经这个环境的 SSH 发送' },
            h('select', { onchange: (e: Event) => { o.req.route = (e.target as HTMLSelectElement).value as Req['route']; o.dirty = true; this.drawTabsOnly(); } },
              h('option', { value: 'auto', selected: o.req.route === 'auto' }, '路由：自动'),
              h('option', { value: 'direct', selected: o.req.route === 'direct' }, '路由：直连'),
              h('option', { value: 'ssh', selected: o.req.route === 'ssh' }, '路由：经 SSH'))),
          h('label', { class: 'ap-pill', title: '内网常见自签名证书时勾上' }, h('input', { type: 'checkbox', checked: o.req.insecure, onchange: (e: Event) => { o.req.insecure = (e.target as HTMLInputElement).checked; o.dirty = true; this.drawTabsOnly(); } }), '忽略证书错误'))),
      h('div', { class: 'ap-subt' },
        sub('params', 'Params', o.req.params.filter((x) => x.on && x.key).length),
        sub('headers', 'Headers', o.req.headers.filter((x) => x.on && x.key).length),
        sub('auth', '认证', o.req.auth.kind === 'none' ? '' : o.req.auth.kind === 'basic' ? 'Basic' : 'Bearer'),
        sub('body', 'Body', bodyN),
        sub('extract', '响应后提取', o.req.extract.filter((x) => x.on && x.var).length)),
      editor);
    const col = h('div', { class: 'ap-col' });
    clear(this.right, col);
    split(col, top, resp, { axis: 'y', key: 'api.resp2', sized: 'b', def: () => Math.round(col.clientHeight * 0.48), min: 140, max: () => Math.max(180, col.clientHeight - 230) });
    this.refreshPreview(o);
  }

  /** Repaint only the inner tab strip (method badge / name / dirty dot) without rebuilding inputs. */
  private drawTabsOnly() {
    const strip = this.right.querySelector('.ap-tabs');
    if (!strip) return;
    const spans = strip.querySelectorAll(':scope > span:not(.add)');
    this.open.forEach((x, i) => {
      const s = spans[i] as HTMLElement | undefined;
      if (!s) return;
      const b = s.querySelector('.mb') as HTMLElement | null;
      if (b) { b.className = `mb mb-${x.req.method.toLowerCase()} sm`; b.textContent = short(x.req.method); }
      const t = s.querySelector('.t'); if (t) t.textContent = x.req.name;
      let dot = s.querySelector('.dirty');
      if (x.dirty && !dot) { dot = h('i', { class: 'dirty', title: '有修改没保存' }, '●'); s.querySelector('.x')?.before(dot); }
      if (!x.dirty && dot) dot.remove();
    });
  }

  private previewTimer?: ReturnType<typeof setTimeout>;
  private refreshPreview(o: Open) {
    clearTimeout(this.previewTimer);
    this.previewTimer = setTimeout(async () => {
      const el = this.right.querySelector(`.ap-meta[data-k="${o.key}"] .ap-real b`) as HTMLElement | null;
      if (!el) return;
      try {
        const p = await call<Preview>('apiPreview', o.req, this.envId);
        const warn = [p.missing.length ? `变量没有值：${p.missing.map((m) => `{${m}}`).join('、')}` : '', p.typeErrors?.length ? `类型不对：${p.typeErrors.join('；')}` : ''].filter(Boolean).join('　');
        el.textContent = warn ? `${p.url}    ⚠ ${warn}` : p.url;
        el.classList.toggle('y', !!warn);
      } catch (e: any) { el.textContent = e.message; el.classList.add('y'); }
    }, 150);
  }

  /**
   * Key/value table in its own markup (class ap-kv): never a <table>, so the global data-grid
   * helper (column widths, zebra) doesn't touch it. Typing into the trailing row creates a row
   * without redrawing, so focus and caret stay put.
   */
  /**
   * Key / value rows. `types`: show a 类型 column (string / integer / number / boolean, plus 文件 when
   * `files` is set: form-data). A file row's value is a local path chosen with a picker.
   */
  private kvTable(rows: KV[], o: Open, keyPh: string, opts: { desc?: boolean; headers?: boolean; types?: boolean; files?: boolean } = {}) {
    const box = h('div', { class: `ap-kv ${opts.desc ? 'with-desc' : ''} ${opts.types ? 'with-type' : ''}` });
    const head = h('div', { class: 'kvh' }, h('div', null), h('div', null, keyPh.split('，')[0]), opts.types && h('div', null, '类型'), h('div', null, '值'), opts.desc && h('div', null, '说明'), h('div', null));
    const typeList: [ValType, string][] = opts.files ? [['string', 'Text'], ['file', 'File'], ['integer', 'integer'], ['number', 'number'], ['boolean', 'boolean']] : VAL_TYPES;
    const rowEl = (x: KV | undefined, i: number) => {
      const isNew = !x;
      const k = h('input', { value: x?.key ?? '', placeholder: isNew ? `添加${keyPh}…` : '', spellcheck: false }) as HTMLInputElement;
      const isFile = x?.type === 'file';
      const v = h('input', { value: x?.value ?? '', placeholder: isNew ? '值，可以用 {变量}' : '', spellcheck: false }) as HTMLInputElement;
      const d = opts.desc ? h('input', { value: x?.desc ?? '', placeholder: isNew ? '说明（可选）' : '', class: 'ds' }) as HTMLInputElement : null;
      if (opts.headers) { suggest(k, this.headerNameSource()); suggest(v, this.headerValueSource(() => k.value)); }
      else suggest(v, this.varSource());
      // Type column.
      const ty = opts.types ? h('select', { class: 'ty', title: '值的类型：整数 / 数字 / 布尔会在发送前检查', onchange: (e: Event) => {
        const t = (e.target as HTMLSelectElement).value as ValType;
        if (isNew) { rows.push({ key: k.value, value: '', on: true, type: t === 'string' ? undefined : t }); draw(); }
        else { if (t === 'string') delete x!.type; else x!.type = t; if (t === 'file' || isFile) x!.value = ''; draw(); }
        o.dirty = true; this.refreshPreview(o); this.drawTabsOnly();
      } }, typeList.map(([t, l]) => h('option', { value: t, selected: (x?.type ?? 'string') === t || undefined }, l))) as HTMLSelectElement : null;
      // A file row: show the chosen file and a 选择文件 button instead of a text box.
      const pick = async () => {
        const p = await (window as any).sd.tools.pickFile('选择要上传的文件', []);
        if (!p) return;
        x!.value = p; o.dirty = true; draw(); this.refreshPreview(o); this.drawTabsOnly();
      };
      const fileCell = isFile && h('div', { class: 'ap-file' },
        x!.value ? h('span', { class: 'fn mono', title: x!.value }, baseName(x!.value)) : h('span', { class: 'd' }, '还没选文件'),
        h('button', { class: 'btn sm', onclick: pick }, x!.value ? '换一个' : '选择文件'),
        x!.value && h('input', { class: 'ap-fname', value: x!.filename ?? '', placeholder: '文件名（默认原名）', title: '上传时用的文件名', oninput: (e: Event) => { const s = (e.target as HTMLInputElement).value.trim(); if (s) x!.filename = s; else delete x!.filename; o.dirty = true; } }),
        x!.value && h('input', { class: 'ap-fname', value: x!.contentType ?? '', placeholder: '类型（自动）', title: '这个文件的 Content-Type，留空按扩展名猜', oninput: (e: Event) => { const s = (e.target as HTMLInputElement).value.trim(); if (s) x!.contentType = s; else delete x!.contentType; o.dirty = true; this.refreshPreview(o); } }));
      // Red outline while a typed value doesn't match.
      const mark = () => { const p = typeProblem(x?.type, v.value); v.classList.toggle('bad', !!p); v.title = p ?? ''; };
      if (!isFile) mark();
      const r = h('div', { class: `kvr ${isNew ? 'ph' : x!.on ? '' : 'off'}` },
        h('div', { class: 'c' }, !isNew && h('input', { type: 'checkbox', checked: x!.on, onchange: (e: Event) => { x!.on = (e.target as HTMLInputElement).checked; r.classList.toggle('off', !x!.on); o.dirty = true; this.refreshPreview(o); this.drawTabsOnly(); this.updateSubCounts(o); } })),
        h('div', null, k), ty && h('div', null, ty), h('div', null, isFile ? fileCell : v), d && h('div', null, d),
        h('div', { class: 'c' }, !isNew && h('span', { class: 'del', title: '删除这一行', onclick: () => { rows.splice(rows.indexOf(x!), 1); o.dirty = true; draw(); this.refreshPreview(o); this.updateSubCounts(o); } }, '✕')));
      v.addEventListener('input', mark);
      const commit = () => {
        if (isNew) {
          if (!k.value && !v.value && !(d?.value)) return;
          const nx: KV = { key: k.value, value: v.value, on: true, ...(d?.value ? { desc: d.value } : {}) };
          rows.push(nx);
          // Turn this placeholder row into a real one in place, then append a fresh placeholder.
          const focused = document.activeElement;
          const real = rowEl(nx, rows.length - 1);
          r.replaceWith(real);
          box.append(rowEl(undefined, rows.length));
          const ins = real.querySelectorAll('input:not([type=checkbox])');
          const target = focused === k ? ins[0] : focused === v ? ins[1] : ins[2];
          (target as HTMLInputElement | undefined)?.focus();
          const t = target as HTMLInputElement | undefined; if (t) t.setSelectionRange(t.value.length, t.value.length);
        } else {
          x!.key = k.value; x!.value = v.value; if (d) { if (d.value) x!.desc = d.value; else delete x!.desc; }
        }
        o.dirty = true; this.refreshPreview(o); this.drawTabsOnly(); this.updateSubCounts(o);
      };
      for (const el of [k, v, d]) el?.addEventListener('input', commit);
      return r;
    };
    const draw = () => clear(box, head, rows.map((x, i) => rowEl(x, i)), rowEl(undefined, rows.length));
    draw();
    const bulk = h('div', { class: 'ap-bulk' },
      h('span', { class: 'lk', onclick: () => this.bulkEdit(rows, o, () => { draw(); this.refreshPreview(o); this.updateSubCounts(o); }) }, '批量编辑'));
    return h('div', null, box, bulk);
  }

  /** Paste many rows at once as "key: value" or "key=value" lines; "# " lines are disabled rows. */
  private async bulkEdit(rows: KV[], o: Open, redraw: () => void) {
    const ta = h('textarea', { class: 'in mono', rows: 12, spellcheck: false }) as HTMLTextAreaElement;
    ta.value = rows.map((r) => `${r.on ? '' : '# '}${r.key}: ${r.value}`).join('\n');
    const text = await modal<string>('批量编辑', h('div', null,
      h('div', { class: 'd', style: { marginBottom: '8px', fontSize: '12px' } }, '每行一个，写成「名: 值」或「名=值」；行首加 # 表示暂时不带。'), ta),
      [{ label: '取消' }, { label: '应用', kind: 'pri', act: () => ta.value }], 600);
    if (text === undefined) return;
    const next: KV[] = [];
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      const off = line.startsWith('#');
      const body = off ? line.replace(/^#\s*/, '') : line;
      const m = /^([^:=]+?)\s*[:=]\s*(.*)$/.exec(body);
      const old = rows.find((r) => r.key === (m ? m[1].trim() : body));
      next.push({ key: m ? m[1].trim() : body, value: m ? m[2] : '', on: !off, ...(old?.desc ? { desc: old.desc } : {}) });
    }
    rows.splice(0, rows.length, ...next);
    o.dirty = true;
    redraw();
    this.drawTabsOnly();
  }

  /** Refresh the small count badges on the sub-tabs without rebuilding the editor. */
  private updateSubCounts(o: Open) {
    const spans = this.right.querySelectorAll('.ap-subt > span');
    const set = (i: number, v: number | string) => {
      const s = spans[i]; if (!s) return;
      let c = s.querySelector('.cnt');
      if (v === 0 || v === '') { c?.remove(); return; }
      if (!c) { c = h('span', { class: 'cnt' }); s.append(c); }
      c.textContent = String(v);
    };
    set(0, o.req.params.filter((x) => x.on && x.key).length);
    set(1, o.req.headers.filter((x) => x.on && x.key).length);
    set(4, o.req.extract.filter((x) => x.on && x.var).length);
  }

  // ---------------- autocomplete sources ----------------

  /** {variable} names: {ip} plus this project's variables, with the current env's value as a hint. */
  private varItems(): SuggItem[] {
    const env = S.data.envs.find((e) => e.id === this.envId);
    const ssh = S.data.connections.find((c) => c.envId === this.envId && c.type === 'ssh');
    const cut = (s: string) => (s.length > 28 ? `${s.slice(0, 28)}…` : s);
    return [
      { value: 'ip', hint: ssh?.host ? `${env?.name ?? ''} · ${ssh.host}` : '环境 SSH 主机' },
      ...this.vars.map((v) => ({ value: v.name, hint: v.secret ? '敏感' : v.values[this.envId] ? cut(v.values[this.envId]) : `${env?.name ?? ''}没有值` })),
    ];
  }

  /** Completes "{na" -> "{name}" anywhere in the text; used by the URL, values and body. */
  private varSource(minQ = 0): SuggSource {
    return (text, caret) => {
      const t = varToken(text, caret, minQ);
      if (!t) return null;
      const items = rank(this.varItems(), t.q).map((x) => ({ ...x, value: `{${x.value}}` }));
      return { items, from: t.from, to: t.to, q: t.q ? `{${t.q}` : '{' };
    };
  }

  /** Header names: the common list plus custom ones already used in this project's requests. */
  private headerNameSource(): SuggSource {
    return (text) => {
      const q = text.trim();
      if (!q) return null;
      const used = new Set<string>();
      for (const r of [...this.saved, ...this.open.map((x) => x.req)]) for (const hd of r.headers) if (hd.key.trim()) used.add(hd.key.trim());
      const mine = [...used].filter((k) => !HEADER_NAMES.some((x) => x.value.toLowerCase() === k.toLowerCase())).map((value) => ({ value, hint: '本项目用过' }));
      return { items: rank([...HEADER_NAMES, ...mine], q), from: 0, to: text.length, q };
    };
  }

  /** Values for a header (by its current key), or a {variable} when one is being typed. */
  private headerValueSource(key: () => string): SuggSource {
    const vars = this.varSource();
    return (text, caret) => {
      const v = vars(text, caret);
      if (v) return v;
      const k = key().trim().toLowerCase();
      const used = new Set<string>();
      for (const r of [...this.saved, ...this.open.map((x) => x.req)]) for (const hd of r.headers) if (hd.key.trim().toLowerCase() === k && hd.value) used.add(hd.value);
      const list = [...(HEADER_VALUES[k] ?? []), ...used].map((value) => ({ value }));
      if (!list.length) return null;
      return { items: rank(list, text.trim()), from: 0, to: text.length, q: text.trim() };
    };
  }

  private drawSub(o: Open, el: HTMLElement) {
    const r = o.req;
    if (o.sub === 'params') return clear(el, this.kvTable(r.params, o, '参数名', { desc: true, types: true }));
    if (o.sub === 'headers') return clear(el, this.kvTable(r.headers, o, 'Header 名，比如 X-Tenant-Id', { desc: true, headers: true }));
    if (o.sub === 'extract') return clear(el, this.extractEditor(o));
    if (o.sub === 'auth') {
      const kind = h('select', { class: 'in', style: { width: '200px' }, onchange: (e: Event) => { r.auth = { kind: (e.target as HTMLSelectElement).value as any }; o.dirty = true; this.drawRight(); } },
        h('option', { value: 'none', selected: r.auth.kind === 'none' }, '不认证'), h('option', { value: 'bearer', selected: r.auth.kind === 'bearer' }, 'Bearer Token'), h('option', { value: 'basic', selected: r.auth.kind === 'basic' }, 'Basic（用户名密码）'));
      const inp = (k: 'user' | 'pass' | 'token', ph: string, type = 'text') => {
        const i = h('input', { class: 'in mono', type, value: r.auth[k] ?? '', placeholder: ph, spellcheck: false }) as HTMLInputElement;
        i.addEventListener('input', () => { r.auth[k] = i.value; o.dirty = true; this.refreshPreview(o); this.drawTabsOnly(); });
        suggest(i, this.varSource());
        return i;
      };
      return clear(el, h('div', { class: 'ap-form' },
        h('div', { class: 'row' }, h('label', null, '类型'), kind),
        r.auth.kind === 'bearer' && h('div', { class: 'row' }, h('label', null, 'Token'), inp('token', '{token}')),
        r.auth.kind === 'basic' && [h('div', { class: 'row' }, h('label', null, '用户名'), inp('user', '')), h('div', { class: 'row' }, h('label', null, '密码'), inp('pass', '{password}', 'password'))],
        h('div', { class: 'ap-hint' }, 'Token 和密码建议写成 {变量}，值放在左边「{ } 变量」里，勾上「敏感」会加密保存。也可以在「响应后提取」里让登录接口自动把 token 填进来。')));
    }
    // body — Postman's set: none / form-data / x-www-form-urlencoded / raw (with type) / binary / GraphQL.
    // Old requests saved as 'json' show as raw · JSON (same bytes on the wire).
    const shown: BodyKind = r.bodyKind === 'json' ? 'raw' : r.bodyKind;
    const rawType: RawType = r.bodyKind === 'json' ? 'json' : r.rawType ?? 'json';
    const kinds: [BodyKind, string][] = [['none', 'none'], ['multipart', 'form-data'], ['form', 'x-www-form-urlencoded'], ['raw', 'raw'], ['binary', 'binary'], ['graphql', 'GraphQL']];
    const setKind = (k: BodyKind) => {
      // Moving files between form-data and urlencoded: urlencoded can't carry files, keep them but they're skipped.
      r.bodyKind = k === 'raw' && rawType === 'json' ? 'json' : k;
      if (k === 'raw') r.rawType = rawType;
      o.dirty = true; this.drawRight();
    };
    const seg = h('span', { class: 'ap-mini-seg ap-bodykinds' }, kinds.map(([k, l]) => h('span', { class: shown === k ? 'on' : '', onclick: () => setKind(k) }, l)));
    const rawSel = shown === 'raw' && h('select', { class: 'in ap-rawtype', title: '决定 Content-Type', onchange: (e: Event) => {
      const t = (e.target as HTMLSelectElement).value as RawType;
      r.bodyKind = t === 'json' ? 'json' : 'raw'; r.rawType = t; o.dirty = true; this.drawRight();
    } }, ([['text', 'Text'], ['json', 'JSON'], ['xml', 'XML'], ['html', 'HTML'], ['javascript', 'JavaScript']] as [RawType, string][]).map(([t, l]) => h('option', { value: t, selected: rawType === t || undefined }, l)));
    const noBody = r.method === 'GET' || r.method === 'HEAD';
    let content: Node | null = null;
    const editor = (value: string, json: boolean, ph: string, on: (v: string) => void) => {
      const ed = codeEditor({ value, json, placeholder: ph, onInput: (v) => { on(v); o.dirty = true; this.drawTabsOnly(); }, onSubmit: () => this.send(o) });
      // In a body "{" usually opens an object, so wait for a letter: "{to" -> {token}.
      suggest(ed.ta, this.varSource(1));
      return ed.el;
    };
    if (shown === 'multipart') {
      content = h('div', null, this.kvTable(r.form, o, '字段名', { types: true, files: true }),
        h('div', { class: 'ap-hint' }, '类型选 File 可以上传本机文件（可以多个）；Content-Type 和分隔符自动生成，不用自己加 Header。'));
    } else if (shown === 'form') {
      const files = r.form.filter((x) => x.on && x.type === 'file').length;
      content = h('div', null, this.kvTable(r.form, o, '字段名', { types: true }),
        files > 0 && h('div', { class: 'ap-hint y' }, `有 ${files} 个文件字段，x-www-form-urlencoded 传不了文件，发送时会跳过。要传文件选 form-data。`));
    } else if (shown === 'raw') {
      const ph: Record<RawType, string> = { json: '{\n  "key": "{变量}"\n}', xml: '<?xml version="1.0" encoding="UTF-8"?>\n<root>\n  <id>{id}</id>\n</root>', html: '<p>{变量}</p>', javascript: '', text: '' };
      content = editor(r.body, rawType === 'json', ph[rawType], (v) => (r.body = v));
    } else if (shown === 'binary') {
      const pick = async () => { const p = await (window as any).sd.tools.pickFile('选择要发送的文件', []); if (p) { r.binaryPath = p; o.dirty = true; this.drawRight(); } };
      const ct = r.headers.find((x) => x.on && x.key.toLowerCase() === 'content-type')?.value;
      content = h('div', { class: 'ap-binary' },
        r.binaryPath
          ? h('div', { class: 'ap-file big' }, h('span', { class: 'fn mono', title: r.binaryPath }, baseName(r.binaryPath)), h('span', { class: 'd mono' }, r.binaryPath),
              h('button', { class: 'btn sm', onclick: pick }, '换一个'), h('span', { class: 'lk', onclick: () => { delete r.binaryPath; o.dirty = true; this.drawRight(); } }, '清除'))
          : h('div', { class: 'ap-file big empty', onclick: pick }, h('button', { class: 'btn' }, '选择文件'), h('span', { class: 'd' }, '整个文件作为请求体发送（最多 200 MB）')),
        h('div', { class: 'ap-hint' }, ct ? `Content-Type 用 Headers 里的「${ct}」。` : 'Content-Type 按扩展名自动判断；要指定就在 Headers 里加一条 Content-Type。'));
    } else if (shown === 'graphql') {
      content = h('div', { class: 'ap-gql' },
        h('div', { class: 'ap-gql-col' }, h('div', { class: 'ap-gql-h' }, 'QUERY'), editor(r.body, false, 'query {\n  user(id: "{id}") {\n    name\n  }\n}', (v) => (r.body = v))),
        h('div', { class: 'ap-gql-col' }, h('div', { class: 'ap-gql-h' }, 'GRAPHQL VARIABLES'), editor(r.graphqlVars ?? '', true, '{\n  "id": "{id}"\n}', (v) => (r.graphqlVars = v))));
    } else content = h('div', { class: 'ap-hint' }, '这个请求不带 Body。');
    clear(el, h('div', { class: 'ap-bodybar' }, seg, rawSel,
      shown === 'raw' && rawType === 'json' && h('span', { class: 'lk', onclick: () => { try { r.body = JSON.stringify(JSON.parse(r.body), null, 2); o.dirty = true; this.drawRight(); } catch (e: any) { toast(`JSON 格式不对：${e.message}`, 'err'); } } }, '格式化'),
      noBody && r.bodyKind !== 'none' && h('span', { class: 'y', style: { fontSize: '11.5px' } }, `${r.method} 请求不会带 Body`)), content);
  }

  /** Rules that copy values from a 2xx response into this environment's variables. */
  private extractEditor(o: Open) {
    const rows = o.req.extract;
    const box = h('div', { class: 'ap-kv ex' });
    const draw = () => clear(box,
      h('div', { class: 'kvh' }, h('div', null), h('div', null, '存到变量'), h('div', null, '来源'), h('div', null, '路径'), h('div', null)),
      rows.map((x, i) => {
        const vn = h('input', { value: x.var, placeholder: 'token', spellcheck: false }) as HTMLInputElement;
        const from = h('select', null, h('option', { value: 'json', selected: x.from === 'json' }, '响应 JSON'), h('option', { value: 'header', selected: x.from === 'header' }, '响应头')) as HTMLSelectElement;
        const p = h('input', { value: x.path, placeholder: x.from === 'json' ? 'data.token' : 'X-Auth-Token', spellcheck: false }) as HTMLInputElement;
        const sync = () => { x.var = vn.value.trim(); x.from = from.value as Extract['from']; x.path = p.value; o.dirty = true; this.drawTabsOnly(); this.updateSubCounts(o); };
        vn.addEventListener('input', sync); p.addEventListener('input', sync);
        suggest(vn, (text) => ({ items: rank(this.vars.map((v) => ({ value: v.name, hint: '已有变量' })), text.trim()), from: 0, to: text.length, q: text.trim() }));
        suggest(p, (text) => {
          const items = x.from === 'header' ? (o.resp?.headers ?? []).map(([k, val]) => ({ value: k, hint: val.slice(0, 30) })) : jsonPaths(o.resp?.body);
          return items.length ? { items: rank(items, text.trim(), 15), from: 0, to: text.length, q: text.trim() } : null;
        });
        from.addEventListener('change', () => { sync(); p.placeholder = x.from === 'json' ? 'data.token' : 'X-Auth-Token'; });
        const r = h('div', { class: `kvr ${x.on ? '' : 'off'}` },
          h('div', { class: 'c' }, h('input', { type: 'checkbox', checked: x.on, onchange: (e: Event) => { x.on = (e.target as HTMLInputElement).checked; r.classList.toggle('off', !x.on); o.dirty = true; this.updateSubCounts(o); } })),
          h('div', null, h('span', { class: 'brace' }, '{'), vn, h('span', { class: 'brace' }, '}')), h('div', null, from), h('div', null, p),
          h('div', { class: 'c' }, h('span', { class: 'del', onclick: () => { rows.splice(i, 1); o.dirty = true; draw(); this.updateSubCounts(o); } }, '✕')));
        return r;
      }));
    draw();
    // Last response's extraction result, so you can see what landed where.
    const last = o.resp?.extracted ?? [];
    const env = S.data.envs.find((e) => e.id === this.envId);
    return h('div', null,
      h('div', { class: 'ap-hint', style: { marginTop: '0' } }, `请求成功（2xx）后，把响应里的值自动存进变量，存到当前选的环境（${env?.name ?? ''}）。比如登录接口：存到 {token}，来源「响应 JSON」，路径 data.token；之后的请求里写 {token} 就自动带上，不用手动复制。变量名带 token / password / key 这类字眼的会自动按「敏感」加密保存。`),
      box,
      h('div', { class: 'ap-bulk' }, h('span', { class: 'lk', onclick: () => { rows.push({ var: 'token', from: 'json', path: 'data.token', on: true }); o.dirty = true; draw(); this.updateSubCounts(o); (box.querySelector('.kvr:last-child input:not([type=checkbox])') as HTMLInputElement)?.select(); } }, '＋ 添加提取规则')),
      last.length > 0 && h('div', { class: 'ap-exres' },
        h('div', { class: 'd', style: { fontSize: '11.5px', marginBottom: '4px' } }, '上次发送的提取结果'),
        last.map((x) => h('div', { class: x.ok ? 'ok' : 'bad' }, x.ok ? '✓ ' : '✕ ', h('span', { class: 'mono' }, `{${x.var}}`), x.ok ? ` = ${x.value}` : ` ${x.error}`))));
  }

  private drawResp(o: Open, el: HTMLElement) {
    if (o.sending) return clear(el, h('div', { class: 'ap-resp-empty' }, h('div', { class: 'spin' }), '发送中…'));
    if (o.error) return clear(el, h('div', { class: 'ap-resp-empty' }, h('div', { class: 'ap-err' }, h('b', null, '请求失败'), h('div', null, o.error))));
    const r = o.resp;
    if (!r) return clear(el, h('div', { class: 'ap-resp-empty' }, h('div', { class: 'big' }, '⚡'), h('div', null, '点「发送」或在地址栏按回车'), h('div', { class: 'd' }, '可以直接在地址栏粘贴 curl 命令；Ctrl+S 保存')));
    const body = r.pretty ?? r.body;
    const okEx = r.extracted.filter((x) => x.ok);
    const badEx = r.extracted.filter((x) => !x.ok);
    clear(el,
      h('div', { class: 'ap-rsh' },
        h('span', { class: `ap-code ${stClass(r.status)}` }, `${r.status} ${r.statusText}`),
        h('span', { class: 'ap-met' }, '耗时', h('b', null, `${r.ms} ms`)),
        h('span', { class: 'ap-met' }, '大小', h('b', null, size(r.size))),
        h('span', { class: `ap-pill ${/SSH/.test(r.via) ? 'tun' : ''}`, title: r.via }, /SSH/.test(r.via) ? `⇄ ${r.via}` : '⇄ 直连'),
        h('span', { class: 'ap-rtab' },
          h('span', { class: o.rsub === 'body' ? 'on' : '', onclick: () => { o.rsub = 'body'; this.drawResp(o, el); } }, 'Body'),
          h('span', { class: o.rsub === 'headers' ? 'on' : '', onclick: () => { o.rsub = 'headers'; this.drawResp(o, el); } }, `Headers ${r.headers.length}`)),
        h('span', { class: 'ap-icos' },
          h('span', { onclick: () => navigator.clipboard.writeText(body).then(() => toast('已复制响应', 'ok')) }, '⧉ 复制'),
          h('span', { onclick: () => this.copyCurl(o) }, '{ } 复制为 curl'))),
      (okEx.length > 0 || badEx.length > 0) && h('div', { class: `ap-exbar ${badEx.length ? 'warn' : ''}` },
        okEx.length > 0 && h('span', null, '✓ 已提取到「', S.data.envs.find((e) => e.id === this.envId)?.name ?? '', '」：', okEx.map((x) => `{${x.var}}`).join('、')),
        badEx.length > 0 && h('span', null, '  ✕ 没提取到：', badEx.map((x) => `{${x.var}}（${x.error}）`).join('；'))),
      r.truncated && h('div', { class: 'ap-trunc' }, `响应有 ${size(r.size)}，只显示前 5 MB`),
      o.rsub === 'body'
        ? (r.pretty ? this.jsonView(r.pretty, o) : h('pre', { class: 'ap-raw' }, r.body || h('span', { class: 'd' }, '（响应是空的）')))
        : h('div', { class: 'ap-hdrs' }, r.headers.map(([k, v]) => h('div', null, h('span', { class: 'k' }, k), h('span', { class: 'v' }, v)))));
  }

  /**
   * JSON with line numbers and folding. Built from text nodes only (never innerHTML from the
   * response). Folding works per line that opens a { or [ and hides until its matching close.
   */
  private jsonView(text: string, o: Open) {
    const lines = text.split('\n');
    // Matching close line for each opening line.
    const close = new Map<number, number>();
    const stack: number[] = [];
    lines.forEach((l, i) => {
      const t = l.trimEnd();
      if (/[[{]$/.test(t)) stack.push(i);
      if (/^\s*[\]}],?$/.test(t)) { const s = stack.pop(); if (s !== undefined) close.set(s, i); }
    });
    const wrap = h('div', { class: 'ap-json' });
    const draw = () => {
      // One gutter cell + one code cell per line, so a wrapped long line keeps its number aligned
      // and the fold arrow never sits on top of the numbers.
      const cells: HTMLElement[] = [];
      const gutter = { append: (n: HTMLElement) => cells.push(h('div', { class: 'ln' }, n.textContent ?? '')) };
      const code = { append: (n: HTMLElement) => cells.push(n) };
      for (let i = 0; i < lines.length; i++) {
        const end = close.get(i);
        const folded = end !== undefined && o.folded.has(i);
        gutter.append(h('div', null, String(i + 1)));
        const row = h('div', { class: 'jl' });
        const m = /^(\s*)(.*)$/.exec(lines[i])!;
        row.append(m[1]);
        if (end !== undefined) row.append(h('span', { class: 'tw', onclick: () => { o.folded.has(i) ? o.folded.delete(i) : o.folded.add(i); draw(); } }, folded ? '▸' : '▾'));
        this.colour(row, folded ? m[2] : m[2]);
        if (folded) {
          const n = end - i - 1;
          row.append(h('span', { class: 'fold', onclick: () => { o.folded.delete(i); draw(); } }, ` … ${n} 行 `), lines[end].trim());
          code.append(row);
          i = end;
          continue;
        }
        code.append(row);
      }
      clear(wrap, cells);
    };
    draw();
    return wrap;
  }

  private colour(row: HTMLElement, text: string) {
    const re = /("(?:[^"\\]|\\.)*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;
    let last = 0;
    for (const m of text.matchAll(re)) {
      if (m.index! > last) row.append(text.slice(last, m.index));
      if (m[1]) { row.append(h('span', { class: m[2] ? 'jk' : 'js' }, m[1])); if (m[2]) row.append(m[2]); }
      else if (m[3]) row.append(h('span', { class: 'jb' }, m[3]));
      else row.append(h('span', { class: 'jn' }, m[4]));
      last = m.index! + m[0].length;
    }
    row.append(text.slice(last));
  }

  // ---------------- actions ----------------
  private async send(o: Open) {
    if (o.sending) return;
    if (!this.validEnv(this.envId)) return toast('先选一个环境', 'err');
    o.sending = true; o.error = undefined; o.folded = new Set(); this.drawRight();
    try {
      let r = await call<Resp | { needsConfirm: true; method: string; url: string }>('apiSend', o.req, this.envId, false);
      if (r.needsConfirm) {
        const env = S.data.envs.find((e) => e.id === this.envId);
        const ok = await modal<boolean>('确认发送到生产环境', h('div', null,
          h('div', { class: 'pk-err', style: { marginBottom: '10px' } }, `⚠ 你要往生产环境「${env?.name}」发 ${r.method} 请求`),
          h('div', { class: 'mono', style: { wordBreak: 'break-all', background: 'var(--bg-term)', padding: '8px', borderRadius: '5px' } }, `${r.method} ${r.url}`)),
          [{ label: '取消' }, { label: '确认发送', kind: 'dan', value: true }], 520);
        if (!ok) { o.sending = false; this.drawRight(); return; }
        r = await call<Resp>('apiSend', o.req, this.envId, true);
      }
      o.resp = r as Resp;
      if (o.resp.extracted?.some((x) => x.ok)) this.vars = (await call<{ vars: Var[] }>('apiList', this.projectId)).vars;
    } catch (e: any) {
      o.error = e.message; o.resp = undefined;
    }
    o.sending = false;
    await this.reload();
  }

  private async save(o: Open) {
    if (!o.req.id) return this.saveDialog(o, false);
    try {
      o.req = { ...(await call<Req>('apiSave', o.req)), extract: o.req.extract };
      o.dirty = false;
      toast('已保存', 'ok');
      await this.reload();
    } catch (e: any) { toast(e.message, 'err'); }
  }

  private async saveDialog(o: Open, renameOnly: boolean) {
    const req = o.req;
    const name = h('input', { class: 'in', value: req.name === '新请求' ? '' : req.name, placeholder: '比如 查询告警列表' }) as HTMLInputElement;
    const folders = [...new Set(this.saved.map((s) => s.folder).filter(Boolean))];
    const folder = h('input', { class: 'in', value: req.folder, placeholder: '可选，比如 告警', list: 'ap-folders' }) as HTMLInputElement;
    const dl = h('datalist', { id: 'ap-folders' }, folders.map((f) => h('option', { value: f })));
    const ok = await modal<boolean>(renameOnly ? '重命名 / 改文件夹' : '保存接口', h('div', null, h('div', { class: 'row' }, h('label', null, '名称'), name), h('div', { class: 'row' }, h('label', null, '文件夹'), h('div', null, folder, dl))),
      [{ label: '取消' }, { label: '保存', kind: 'pri', act: () => { if (!name.value.trim()) throw new Error('请填写名称'); return true; } }], 440);
    if (!ok) return;
    try {
      const saved = await call<Req>('apiSave', { ...req, name: name.value.trim(), folder: folder.value.trim() });
      if (o.key) { o.req = { ...saved, extract: saved.extract ?? [] }; o.dirty = false; }
      toast('已保存', 'ok');
      await this.reload();
    } catch (e: any) { toast(e.message, 'err'); }
  }

  private async copyCurl(o: Open) {
    try {
      const p = await call<Preview>('apiPreview', o.req, this.envId);
      await navigator.clipboard.writeText(p.curl);
      toast(p.curl === p.curlMasked ? '已复制 curl' : '已复制 curl（里面有敏感变量的真实值，别随手发出去）', 'ok');
    } catch (e: any) { toast(e.message, 'err'); }
  }

  private async applyCurl(o: Open, text: string) {
    try {
      const r = await call<Req>('apiFromCurl', text, this.projectId, this.envId);
      o.req = { ...r, id: o.req.id, folder: o.req.folder, name: o.req.id ? o.req.name : r.name, extract: o.req.extract };
      o.dirty = true;
      o.sub = r.bodyKind !== 'none' ? 'body' : r.params.length ? 'params' : 'headers';
      toast('已从 curl 导入', 'ok');
      this.drawRight();
    } catch (e: any) { toast(e.message, 'err'); }
  }

  private async importCurl() {
    const ta = h('textarea', { class: 'in mono', rows: 8, placeholder: "curl 'http://172.16.28.131:8080/api/login' -H 'Content-Type: application/json' --data-raw '{...}'\n\n浏览器 F12 → Network → 右键请求 → Copy as cURL (bash)" }) as HTMLTextAreaElement;
    const text = await modal<string>('导入 curl', ta, [{ label: '取消' }, { label: '导入', kind: 'pri', act: () => ta.value.trim() || undefined }], 640);
    if (!text) return;
    try {
      this.openNew(await call<Req>('apiFromCurl', text, this.projectId, this.envId));
    } catch (e: any) { toast(e.message, 'err'); }
  }

  /** Variables editor: one row per variable, one column per environment. */
  private async editVars() {
    const envs = S.data.envs.filter((e) => e.projectId === this.projectId);
    const rows: Var[] = clone(this.vars);
    const box = h('div', { class: 'ap-vars' });
    const draw = () => clear(box,
      h('div', { class: 'ap-hint', style: { marginTop: 0 } }, '在地址、Header、Body、认证里写 {变量名}，发送时按选中的环境取值。{ip} 自动取各环境 SSH 连接的地址。勾「敏感」的值加密保存，不会出现在历史记录里。'),
      h('div', { class: 'ap-kv vars', style: { gridTemplateColumns: `minmax(120px,1fr) 46px repeat(${envs.length}, minmax(110px,1fr)) 30px` } as any },
        h('div', { class: 'kvh', style: { display: 'contents' } }, h('div', null, '变量'), h('div', null, '敏感'), envs.map((e) => h('div', null, h('span', { class: `tag ${ENV_CLASS[e.kind]}` }, e.name))), h('div', null)),
        h('div', { class: 'kvr ro', style: { display: 'contents' } }, h('div', { class: 'mono' }, '{ip}'), h('div', { class: 'd' }, '自动'),
          envs.map((e) => h('div', { class: 'mono d' }, S.data.connections.find((c) => c.envId === e.id && c.type === 'ssh')?.host ?? '—')), h('div', null)),
        rows.map((v, i) => h('div', { class: 'kvr', style: { display: 'contents' } },
          h('div', null, (() => { const x = h('input', { value: v.name, placeholder: 'token', spellcheck: false }) as HTMLInputElement; x.oninput = () => (v.name = x.value.trim()); return x; })()),
          h('div', { class: 'c' }, h('input', { type: 'checkbox', checked: v.secret, onchange: (e: Event) => { v.secret = (e.target as HTMLInputElement).checked; if (v.secret) for (const k of Object.keys(v.values)) if (v.values[k] === '••••••') v.values[k] = ''; draw(); } })),
          envs.map((e) => h('div', null, (() => { const x = h('input', { type: v.secret ? 'password' : 'text', value: v.values[e.id] ?? '', placeholder: v.secret && !v.values[e.id] ? '未填' : '', spellcheck: false }) as HTMLInputElement; x.oninput = () => (v.values[e.id] = x.value); return x; })())),
          h('div', { class: 'c' }, h('span', { class: 'del', onclick: () => { rows.splice(i, 1); draw(); } }, '✕'))))),
      h('div', { class: 'ap-bulk' }, h('span', { class: 'lk', onclick: () => { rows.push({ name: '', secret: false, values: {} }); draw(); } }, '＋ 新变量')));
    draw();
    const ok = await modal<boolean>('变量', box, [{ label: '取消' }, { label: '保存', kind: 'pri', act: async () => {
      this.vars = await call<Var[]>('apiSaveVars', this.projectId, rows.filter((r) => r.name));
      return true;
    } }], 820);
    if (ok) { toast('变量已保存', 'ok'); const o = this.curOpen(); if (o) this.refreshPreview(o); }
  }
}
