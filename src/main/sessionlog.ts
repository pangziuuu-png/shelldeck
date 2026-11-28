import fs from 'node:fs';
import path from 'node:path';

/**
 * Strip terminal control sequences so logs read as plain text.
 * Handles CSI (colors, cursor moves), OSC (titles, our cwd marker), and
 * stray single-char escapes; normalises CRLF and drops lone CRs used for
 * in-place redraws (progress bars) so they don't pile up.
 */
export function plainText(s: string): string {
  return s
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, '') // OSC
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '') // CSI
    .replace(/\x1b[@-Z\\-_]/g, '') // other 2-byte escapes
    .replace(/\r\n/g, '\n')
    .replace(/[^\n]*\r(?!\n)/g, '') // keep only the last redraw of a line
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1a\x1c-\x1f\x7f]/g, '')
    // Trailing spaces only where a line actually ends; chunk tails may continue.
    .replace(/[^\S\n]+\n/g, '\n');
}

const pad = (n: number) => String(n).padStart(2, '0');
export function stamp(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** Characters Windows forbids in file names, plus path separators. */
function safeName(s: string) {
  return s.replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').slice(0, 80) || 'session';
}

/**
 * Appends a session's output to a text file. Writes are batched (every 1s or
 * 64 KB) so a chatty `tail -f` doesn't hammer the disk.
 */
export class SessionLog {
  readonly file: string;
  private fd: number;
  private buf: string[] = [];
  private bytes = 0;
  private timer: ReturnType<typeof setInterval>;
  private partial = '';

  constructor(dir: string, connName: string, header: string) {
    fs.mkdirSync(dir, { recursive: true });
    const d = new Date();
    const tag = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    let file = path.join(dir, `${safeName(connName)}_${tag}.log`);
    for (let i = 2; fs.existsSync(file); i++) file = path.join(dir, `${safeName(connName)}_${tag}_${i}.log`);
    this.file = file;
    this.fd = fs.openSync(file, 'a');
    // BOM so Windows Notepad opens Chinese text as UTF-8.
    fs.writeSync(this.fd, '﻿' + `# ShellDeck 会话日志\n# ${header}\n# 开始：${stamp(d)}\n\n`);
    this.timer = setInterval(() => this.flush(), 1000);
  }

  write(raw: string) {
    // Escape sequences can straddle chunks; hold back an unterminated tail.
    const s = this.partial + raw;
    const cut = s.lastIndexOf('\x1b');
    if (cut >= 0 && cut > s.length - 64 && !/[@-~\x07]/.test(s.slice(cut + 2))) {
      this.partial = s.slice(cut);
      this.push(s.slice(0, cut));
    } else {
      this.partial = '';
      this.push(s);
    }
  }

  /** A marker line (reconnect, transfer done) with a timestamp. */
  note(text: string) {
    this.push(`\n[${stamp()}] ${text}\n`);
  }

  private push(s: string) {
    const t = plainText(s);
    if (!t) return;
    this.buf.push(t);
    this.bytes += t.length;
    if (this.bytes > 64 * 1024) this.flush();
  }

  flush() {
    if (!this.buf.length) return;
    const out = this.buf.join('');
    this.buf = [];
    this.bytes = 0;
    try {
      fs.writeSync(this.fd, out);
    } catch {
      /* disk full / removed: drop silently rather than crash the session */
    }
  }

  close() {
    clearInterval(this.timer);
    this.push(this.partial);
    this.partial = '';
    this.note('会话结束');
    this.flush();
    try { fs.closeSync(this.fd); } catch { /* already closed */ }
  }
}
