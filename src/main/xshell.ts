import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

/**
 * Xshell session (.xsh) import.
 *
 * Verified from parsers that read real files: INI text, UTF-16LE with BOM in
 * Xshell 6+ (UTF-8 in older ones); [CONNECTION] Host/Port and
 * [CONNECTION:AUTHENTICATION] UserName. Other keys (protocol, auth method,
 * key file) vary by version and couldn't be confirmed against a real export,
 * so we look them up case-insensitively from several candidates and report
 * exactly what was and wasn't found — the user reviews a preview before saving.
 *
 * Passwords are never imported: Xshell 5.1+ encrypts them with a key derived
 * from the Windows account SID (or a master password). We don't touch either.
 */

export type Ini = Record<string, Record<string, string>>;

export function decodeText(buf: Buffer): string {
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  if (buf[0] === 0xfe && buf[1] === 0xff) {
    // UTF-16BE: swap to LE.
    const b = Buffer.from(buf.subarray(2));
    for (let i = 0; i + 1 < b.length; i += 2) [b[i], b[i + 1]] = [b[i + 1], b[i]];
    return b.toString('utf16le');
  }
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.subarray(3).toString('utf8');
  // No BOM: UTF-16LE without BOM shows up as every other byte being 0.
  if (buf.length > 4 && buf[1] === 0 && buf[3] === 0) return buf.toString('utf16le');
  return buf.toString('utf8');
}

/** INI parser: section and key names are lower-cased for lookup. */
export function parseIni(text: string): Ini {
  const out: Ini = {};
  let sec = '';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith(';') || line.startsWith('#')) continue;
    const m = /^\[(.+)\]$/.exec(line);
    if (m) {
      sec = m[1].trim().toLowerCase();
      out[sec] ??= {};
      continue;
    }
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    (out[sec] ??= {})[line.slice(0, eq).trim().toLowerCase()] = line.slice(eq + 1).trim();
  }
  return out;
}

function pick(ini: Ini, sections: string[], keys: string[]): string | undefined {
  for (const s of sections) {
    const sec = ini[s.toLowerCase()];
    if (!sec) continue;
    for (const k of keys) {
      const v = sec[k.toLowerCase()];
      if (v !== undefined && v !== '') return v;
    }
  }
  return undefined;
}

export interface XshSession {
  /** Folder path inside Sessions\, used as project / group. */
  group: string;
  name: string;
  file: string;
  host?: string;
  port: number;
  username?: string;
  protocol: string;
  /** 'key' only when the file clearly references a user key. */
  auth: 'password' | 'key';
  keyName?: string;
  hadPassword: boolean;
  /** Why this session can't be imported as SSH, if so. */
  skip?: string;
  /** Fields we couldn't find, so the preview can say so. */
  missing: string[];
}

const CONN = ['CONNECTION'];
const AUTH = ['CONNECTION:AUTHENTICATION', 'AUTHENTICATION'];

export function parseXsh(text: string, name: string, group: string, file: string): XshSession {
  const ini = parseIni(text);
  const host = pick(ini, CONN, ['Host', 'HostName', 'Address']);
  const portRaw = pick(ini, CONN, ['Port']);
  const port = Number(portRaw) > 0 && Number(portRaw) < 65536 ? Number(portRaw) : 22;
  const protocol = (pick(ini, CONN, ['Protocol', 'ProtocolName']) ?? 'SSH').toUpperCase();
  const username = pick(ini, AUTH, ['UserName', 'User']);
  const keyName = pick(ini, AUTH, ['UserKey', 'UserKeyName', 'KeyFile', 'PublicKeyFile']);
  const method = (pick(ini, AUTH, ['Method', 'AuthMethod']) ?? '').toLowerCase();
  // Only trust "key" when a key is actually named; method codes aren't verified.
  const auth: 'password' | 'key' = keyName && !/^password$/.test(method) ? 'key' : 'password';
  const hadPassword = !!pick(ini, AUTH, ['Password', 'PasswordV2']);
  const missing: string[] = [];
  if (!host) missing.push('主机');
  if (!portRaw) missing.push('端口（按 22）');
  if (!username) missing.push('用户名');
  let skip: string | undefined;
  if (!host) skip = '没有主机地址';
  else if (!/^SSH|SFTP/.test(protocol)) skip = `协议 ${protocol} 暂不支持（只导入 SSH）`;
  return { group, name, file, host, port, username, protocol, auth, keyName, hadPassword, skip, missing };
}

/** Default session folders for Xshell 5–8 that exist on this machine. */
export function defaultXshellDirs(): string[] {
  const docs = path.join(os.homedir(), 'Documents');
  const cands = [
    ...['8', '7', '6'].map((v) => path.join(docs, 'NetSarang Computer', v, 'Xshell', 'Sessions')),
    path.join(docs, 'NetSarang', 'Xshell', 'Sessions'),
  ];
  return cands.filter((d) => fs.existsSync(d));
}

/** Walk a Sessions folder (or read a single .xsh). Subfolders become groups. */
export function scanXshell(root: string, limit = 2000): XshSession[] {
  const out: XshSession[] = [];
  const st = fs.statSync(root);
  if (st.isFile()) {
    out.push(parseXsh(decodeText(fs.readFileSync(root)), path.basename(root, path.extname(root)), '', root));
    return out;
  }
  const walk = (dir: string, rel: string) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (out.length >= limit) return;
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p, rel ? `${rel}/${ent.name}` : ent.name);
      else if (ent.isFile() && /\.xsh$/i.test(ent.name)) {
        try {
          out.push(parseXsh(decodeText(fs.readFileSync(p)), ent.name.replace(/\.xsh$/i, ''), rel, p));
        } catch (e: any) {
          out.push({ group: rel, name: ent.name, file: p, port: 22, protocol: '?', auth: 'password', hadPassword: false, skip: `无法读取：${e.message}`, missing: [] });
        }
      }
    }
  };
  walk(root, '');
  return out;
}
