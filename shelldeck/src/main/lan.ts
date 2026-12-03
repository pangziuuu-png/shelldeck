import net from 'node:net';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { createCipheriv, createDecipheriv, randomInt } from 'node:crypto';
import { Spake, SessionKeys } from './spake2';

/**
 * LAN file transfer: manual IP + port + one-time 6-digit code. No broadcast, no scanning.
 *
 * Wire format: each frame is [u32 length][payload]. The first two frames are the plaintext
 * SPAKE2 exchange (hello). Everything after is AES-256-GCM: [12-byte nonce counter][ciphertext][16-byte tag],
 * with a per-direction key and a counter nonce, so frames can't be replayed or reordered.
 */

export const DEFAULT_PORT = 47321;
const VERSION = 1;
const MAX_FRAME = 1024 * 1024 + 1024; // 1 MiB data chunk + headers
const CHUNK = 1024 * 1024;
const IDLE_MS = 10 * 60 * 1000;
const MAX_FAILS = 5;
const HANDSHAKE_MS = 15000;

export interface FileEntry { rel: string; size: number }
export interface Offer { id: string; from: { name: string; host: string; ip: string }; files: FileEntry[]; total: number; kind: 'files' | 'pack' }
export interface Progress { id: string; dir: 'send' | 'recv'; done: number; total: number; file: string; bps: number }

type Frame = { t: string; [k: string]: any };

// ---------------- framing ----------------

class FrameReader {
  private buf: Buffer = Buffer.alloc(0);
  private waiters: ((b: Buffer) => void)[] = [];
  private queue: Buffer[] = [];
  private err: Error | null = null;
  private errWaiters: ((e: Error) => void)[] = [];

  constructor(private sock: net.Socket) {
    sock.on('data', (d: Buffer) => this.push(d));
    const end = (e?: Error) => this.fail(e ?? new Error('连接已断开'));
    sock.on('error', end);
    sock.on('close', () => end());
  }
  private push(d: Buffer) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    while (this.buf.length >= 4) {
      const n = this.buf.readUInt32BE(0);
      if (n > MAX_FRAME) return this.fail(new Error('数据帧过大'));
      if (this.buf.length < 4 + n) break;
      const f = this.buf.subarray(4, 4 + n);
      this.buf = this.buf.subarray(4 + n);
      const w = this.waiters.shift();
      if (w) w(Buffer.from(f)); else this.queue.push(Buffer.from(f));
    }
    // Back-pressure: stop reading while frames pile up unconsumed.
    if (this.queue.length > 8) this.sock.pause();
  }
  private fail(e: Error) {
    if (this.err) return;
    this.err = e;
    for (const w of this.errWaiters.splice(0)) w(e);
    this.waiters = [];
  }
  next(): Promise<Buffer> {
    const q = this.queue.shift();
    if (q) { if (this.queue.length <= 2) this.sock.resume(); return Promise.resolve(q); }
    if (this.err) return Promise.reject(this.err);
    return new Promise((res, rej) => { this.waiters.push(res); this.errWaiters.push(rej); });
  }
}

function writeFrame(sock: net.Socket, payload: Buffer): Promise<void> {
  const h = Buffer.alloc(4);
  h.writeUInt32BE(payload.length);
  return new Promise((res, rej) => {
    const ok = sock.write(Buffer.concat([h, payload]), (e) => (e ? rej(e) : undefined));
    if (ok) res(); else sock.once('drain', res);
  });
}

/** Encrypted channel on top of framing, after the SPAKE2 handshake. */
class Channel {
  private sendN = 0n;
  private recvN = 0n;
  constructor(private sock: net.Socket, private rd: FrameReader, private sendKey: Buffer, private recvKey: Buffer) {}

  private nonce(n: bigint) { const b = Buffer.alloc(12); b.writeBigUInt64BE(n, 4); return b; }

  async send(f: Frame, data?: Buffer) {
    const head = Buffer.from(JSON.stringify(f), 'utf8');
    const hl = Buffer.alloc(4); hl.writeUInt32BE(head.length);
    const plain = data ? Buffer.concat([hl, head, data]) : Buffer.concat([hl, head]);
    const iv = this.nonce(this.sendN++);
    const c = createCipheriv('aes-256-gcm', this.sendKey, iv);
    const body = Buffer.concat([c.update(plain), c.final()]);
    await writeFrame(this.sock, Buffer.concat([iv, body, c.getAuthTag()]));
  }

  async recv(): Promise<{ f: Frame; data: Buffer }> {
    const raw = await this.rd.next();
    if (raw.length < 28) throw new Error('数据帧损坏');
    const iv = raw.subarray(0, 12);
    // Nonces must arrive in order: anything else is a replay or tampering.
    if (iv.readBigUInt64BE(4) !== this.recvN++) throw new Error('数据帧顺序异常');
    const d = createDecipheriv('aes-256-gcm', this.recvKey, iv);
    d.setAuthTag(raw.subarray(raw.length - 16));
    let plain: Buffer;
    try { plain = Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]); } catch { throw new Error('数据校验失败（被篡改或密钥不对）'); }
    const hl = plain.readUInt32BE(0);
    return { f: JSON.parse(plain.subarray(4, 4 + hl).toString('utf8')), data: plain.subarray(4 + hl) };
  }
}

// ---------------- helpers ----------------

export function localAddresses(): { ip: string; iface: string }[] {
  const out: { ip: string; iface: string }[] = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) out.push({ ip: a.address, iface: name });
  }
  return out;
}

function newCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

/** Resolve a received relative path inside root; rejects absolute paths, '..' and drive letters. */
export function safeJoin(root: string, rel: string): string {
  const parts = rel.split(/[\\/]+/).filter(Boolean);
  if (!parts.length || parts.some((p) => p === '..' || p === '.' || /[:<>"|?*\u0000-\u001f]/.test(p))) throw new Error(`非法路径：${rel}`);
  const full = path.resolve(root, ...parts);
  const base = path.resolve(root);
  if (full !== base && !full.startsWith(base + path.sep)) throw new Error(`非法路径：${rel}`);
  return full;
}

/** First free name: a.txt, a(2).txt, a(3).txt … */
export function uniquePath(p: string, taken: Set<string> = new Set()): string {
  if (!fs.existsSync(p) && !taken.has(p)) return p;
  const ext = path.extname(p), stem = p.slice(0, p.length - ext.length);
  for (let i = 2; ; i++) { const c = `${stem}(${i})${ext}`; if (!fs.existsSync(c) && !taken.has(c)) return c; }
}

/** Expand dropped files/folders into a list with relative paths (folders keep their structure). */
export function expandPaths(paths: string[], limit = 20000): { abs: string; rel: string; size: number }[] {
  const out: { abs: string; rel: string; size: number }[] = [];
  const walk = (abs: string, rel: string) => {
    if (out.length >= limit) throw new Error(`文件太多（超过 ${limit} 个），请先打包成压缩文件`);
    const st = fs.statSync(abs);
    if (st.isDirectory()) for (const e of fs.readdirSync(abs).sort()) walk(path.join(abs, e), `${rel}/${e}`);
    else if (st.isFile()) out.push({ abs, rel, size: st.size });
  };
  for (const p of paths) walk(p, path.basename(p));
  return out;
}

function hostInfo() {
  let name = 'unknown';
  try { name = os.userInfo().username; } catch { /* ignore */ }
  return { name, host: os.hostname() };
}

async function handshake(sock: net.Socket, rd: FrameReader, role: 'A' | 'B', code: string): Promise<Channel> {
  const sp = new Spake(role, code);
  let keys: SessionKeys;
  const timer = setTimeout(() => sock.destroy(new Error('配对超时')), HANDSHAKE_MS);
  try {
    if (role === 'A') {
      await writeFrame(sock, Buffer.concat([Buffer.from([VERSION]), sp.msg]));
      const peer = await rd.next();
      if (peer[0] !== VERSION) throw new Error('对方 ShellDeck 版本不兼容，请两边都升级到最新版');
      keys = sp.finish(peer.subarray(1));
      // A proves first; B answers only if A's proof is right.
      await writeFrame(sock, keys.myConfirm);
      const conf = await rd.next();
      if (!keys.verifyPeer(conf)) throw new Error('配对码不对');
    } else {
      const peer = await rd.next();
      if (peer[0] !== VERSION) { await writeFrame(sock, Buffer.from([VERSION])); throw new Error('版本不兼容'); }
      await writeFrame(sock, Buffer.concat([Buffer.from([VERSION]), sp.msg]));
      keys = sp.finish(peer.subarray(1));
      const conf = await rd.next();
      if (!keys.verifyPeer(conf)) throw new Error('配对码不对');
      await writeFrame(sock, keys.myConfirm);
    }
  } finally { clearTimeout(timer); }
  return role === 'A' ? new Channel(sock, rd, keys.a2b, keys.b2a) : new Channel(sock, rd, keys.b2a, keys.a2b);
}

// ---------------- receiver ----------------

export interface ReceiverEvents {
  offer(o: Offer): void;
  progress(p: Progress): void;
  done(r: { id: string; files: string[]; dir: string; from: string; total: number; kind: 'files' | 'pack' }): void;
  error(e: { id?: string; message: string }): void;
  stopped(reason: string): void;
}

export class Receiver {
  private server: net.Server | null = null;
  private code = '';
  private fails = 0;
  private idle: NodeJS.Timeout | null = null;
  private busy = false;
  private decisions = new Map<string, (accept: boolean) => void>();
  private stopAt = 0;
  port = DEFAULT_PORT;
  saveDir = '';

  constructor(private ev: ReceiverEvents) {}

  get running() { return !!this.server; }

  status() {
    return { running: this.running, port: this.port, code: this.running ? this.code : '', saveDir: this.saveDir, addrs: localAddresses(), stopAt: this.stopAt, fails: this.fails };
  }

  async start(port: number, saveDir: string) {
    if (this.server) return this.status();
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('端口要在 1024–65535 之间');
    if (!saveDir || !fs.existsSync(saveDir)) fs.mkdirSync(saveDir, { recursive: true });
    this.port = port;
    this.saveDir = saveDir;
    this.code = newCode();
    this.fails = 0;
    const srv = net.createServer((sock) => this.onConn(sock));
    await new Promise<void>((res, rej) => {
      srv.once('error', (e: any) => rej(new Error(e.code === 'EADDRINUSE' ? `端口 ${port} 被占用，换一个端口` : e.code === 'EACCES' ? `没有权限监听端口 ${port}` : e.message)));
      srv.listen(port, '0.0.0.0', () => res());
    });
    srv.on('error', (e) => this.ev.error({ message: e.message }));
    this.server = srv;
    this.touch();
    return this.status();
  }

  stop(reason = '已停止接收') {
    if (!this.server) return;
    this.server.close();
    this.server = null;
    this.code = '';
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    for (const d of this.decisions.values()) d(false);
    this.decisions.clear();
    this.ev.stopped(reason);
  }

  /** Accept or reject a pending offer. */
  decide(id: string, accept: boolean) {
    const d = this.decisions.get(id);
    if (!d) throw new Error('这个请求已经失效');
    this.decisions.delete(id);
    d(accept);
  }

  private touch() {
    if (this.idle) clearTimeout(this.idle);
    this.stopAt = Date.now() + IDLE_MS;
    this.idle = setTimeout(() => this.stop('10 分钟没有动静，已自动停止接收'), IDLE_MS);
  }

  private async onConn(sock: net.Socket) {
    sock.setNoDelay(true);
    // One transfer at a time keeps the UI and the code simple; a second sender is told to wait.
    if (this.busy) { sock.destroy(); return; }
    this.busy = true;
    const rd = new FrameReader(sock);
    const ip = (sock.remoteAddress ?? '').replace(/^::ffff:/, '');
    let ch: Channel;
    try {
      ch = await handshake(sock, rd, 'B', this.code);
    } catch (e: any) {
      sock.destroy();
      this.busy = false;
      if (/配对码不对|配对数据|配对失败/.test(e.message)) {
        this.fails++;
        this.ev.error({ message: `来自 ${ip} 的配对码不对（第 ${this.fails} 次）` });
        if (this.fails >= MAX_FAILS) this.stop(`配对码连续错 ${MAX_FAILS} 次，已停止接收（防止被猜码）`);
      }
      return;
    }
    // A correct code is single-use: rotate it so the same code can't be reused.
    this.code = newCode();
    this.fails = 0;
    this.touch();
    const id = Math.random().toString(36).slice(2);
    try {
      const { f } = await ch.recv();
      if (f.t !== 'offer' || !Array.isArray(f.files)) throw new Error('对方请求格式不对');
      const files: FileEntry[] = f.files.map((x: any) => ({ rel: String(x.rel), size: Number(x.size) }));
      for (const x of files) { safeJoin(this.saveDir, x.rel); if (!(x.size >= 0)) throw new Error('文件大小不对'); }
      const total = files.reduce((a, b) => a + b.size, 0);
      const free = (fs as any).statfsSync ? (() => { const s = (fs as any).statfsSync(this.saveDir); return Number(s.bavail) * Number(s.bsize); })() : Infinity;
      if (total > free) { await ch.send({ t: 'reject', reason: '对方磁盘空间不够' }); throw new Error(`磁盘空间不够：需要 ${total} 字节`); }
      const offer: Offer = { id, from: { name: String(f.from?.name ?? ''), host: String(f.from?.host ?? ''), ip }, files, total, kind: f.kind === 'pack' ? 'pack' : 'files' };
      const accepted = await new Promise<boolean>((res) => {
        this.decisions.set(id, res);
        this.ev.offer(offer);
        // The sender may give up while we wait.
        sock.once('close', () => { if (this.decisions.delete(id)) this.ev.error({ id, message: '对方已取消发送' }); res(false); });
      });
      if (!accepted) { await ch.send({ t: 'reject', reason: '对方拒绝了' }).catch(() => undefined); sock.end(); return; }
      await ch.send({ t: 'accept' });
      const written = await this.receiveFiles(ch, id, files, total);
      this.touch();
      this.ev.done({ id, files: written, dir: this.saveDir, from: offer.from.name || ip, total, kind: offer.kind });
      await ch.send({ t: 'ok' });
      sock.end();
    } catch (e: any) {
      this.ev.error({ id, message: e.message });
      sock.destroy();
    } finally {
      this.busy = false;
    }
  }

  private async receiveFiles(ch: Channel, id: string, files: FileEntry[], total: number): Promise<string[]> {
    const written: string[] = [];
    const taken = new Set<string>();
    let done = 0, last = Date.now(), lastDone = 0;
    for (const f of files) {
      const target = uniquePath(safeJoin(this.saveDir, f.rel), taken);
      taken.add(target);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      // Write to a temp name and rename at the end: a cut-off transfer never leaves a half file.
      const tmp = `${target}.part`;
      const fd = fs.openSync(tmp, 'w');
      let got = 0;
      try {
        while (got < f.size) {
          const { f: h, data } = await ch.recv();
          if (h.t === 'cancel') throw new Error('对方取消了发送');
          if (h.t !== 'chunk') throw new Error('传输数据不对');
          if (got + data.length > f.size) throw new Error('数据比声明的多');
          fs.writeSync(fd, data);
          got += data.length; done += data.length;
          const now = Date.now();
          if (now - last > 200) { this.ev.progress({ id, dir: 'recv', done, total, file: f.rel, bps: ((done - lastDone) * 1000) / (now - last) }); last = now; lastDone = done; }
        }
        fs.closeSync(fd);
        fs.renameSync(tmp, target);
        written.push(target);
      } catch (e) {
        try { fs.closeSync(fd); } catch { /* already closed */ }
        try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
        throw e;
      }
    }
    this.ev.progress({ id, dir: 'recv', done: total, total, file: '', bps: 0 });
    return written;
  }
}

// ---------------- sender ----------------

export class Sender {
  private sock: net.Socket | null = null;
  private cancelled = false;

  cancel() {
    this.cancelled = true;
    this.sock?.destroy(new Error('已取消'));
  }

  /**
   * Connect, pair, offer, wait for accept, then stream. Resolves when the receiver confirms.
   * `onWaiting` fires once paired, while the receiver decides.
   */
  async send(o: { ip: string; port: number; code: string; paths: string[]; kind?: 'files' | 'pack'; onProgress?: (p: Omit<Progress, 'id'>) => void; onWaiting?: () => void }) {
    if (!net.isIP(o.ip)) throw new Error('IP 地址格式不对');
    if (!Number.isInteger(o.port) || o.port < 1 || o.port > 65535) throw new Error('端口不对');
    if (!/^\d{6}$/.test(o.code)) throw new Error('配对码是 6 位数字');
    const list = expandPaths(o.paths);
    if (!list.length) throw new Error('没有要发送的文件');
    const total = list.reduce((a, b) => a + b.size, 0);
    this.cancelled = false;
    const sock = net.connect({ host: o.ip, port: o.port });
    this.sock = sock;
    sock.setNoDelay(true);
    await new Promise<void>((res, rej) => {
      const t = setTimeout(() => { sock.destroy(); rej(new Error(`连不上 ${o.ip}:${o.port}（超时）。检查对方是否点了「开启接收」、IP 和端口是否对、防火墙是否允许`)); }, 8000);
      sock.once('connect', () => { clearTimeout(t); res(); });
      sock.once('error', (e: any) => { clearTimeout(t); rej(new Error(e.code === 'ECONNREFUSED' ? `${o.ip}:${o.port} 拒绝连接：对方可能没开启接收，或端口不对` : e.code === 'EHOSTUNREACH' || e.code === 'ENETUNREACH' ? `到 ${o.ip} 的网络不通` : e.message)); });
    });
    const rd = new FrameReader(sock);
    try {
      let ch: Channel;
      try { ch = await handshake(sock, rd, 'A', o.code); } catch (e: any) {
        throw new Error(/配对码不对|连接已断开/.test(e.message) ? '配对码不对（或对方已停止接收）。配对码每次成功后都会换，请向对方要最新的' : e.message);
      }
      await ch.send({ t: 'offer', from: hostInfo(), kind: o.kind ?? 'files', files: list.map((x) => ({ rel: x.rel, size: x.size })) });
      o.onWaiting?.();
      const { f: ans } = await ch.recv();
      if (ans.t === 'reject') throw new Error(String(ans.reason ?? '对方拒绝了'));
      if (ans.t !== 'accept') throw new Error('对方回复不对');
      let done = 0, last = Date.now(), lastDone = 0;
      const buf = Buffer.alloc(CHUNK);
      for (const f of list) {
        const fd = fs.openSync(f.abs, 'r');
        try {
          let off = 0;
          while (off < f.size) {
            if (this.cancelled) { await ch.send({ t: 'cancel' }).catch(() => undefined); throw new Error('已取消'); }
            const n = fs.readSync(fd, buf, 0, Math.min(CHUNK, f.size - off), off);
            if (n <= 0) throw new Error(`读取失败：${f.rel}（文件在发送过程中变小了）`);
            await ch.send({ t: 'chunk' }, buf.subarray(0, n));
            off += n; done += n;
            const now = Date.now();
            if (now - last > 200) { o.onProgress?.({ dir: 'send', done, total, file: f.rel, bps: ((done - lastDone) * 1000) / (now - last) }); last = now; lastDone = done; }
          }
        } finally { fs.closeSync(fd); }
      }
      o.onProgress?.({ dir: 'send', done: total, total, file: '', bps: 0 });
      const { f: fin } = await ch.recv();
      if (fin.t !== 'ok') throw new Error('对方没有确认收到');
      return { files: list.length, total };
    } finally {
      sock.destroy();
      this.sock = null;
    }
  }
}
