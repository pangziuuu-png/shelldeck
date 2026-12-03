import crypto from 'node:crypto';

/**
 * Server-side encryption for team project secrets (passwords, private keys, certs).
 *
 * The master key comes from the environment (SECRET_KEY) and is never stored in the database, so a
 * stolen database dump alone is not enough to read secrets — see design/v28-team3.html for the
 * trade-off the user accepted when choosing this over the client-side team password.
 *
 * Format: `S1.<keyVersion>.<iv>.<tag>.<ciphertext>` (base64url parts). AES-256-GCM with the item's
 * own key as additional data, so ciphertext cannot be moved from one connection's password to
 * another's inside the same project.
 */
const VERSION = 'S1';
const IV_BYTES = 12;

export class SecretKeyMissing extends Error {
  constructor() { super('服务器没有配置 SECRET_KEY，无法保存或读取团队密码'); }
}
export class SecretCorrupt extends Error {
  constructor(msg = '密文损坏或主密钥不对，无法解密') { super(msg); }
}

const b64 = (b: Buffer) => b.toString('base64url');
const unb64 = (s: string) => Buffer.from(s, 'base64url');

/**
 * Accepts either 32 raw bytes as base64/base64url/hex, or a passphrase (hashed to 32 bytes).
 * A generated 32-byte key is strongly preferred; the passphrase path exists so a hand-edited
 * .env still works rather than failing closed in a confusing way.
 */
export function parseKey(raw: string | undefined): Buffer | null {
  const s = (raw ?? '').trim();
  if (!s) return null;
  if (/^[0-9a-fA-F]{64}$/.test(s)) return Buffer.from(s, 'hex');
  if (/^[A-Za-z0-9+/_-]{43,44}={0,2}$/.test(s)) {
    const b = unb64(s.replace(/=+$/, ''));
    if (b.length === 32) return b;
  }
  if (s.length < 16) throw new Error('SECRET_KEY 太短：请用 openssl rand -base64 32 生成一个');
  return crypto.createHash('sha256').update(s, 'utf8').digest();
}

export function newKey(): string {
  return crypto.randomBytes(32).toString('base64');
}

export class SecretBox {
  /** `null` = not configured; every call then throws SecretKeyMissing so the cause is obvious. */
  constructor(private key: Buffer | null, readonly keyVersion = 1) {}

  static fromEnv(env = process.env): SecretBox {
    return new SecretBox(parseKey(env.SECRET_KEY), Number(env.SECRET_KEY_VERSION ?? 1) || 1);
  }

  get configured(): boolean { return !!this.key; }

  private need(): Buffer {
    if (!this.key) throw new SecretKeyMissing();
    return this.key;
  }

  /** `itemKey` is the project-scoped key of this secret, e.g. `conn:<id>:password`. */
  encrypt(itemKey: string, plaintext: string): string {
    const key = this.need();
    const iv = crypto.randomBytes(IV_BYTES);
    const c = crypto.createCipheriv('aes-256-gcm', key, iv);
    c.setAAD(Buffer.from(`${this.keyVersion}:${itemKey}`, 'utf8'));
    const body = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
    return [VERSION, this.keyVersion, b64(iv), b64(c.getAuthTag()), b64(body)].join('.');
  }

  decrypt(itemKey: string, blob: string): string {
    const key = this.need();
    const parts = String(blob).split('.');
    if (parts.length !== 5 || parts[0] !== VERSION) throw new SecretCorrupt('密文格式不认识');
    const ver = Number(parts[1]);
    if (!Number.isInteger(ver)) throw new SecretCorrupt('密文格式不认识');
    if (ver !== this.keyVersion) throw new SecretCorrupt(`这条密文是用第 ${ver} 版主密钥加密的，当前是第 ${this.keyVersion} 版`);
    try {
      const d = crypto.createDecipheriv('aes-256-gcm', key, unb64(parts[2]));
      d.setAAD(Buffer.from(`${ver}:${itemKey}`, 'utf8'));
      d.setAuthTag(unb64(parts[3]));
      return Buffer.concat([d.update(unb64(parts[4])), d.final()]).toString('utf8');
    } catch {
      // Wrong key, tampered ciphertext, or a secret copied from another item: all the same to a caller.
      throw new SecretCorrupt();
    }
  }

  /** Version tag stored alongside the row, so a future rotation can find old ciphertext. */
  versionOf(blob: string): number {
    const n = Number(String(blob).split('.')[1]);
    return Number.isInteger(n) ? n : 0;
  }
}
