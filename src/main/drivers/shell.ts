import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { ClientChannel, SFTPWrapper } from 'ssh2';
import { Connection } from '../types';
import { Store } from '../store';
import { connectChain, resolveJumps, SshChain, explain } from '../ssh';
import type { ZmodemBridge } from '../zmodem';

export interface TreeProgress {
  files: number;
  totalFiles: number;
  bytes: number;
  totalBytes: number;
  current: string;
}

export interface FileEntry {
  name: string;
  dir: boolean;
  link: boolean;
  size: number;
  mtime: number;
  mode: string;
  /** Permission bits (mode & 0o7777), for the chmod dialog. */
  perm?: number;
  owner?: string;
  group?: string;
}

function modeString(mode: number): string {
  const t = (mode & 0o170000) === 0o040000 ? 'd' : (mode & 0o170000) === 0o120000 ? 'l' : '-';
  const bits = 'rwxrwxrwx';
  let s = '';
  for (let i = 0; i < 9; i++) s += mode & (1 << (8 - i)) ? bits[i] : '-';
  return t + s;
}

/** Marker the remote shell prints whenever its cwd changes, so SFTP can follow. */
const CWD_HOOK =
  ` __sd_cwd(){ printf '\\033]7;sd:%s\\007' "$PWD"; }; ` +
  `case "$PROMPT_COMMAND" in *__sd_cwd*) ;; *) PROMPT_COMMAND="__sd_cwd\${PROMPT_COMMAND:+;$PROMPT_COMMAND}";; esac; ` +
  `clear\n`;

export class ShellSession {
  private chain!: SshChain;
  private stream?: ClientChannel;
  private sftpP?: Promise<SFTPWrapper>;
  hops: string[] = [];
  home = '/';

  constructor(private store: Store, readonly conn: Connection) {}

  /** Set by the API layer before open(); handles rz/sz and receives decoded text. */
  zm?: ZmodemBridge;

  /** SSH (through jump hosts) without a terminal: for exec / SFTP only (工具包 → 传到服务器). */
  async connectOnly() {
    const jumps = resolveJumps(this.store, this.conn);
    this.hops = jumps.map((j) => j.name);
    this.chain = await connectChain(this.store, [...jumps, this.conn]);
  }

  async open(cols: number, rows: number, onData: (d: string) => void, onClose: () => void) {
    const jumps = resolveJumps(this.store, this.conn);
    this.hops = jumps.map((j) => j.name);
    this.chain = await connectChain(this.store, [...jumps, this.conn]);
    const cl = this.chain.last!;
    cl.on('close', onClose);
    this.stream = await new Promise<ClientChannel>((resolve, reject) =>
      cl.shell({ term: 'xterm-256color', cols, rows }, (err, s) => (err ? reject(new Error(explain(err))) : resolve(s))),
    );
    // Keep stdout as raw bytes: ZMODEM (rz/sz) frames are binary and would be
    // corrupted by UTF-8 decoding. The bridge decodes ordinary output itself.
    const stderrDec = new StringDecoder('utf8');
    this.stream.on('data', (d: Buffer) => (this.zm ? this.zm.consume(d) : onData(d.toString('utf8'))));
    this.stream.stderr.on('data', (d: Buffer) => onData(stderrDec.write(d)));
    this.stream.on('close', onClose);
    // Bash/zsh only; harmless if the shell ignores PROMPT_COMMAND.
    this.stream.write(CWD_HOOK);
    try {
      this.home = await this.realpath('.');
    } catch {
      /* SFTP subsystem may be disabled; terminal still works */
    }
  }

  write(data: string) {
    // While rz/sz owns the channel, stray keystrokes would corrupt the transfer.
    if (this.zm?.active) return;
    this.stream?.write(data);
  }

  /**
   * Run a command on a separate exec channel of the same SSH client: the interactive
   * terminal is untouched. Output is capped and the channel is closed on timeout.
   */
  exec(cmd: string, timeoutMs = 8000, maxBytes = 2 * 1024 * 1024): Promise<{ stdout: string; code: number | null }> {
    const cl = this.chain?.last;
    if (!cl) return Promise.reject(new Error('会话已断开'));
    return new Promise((resolve, reject) => {
      cl.exec(cmd, (err, ch) => {
        if (err) return reject(new Error(explain(err)));
        const parts: Buffer[] = [];
        let size = 0, done = false;
        const finish = (fn: () => void) => { if (done) return; done = true; clearTimeout(t); fn(); };
        const t = setTimeout(() => finish(() => { ch.close(); reject(new Error('服务器响应超时')); }), timeoutMs);
        ch.on('data', (d: Buffer) => {
          size += d.length;
          if (size > maxBytes) return finish(() => { ch.close(); reject(new Error('输出过大')); });
          parts.push(d);
        });
        ch.stderr.on('data', () => undefined); // drain; missing tools write here
        ch.on('close', (code: number | null) => finish(() => resolve({ stdout: Buffer.concat(parts).toString('utf8'), code })));
      });
    });
  }

  /** Raw bytes for the ZMODEM bridge. */
  writeRaw(b: Buffer) {
    this.stream?.write(b);
  }

  resize(cols: number, rows: number) {
    this.stream?.setWindow(rows, cols, 0, 0);
  }

  private sftp(): Promise<SFTPWrapper> {
    if (!this.sftpP) {
      this.sftpP = new Promise((resolve, reject) =>
        this.chain.last!.sftp((err, s) => (err ? reject(new Error(`SFTP 不可用：${explain(err)}`)) : resolve(s))),
      );
      this.sftpP.catch(() => (this.sftpP = undefined));
    }
    return this.sftpP;
  }

  async realpath(p: string): Promise<string> {
    const s = await this.sftp();
    return new Promise((res, rej) => s.realpath(p, (e, r) => (e ? rej(e) : res(r))));
  }

  async list(dir: string): Promise<FileEntry[]> {
    const s = await this.sftp();
    const items = await new Promise<any[]>((res, rej) => s.readdir(dir, (e, l) => (e ? rej(new Error(`${dir}：${e.message}`)) : res(l))));
    return items
      .map((it) => {
        const m = it.attrs.mode as number;
        // OpenSSH's longname is "ls -l"-like: "drwxr-xr-x 3 root root 4096 Jul 2 15:28 name"; fields 3/4
        // are the owner and group names (the attrs only carry numeric ids).
        const lf = String(it.longname ?? '').trim().split(/\s+/);
        return {
          name: it.filename,
          dir: (m & 0o170000) === 0o040000,
          link: (m & 0o170000) === 0o120000,
          size: it.attrs.size,
          mtime: it.attrs.mtime * 1000,
          mode: modeString(m),
          perm: m & 0o7777,
          owner: lf.length >= 8 ? lf[2] : String(it.attrs.uid ?? ''),
          group: lf.length >= 8 ? lf[3] : String(it.attrs.gid ?? ''),
        };
      })
      .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
  }

  async upload(local: string, remoteDir: string, onProgress: (done: number, total: number) => void) {
    const s = await this.sftp();
    const remote = path.posix.join(remoteDir, path.basename(local));
    await new Promise<void>((res, rej) =>
      s.fastPut(local, remote, { step: (done, _c, total) => onProgress(done, total) }, (e) => (e ? rej(e) : res())),
    );
    return remote;
  }

  async download(remote: string, local: string, onProgress: (done: number, total: number) => void) {
    const s = await this.sftp();
    fs.mkdirSync(path.dirname(local), { recursive: true });
    await new Promise<void>((res, rej) =>
      s.fastGet(remote, local, { step: (done, _c, total) => onProgress(done, total) }, (e) => (e ? rej(e) : res())),
    );
  }

  async mkdir(p: string) {
    const s = await this.sftp();
    await new Promise<void>((res, rej) => s.mkdir(p, (e) => (e ? rej(e) : res())));
  }

  /** Change permission bits (e.g. 0o755). */
  async chmod(p: string, mode: number) {
    const s = await this.sftp();
    await new Promise<void>((res, rej) => s.chmod(p, mode, (e) => (e ? rej(e) : res())));
  }

  /** Create an empty file; fails if it already exists (never truncates). */
  async touch(p: string) {
    const s = await this.sftp();
    await new Promise<void>((res, rej) => s.open(p, 'wx', (e, h) => (e ? rej(e) : s.close(h, (e2) => (e2 ? rej(e2) : res())))));
  }

  async stat(p: string) {
    const s = await this.sftp();
    return new Promise<{ size: number; mtime: number; atime: number; mode: number; uid: number; gid: number }>((res, rej) =>
      s.stat(p, (e, a) => (e ? rej(e) : res({ size: a.size, mtime: a.mtime * 1000, atime: a.atime * 1000, mode: a.mode, uid: a.uid, gid: a.gid }))));
  }

  /**
   * Replace a remote file with a local one, keeping its permissions. Writes to a
   * sibling temp name and renames over the original, so a dropped connection
   * mid-upload never leaves a half-written config file on the server.
   */
  async replaceFile(local: string, remote: string) {
    const s = await this.sftp();
    const dir = path.posix.dirname(remote);
    const tmp = path.posix.join(dir, `.${path.posix.basename(remote)}.shelldeck-${process.pid}-${Date.now()}`);
    const mode = await new Promise<number | undefined>((res) => s.stat(remote, (e, st) => res(e ? undefined : st.mode & 0o7777)));
    await new Promise<void>((res, rej) => s.fastPut(local, tmp, (e) => (e ? rej(new Error(`上传失败：${e.message}`)) : res())));
    try {
      if (mode !== undefined) await new Promise<void>((res) => s.chmod(tmp, mode, () => res()));
      // OpenSSH's posix-rename atomically overwrites. Plain SFTP rename refuses
      // to overwrite, so servers without the extension get remove + rename.
      // ext_openssh_rename throws synchronously when unsupported, hence the try.
      const plain = (res: () => void, rej: (e: Error) => void) =>
        s.unlink(remote, () => s.rename(tmp, remote, (e2) => (e2 ? rej(new Error(`替换文件失败：${e2.message}`)) : res())));
      await new Promise<void>((res, rej) => {
        try {
          s.ext_openssh_rename(tmp, remote, (e) => (e ? plain(res, rej) : res()));
        } catch {
          plain(res, rej);
        }
      });
    } catch (e) {
      s.unlink(tmp, () => undefined);
      throw e;
    }
  }

  /** mkdir that tolerates "already exists". */
  private async ensureDir(p: string) {
    const s = await this.sftp();
    await new Promise<void>((res, rej) =>
      s.mkdir(p, (e) => {
        if (!e) return res();
        s.stat(p, (e2, st) => (!e2 && st.isDirectory() ? res() : rej(new Error(`无法创建目录 ${p}：${e.message}`))));
      }),
    );
  }

  /**
   * Upload a local file or directory into remoteDir. Directories are walked
   * recursively; progress is reported as files done / total plus byte totals.
   * Symlinks are skipped rather than followed, to avoid cycles and escaping
   * the chosen folder.
   */
  async uploadTree(local: string, remoteDir: string, onProgress: (p: TreeProgress) => void) {
    const st = fs.lstatSync(local);
    if (!st.isDirectory()) {
      const total = st.size;
      await this.upload(local, remoteDir, (done) => onProgress({ files: 0, totalFiles: 1, bytes: done, totalBytes: total, current: path.basename(local) }));
      onProgress({ files: 1, totalFiles: 1, bytes: total, totalBytes: total, current: '' });
      return;
    }
    const files: { abs: string; rel: string; size: number }[] = [];
    const dirs: string[] = [];
    const walk = (abs: string, rel: string) => {
      dirs.push(rel);
      for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
        const a = path.join(abs, ent.name);
        const r = rel ? `${rel}/${ent.name}` : ent.name;
        if (ent.isSymbolicLink()) continue;
        if (ent.isDirectory()) walk(a, r);
        else if (ent.isFile()) files.push({ abs: a, rel: r, size: fs.statSync(a).size });
      }
    };
    const base = path.basename(local);
    walk(local, base);
    const totalBytes = files.reduce((n, f) => n + f.size, 0);
    for (const d of dirs) await this.ensureDir(path.posix.join(remoteDir, d));
    let bytes = 0;
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      const target = path.posix.join(remoteDir, path.posix.dirname(f.rel));
      const before = bytes;
      await this.upload(f.abs, target, (done) => onProgress({ files: i, totalFiles: files.length, bytes: before + done, totalBytes, current: f.rel }));
      bytes += f.size;
    }
    onProgress({ files: files.length, totalFiles: files.length, bytes, totalBytes, current: '' });
  }

  /** Download a remote file or directory into localDir, recursively. */
  async downloadTree(remote: string, localDir: string, onProgress: (p: TreeProgress) => void) {
    const s = await this.sftp();
    const stat = (p: string) => new Promise<any>((res, rej) => s.lstat(p, (e, st) => (e ? rej(new Error(`${p}：${e.message}`)) : res(st))));
    const top = await stat(remote);
    const base = path.posix.basename(remote.replace(/\/+$/, '')) || 'root';
    if (!top.isDirectory()) {
      const total = top.size;
      await this.download(remote, path.join(localDir, base), (done) => onProgress({ files: 0, totalFiles: 1, bytes: done, totalBytes: total, current: base }));
      onProgress({ files: 1, totalFiles: 1, bytes: total, totalBytes: total, current: '' });
      return path.join(localDir, base);
    }
    const files: { remote: string; rel: string; size: number }[] = [];
    const walk = async (dir: string, rel: string) => {
      for (const it of await this.list(dir)) {
        const r = `${rel}/${it.name}`;
        const p = path.posix.join(dir, it.name);
        if (it.link) continue;
        if (it.dir) await walk(p, r);
        else files.push({ remote: p, rel: r, size: it.size });
      }
    };
    await walk(remote, base);
    const totalBytes = files.reduce((n, f) => n + f.size, 0);
    const root = path.resolve(localDir);
    let bytes = 0;
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      // Remote names are untrusted: refuse anything that would land outside localDir.
      const dest = path.resolve(root, ...f.rel.split('/'));
      if (!dest.startsWith(root + path.sep)) throw new Error(`非法路径：${f.rel}`);
      const before = bytes;
      await this.download(f.remote, dest, (done) => onProgress({ files: i, totalFiles: files.length, bytes: before + done, totalBytes, current: f.rel }));
      bytes += f.size;
    }
    fs.mkdirSync(path.join(root, base), { recursive: true });
    onProgress({ files: files.length, totalFiles: files.length, bytes, totalBytes, current: '' });
    return path.join(root, base);
  }

  async remove(p: string, dir: boolean) {
    const s = await this.sftp();
    await new Promise<void>((res, rej) => (dir ? s.rmdir(p, (e) => (e ? rej(e) : res())) : s.unlink(p, (e) => (e ? rej(e) : res()))));
  }

  async rename(from: string, to: string) {
    const s = await this.sftp();
    await new Promise<void>((res, rej) => s.rename(from, to, (e) => (e ? rej(e) : res())));
  }

  close() {
    this.stream?.end();
    this.chain?.close();
  }
}
