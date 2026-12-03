import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { buildApp } from '../src/app.js';
import { migrate, type Db } from '../src/db.js';
import { DiskStorage } from '../src/storage.js';
import { hashPassword } from '../src/auth.js';
import { SecretBox } from '../src/secretbox.js';

/** PGlite (real Postgres compiled to WASM, in-process) behind the same Db interface as production. */
export async function pgliteDb(): Promise<Db> {
  const pg = new PGlite();
  // PGlite runs one query at a time; serialize so concurrent requests behave like a pool.
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(f: () => Promise<T>) => { const p = chain.then(f, f); chain = p.catch(() => {}); return p; };
  const wrap = (q: (s: string, p?: unknown[]) => Promise<any>, e: (s: string) => Promise<any>, inTx: boolean): Db => ({
    // PGlite reports affectedRows: 0 for SELECT (not undefined), so `?? rows.length` would make every
    // SELECT look empty. node-postgres sets rowCount to the row count for SELECT: match that.
    query: (sql, params) => (inTx ? q(sql, params) : serial(() => q(sql, params))).then((r: any) => ({ rows: r.rows, rowCount: r.rows.length || r.affectedRows || 0 })),
    exec: (sql) => (inTx ? e(sql) : serial(() => e(sql))).then(() => {}),
    tx: (fn) => (inTx ? fn(db) : serial(() => pg.transaction(async (t) => fn(wrap((s, p) => t.query(s, p as any[]), (s) => t.exec(s), true))))),
    close: () => pg.close(),
  });
  const db: Db = wrap((s, p) => pg.query(s, p as any[]), (s) => pg.exec(s), false);
  return db;
}

/** `box` lets a test run with no master key configured (team secrets then fail closed). */
export async function setup(opts: { box?: SecretBox; trustProxy?: boolean | number } = {}) {
  const db = await pgliteDb();
  await migrate(db);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sds-'));
  const storage = new DiskStorage(dir);
  const config = { port: 0, host: '127.0.0.1', databaseUrl: '', storageDir: dir, publicUrl: 'https://upd.example.com', trustProxy: opts.trustProxy ?? false, sessionHours: 12, maxUploadMb: 5 };
  const box = opts.box ?? new SecretBox(crypto.randomBytes(32));
  const app = buildApp({ db, storage, config, box });
  await app.ready();
  await db.query(`INSERT INTO users(id, username, password_hash, role) VALUES ($1,'admin',$2,'admin')`, [crypto.randomUUID(), await hashPassword('Admin-pass-123')]);
  const loginAs = async (username = 'admin', password = 'Admin-pass-123') => {
    const r = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username, password } });
    return r.json().token as string;
  };
  return { app, db, storage, dir, config, loginAs };
}

export const auth = (t: string) => ({ authorization: `Bearer ${t}` });

/** Create + upload + publish a release; returns its id. */
export async function release(app: Awaited<ReturnType<typeof setup>>['app'], token: string, version: string, opts: { channel?: string; rollout?: number; minVersion?: string; portable?: boolean; bytes?: Buffer; publish?: boolean } = {}) {
  const c = await app.inject({ method: 'POST', url: '/api/v1/admin/releases', headers: auth(token), payload: { version, channel: opts.channel ?? 'stable', notes: `说明 ${version}`, minVersion: opts.minVersion ?? null } });
  if (c.statusCode !== 200) throw new Error(c.body);
  const id = c.json().id;
  const body = opts.bytes ?? Buffer.from(`installer ${version} `.repeat(100));
  const up = (kind: string, name: string, b: Buffer) => app.inject({ method: 'PUT', url: `/api/v1/admin/releases/${id}/files?kind=${kind}&name=${encodeURIComponent(name)}`, headers: { ...auth(token), 'content-type': 'application/octet-stream' }, payload: b });
  const r1 = await up('nsis', `ShellDeck Setup ${version}.exe`, body);
  if (r1.statusCode !== 200) throw new Error(r1.body);
  await up('blockmap', `ShellDeck Setup ${version}.exe.blockmap`, Buffer.from('blockmap'));
  if (opts.portable) await up('portable', `ShellDeck-${version}-portable.exe`, Buffer.from(`portable ${version}`));
  if (opts.publish !== false) {
    const p = await app.inject({ method: 'POST', url: `/api/v1/admin/releases/${id}/publish`, headers: auth(token), payload: { rollout: opts.rollout ?? 100 } });
    if (p.statusCode !== 200) throw new Error(p.body);
  }
  return id as string;
}

export const dev = (n: number) => `device-${String(n).padStart(12, '0')}`;
