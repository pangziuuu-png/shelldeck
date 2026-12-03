import crypto from 'node:crypto';
import { promisify } from 'node:util';
import type { Db } from './db.js';

const scrypt = promisify(crypto.scrypt) as (pw: string, salt: Buffer, len: number, opts: crypto.ScryptOptions) => Promise<Buffer>;
const N = 32768, R = 8, P = 1, LEN = 32;

export async function hashPassword(pw: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const h = await scrypt(pw, salt, LEN, { N, r: R, p: P, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${h.toString('base64')}`;
}

export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [alg, n, r, p, salt, hash] = stored.split('$');
  if (alg !== 'scrypt') return false;
  const want = Buffer.from(hash, 'base64');
  const got = await scrypt(pw, Buffer.from(salt, 'base64'), want.length, { N: Number(n), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024 });
  return crypto.timingSafeEqual(got, want);
}

/** Password rule: at least 10 characters, not all one kind. */
export function weakPassword(pw: string): string | null {
  if (pw.length < 10) return '密码至少 10 位';
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^a-zA-Z\d]/].filter((r) => r.test(pw)).length;
  if (kinds < 2) return '密码至少包含字母、数字、符号中的两种';
  return null;
}

export const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
export const newToken = (prefix: string) => `${prefix}_${crypto.randomBytes(32).toString('base64url')}`;

export interface Principal { kind: 'user' | 'token'; id: string; name: string; role: 'admin' | 'member'; scopes: string[] }

const MAX_FAILS = 5, LOCK_MIN = 15;
// Same work on unknown users so timing doesn't reveal which usernames exist.
const DUMMY = 'scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';

export type LoginResult = { ok: true; token: string; user: { id: string; username: string; role: string; displayName: string }; expiresAt: Date } | { ok: false; reason: 'bad' | 'locked' | 'disabled'; until?: Date };

export async function login(db: Db, username: string, password: string, hours: number, meta: { ip: string; ua: string }): Promise<LoginResult> {
  const u = (await db.query('SELECT * FROM users WHERE username = $1', [username])).rows[0];
  if (!u) { await verifyPassword(password, DUMMY).catch(() => false); return { ok: false, reason: 'bad' }; }
  if (u.locked_until && new Date(u.locked_until) > new Date()) return { ok: false, reason: 'locked', until: new Date(u.locked_until) };
  const good = await verifyPassword(password, u.password_hash);
  if (!good) {
    const fails = u.failed_logins + 1;
    const lock = fails >= MAX_FAILS ? new Date(Date.now() + LOCK_MIN * 60_000) : null;
    await db.query('UPDATE users SET failed_logins = $2, locked_until = $3 WHERE id = $1', [u.id, lock ? 0 : fails, lock]);
    return lock ? { ok: false, reason: 'locked', until: lock } : { ok: false, reason: 'bad' };
  }
  if (u.disabled) return { ok: false, reason: 'disabled' };
  const token = newToken('sds');
  const expiresAt = new Date(Date.now() + hours * 3600_000);
  await db.query('INSERT INTO sessions(token_hash, user_id, expires_at, ip, user_agent) VALUES ($1,$2,$3,$4,$5)', [sha256(token), u.id, expiresAt, meta.ip, meta.ua.slice(0, 200)]);
  await db.query('UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = now() WHERE id = $1', [u.id]);
  return { ok: true, token, expiresAt, user: { id: u.id, username: u.username, role: u.role, displayName: u.display_name } };
}

/** Resolve "Authorization: Bearer <token>" to a principal (session or API token). */
export async function authenticate(db: Db, header: string | undefined): Promise<Principal | null> {
  const m = /^Bearer\s+(\S+)$/i.exec(header ?? '');
  if (!m) return null;
  const tok = m[1], h = sha256(tok);
  if (tok.startsWith('sds_')) {
    const r = (await db.query(
      `SELECT u.id, u.username, u.role FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = $1 AND s.expires_at > now() AND NOT u.disabled`, [h])).rows[0];
    if (!r) return null;
    await db.query('UPDATE sessions SET last_seen = now() WHERE token_hash = $1', [h]);
    return { kind: 'user', id: r.id, name: r.username, role: r.role, scopes: r.role === 'admin' ? ['*'] : [] };
  }
  if (tok.startsWith('sdt_')) {
    const r = (await db.query('SELECT id, name, scopes FROM api_tokens WHERE token_hash = $1 AND revoked_at IS NULL', [h])).rows[0];
    if (!r) return null;
    await db.query('UPDATE api_tokens SET last_used = now() WHERE id = $1', [r.id]);
    return { kind: 'token', id: r.id, name: `token:${r.name}`, role: 'member', scopes: r.scopes };
  }
  return null;
}

/** 'self' = any signed-in user acting on their own account (me, password). Everything else is scoped. */
export const can = (p: Principal | null, scope: string) => !!p && (scope === 'self' ? p.kind === 'user' : p.scopes.includes('*') || p.scopes.includes(scope));

export async function logout(db: Db, header: string | undefined) {
  const m = /^Bearer\s+(sds_\S+)$/i.exec(header ?? '');
  if (m) await db.query('DELETE FROM sessions WHERE token_hash = $1', [sha256(m[1])]);
}

export async function audit(db: Db, p: Principal | null, action: string, target: string, detail: object, ip: string) {
  await db.query('INSERT INTO audit_log(actor_id, actor_name, action, target, detail, ip) VALUES ($1,$2,$3,$4,$5,$6)',
    [p?.kind === 'user' ? p.id : null, p?.name ?? '', action, target, JSON.stringify(detail), ip]);
}
