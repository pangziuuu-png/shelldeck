import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
// session.fetch (not net.fetch) is used everywhere: only the former applies the session's
// setCertificateVerifyProc, which is how the server certificate gets pinned.
import { app, session } from 'electron';
import type { AppUpdater, UpdateInfo, ProgressInfo } from 'electron-updater';
import { spawn } from 'node:child_process';
import { UpdateSettings, verifyDecision, normalizeServer, chromiumFingerprint, type UpdateConfig } from './updatecfg';
import { planSwap, applySwap, cleanupBackup } from './portableswap';

/**
 * Checks / downloads / installs updates from the ShellDeck server.
 *
 * - Installed (NSIS) build: electron-updater with a generic feed /update/win-x64/<channel>/, so it does
 *   differential download, sha512 verification and install-on-quit.
 * - Portable build: downloads the new portable exe next to the current one (verified sha512), then on
 *   「立即重启到新版」 swaps it in under the current file name and relaunches (restartPortable).
 * - All requests go through dedicated session partitions whose certificate check only special-cases the
 *   configured server host: pinned fingerprint -> accept; otherwise Chromium's normal verdict.
 */
export type UpdateState =
  | { phase: 'idle'; lastCheck?: number; error?: string }
  | { phase: 'checking' }
  | { phase: 'none'; lastCheck: number }
  | { phase: 'available'; info: Offer }
  | { phase: 'downloading'; info: Offer; percent: number; transferred: number; total: number; bytesPerSecond: number }
  | { phase: 'downloaded'; info: Offer; file?: string }
  | { phase: 'error'; error: string; info?: Offer };

export interface Offer { version: string; notes: string; mandatory: boolean; minVersion: string | null; size: number; portable: boolean; fileName?: string }

const CHECK_EVERY = 4 * 3600_000;
const FEED_PARTITION = 'electron-updater'; // electron-updater's own net session name
const API_PARTITION = 'persist:sd-update-api';

export class Updater {
  readonly cfg: UpdateSettings;
  state: UpdateState = { phase: 'idle' };
  private nsis: AppUpdater | null = null;
  private timer?: ReturnType<typeof setInterval>;
  private abort?: AbortController;
  private pinnedHosts = new Set<string>();

  constructor(dataDir: string, private emit: (state: UpdateState) => void, readonly portable: boolean) {
    this.cfg = new UpdateSettings(dataDir, process.resourcesPath ?? '', process.env.PORTABLE_EXECUTABLE_DIR ?? path.dirname(app.getPath('exe')));
  }

  config(): UpdateConfig { return this.cfg.load(); }
  get version() { return app.getVersion(); }
  private set(s: UpdateState) { this.state = s; this.emit(s); }

  /** Install the pinning verifier on both partitions (idempotent; re-read config on every call). */
  /** Pinned session for other clients of the same server (工具包 downloads, pkgs.ts). */
  get apiPartition() { return API_PARTITION; }
  pinNow() { this.trust(); }
  private trust() {
    for (const name of [FEED_PARTITION, API_PARTITION]) {
      if (this.pinnedHosts.has(name)) continue;
      this.pinnedHosts.add(name);
      session.fromPartition(name, name === FEED_PARTITION ? { cache: false } : undefined).setCertificateVerifyProc((req, cb) => {
        const c = this.config();
        cb(verifyDecision(c.server, c.pins, req.hostname, req.certificate.fingerprint));
      });
    }
  }

  start() {
    this.trust();
    const c = this.config();
    if (!c.server || !c.autoCheck) return;
    setTimeout(() => this.check(false).catch(() => {}), 8000);
    this.timer = setInterval(() => this.check(false).catch(() => {}), CHECK_EVERY);
  }
  stop() { clearInterval(this.timer); this.abort?.abort(); }

  /** Any request to the configured server through the pinned session (used by the team client too). */
  async fetch(url: string, init: { method?: string; headers?: Record<string, string>; body?: string }) {
    this.trust();
    const c = this.config();
    if (!c.server || new URL(url).origin !== new URL(c.server).origin) throw new Error('只能访问配置的服务器');
    try {
      return await session.fromPartition(API_PARTITION).fetch(url, { ...init, cache: 'no-store', signal: AbortSignal.timeout(30000) } as any);
    } catch (e: any) { throw new Error(friendly(e)); }
  }

  /** GET JSON from the server through the pinned API session. */
  private async getJson(url: string): Promise<any> {
    this.trust();
    const r = await session.fromPartition(API_PARTITION).fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(15000) } as any);
    if (!r.ok) {
      let msg = `服务器返回 ${r.status}`;
      try { const j = await r.json(); if (j?.error?.message) msg = j.error.message; } catch { /* not json */ }
      throw new Error(msg);
    }
    return r.json();
  }

  /** Ask the server; `manual` = user clicked 检查更新 (ignores "skip this version"). */
  async check(manual: boolean): Promise<UpdateState> {
    const c = this.config();
    if (!c.server) { this.set({ phase: 'idle', error: '没有配置服务器地址' }); return this.state; }
    if (this.state.phase === 'downloading' || this.state.phase === 'downloaded') return this.state;
    this.set({ phase: 'checking' });
    try {
      const q = new URLSearchParams({ version: this.version, channel: c.channel, platform: 'win-x64', device: c.deviceId, ...(this.portable ? { portable: '1' } : {}) });
      const r = await this.getJson(`${c.server}/api/v1/update/check?${q}`);
      if (!r.update) { this.set({ phase: 'none', lastCheck: Date.now() }); return this.state; }
      const offer: Offer = { version: r.version, notes: r.notes ?? '', mandatory: !!r.mandatory, minVersion: r.minVersion ?? null, size: r.file?.size ?? 0, portable: this.portable, fileName: r.file?.name };
      this.offerFile = r.file;
      if (!manual && !offer.mandatory && c.skipped === offer.version) { this.set({ phase: 'none', lastCheck: Date.now() }); return this.state; }
      this.set({ phase: 'available', info: offer });
    } catch (e: any) {
      this.set({ phase: 'error', error: friendly(e) });
    }
    return this.state;
  }
  private offerFile?: { name: string; size: number; sha512: string; url: string };

  async download(): Promise<void> {
    if (this.state.phase !== 'available' && this.state.phase !== 'error') return;
    const info = this.state.phase === 'available' ? this.state.info : this.state.info;
    if (!info) return;
    return this.portable ? this.downloadPortable(info) : this.downloadNsis(info);
  }

  private async downloadNsis(info: Offer) {
    const c = this.config();
    const { NsisUpdater } = await import('electron-updater');
    if (!this.nsis) {
      this.nsis = new NsisUpdater({ provider: 'generic', url: `${c.server}/update/win-x64/${c.channel}` });
      this.nsis.autoDownload = false;
      this.nsis.autoInstallOnAppQuit = true;
      this.nsis.logger = null;
      // Not code-signed (yet): electron-updater's signature check would reject every build.
      (this.nsis as any).verifyUpdateCodeSignature = async () => null;
      this.nsis.on('download-progress', (p: ProgressInfo) => this.set({ phase: 'downloading', info, percent: p.percent, transferred: p.transferred, total: p.total, bytesPerSecond: p.bytesPerSecond }));
      this.nsis.on('update-downloaded', () => {
        this.set({ phase: 'downloaded', info });
        // Test hook only (see main.ts): install straight away so an end-to-end run needs no clicks.
        if (process.env.SHELLDECK_TEST_DATA_DIR && process.env.SHELLDECK_TEST_AUTOUPDATE === '1') setTimeout(() => this.install(), 1500);
      });
      this.nsis.on('error', (e: Error) => this.set({ phase: 'error', error: friendly(e), info }));
    }
    this.nsis.setFeedURL({ provider: 'generic', url: `${c.server}/update/win-x64/${c.channel}` });
    this.nsis.channel = c.channel === 'beta' ? 'beta' : 'latest';
    this.nsis.allowDowngrade = false;
    this.nsis.requestHeaders = { 'X-Client-Version': this.version, 'X-Device-Id': c.deviceId };
    this.trust();
    this.set({ phase: 'downloading', info, percent: 0, transferred: 0, total: info.size, bytesPerSecond: 0 });
    try {
      const r = await this.nsis.checkForUpdates();
      if (!r?.updateInfo || r.updateInfo.version !== info.version) throw new Error(`服务器给的版本（${(r?.updateInfo as UpdateInfo | undefined)?.version ?? '无'}）和检查到的不一致，稍后重试`);
      await this.nsis.downloadUpdate();
    } catch (e: any) {
      this.set({ phase: 'error', error: friendly(e), info });
    }
  }

  /** Portable: stream the new exe next to the current one, verify sha512, then rename into place. */
  private async downloadPortable(info: Offer) {
    const f = this.offerFile;
    if (!f || !/^[A-Za-z0-9][A-Za-z0-9 ._()-]*\.exe$/.test(f.name)) { this.set({ phase: 'error', error: '服务器没有提供便携版文件', info }); return; }
    const c = this.config();
    // The URL must point at the configured server (it is pinned there).
    if (new URL(f.url).origin !== new URL(c.server).origin) { this.set({ phase: 'error', error: '下载地址不在配置的服务器上，已拒绝', info }); return; }
    const dir = process.env.PORTABLE_EXECUTABLE_DIR ?? path.dirname(app.getPath('exe'));
    const dest = path.join(dir, f.name);
    const part = `${dest}.part`;
    this.abort = new AbortController();
    this.set({ phase: 'downloading', info, percent: 0, transferred: 0, total: f.size, bytesPerSecond: 0 });
    try {
      this.trust();
      const r = await session.fromPartition(API_PARTITION).fetch(f.url, { signal: this.abort.signal, headers: { 'X-Device-Id': c.deviceId } } as any);
      if (!r.ok || !r.body) throw new Error(`下载失败（${r.status}）`);
      const hash = crypto.createHash('sha512');
      const out = fs.createWriteStream(part);
      let got = 0, last = 0, lastBytes = 0, lastT = Date.now(), bps = 0;
      const reader = (r.body as any).getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const buf = Buffer.from(value);
        hash.update(buf);
        if (!out.write(buf)) await new Promise((res) => out.once('drain', res));
        got += buf.length;
        const now = Date.now();
        if (now - lastT >= 500) { bps = ((got - lastBytes) * 1000) / (now - lastT); lastBytes = got; lastT = now; }
        if (now - last > 200) { last = now; this.set({ phase: 'downloading', info, percent: f.size ? (got / f.size) * 100 : 0, transferred: got, total: f.size, bytesPerSecond: bps }); }
      }
      await new Promise<void>((res, rej) => out.end((e?: Error | null) => (e ? rej(e) : res())));
      if (got !== f.size || hash.digest('base64') !== f.sha512) throw new Error('下载的文件校验不通过，已删除，请重试');
      fs.renameSync(part, dest);
      this.set({ phase: 'downloaded', info, file: dest });
    } catch (e: any) {
      fs.rmSync(part, { force: true });
      this.set({ phase: e?.name === 'AbortError' ? 'available' : 'error', info, ...(e?.name === 'AbortError' ? {} : { error: friendly(e) }) } as UpdateState);
    }
  }

  cancel() {
    this.abort?.abort();
    if (this.state.phase === 'downloading') this.set({ phase: 'available', info: this.state.info });
  }

  /** Installed build: quit and run the installer silently, then relaunch. */
  install() {
    if (this.state.phase !== 'downloaded' || this.portable || !this.nsis) return false;
    setImmediate(() => this.nsis!.quitAndInstall(true, true));
    return true;
  }

  /**
   * Portable build: put the downloaded exe under the running exe's name (portableswap.ts), start it,
   * and quit. The new process waits for this one to finish (single-instance lock in main.ts) before
   * it opens the data folder, so the two never write the store at the same time.
   * Returns an error message instead of throwing, so the UI can fall back to the manual path.
   */
  restartPortable(): { ok: true } | { ok: false; error: string } {
    if (!this.portable || this.state.phase !== 'downloaded' || !this.state.file) return { ok: false, error: '还没有下载好的新版本' };
    const current = process.env.PORTABLE_EXECUTABLE_FILE;
    if (!current) return { ok: false, error: '找不到当前程序的位置' };
    // The backup kept by the previous upgrade is the way back only until this one: remove it now
    // (exactly that recorded file, nothing matched by pattern), then keep the one about to be made.
    cleanupBackup(this.cfg.portableBackup(), current);
    let plan;
    try {
      plan = planSwap(current, this.state.file);
      applySwap(plan);
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
    this.cfg.setPortableBackup(plan.backup || undefined);
    try {
      const child = spawn(plan.launch, [], { detached: true, stdio: 'ignore', cwd: path.dirname(plan.launch), env: { ...process.env, SHELLDECK_RESTARTED_FROM: String(process.pid) } });
      child.unref();
    } catch (e: any) {
      // Couldn't start it: undo the swap so the shortcut still opens a working (old) version.
      try { if (plan.backup) { fs.renameSync(plan.launch, this.state.file); fs.renameSync(plan.backup, plan.launch); } } catch { /* leave the backup in place */ }
      return { ok: false, error: `新版本启动失败（${e?.message ?? e}），请手动打开 ${path.basename(this.state.file)}` };
    }
    setTimeout(() => app.quit(), 300);
    return { ok: true };
  }

  skip(version: string) { this.cfg.setPrefs({ skipped: version }); if (this.state.phase === 'available') this.set({ phase: 'none', lastCheck: Date.now() }); }

  /**
   * Probe a server before saving it: reachable? which certificate? Uses a throwaway partition that
   * accepts any certificate ONLY to read its fingerprint; nothing else is sent there.
   */
  async probe(raw: string): Promise<{ server: string; ok: boolean; fingerprint: string; selfSigned: boolean; error?: string }> {
    const server = normalizeServer(raw);
    if (!server) throw new Error('请填写服务器地址');
    // 1) Does it pass normal CA verification?
    const strict = session.fromPartition(`sd-probe-strict-${Date.now()}`);
    let fp = '';
    strict.setCertificateVerifyProc((req, cb) => { fp = chromiumFingerprint(req.certificate.fingerprint); cb(-3); });
    try {
      const r = await strict.fetch(`${server}/healthz`, { signal: AbortSignal.timeout(8000) } as any);
      return { server, ok: r.ok, fingerprint: fp, selfSigned: false, ...(r.ok ? {} : { error: `服务器返回 ${r.status}` }) };
    } catch { /* fall through: maybe self-signed */ }
    // 2) Self-signed: read the fingerprint (connection accepted only to learn it).
    const loose = session.fromPartition(`sd-probe-loose-${Date.now()}`);
    loose.setCertificateVerifyProc((req, cb) => { fp = chromiumFingerprint(req.certificate.fingerprint); cb(0); });
    try {
      const r = await loose.fetch(`${server}/healthz`, { signal: AbortSignal.timeout(8000) } as any);
      const j = await r.json().catch(() => null);
      if (!r.ok || !j?.ok) return { server, ok: false, fingerprint: fp, selfSigned: true, error: '连得上，但不像 ShellDeck 服务器' };
      return { server, ok: true, fingerprint: fp, selfSigned: true };
    } catch (e: any) {
      return { server, ok: false, fingerprint: fp, selfSigned: false, error: friendly(e) };
    }
  }
}

function friendly(e: any): string {
  const m = String(e?.message ?? e);
  if (/ERR_CERT|certificate/i.test(m)) return '服务器证书不受信任（证书变了或不是配置的服务器），已拒绝连接';
  if (/ERR_CONNECTION_REFUSED|ECONNREFUSED/i.test(m)) return '连不上服务器（端口没开或服务没启动）';
  if (/ERR_NAME_NOT_RESOLVED|ENOTFOUND/i.test(m)) return '找不到服务器（地址写错或不在内网）';
  if (/timed? ?out|ETIMEDOUT|ERR_TIMED_OUT|TimeoutError/i.test(m)) return '连接服务器超时';
  if (/sha512 checksum mismatch|checksum/i.test(m)) return '下载的文件校验不通过，请重试';
  if (/ERR_INTERNET_DISCONNECTED|ENETUNREACH/i.test(m)) return '网络不通';
  return m.length > 200 ? `${m.slice(0, 200)}…` : m;
}
