import { X509Certificate, createPrivateKey, createPublicKey, createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { utils as sshUtils } from 'ssh2';
import tls, { type ConnectionOptions } from 'node:tls';
import net from 'node:net';
import { CertKind, Connection } from './types';
import { Store } from './store';

export interface CertInfo {
  kind: CertKind;
  subject?: string;
  notAfter?: string;
}

/** Inspect pasted/loaded PEM and decide what it is. Throws if unrecognized. */
export function inspectPem(pem: string, passphrase?: string): CertInfo {
  const text = pem.trim();
  if (/-----BEGIN CERTIFICATE-----/.test(text)) {
    const x = new X509Certificate(text);
    const isCa = x.ca || x.subject === x.issuer;
    return {
      kind: isCa ? 'ca' : 'client-cert',
      subject: x.subject.replace(/\n/g, ', '),
      notAfter: new Date(x.validTo).toISOString(),
    };
  }
  if (/-----BEGIN OPENSSH PRIVATE KEY-----/.test(text) || /PuTTY-User-Key-File/.test(text)) {
    const parsed = sshUtils.parseKey(text, passphrase);
    if (parsed instanceof Error) throw new Error(`私钥无法解析：${parsed.message}`);
    return { kind: 'ssh-key' };
  }
  if (/-----BEGIN (RSA |EC |ENCRYPTED |DSA )?PRIVATE KEY-----/.test(text)) {
    // Works both as an SSH key and a TLS client key; caller picks via kind override.
    try {
      createPrivateKey({ key: text, passphrase });
    } catch (e: any) {
      // OpenSSL 3 reports a missing passphrase as "interrupted or cancelled".
      const encrypted = /ENCRYPTED|Proc-Type: 4,ENCRYPTED/.test(text) || /passphrase|decrypt|interrupted or cancelled/i.test(e.message);
      throw new Error(encrypted ? (passphrase ? '口令不对，私钥解不开' : '私钥已加密，请填写口令') : `私钥无法解析：${e.message}`);
    }
    return { kind: 'client-key' };
  }
  throw new Error('无法识别的格式，请粘贴 PEM 证书、PEM 私钥或 OpenSSH 私钥');
}

export function fingerprintPem(pem: string): string {
  return createHash('sha256').update(pem.trim().replace(/\r\n/g, '\n')).digest('hex');
}

/** One file found while scanning a dropped folder. */
export interface ScanItem {
  /** Path relative to the dropped root, forward slashes; also the default cert name. */
  name: string;
  /** Absolute path on disk (needed to import it later). */
  path: string;
  status: 'ok' | 'needPass' | 'skip';
  kind?: CertKind;
  subject?: string;
  notAfter?: string;
  /** Why it was skipped / extra info shown in the preview. */
  note?: string;
  /** Name of the cert in this scan that this key pairs with. */
  pairsWith?: string;
  /** Existing cert with identical content: "环境名 / 证书名". */
  duplicateOf?: string;
}

const MAX_CERT_BYTES = 1024 * 1024;
const UNSUPPORTED: Record<string, string> = {
  '.jks': 'JKS 暂不支持，需先用 keytool 转成 PEM',
  '.keystore': 'JKS 暂不支持，需先用 keytool 转成 PEM',
  '.p12': 'PKCS#12 暂不支持，需先用 openssl pkcs12 转成 PEM',
  '.pfx': 'PKCS#12 暂不支持，需先用 openssl pkcs12 转成 PEM',
  '.der': 'DER 格式暂不支持，需先用 openssl 转成 PEM',
};

/** Collect files under the dropped paths (files or folders), at most `limit`. */
export function collectFiles(paths: string[], limit = 500): { name: string; path: string }[] {
  const out: { name: string; path: string }[] = [];
  const walk = (abs: string, rel: string, depth: number) => {
    if (out.length >= limit || depth > 6) return;
    let st: fs.Stats;
    try { st = fs.statSync(abs); } catch { return; }
    if (st.isDirectory()) {
      for (const e of fs.readdirSync(abs).sort()) {
        if (e.startsWith('.') && e !== '.ssh') continue;
        walk(path.join(abs, e), rel ? `${rel}/${e}` : e, depth + 1);
      }
    } else if (st.isFile()) out.push({ name: rel || path.basename(abs), path: abs });
  };
  // A single dropped folder: names are relative to it. Several items: keep each top-level name.
  if (paths.length === 1) walk(paths[0], '', 0);
  else for (const p of paths) walk(p, path.basename(p), 1);
  return out;
}

/** Classify one file's text. Never throws; problems go into status/note. */
export function classifyFile(name: string, text: string | undefined, size: number): Omit<ScanItem, 'path' | 'name'> {
  const ext = path.extname(name).toLowerCase();
  if (UNSUPPORTED[ext]) return { status: 'skip', note: UNSUPPORTED[ext] };
  if (size > MAX_CERT_BYTES) return { status: 'skip', note: '文件超过 1MB，不像证书，跳过' };
  if (text === undefined || /\u0000/.test(text)) return { status: 'skip', note: '二进制文件，不是 PEM，跳过' };
  if (/-----BEGIN (OPENSSH |RSA |EC |DSA |ENCRYPTED )?PRIVATE KEY-----/.test(text) || /PuTTY-User-Key-File/.test(text)) {
    try {
      const info = inspectPem(text);
      return { status: 'ok', kind: info.kind };
    } catch (e: any) {
      if (/请填写口令/.test(e.message) || /passphrase|encrypted/i.test(e.message)) {
        const ssh = /OPENSSH|PuTTY/.test(text);
        return { status: 'needPass', kind: ssh ? 'ssh-key' : 'client-key', note: '有口令' };
      }
      return { status: 'skip', note: e.message };
    }
  }
  if (/-----BEGIN CERTIFICATE-----/.test(text)) {
    try {
      const info = inspectPem(text);
      return { status: 'ok', kind: info.kind, subject: info.subject, notAfter: info.notAfter };
    } catch (e: any) {
      return { status: 'skip', note: `证书无法解析：${e.message}` };
    }
  }
  if (/^ssh-(rsa|ed25519|dss)|^ecdsa-sha2-/.test(text.trim())) return { status: 'skip', note: 'SSH 公钥，不需要导入（连接只用私钥）' };
  return { status: 'skip', note: '不是证书，跳过' };
}

/** Private key text -> public key PEM, for pairing with certificates. */
function publicOf(text: string, passphrase?: string): string | undefined {
  try {
    return createPublicKey(createPrivateKey({ key: text, passphrase })).export({ type: 'spki', format: 'pem' }).toString();
  } catch { return undefined; }
}

/**
 * Scan dropped files/folders and build the import preview.
 * `existing` maps a fingerprint to a label of a cert already in the store.
 */
export function scanCertFiles(paths: string[], existing: Map<string, string>): ScanItem[] {
  const items: ScanItem[] = [];
  const texts = new Map<string, string>();
  for (const f of collectFiles(paths)) {
    let size = 0, text: string | undefined;
    try {
      size = fs.statSync(f.path).size;
      if (size <= MAX_CERT_BYTES) text = fs.readFileSync(f.path, 'utf8');
    } catch (e: any) {
      items.push({ ...f, status: 'skip', note: `读不了：${e.message}` });
      continue;
    }
    const it: ScanItem = { ...f, ...classifyFile(f.name, text, size) };
    if (it.status !== 'skip' && text) {
      texts.set(f.name, text);
      const dup = existing.get(fingerprintPem(text));
      if (dup) it.duplicateOf = dup;
    }
    items.push(it);
  }
  // Pair unencrypted private keys with certificates in the same scan by public key.
  const certPub = new Map<string, string[]>();
  for (const it of items) {
    if (it.kind !== 'client-cert' && it.kind !== 'ca') continue;
    const pub = (() => { try { return new X509Certificate(texts.get(it.name)!).publicKey.export({ type: 'spki', format: 'pem' }).toString(); } catch { return undefined; } })();
    if (pub) certPub.set(pub, [...(certPub.get(pub) ?? []), it.name]);
  }
  const dirOf = (n: string) => n.includes('/') ? n.slice(0, n.lastIndexOf('/')) : '';
  for (const it of items) {
    if (it.status !== 'ok' || (it.kind !== 'client-key' && it.kind !== 'ssh-key')) continue;
    const pub = publicOf(texts.get(it.name)!);
    const certs = pub ? certPub.get(pub) : undefined;
    // Prefer the certificate sitting in the same folder as the key.
    const match = certs && (certs.find((c) => dirOf(c) === dirOf(it.name)) ?? certs[0]);
    if (match) {
      it.pairsWith = match;
      // A PEM key that matches a certificate is a TLS client key, not an SSH key.
      it.kind = 'client-key';
    } else if (/(^|\/)(id_(rsa|ecdsa|ed25519|dsa)[^/]*|[^/]*\.ssh\/[^/]*)$/i.test(it.name)) {
      // Old-style PEM SSH keys (id_rsa) look identical to TLS keys; go by the file name.
      it.kind = 'ssh-key';
    }
  }
  return items;
}

export function daysLeft(notAfter?: string): number | undefined {
  if (!notAfter) return undefined;
  return Math.floor((new Date(notAfter).getTime() - Date.now()) / 86400000);
}

/**
 * Build Node TLS options for a connection.
 * `servername` is the real host so verify-full checks the certificate against it
 * even when we dial 127.0.0.1 through a tunnel.
 */
export function tlsOptions(store: Store, c: Connection): ConnectionOptions | undefined {
  const t = c.tls;
  if (!t?.enabled) return undefined;
  const opts: ConnectionOptions = { servername: (net.isIP(c.host) !== 0) ? undefined : c.host };
  const get = (id?: string) => (id ? store.getSecret('certs', id) : undefined);
  if (t.caId) {
    const ca = get(t.caId);
    if (!ca) throw new Error('CA 证书不存在，请在证书中心重新导入');
    opts.ca = ca;
  }
  if (t.certId) opts.cert = get(t.certId);
  if (t.keyId) {
    opts.key = get(t.keyId);
    opts.passphrase = store.getSecret('passphrases', t.keyId);
  }
  if (t.verify === 'none') {
    opts.rejectUnauthorized = false;
  } else {
    opts.rejectUnauthorized = true;
    if (t.verify === 'verify-ca') {
      // Chain is still verified by rejectUnauthorized; only hostname check is skipped.
      opts.checkServerIdentity = () => undefined;
    } else if ((net.isIP(c.host) !== 0)) {
      // Compare IP SAN against the configured host, not the tunnel's 127.0.0.1.
      opts.checkServerIdentity = (_h, cert) => tls.checkServerIdentity(c.host, cert);
    }
  }
  return opts;
}
