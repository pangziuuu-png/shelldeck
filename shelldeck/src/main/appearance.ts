import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * Custom background image. The picked file is copied into <data>/appearance so deleting or moving
 * the original doesn't matter. Only the file name travels to the renderer and back, and it must
 * match NAME, so the renderer can't make the main process read arbitrary paths.
 * Not part of the vault, project packs or LAN transfer: it is a per-machine preference.
 */
export const MAX_BYTES = 30 * 1024 * 1024;
const NAME = /^(bg|lk)-[0-9a-f]{12}\.(png|jpg|webp|gif|bmp)$/;
/** Which picture: the app background ('bg') or the lock screen's ('lk'). Each keeps one file. */
export type Slot = 'bg' | 'lk';
export const isSlot = (x: unknown): x is Slot => x === 'bg' || x === 'lk';

/** Image type from magic bytes (the extension alone isn't trusted). */
export function sniff(b: Buffer): 'png' | 'jpg' | 'webp' | 'gif' | 'bmp' | null {
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.length >= 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  if (b.length >= 6 && /^GIF8[79]a$/.test(b.toString('ascii', 0, 6))) return 'gif';
  if (b.length >= 2 && b[0] === 0x42 && b[1] === 0x4d) return 'bmp';
  return null;
}

const MIME = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp' } as const;

export class Appearance {
  constructor(private dataDir: string) {}
  private get dir() { return path.join(this.dataDir, 'appearance'); }

  /** Copy an image in; removes older backgrounds. Returns the stored name. */
  importImage(src: string, slot: Slot = 'bg'): string {
    const st = fs.statSync(src);
    if (!st.isFile()) throw new Error('不是文件');
    if (st.size > MAX_BYTES) throw new Error(`图片太大（${(st.size / 1048576).toFixed(1)} MB），最多 30 MB`);
    const buf = fs.readFileSync(src);
    const kind = sniff(buf);
    if (!kind) throw new Error('不是支持的图片格式（png / jpg / webp / gif / bmp）');
    const name = `${slot}-${crypto.createHash('sha256').update(buf).digest('hex').slice(0, 12)}.${kind}`;
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(path.join(this.dir, name), buf);
    this.cleanup(name, slot);
    return name;
  }

  read(name: string): { mime: string; data: Buffer } | null {
    if (!NAME.test(name)) return null;
    const p = path.join(this.dir, name);
    if (!fs.existsSync(p)) return null;
    const kind = name.split('.').pop() as keyof typeof MIME;
    return { mime: MIME[kind], data: fs.readFileSync(p) };
  }

  /** Delete the slot's stored images except `keep`; the other slot's image is left alone. */
  cleanup(keep = '', slot: Slot = 'bg') {
    if (!fs.existsSync(this.dir)) return;
    for (const f of fs.readdirSync(this.dir)) if (NAME.test(f) && f.startsWith(`${slot}-`) && f !== keep) fs.rmSync(path.join(this.dir, f), { force: true });
  }
}
