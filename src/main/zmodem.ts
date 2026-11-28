import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
// zmodem.js ships no types; we use a narrow surface of it.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const Zmodem = require('zmodem.js');

/** What the UI is asked to decide when rz/sz starts on the remote side. */
export type ZPrompt =
  | { kind: 'upload' } // remote ran `rz`: pick local files to send
  | { kind: 'download'; name: string; size: number }; // remote ran `sz`: choose where to save

export interface ZHooks {
  /** Decoded terminal text (non-ZMODEM bytes). */
  text(s: string): void;
  /** Raw bytes to write back to the SSH channel. */
  write(b: Buffer): void;
  /** Ask the user; resolve with file paths (upload) or a save path / null (download). */
  ask(p: ZPrompt): Promise<string[] | string | null>;
  progress(p: { name: string; done: number; total: number; dir: 'up' | 'down' }): void;
  done(msg: string, ok: boolean): void;
}

const CHUNK = 64 * 1024;

/**
 * Wraps the SSH shell stream. All remote output passes through a ZMODEM Sentry
 * on raw bytes; ordinary output is UTF-8 decoded for the terminal, while
 * `rz` / `sz` sessions are handled here so binary frames never get mangled.
 */
export class ZmodemBridge {
  private sentry: any;
  private dec = new StringDecoder('utf8');
  private busy = false;

  constructor(private hooks: ZHooks) {
    this.sentry = new Zmodem.Sentry({
      to_terminal: (octets: number[]) => {
        const s = this.dec.write(Buffer.from(octets));
        if (s) hooks.text(s);
      },
      sender: (octets: number[]) => hooks.write(Buffer.from(octets)),
      on_retract: () => undefined,
      on_detect: (det: any) => this.onDetect(det),
    });
  }

  /** Feed raw bytes from the SSH channel. */
  consume(buf: Buffer) {
    try {
      this.sentry.consume(buf);
    } catch (e: any) {
      // A malformed frame must not take the terminal down; fall back to text.
      this.hooks.text(this.dec.write(buf));
      this.hooks.done(`传输中断：${e?.message ?? e}`, false);
      this.busy = false;
    }
  }

  /** True while a transfer owns the channel; user keystrokes must not be sent. */
  get active() {
    return this.busy;
  }

  private async onDetect(det: any) {
    if (this.busy) return det.deny();
    const session = det.confirm();
    this.busy = true;
    try {
      if (session.type === 'send') await this.upload(session);
      else await this.download(session);
    } catch (e: any) {
      try { session.abort(); } catch { /* already ended */ }
      this.hooks.done(`传输失败：${e?.message ?? e}`, false);
    } finally {
      this.busy = false;
    }
  }

  /** Remote ran `rz`: we are the sender. */
  private async upload(session: any) {
    const picked = (await this.hooks.ask({ kind: 'upload' })) as string[] | null;
    if (!picked || !picked.length) {
      session.close().catch(() => undefined);
      this.hooks.done('已取消上传', false);
      return;
    }
    const files = picked.filter((p) => fs.statSync(p).isFile());
    let sent = 0;
    for (let i = 0; i < files.length; i++) {
      const p = files[i];
      const st = fs.statSync(p);
      const name = path.basename(p);
      const xfer = await session.send_offer({
        name,
        size: st.size,
        mtime: st.mtime,
        files_remaining: files.length - i,
        bytes_remaining: files.slice(i).reduce((n, f) => n + fs.statSync(f).size, 0),
      });
      if (!xfer) continue; // receiver skipped (e.g. file exists and no -y)
      const fd = fs.openSync(p, 'r');
      try {
        const buf = Buffer.alloc(CHUNK);
        let off = 0;
        for (;;) {
          const n = fs.readSync(fd, buf, 0, CHUNK, off);
          if (n <= 0) break;
          xfer.send(new Uint8Array(buf.subarray(0, n)));
          off += n;
          this.hooks.progress({ name, done: off, total: st.size, dir: 'up' });
          // Yield so the SSH socket can drain; zmodem.js has no backpressure.
          await new Promise((r) => setImmediate(r));
        }
      } finally {
        fs.closeSync(fd);
      }
      await xfer.end();
      sent++;
    }
    await session.close();
    this.hooks.done(sent ? `rz 上传完成：${sent} 个文件` : '远端跳过了全部文件（可能已存在，可用 rz -y 覆盖）', sent > 0);
  }

  /** Remote ran `sz`: we are the receiver. */
  private async download(session: any) {
    let count = 0;
    const saved: string[] = [];
    await new Promise<void>((resolve, reject) => {
      session.on('offer', async (offer: any) => {
        const d = offer.get_details();
        const name = path.basename(String(d.name ?? 'file')); // never trust remote paths
        try {
          const target = (await this.hooks.ask({ kind: 'download', name, size: d.size ?? 0 })) as string | null;
          if (!target) return offer.skip();
          const out = fs.openSync(target, 'w');
          let got = 0;
          await offer.accept({
            on_input: (payload: number[]) => {
              fs.writeSync(out, Buffer.from(payload));
              got += payload.length;
              this.hooks.progress({ name, done: got, total: d.size ?? got, dir: 'down' });
            },
          });
          fs.closeSync(out);
          count++;
          saved.push(target);
        } catch (e) {
          reject(e);
        }
      });
      session.on('session_end', () => resolve());
      session.start();
    });
    this.hooks.done(count ? `sz 下载完成：${saved.join('、')}` : '已取消下载', count > 0);
  }
}
