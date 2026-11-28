import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Update server configuration and certificate pinning (pure, unit-tested).
 *
 * Sources, highest priority first:
 *   1. user setting (Settings -> 升级与服务器), stored in data dir as update.json
 *   2. shelldeck.config.json next to the exe (bulk deployment of the portable build)
 *   3. build-time default baked into the app (resources/update/update.json + server.pem)
 *
 * Trust: a self-signed server is trusted only by exact SHA-256 fingerprint, either the baked cert or
 * one the user explicitly confirmed. A certificate signed by a public CA (normal domain) is accepted by
 * Chromium's regular verification and needs no pin.
 */
export interface UpdateConfig {
  /** https://host[:port], no trailing slash; '' disables update checks. */
  server: string;
  /** Pinned SHA-256 fingerprints (uppercase hex with colons) for this server. */
  pins: string[];
  channel: 'stable' | 'beta';
  autoCheck: boolean;
  /** Version the user chose to skip ("跳过这个版本"). */
  skipped?: string;
  /** Random anonymous device id (rollout bucket + stats). */
  deviceId: string;
  source: 'user' | 'deploy' | 'builtin' | 'none';
}

export function normalizeServer(raw: string): string {
  const s = raw.trim().replace(/\/+$/, '');
  if (!s) return '';
  let u: URL;
  try { u = new URL(s); } catch { throw new Error('服务器地址格式不对，例如 https://172.16.28.99:8443'); }
  if (u.protocol !== 'https:') throw new Error('服务器地址必须是 https://');
  if (u.username || u.password) throw new Error('地址里不要带用户名密码');
  if (u.pathname !== '/' || u.search || u.hash) throw new Error('只填协议、主机和端口，例如 https://172.16.28.99:8443');
  return `${u.protocol}//${u.host}`;
}

/** SHA-256 fingerprint of a PEM certificate as "AB:CD:...". */
export function pemFingerprint(pem: string): string {
  return new crypto.X509Certificate(pem).fingerprint256.toUpperCase();
}

/** Chromium's certificate.fingerprint is "sha256/<base64>"; convert to colon hex. */
export function chromiumFingerprint(fp: string): string {
  const m = /^sha256\/(.+)$/.exec(fp);
  if (!m) return '';
  return Buffer.from(m[1], 'base64').toString('hex').toUpperCase().match(/../g)!.join(':');
}

export const newDeviceId = () => `sd-${crypto.randomBytes(18).toString('base64url')}`;

interface Stored { server?: string; pins?: string[]; channel?: string; autoCheck?: boolean; skipped?: string; deviceId?: string; portableBackup?: string }

const readJson = (file: string): any => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

export class UpdateSettings {
  constructor(private dataDir: string, private resourcesDir: string, private exeDir: string) {}
  private get file() { return path.join(this.dataDir, 'update.json'); }

  /** Baked default: { server, pins } from resources/update. */
  builtin(): { server: string; pins: string[] } {
    const dir = path.join(this.resourcesDir, 'update');
    const j = readJson(path.join(dir, 'update.json'));
    if (!j?.server) return { server: '', pins: [] };
    let pins: string[] = [];
    try { if (j.certFile) pins = [pemFingerprint(fs.readFileSync(path.join(dir, path.basename(j.certFile)), 'utf8'))]; } catch { /* no cert: rely on CA */ }
    try { return { server: normalizeServer(j.server), pins }; } catch { return { server: '', pins: [] }; }
  }

  /** shelldeck.config.json next to the exe: { "server": "...", "fingerprint": "AB:CD..." } */
  deploy(): { server: string; pins: string[] } | null {
    const j = readJson(path.join(this.exeDir, 'shelldeck.config.json'));
    if (!j?.server) return null;
    try { return { server: normalizeServer(j.server), pins: j.fingerprint ? [String(j.fingerprint).toUpperCase()] : [] }; } catch { return null; }
  }

  load(): UpdateConfig {
    const st: Stored = readJson(this.file) ?? {};
    let deviceId = st.deviceId;
    if (!deviceId || !/^[A-Za-z0-9_-]{16,64}$/.test(deviceId)) { deviceId = newDeviceId(); this.write({ ...st, deviceId }); }
    const base = { channel: (st.channel === 'beta' ? 'beta' : 'stable') as UpdateConfig['channel'], autoCheck: st.autoCheck !== false, skipped: st.skipped, deviceId };
    if (st.server !== undefined) return { ...base, server: st.server, pins: st.pins ?? [], source: st.server ? 'user' : 'none' };
    const dep = this.deploy();
    if (dep) return { ...base, ...dep, source: 'deploy' };
    const b = this.builtin();
    return { ...base, ...b, source: b.server ? 'builtin' : 'none' };
  }

  /** Save the user's server choice (pins = fingerprints they confirmed). '' = turn updates off. */
  setServer(server: string, pins: string[]) {
    const st: Stored = readJson(this.file) ?? {};
    this.write({ ...st, server: normalizeServer(server), pins: pins.map((p) => p.toUpperCase()) });
  }
  /** Back to the deploy/builtin default. */
  resetServer() {
    const st: Stored = readJson(this.file) ?? {};
    delete st.server; delete st.pins;
    this.write(st);
  }
  setPrefs(p: { channel?: 'stable' | 'beta'; autoCheck?: boolean; skipped?: string | null }) {
    const st: Stored = readJson(this.file) ?? {};
    if (p.channel) st.channel = p.channel;
    if (p.autoCheck !== undefined) st.autoCheck = p.autoCheck;
    if (p.skipped !== undefined) { if (p.skipped) st.skipped = p.skipped; else delete st.skipped; }
    this.write(st);
  }
  /** Path of the .old.exe kept by the last portable swap (removed at the next one). */
  portableBackup(): string | undefined { return (readJson(this.file) as Stored | null)?.portableBackup; }
  setPortableBackup(p: string | undefined) {
    const st: Stored = readJson(this.file) ?? {};
    if (p) st.portableBackup = p; else delete st.portableBackup;
    this.write(st);
  }
  private write(st: Stored) {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(st, null, 2));
    fs.renameSync(tmp, this.file);
  }
}

/**
 * Certificate decision for the updater session. Returns 0 (accept) / -2 (reject) / -3 (use Chromium's
 * own verdict), matching session.setCertificateVerifyProc.
 * - Only the configured server's host is special-cased; everything else uses normal verification.
 * - For that host: accept when the leaf fingerprint is pinned; otherwise fall back to Chromium (so a
 *   CA-signed cert still works). A self-signed cert that isn't pinned is therefore rejected.
 */
export function verifyDecision(server: string, pins: string[], hostname: string, fingerprintChromium: string): 0 | -2 | -3 {
  if (!server) return -3;
  let host = '';
  try { host = new URL(server).hostname; } catch { return -3; }
  if (hostname.toLowerCase() !== host.toLowerCase()) return -3;
  const fp = chromiumFingerprint(fingerprintChromium);
  return fp && pins.includes(fp) ? 0 : -3;
}
