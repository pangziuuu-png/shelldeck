import { randomBytes, scryptSync, createCipheriv, createDecipheriv } from 'node:crypto';

const MAGIC = 'SDV1';
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export function deriveKey(password: string, salt: Buffer): Buffer {
  return scryptSync(password.normalize('NFC'), salt, 32, SCRYPT);
}

/** AES-256-GCM. Layout: MAGIC | salt(16) | iv(12) | tag(16) | ciphertext. */
export function encrypt(plain: string, password: string): Buffer {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = deriveKey(password, salt);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return Buffer.concat([Buffer.from(MAGIC), salt, iv, c.getAuthTag(), body]);
}

export class WrongPasswordError extends Error {
  constructor() {
    super('主密码错误或数据已损坏');
  }
}

export function decrypt(blob: Buffer, password: string): string {
  if (blob.subarray(0, 4).toString() !== MAGIC) throw new Error('不是 ShellDeck 加密文件');
  const salt = blob.subarray(4, 20);
  const iv = blob.subarray(20, 32);
  const tag = blob.subarray(32, 48);
  const body = blob.subarray(48);
  const d = createDecipheriv('aes-256-gcm', deriveKey(password, salt), iv);
  d.setAuthTag(tag);
  try {
    return Buffer.concat([d.update(body), d.final()]).toString('utf8');
  } catch {
    throw new WrongPasswordError();
  }
}
