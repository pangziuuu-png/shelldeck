/**
 * Request bodies that involve local files (API tool, user request 2026-12-08: "像 Postman 一样能传文件"):
 * multipart/form-data and binary. Turns a Built (apiclient.ts) into the final headers + body Buffer.
 *
 * Files are read here (main process). Size is capped so a wrong pick (a 4 GB ISO) can't freeze the app.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { Built, Part } from './apiclient';

export const MAX_UPLOAD = 200 * 1024 * 1024;

const MIME: Record<string, string> = {
  '.json': 'application/json', '.xml': 'application/xml', '.txt': 'text/plain', '.log': 'text/plain', '.csv': 'text/csv',
  '.html': 'text/html', '.htm': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.md': 'text/markdown',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.pdf': 'application/pdf', '.zip': 'application/zip', '.gz': 'application/gzip', '.tgz': 'application/gzip', '.tar': 'application/x-tar', '.7z': 'application/x-7z-compressed', '.rar': 'application/vnd.rar',
  '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint', '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.mp4': 'video/mp4', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.jar': 'application/java-archive', '.apk': 'application/vnd.android.package-archive',
};
export function guessType(file: string): string {
  return MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
}

/** RFC 7578 field name / filename: quote and escape. Non-ASCII filenames get a filename* too. */
function disp(name: string, filename?: string): string {
  const q = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]/g, ' ');
  let d = `form-data; name="${q(name)}"`;
  if (filename !== undefined) {
    d += `; filename="${q(filename)}"`;
    if (/[^\x20-\x7e]/.test(filename)) d += `; filename*=UTF-8''${encodeURIComponent(filename)}`;
  }
  return d;
}

export interface FileInfo { path: string; size: number }
export type ReadFile = (p: string) => Buffer;
export type StatFile = (p: string) => { size: number; isFile: boolean };
const realRead: ReadFile = (p) => fs.readFileSync(p);
const realStat: StatFile = (p) => { const s = fs.statSync(p); return { size: s.size, isFile: s.isFile() }; };

function checkFile(p: string, stat: StatFile): number {
  let s;
  try { s = stat(p); } catch { throw new Error(`文件不存在：${p}`); }
  if (!s.isFile) throw new Error(`不是文件：${p}`);
  if (s.size > MAX_UPLOAD) throw new Error(`文件太大（${(s.size / 1048576).toFixed(0)} MB，最多 ${MAX_UPLOAD / 1048576} MB）：${path.basename(p)}`);
  return s.size;
}

/** Build a multipart/form-data body. Returns the body and its Content-Type (with boundary). */
export function encodeMultipart(parts: Part[], read: ReadFile = realRead, stat: StatFile = realStat, boundary = `----ShellDeck${randomBytes(12).toString('hex')}`) {
  const chunks: Buffer[] = [];
  let total = 0;
  for (const p of parts) {
    let head: string;
    let content: Buffer;
    if (p.kind === 'text') {
      head = `Content-Disposition: ${disp(p.name)}\r\n\r\n`;
      content = Buffer.from(p.value, 'utf8');
    } else {
      total += checkFile(p.path, stat);
      if (total > MAX_UPLOAD) throw new Error(`文件加起来太大（最多 ${MAX_UPLOAD / 1048576} MB）`);
      const filename = p.filename?.trim() || path.basename(p.path);
      head = `Content-Disposition: ${disp(p.name, filename)}\r\nContent-Type: ${p.contentType?.trim() || guessType(p.path)}\r\n\r\n`;
      content = read(p.path);
    }
    chunks.push(Buffer.from(`--${boundary}\r\n${head}`, 'utf8'), content, Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
}

/**
 * Resolve a Built into the bytes to send: multipart and binary bodies read their files and set
 * Content-Type unless the user set one. Returns a new Built with `body` filled.
 */
export function resolveBody(b: Built, read: ReadFile = realRead, stat: StatFile = realStat): Built {
  const has = (n: string) => b.headers.some(([k]) => k.toLowerCase() === n);
  if (b.multipart) {
    const { body, contentType } = encodeMultipart(b.multipart, read, stat);
    // A user-set Content-Type without a boundary would break the body: ours wins for multipart.
    const headers = b.headers.filter(([k]) => k.toLowerCase() !== 'content-type');
    headers.push(['Content-Type', contentType]);
    return { ...b, headers, body, multipart: undefined };
  }
  if (b.filePath) {
    checkFile(b.filePath, stat);
    const body = read(b.filePath);
    const headers = has('content-type') ? b.headers : [...b.headers, ['Content-Type', guessType(b.filePath)] as [string, string]];
    return { ...b, headers, body, filePath: undefined };
  }
  return b;
}
