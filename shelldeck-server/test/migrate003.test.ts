import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { pgliteDb } from './helpers.js';
import { migrate } from '../src/db.js';

/**
 * The live server already ran 001 + 002. Upgrading it means 003 runs on top of 002-era rows (old role
 * names, invites, client-wrapped keys, client-encrypted secrets). Reproduce that exact state and
 * check 003 converts it instead of failing on a constraint.
 */
const MIG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'migrations');

test('003 upgrades a database that has 002-era team data', async () => {
  const db = await pgliteDb();
  await db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  for (const f of ['001_init.sql', '002_teams.sql']) {
    const sql = fs.readFileSync(path.join(MIG, f), 'utf8').replace(/CREATE TABLE schema_migrations \([^;]*\);/, '');
    await db.exec(sql);
    await db.query('INSERT INTO schema_migrations(version) VALUES ($1)', [Number(f.slice(0, 3))]);
  }
  // 002-era rows: every old role, an invite, a wrapped key, and a client-encrypted secret.
  const u = () => crypto.randomUUID();
  const users = { owner: u(), maint: u(), member: u(), viewer: u() };
  for (const [name, id] of Object.entries(users)) await db.query(`INSERT INTO users(id, username, password_hash) VALUES ($1,$2,'x')`, [id, name]);
  const team = u();
  await db.query(`INSERT INTO teams(id, name, key_salt, wrapped_key, key_check) VALUES ($1,'T','salt','wrapped','check')`, [team]);
  const roles: [string, string][] = [[users.owner, 'owner'], [users.maint, 'maintainer'], [users.member, 'member'], [users.viewer, 'viewer']];
  for (const [id, role] of roles) await db.query('INSERT INTO team_members(team_id, user_id, role, wrapped_key) VALUES ($1,$2,$3,$4)', [team, id, role, 'wk']);
  await db.query(`INSERT INTO team_invites(id, team_id, code_hash, role, expires_at) VALUES ($1,$2,'h','member', now())`, [u(), team]);
  const pid = u();
  await db.query(`INSERT INTO team_projects(id, team_id, name, code) VALUES ($1,$2,'P','P1')`, [pid, team]);
  await db.query(`INSERT INTO team_secrets(project_id, key, ciphertext) VALUES ($1,'conn:a:password','T1.iv.tag.body')`, [pid]);

  // 003 and everything after it (004 = recycle bin) apply cleanly on top of 002-era rows.
  const applied = await migrate(db);
  assert.deepEqual(applied.slice(0, 2), [3, 4]);

  const after = (await db.query<{ username: string; role: string; can_upload: boolean; can_export: boolean }>(
    'SELECT u.username, m.role, m.can_upload, m.can_export FROM team_members m JOIN users u ON u.id = m.user_id ORDER BY u.username')).rows;
  assert.deepEqual(after.map((r) => [r.username, r.role, r.can_upload, r.can_export]), [
    ['maint', 'editor', false, false],
    ['member', 'editor', false, false],
    ['owner', 'admin', true, true],
    ['viewer', 'viewer', false, false],
  ]);
  // The new constraint rejects old role names.
  await assert.rejects(db.query(`UPDATE team_members SET role = 'owner' WHERE user_id = $1`, [users.viewer]));
  // Old client-side crypto is gone; secrets encrypted with a team password the server never had are dropped.
  const cols = (await db.query<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_name = 'teams'`)).rows.map((r) => r.column_name);
  for (const c of ['key_salt', 'wrapped_key', 'key_check']) assert.ok(!cols.includes(c), c);
  assert.equal((await db.query('SELECT 1 FROM team_secrets')).rows.length, 0);
  const tables = (await db.query<{ table_name: string }>(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`)).rows.map((r) => r.table_name);
  assert.ok(!tables.includes('team_invites'));
  assert.ok(tables.includes('secret_access'));
  // Project and its non-secret data survive.
  assert.equal((await db.query('SELECT 1 FROM team_projects WHERE id = $1', [pid])).rows.length, 1);
  // Running again is a no-op.
  assert.deepEqual(await migrate(db), []);
});
