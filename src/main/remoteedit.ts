import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

/** One remote file being edited locally. */
export interface EditEntry {
  id: string;
  sid: string;
  remote: string;
  local: string;
  /** Hash of the content last known to match the server; used to skip no-op saves. */
  syncedHash: string;
  uploads: number;
  lastError?: string;
}

const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');

export interface EditIO {
  download(sid: string, remote: string, local: string): Promise<void>;
  upload(sid: string, local: string, remote: string): Promise<void>;
  openInEditor(local: string): Promise<void>;
  notify(ev: { id: string; type: 'uploaded' | 'error' | 'closed'; remote: string; msg?: string }): void;
}

/**
 * Download a remote file to a private temp folder, open it with the user's
 * default editor, and upload it back whenever the local copy changes.
 *
 * Editors save in different ways (in place, or write-temp-then-rename), so we
 * watch the directory rather than the file and debounce, then compare content
 * hashes so a touch without changes doesn't re-upload.
 */
export class RemoteEdits {
  private entries = new Map<string, EditEntry>();
  private watchers = new Map<string, fs.FSWatcher>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  readonly root: string;

  constructor(private io: EditIO) {
    // Resolve to the long path: on Windows os.tmpdir() may be an 8.3 short path
    // (C:\Users\ADMINI~1\...), and fs.watch on a short path trips a libuv
    // assertion that aborts the whole process.
    this.root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'shelldeck-edit-')));
  }

  list() {
    return [...this.entries.values()];
  }

  async open(sid: string, remote: string, maxBytes = 20 * 1024 * 1024): Promise<EditEntry> {
    // Re-open the same file in the same session instead of making a second copy.
    for (const e of this.entries.values()) if (e.sid === sid && e.remote === remote) {
      await this.io.openInEditor(e.local);
      return e;
    }
    const id = crypto.randomUUID();
    const dir = path.join(this.root, id.slice(0, 8));
    fs.mkdirSync(dir, { recursive: true });
    // Keep the real file name so the editor picks the right syntax highlighting.
    const name = path.posix.basename(remote).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_') || 'file';
    const local = path.join(dir, name);
    await this.io.download(sid, remote, local);
    const st = fs.statSync(local);
    if (st.size > maxBytes) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw new Error(`文件过大（${(st.size / 1048576).toFixed(1)} MB），请下载后再编辑`);
    }
    const entry: EditEntry = { id, sid, remote, local, syncedHash: sha(fs.readFileSync(local)), uploads: 0 };
    this.entries.set(id, entry);
    this.watch(entry);
    await this.io.openInEditor(local);
    return entry;
  }

  private watch(e: EditEntry) {
    const dir = path.dirname(e.local);
    const base = path.basename(e.local);
    const w = fs.watch(dir, (_ev, fname) => {
      if (fname && fname !== base) return;
      clearTimeout(this.timers.get(e.id));
      this.timers.set(e.id, setTimeout(() => this.sync(e.id), 400));
    });
    w.on('error', () => undefined);
    this.watchers.set(e.id, w);
  }

  /** Upload if the local content differs from what the server last had. */
  async sync(id: string) {
    const e = this.entries.get(id);
    if (!e) return;
    let buf: Buffer;
    try {
      buf = fs.readFileSync(e.local);
    } catch {
      return; // mid-rename; the next event will catch it
    }
    const h = sha(buf);
    if (h === e.syncedHash) return;
    try {
      await this.io.upload(e.sid, e.local, e.remote);
      e.syncedHash = h;
      e.uploads++;
      e.lastError = undefined;
      this.io.notify({ id, type: 'uploaded', remote: e.remote });
    } catch (err: any) {
      e.lastError = err.message;
      this.io.notify({ id, type: 'error', remote: e.remote, msg: err.message });
    }
  }

  close(id: string) {
    const e = this.entries.get(id);
    if (!e) return;
    this.watchers.get(id)?.close();
    this.watchers.delete(id);
    clearTimeout(this.timers.get(id));
    this.entries.delete(id);
    fs.rmSync(path.dirname(e.local), { recursive: true, force: true });
    this.io.notify({ id, type: 'closed', remote: e.remote });
  }

  /** Session ended: stop syncing its files (the user can reopen after reconnecting). */
  closeSession(sid: string) {
    for (const e of [...this.entries.values()]) if (e.sid === sid) this.close(e.id);
  }

  closeAll() {
    for (const id of [...this.entries.keys()]) this.close(id);
    fs.rmSync(this.root, { recursive: true, force: true });
  }
}
