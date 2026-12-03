import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { session } from 'electron';

/**
 * 工具包 client (design/v40-pkgs.html 图 1-3). Lists packages from the server (signed-in account,
 * same pinned TLS session as the updater and team client), downloads them into
 * <data>/packages/<package name>/<version>/<file>, resumes with Range after a dropped connection,
 * and checks SHA-256 before a file is considered downloaded.
 *
 *   <file>.part       bytes received so far (resume continues from its size)
 *   <file>            complete and verified
 *   index.json        what's on this machine: {packageId: {name, version, file, size, sha256, at}}
 *
 * The catalog from the last successful list is cached in index.json too, so the page still shows
 * what's here (and what was available) offline.
 */
export interface PkgVersion { id: string; version: string; fileName: string; size: number; sha256: string; at: string; url: string }
export interface Pkg { id: string; name: string; category: 'pc' | 'server' | 'link'; description: string; archs: string[]; url?: string; postCmd?: string; version?: PkgVersion }
export interface LocalPkg { name: string; version: string; file: string; size: number; sha256: string; at: number; category: Pkg['category']; postCmd?: string }
export type DlState =
  | { phase: 'downloading'; got: number; total: number; bps: number }
  | { phase: 'paused'; got: number; total: number; error?: string }
  | { phase: 'verifying'; got: number; total: number }
  | { phase: 'done'; file: string }
  | { phase: 'failed'; error: string };

interface Index { local: Record<string, LocalPkg>; catalog?: { at: number; server: string; packages: Pkg[] } }

const SAFE = /[<>:"/\\|?*\x00-\x1f]/g;
const safeDir = (s: string) => s.replace(SAFE, '_').replace(/^\.+/, '_').slice(0, 80) || '_';

export class PackageClient {
  private dl = new Map<string, { ctl: AbortController; state: DlState }>();
  constructor(
    private root: string,
    private api: { server: () => string; token: () => string | undefined; partition: string; deviceId: () => string; trust: () => void },
    private emit: (id: string, s: DlState) => void,
  ) { fs.mkdirSync(root, { recursive: true }); }

  get dir() { return this.root; }
  private get indexFile() { return path.join(this.root, 'index.json'); }
  private read(): Index {
    try { const j = JSON.parse(fs.readFileSync(this.indexFile, 'utf8')); return { local: j.local ?? {}, catalog: j.catalog }; } catch { return { local: {} }; }
  }
  private write(ix: Index) {
    const tmp = `${this.indexFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(ix, null, 1));
    fs.renameSync(tmp, this.indexFile);
  }
  private auth() {
    const t = this.api.token();
    if (!t) throw Object.assign(new Error('请先登录团队账号（设置 → 团队），登录后才能下载工具包'), { code: 'not_logged_in' });
    return t;
  }
  private fetch(url: string, init: { headers?: Record<string, string>; signal?: AbortSignal } = {}) {
    this.api.trust();
    return session.fromPartition(this.api.partition).fetch(url, { cache: 'no-store', ...init } as any);
  }

  /** Server list (falls back to the cached one offline) + what's on this machine. */
  async list() {
    const ix = this.read();
    let offline: string | undefined;
    try {
      const server = this.api.server();
      const r = await this.fetch(`${server}/api/v1/packages`, { headers: { authorization: `Bearer ${this.auth()}` }, signal: AbortSignal.timeout(15000) });
      if (r.status === 401) throw Object.assign(new Error('登录已过期，请在 设置 → 团队 重新登录'), { code: 'not_logged_in' });
      if (!r.ok) throw new Error(`服务器返回 ${r.status}`);
      const j = await r.json() as { packages: Pkg[] };
      ix.catalog = { at: Date.now(), server, packages: j.packages };
      this.write(ix);
    } catch (e: any) {
      if (!ix.catalog) throw e;
      offline = e?.message ?? String(e);
    }
    // Local entries whose file vanished are dropped.
    for (const [id, l] of Object.entries(ix.local)) if (!fs.existsSync(l.file)) delete ix.local[id];
    return {
      packages: ix.catalog?.packages ?? [],
      local: ix.local,
      fetchedAt: ix.catalog?.at, server: ix.catalog?.server, offline,
      downloads: Object.fromEntries([...this.dl].map(([k, v]) => [k, v.state])),
      dir: this.root,
      usedBytes: Object.values(ix.local).reduce((a, l) => a + l.size, 0),
    };
  }

  private set(id: string, s: DlState) {
    const d = this.dl.get(id);
    if (d) d.state = s;
    this.emit(id, s);
  }

  /** Download (or resume) a package's current version. Resolves when finished / paused / failed. */
  async download(pkgId: string) {
    if (this.dl.get(pkgId)?.state.phase === 'downloading') return;
    const ix = this.read();
    const p = ix.catalog?.packages.find((x) => x.id === pkgId);
    if (!p || !p.version) throw new Error('这个工具包没有可下载的文件，先刷新列表');
    const v = p.version;
    const server = this.api.server();
    // Only ever download from the configured (pinned) server.
    if (new URL(v.url).origin !== new URL(server).origin) throw new Error('下载地址不在配置的服务器上，已拒绝');
    if (!/^[0-9a-f]{64}$/.test(v.sha256)) throw new Error('服务器没有给出校验值，拒绝下载');
    const dir = path.join(this.root, safeDir(p.name), safeDir(v.version));
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, safeDir(v.fileName));
    const part = `${dest}.part`;
    const ctl = new AbortController();
    this.dl.set(pkgId, { ctl, state: { phase: 'downloading', got: 0, total: v.size, bps: 0 } });
    let got = fs.existsSync(part) ? fs.statSync(part).size : 0;
    if (got > v.size) { fs.rmSync(part, { force: true }); got = 0; }
    try {
      if (got < v.size) {
        const headers: Record<string, string> = { authorization: `Bearer ${this.auth()}`, 'X-Device-Id': this.api.deviceId() };
        if (got > 0) headers.range = `bytes=${got}-`;
        const r = await this.fetch(v.url, { headers, signal: ctl.signal });
        if (r.status === 401) throw new Error('登录已过期，请在 设置 → 团队 重新登录');
        if (r.status === 404) throw new Error('服务器上已经没有这个版本了，刷新列表看看');
        // Server ignored Range: start over.
        if (got > 0 && r.status === 200) { fs.rmSync(part, { force: true }); got = 0; }
        else if (!r.ok || !r.body) throw new Error(`下载失败（${r.status}）`);
        const out = fs.createWriteStream(part, { flags: got > 0 ? 'a' : 'w' });
        const reader = (r.body as any).getReader();
        let lastT = Date.now(), lastBytes = got, bps = 0, lastEmit = 0;
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            const buf = Buffer.from(value);
            if (!out.write(buf)) await new Promise((res) => out.once('drain', res));
            got += buf.length;
            const now = Date.now();
            if (now - lastT >= 700) { bps = ((got - lastBytes) * 1000) / (now - lastT); lastBytes = got; lastT = now; }
            if (now - lastEmit > 250) { lastEmit = now; this.set(pkgId, { phase: 'downloading', got, total: v.size, bps }); }
          }
        } finally {
          await new Promise<void>((res) => out.end(() => res()));
        }
      }
      if (got !== v.size) throw Object.assign(new Error('连接断开了，点「继续」接着下载'), { resumable: true });
      this.set(pkgId, { phase: 'verifying', got, total: v.size });
      const sum = await sha256File(part);
      if (sum !== v.sha256) {
        fs.rmSync(part, { force: true });
        throw new Error('校验不一致，文件可能下载损坏或被替换，已删除，请重新下载');
      }
      fs.rmSync(dest, { force: true });
      fs.renameSync(part, dest);
      // Older versions of the same package stay until 清理旧版本; the index points at the newest.
      const ix2 = this.read();
      ix2.local[pkgId] = { name: p.name, version: v.version, file: dest, size: v.size, sha256: v.sha256, at: Date.now(), category: p.category, postCmd: p.postCmd };
      this.write(ix2);
      this.set(pkgId, { phase: 'done', file: dest });
    } catch (e: any) {
      const have = fs.existsSync(part) ? fs.statSync(part).size : 0;
      if (e?.name === 'AbortError') this.set(pkgId, { phase: 'paused', got: have, total: v.size });
      else if (have > 0 && have < v.size) this.set(pkgId, { phase: 'paused', got: have, total: v.size, error: friendly(e) });
      else this.set(pkgId, { phase: 'failed', error: friendly(e) });
    } finally {
      const st = this.dl.get(pkgId)?.state;
      if (st && (st.phase === 'done')) this.dl.delete(pkgId);
    }
  }

  pause(pkgId: string) { this.dl.get(pkgId)?.ctl.abort(); }
  /** Stop and throw away the partial file. */
  cancel(pkgId: string) {
    const d = this.dl.get(pkgId);
    d?.ctl.abort();
    const ix = this.read();
    const p = ix.catalog?.packages.find((x) => x.id === pkgId);
    if (p?.version) fs.rmSync(path.join(this.root, safeDir(p.name), safeDir(p.version.version), `${safeDir(p.version.fileName)}.part`), { force: true });
    this.dl.delete(pkgId);
  }
  /** Path of a downloaded package (for 打开位置 / 安装 / 传到服务器). */
  local(pkgId: string) {
    const l = this.read().local[pkgId];
    if (!l || !fs.existsSync(l.file)) throw new Error('这个工具包还没下载');
    return l;
  }
  /** Delete version folders that aren't the current local version. Returns bytes freed. */
  cleanOld() {
    const ix = this.read();
    const keep = new Set(Object.values(ix.local).map((l) => path.dirname(l.file)));
    let freed = 0;
    for (const pkgDir of fs.readdirSync(this.root, { withFileTypes: true }).filter((d) => d.isDirectory())) {
      for (const verDir of fs.readdirSync(path.join(this.root, pkgDir.name), { withFileTypes: true }).filter((d) => d.isDirectory())) {
        const full = path.join(this.root, pkgDir.name, verDir.name);
        if (keep.has(full)) continue;
        // Never remove a folder a running download writes into.
        if ([...this.dl.values()].some((d) => d.state.phase === 'downloading')) continue;
        freed += du(full);
        fs.rmSync(full, { recursive: true, force: true });
      }
    }
    return freed;
  }
}

function du(p: string): number {
  let n = 0;
  for (const e of fs.readdirSync(p, { withFileTypes: true })) n += e.isDirectory() ? du(path.join(p, e.name)) : fs.statSync(path.join(p, e.name)).size;
  return n;
}

export async function sha256File(file: string) {
  const h = crypto.createHash('sha256');
  await new Promise<void>((res, rej) => fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => res()).on('error', rej));
  return h.digest('hex');
}

function friendly(e: any) {
  const m = String(e?.message ?? e);
  if (/ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED|ERR_CONNECTION|ETIMEDOUT|ECONNRESET|network/i.test(m)) return '网络断开了，点「继续」接着下载';
  if (/ERR_CERT|certificate/i.test(m)) return '服务器证书校验失败（设置 → 升级与服务器 重新确认指纹）';
  return m;
}
