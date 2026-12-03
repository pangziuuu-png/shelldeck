import test from 'node:test';
import assert from 'node:assert/strict';
import { auth, setup } from './helpers.js';

process.env.NODE_ENV = 'test';

const item = (kind: string, key: string, data: unknown, extra: object = {}) => ({ kind, key, data, ...extra });
const baseItems = () => [
  item('meta', 'project', { name: '某市智慧园区', note: '甲方：城投' }),
  item('env', 'env-prod', { name: '生产', kind: 'prod' }),
  item('env', 'env-test', { name: '测试', kind: 'test' }),
  item('conn', 'c-app', { name: 'app-01', type: 'ssh', host: '10.8.1.21', port: 22, envKey: 'env-prod', envKind: 'prod' }),
  item('conn', 'c-db', { name: 'db-master', type: 'mysql', host: '10.8.1.30', port: 3306, envKey: 'env-test', envKind: 'test' }),
  // Plaintext from the client; the server encrypts it.
  item('secret', 'conn:c-app:password', 'Prod-Pass-9f3!'),
];

async function newUser(app: any, adminToken: string, username: string, password = 'Member-pass-1234') {
  const u = (await app.inject({ method: 'POST', url: '/api/v1/admin/users', headers: auth(adminToken), payload: { username, password } })).json();
  const r = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username, password } });
  return { token: r.json().token as string, id: u.id as string };
}

/** System admin creates a team and adds members, the way the admin web UI does. */
async function world() {
  const env = await setup();
  const { app, loginAs } = env;
  const admin = await loginAs();
  const alice = await newUser(app, admin, 'alice');
  const bob = await newUser(app, admin, 'bob');
  const carol = await newUser(app, admin, 'carol');
  const team = (await app.inject({ method: 'POST', url: '/api/v1/admin/teams', headers: auth(admin), payload: { name: '交付一部' } })).json();
  const add = (u: { id: string }, role: string, extra: object = {}) =>
    app.inject({ method: 'POST', url: `/api/v1/admin/teams/${team.id}/members`, headers: auth(admin), payload: { userId: u.id, role, ...extra } });
  return { ...env, admin, alice, bob, carol, team, add };
}

test('only system admins create teams; clients cannot create or invite any more', async () => {
  const { app, admin, alice, team } = await world();
  assert.ok(team.id);
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/admin/teams', headers: auth(alice.token), payload: { name: 'x' } })).statusCode, 403);
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/admin/teams', headers: auth(admin), payload: { name: '交付一部' } })).json().error.code, 'exists');
  // The old client routes are gone.
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/teams', headers: auth(alice.token), payload: { name: 'x' } })).statusCode, 404);
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/teams/join', headers: auth(alice.token), payload: { code: 'SD-INV-AAAA-BBBB-CCCC' } })).statusCode, 404);
  assert.equal((await app.inject({ method: 'POST', url: `/api/v1/teams/${team.id}/invites`, headers: auth(admin), payload: {} })).statusCode, 404);
});

test('membership drives what a client sees; flags are normalised on save', async () => {
  const { app, alice, bob, carol, team, add } = await world();
  assert.equal((await add(alice, 'admin')).json().canUpload, true, 'admin always gets both');
  const b = (await add(bob, 'viewer', { canUpload: true, canExport: true })).json();
  assert.deepEqual([b.role, b.canUpload, b.canExport], ['viewer', false, true], 'viewer can never upload');
  assert.equal((await add(bob, 'editor')).json().error.code, 'exists');

  // carol is not a member: sees nothing and is refused.
  assert.deepEqual((await app.inject({ url: '/api/v1/teams', headers: auth(carol.token) })).json(), []);
  assert.equal((await app.inject({ url: `/api/v1/teams/${team.id}`, headers: auth(carol.token) })).statusCode, 403);

  const mine = (await app.inject({ url: '/api/v1/teams', headers: auth(bob.token) })).json();
  assert.equal(mine.length, 1);
  assert.deepEqual(mine[0].permissions, { role: 'viewer', download: true, write: false, upload: false, export: true, manage: false });
});

test('secrets are encrypted by the server: ciphertext in the database, plaintext only to members', async () => {
  const { app, db, alice, bob, team, add } = await world();
  await add(alice, 'admin');
  await add(bob, 'viewer');
  const shared = await app.inject({ method: 'POST', url: `/api/v1/teams/${team.id}/projects`, headers: auth(alice.token), payload: { code: 'yf-zhyq-2026-018', name: '某市智慧园区', items: baseItems() } });
  assert.equal(shared.statusCode, 200, shared.body);
  const pid = shared.json().id;

  // Raw database: no plaintext anywhere, and the stored form is the server format.
  const row = (await db.query<{ ciphertext: string; key_version: number }>('SELECT ciphertext, key_version FROM team_secrets WHERE project_id = $1', [pid])).rows[0];
  assert.match(row.ciphertext, /^S1\.1\./);
  assert.equal(row.key_version, 1);
  const dump = JSON.stringify((await db.query('SELECT * FROM team_secrets')).rows) + JSON.stringify((await db.query('SELECT * FROM project_items')).rows) + JSON.stringify((await db.query('SELECT * FROM team_log')).rows);
  assert.ok(!dump.includes('Prod-Pass-9f3!'), 'plaintext never stored');

  // A member downloads and gets plaintext; the read is recorded.
  const full = (await app.inject({ url: `/api/v1/teams/${team.id}/projects/${pid}`, headers: auth(bob.token) })).json();
  assert.deepEqual(full.secrets.map((s: any) => [s.key, s.data]), [['conn:c-app:password', 'Prod-Pass-9f3!']]);
  assert.equal(full.canWrite, false);
  const access = (await db.query<{ user_name: string; action: string; secrets: number }>('SELECT user_name, action, secrets FROM secret_access WHERE project_id = $1', [pid])).rows;
  assert.deepEqual(access.map((a) => [a.user_name, a.action, a.secrets]), [['bob', 'download', 1]]);
});

test('without SECRET_KEY: projects with passwords are refused clearly; updates are unaffected', async () => {
  const { SecretBox } = await import('../src/secretbox.js');
  const { app, loginAs } = await setup({ box: new SecretBox(null) });
  const admin = await loginAs();
  const alice = await newUser(app, admin, 'alice');
  const team = (await app.inject({ method: 'POST', url: '/api/v1/admin/teams', headers: auth(admin), payload: { name: 'T' } })).json();
  await app.inject({ method: 'POST', url: `/api/v1/admin/teams/${team.id}/members`, headers: auth(admin), payload: { userId: alice.id, role: 'admin' } });
  const r = await app.inject({ method: 'POST', url: `/api/v1/teams/${team.id}/projects`, headers: auth(alice.token), payload: { code: 'P1', name: 'P', items: baseItems() } });
  assert.equal(r.statusCode, 503);
  assert.match(r.json().error.message, /SECRET_KEY/);
  // nothing half-written
  assert.equal((await app.inject({ url: `/api/v1/teams/${team.id}`, headers: auth(alice.token) })).json().projects.length, 0);
  // the admin page says so
  assert.equal((await app.inject({ url: `/api/v1/admin/teams/${team.id}`, headers: auth(admin) })).json().secretKey, false);
  // a project without passwords still works
  const ok = await app.inject({ method: 'POST', url: `/api/v1/teams/${team.id}/projects`, headers: auth(alice.token), payload: { code: 'P2', name: 'P', items: baseItems().filter((i) => i.kind !== 'secret') } });
  assert.equal(ok.statusCode, 200);
});

test('upload needs the upload permission; export needs the export permission (and is logged)', async () => {
  const { app, db, admin, alice, bob, carol, team, add } = await world();
  await add(alice, 'admin');
  await add(bob, 'editor');                       // can write, no upload, no export
  await add(carol, 'viewer', { canExport: true }); // read only, may export
  const share = (tok: string, code: string) => app.inject({ method: 'POST', url: `/api/v1/teams/${team.id}/projects`, headers: auth(tok), payload: { code, name: code, items: baseItems() } });

  const denied = await share(bob.token, 'B1');
  assert.equal(denied.statusCode, 403);
  assert.match(denied.json().error.message, /上传新项目/);
  const pid = (await share(alice.token, 'P1')).json().id;

  // grant bob upload in the admin UI -> now he can
  await app.inject({ method: 'PATCH', url: `/api/v1/admin/teams/${team.id}/members/${bob.id}`, headers: auth(admin), payload: { canUpload: true } });
  assert.equal((await share(bob.token, 'B1')).statusCode, 200);

  const exp = (tok: string) => app.inject({ method: 'POST', url: `/api/v1/teams/${team.id}/projects/${pid}/export`, headers: auth(tok), payload: { secrets: 1 } });
  const e1 = await exp(bob.token);
  assert.equal(e1.statusCode, 403);
  assert.match(e1.json().error.message, /导出离线包/);
  assert.equal((await exp(carol.token)).statusCode, 200, 'a viewer with the export flag may export');
  assert.equal((await exp(alice.token)).statusCode, 200);
  const logged = (await db.query<{ user_name: string }>(`SELECT user_name FROM secret_access WHERE action = 'export' ORDER BY id`)).rows.map((r) => r.user_name);
  assert.deepEqual(logged, ['carol', 'alice']);
});

test('team admin manages only their own team; system admin manages all', async () => {
  const { app, admin, alice, bob, carol, team, add } = await world();
  await add(alice, 'admin');
  await add(bob, 'editor');
  const other = (await app.inject({ method: 'POST', url: '/api/v1/admin/teams', headers: auth(admin), payload: { name: '运维二组' } })).json();

  // alice (team admin) sees only her team in the admin list
  const list = (await app.inject({ url: '/api/v1/admin/teams', headers: auth(alice.token) })).json();
  assert.deepEqual(list.teams.map((t: any) => t.name), ['交付一部']);
  assert.equal(list.canCreate, false);
  assert.equal((await app.inject({ url: `/api/v1/admin/teams/${other.id}`, headers: auth(alice.token) })).statusCode, 403);
  // and can add / change members of her team
  assert.equal((await app.inject({ method: 'POST', url: `/api/v1/admin/teams/${team.id}/members`, headers: auth(alice.token), payload: { userId: carol.id, role: 'viewer' } })).statusCode, 200);
  assert.equal((await app.inject({ method: 'PATCH', url: `/api/v1/admin/teams/${team.id}/members/${bob.id}`, headers: auth(alice.token), payload: { role: 'viewer' } })).json().role, 'viewer');
  // but can't archive or delete the team
  assert.equal((await app.inject({ method: 'PATCH', url: `/api/v1/admin/teams/${team.id}`, headers: auth(alice.token), payload: { archived: true } })).statusCode, 403);
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/v1/admin/teams/${team.id}`, headers: auth(alice.token), payload: { confirm: '交付一部' } })).statusCode, 403);

  // bob (editor) has no admin access at all
  assert.equal((await app.inject({ url: '/api/v1/admin/teams', headers: auth(bob.token) })).statusCode, 403);
  assert.equal((await app.inject({ url: '/api/v1/admin/accounts', headers: auth(bob.token) })).statusCode, 403);
  // and the other admin APIs stay system-admin only
  assert.equal((await app.inject({ url: '/api/v1/admin/users', headers: auth(alice.token) })).statusCode, 403);

  // last team admin is protected (even against a system admin)
  const lastAdmin = await app.inject({ method: 'DELETE', url: `/api/v1/admin/teams/${team.id}/members/${alice.id}`, headers: auth(admin) });
  assert.equal(lastAdmin.json().error.code, 'last_admin');
  await app.inject({ method: 'PATCH', url: `/api/v1/admin/teams/${team.id}/members/${bob.id}`, headers: auth(admin), payload: { role: 'admin' } });
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/v1/admin/teams/${team.id}/members/${alice.id}`, headers: auth(admin) })).statusCode, 200);
  assert.equal((await app.inject({ url: `/api/v1/teams/${team.id}`, headers: auth(alice.token) })).statusCode, 403, 'removed member loses access at once');
});

test('archive / delete a project and a team', async () => {
  const { app, admin, alice, bob, team, add } = await world();
  await add(alice, 'admin');
  await add(bob, 'viewer');
  const pid = (await app.inject({ method: 'POST', url: `/api/v1/teams/${team.id}/projects`, headers: auth(alice.token), payload: { code: 'P1', name: 'P', items: baseItems() } })).json().id;
  const seen = async () => (await app.inject({ url: `/api/v1/teams/${team.id}`, headers: auth(bob.token) })).json().projects.length;
  assert.equal(await seen(), 1);

  // 下架: hidden from clients, still in the admin list, and its code can't be reused while archived
  await app.inject({ method: 'PATCH', url: `/api/v1/admin/teams/${team.id}/projects/${pid}`, headers: auth(alice.token), payload: { archived: true } });
  assert.equal(await seen(), 0);
  assert.equal((await app.inject({ url: `/api/v1/teams/${team.id}/projects/${pid}`, headers: auth(bob.token) })).statusCode, 404);
  assert.equal((await app.inject({ url: `/api/v1/admin/teams/${team.id}`, headers: auth(admin) })).json().projects[0].archived, true);
  assert.match((await app.inject({ method: 'POST', url: `/api/v1/teams/${team.id}/projects`, headers: auth(alice.token), payload: { code: 'P1', name: 'x', items: [] } })).json().error.message, /已下架/);
  await app.inject({ method: 'PATCH', url: `/api/v1/admin/teams/${team.id}/projects/${pid}`, headers: auth(alice.token), payload: { archived: false } });
  assert.equal(await seen(), 1);

  // delete needs the exact code, and moves the project to the bin
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/v1/admin/teams/${team.id}/projects/${pid}`, headers: auth(alice.token), payload: { confirm: 'P2' } })).json().error.code, 'confirm_mismatch');
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/v1/admin/teams/${team.id}/projects/${pid}`, headers: auth(alice.token), payload: { confirm: 'p1' } })).json().inBin, true);
  assert.equal(await seen(), 0);

  // archived team disappears for clients; deleting needs the exact name and a system admin
  await app.inject({ method: 'PATCH', url: `/api/v1/admin/teams/${team.id}`, headers: auth(admin), payload: { archived: true } });
  assert.deepEqual((await app.inject({ url: '/api/v1/teams', headers: auth(bob.token) })).json(), []);
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/v1/admin/teams/${team.id}`, headers: auth(admin), payload: { confirm: '交付二部' } })).json().error.code, 'confirm_mismatch');
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/v1/admin/teams/${team.id}`, headers: auth(admin), payload: { confirm: '交付一部' } })).statusCode, 200);
});

test('回收站: delete is recoverable; members see it as deleted; re-upload and restore cannot clash', async () => {
  const { app, db, admin, alice, bob, team, add } = await world();
  await add(alice, 'admin');
  await add(bob, 'editor', { canUpload: true });
  const T = `/api/v1/admin/teams/${team.id}/projects`;
  const pid = (await app.inject({ method: 'POST', url: `/api/v1/teams/${team.id}/projects`, headers: auth(alice.token), payload: { code: 'P1', name: 'P', items: baseItems() } })).json().id;
  const del = await app.inject({ method: 'DELETE', url: `${T}/${pid}`, headers: auth(admin), payload: { confirm: 'P1' } });
  assert.equal(del.json().inBin, true);
  // Rows and ciphertext are still there.
  assert.equal((await db.query('SELECT 1 FROM team_secrets WHERE project_id = $1', [pid])).rows.length, 1);
  // A member: not in the list, cannot download, but is told it was deleted (id only).
  const d = (await app.inject({ url: `/api/v1/teams/${team.id}`, headers: auth(bob.token) })).json();
  assert.equal(d.projects.length, 0);
  assert.deepEqual(d.deleted, [pid]);
  assert.equal((await app.inject({ url: `/api/v1/teams/${team.id}/projects/${pid}`, headers: auth(bob.token) })).statusCode, 404);
  // Admin sees it in the bin.
  const binned = (await app.inject({ url: `/api/v1/admin/teams/${team.id}`, headers: auth(admin) })).json().projects[0];
  assert.ok(binned.deletedAt);
  assert.equal(binned.deletedBy, 'admin');
  // Deleting again / purging something not in the bin are refused.
  assert.equal((await app.inject({ method: 'DELETE', url: `${T}/${pid}`, headers: auth(admin), payload: { confirm: 'P1' } })).json().error.code, 'in_bin');
  // Restore: visible again with its passwords.
  assert.equal((await app.inject({ method: 'POST', url: `${T}/${pid}/restore`, headers: auth(admin) })).statusCode, 200);
  const back = (await app.inject({ url: `/api/v1/teams/${team.id}/projects/${pid}`, headers: auth(bob.token) })).json();
  assert.equal(back.secrets[0].data, 'Prod-Pass-9f3!');
  assert.equal((await app.inject({ method: 'POST', url: `${T}/${pid}/purge`, headers: auth(admin), payload: { confirm: 'P1' } })).json().error.code, 'not_in_bin');

  // Delete again, then a member re-uploads under the same code: allowed.
  await app.inject({ method: 'DELETE', url: `${T}/${pid}`, headers: auth(admin), payload: { confirm: 'P1' } });
  const re = await app.inject({ method: 'POST', url: `/api/v1/teams/${team.id}/projects`, headers: auth(bob.token), payload: { code: 'P1', name: 'P（重新上传）', items: baseItems() } });
  assert.equal(re.statusCode, 200, re.body);
  // Now restoring the binned one would duplicate the code: refused with a clear reason.
  const r2 = await app.inject({ method: 'POST', url: `${T}/${pid}/restore`, headers: auth(admin) });
  assert.equal(r2.json().error.code, 'code_taken');
  assert.match(r2.json().error.message, /重新上传/);
  // Purge needs the code, and removes it for real.
  assert.equal((await app.inject({ method: 'POST', url: `${T}/${pid}/purge`, headers: auth(admin), payload: { confirm: 'X' } })).json().error.code, 'confirm_mismatch');
  assert.equal((await app.inject({ method: 'POST', url: `${T}/${pid}/purge`, headers: auth(admin), payload: { confirm: 'p1' } })).statusCode, 200);
  assert.equal((await db.query('SELECT 1 FROM team_projects WHERE id = $1', [pid])).rows.length, 0);
  assert.equal((await db.query('SELECT 1 FROM team_secrets WHERE project_id = $1', [pid])).rows.length, 0);
  const log = (await app.inject({ url: `/api/v1/admin/teams/${team.id}/log`, headers: auth(admin) })).json().log.map((l: any) => l.action);
  for (const a of ['project.delete', 'project.undelete', 'project.purge']) assert.ok(log.includes(a), a);
  // A non-admin member can't do any of it.
  assert.equal((await app.inject({ method: 'POST', url: `${T}/${re.json().id}/restore`, headers: auth(bob.token) })).statusCode, 403);
});

test('sync: pull / push / conflict resolution / revisions; secrets travel as plaintext, rest as before', async () => {
  const { app, alice, bob, team, add } = await world();
  await add(alice, 'admin');
  await add(bob, 'editor');
  const pid = (await app.inject({ method: 'POST', url: `/api/v1/teams/${team.id}/projects`, headers: auth(alice.token), payload: { code: 'P1', name: 'P', items: baseItems() } })).json().id;
  const T = `/api/v1/teams/${team.id}/projects/${pid}`;

  // Alice changes the db port and the app password, and commits (revision 1 -> 2).
  const aliceItems = baseItems().map((i) => (i.key === 'c-db' ? { ...i, data: { ...(i.data as object), port: 13306 }, dirty: true }
    : i.key === 'conn:c-app:password' ? { ...i, data: 'New-Pass-2', dirty: true } : i));
  const preview = (await app.inject({ method: 'POST', url: `${T}/sync`, headers: auth(alice.token), payload: { base: 1, items: aliceItems } })).json();
  assert.deepEqual(preview.push.map((c: any) => c.key).sort(), ['c-db', 'conn:c-app:password']);
  assert.equal(preview.push.find((c: any) => c.kind === 'secret').data, undefined, 'preview never echoes secret values');
  const c1 = (await app.inject({ method: 'POST', url: `${T}/commit`, headers: auth(alice.token), payload: { base: 1, items: aliceItems, prodConfirmed: true } })).json();
  assert.deepEqual([c1.revision, c1.pushed], [2, 2]);

  // Bob is still at 1: the commit (with nothing of his own) pulls both, and the password arrives decrypted.
  const c2 = (await app.inject({ method: 'POST', url: `${T}/commit`, headers: auth(bob.token), payload: { base: 1, items: baseItems() } })).json();
  assert.deepEqual(c2.pull.map((c: any) => c.key).sort(), ['c-db', 'conn:c-app:password']);
  assert.equal(c2.pull.find((c: any) => c.kind === 'secret').data, 'New-Pass-2');
  assert.equal(c2.pull.find((c: any) => c.key === 'c-db').updatedBy, 'alice');

  // Both change c-app host -> conflict; commit refused until resolved; prod change needs confirmation.
  const bobItems = baseItems().map((i) => (i.key === 'c-app' ? { ...i, data: { ...(i.data as object), host: '10.8.1.22' }, dirty: true } : i));
  const alice2 = baseItems().map((i) => (i.key === 'c-app' ? { ...i, data: { ...(i.data as object), host: '10.8.1.23' }, dirty: true } : i));
  await app.inject({ method: 'POST', url: `${T}/commit`, headers: auth(alice.token), payload: { base: 2, items: alice2, prodConfirmed: true } });
  const s3 = (await app.inject({ method: 'POST', url: `${T}/sync`, headers: auth(bob.token), payload: { base: 2, items: bobItems } })).json();
  assert.equal((s3.conflicts.find((c: any) => c.key === 'c-app').theirs as any).host, '10.8.1.23');
  assert.equal((await app.inject({ method: 'POST', url: `${T}/commit`, headers: auth(bob.token), payload: { base: 2, items: bobItems } })).json().error.code, 'conflicts');
  const res = { 'conn:c-app': 'mine' };
  assert.equal((await app.inject({ method: 'POST', url: `${T}/commit`, headers: auth(bob.token), payload: { base: 2, items: bobItems, resolutions: res } })).json().error.code, 'prod_confirm');
  assert.equal((await app.inject({ method: 'POST', url: `${T}/commit`, headers: auth(bob.token), payload: { base: 2, items: bobItems, resolutions: res, prodConfirmed: true } })).json().pushed, 1);
  const full = (await app.inject({ url: T, headers: auth(bob.token) })).json();
  assert.equal((full.items.find((i: any) => i.key === 'c-app').data as any).host, '10.8.1.22');
  assert.equal(full.secrets[0].data, 'New-Pass-2');

  // Two members committing at the same moment never share a revision.
  const rev = full.revision;
  const aEdit = baseItems().map((i) => (i.key === 'c-db' ? { ...i, data: { ...(i.data as object), port: 3307 }, dirty: true } : i));
  const bEdit = baseItems().concat([{ ...item('conn', 'c-new', { name: 'redis', type: 'redis', host: '10.8.1.40', port: 6379, envKey: 'env-test', envKind: 'test' }), dirty: true } as any]);
  const [ra, rb] = await Promise.all([
    app.inject({ method: 'POST', url: `${T}/commit`, headers: auth(alice.token), payload: { base: rev, items: aEdit, prodConfirmed: true } }),
    app.inject({ method: 'POST', url: `${T}/commit`, headers: auth(bob.token), payload: { base: rev, items: bEdit, prodConfirmed: true } }),
  ]);
  const ok = [ra, rb].filter((r) => r.statusCode === 200);
  assert.ok(ok.length >= 1, `at least one commit succeeds: ${[ra, rb].map((r) => r.statusCode)}`);
  assert.equal(new Set(ok.map((r) => r.json().revision)).size, ok.length, 'two commits never share a revision');
});

test('viewer: read only, local edits blocked with a clear message', async () => {
  const { app, alice, bob, team, add } = await world();
  await add(alice, 'admin');
  await add(bob, 'viewer');
  const pid = (await app.inject({ method: 'POST', url: `/api/v1/teams/${team.id}/projects`, headers: auth(alice.token), payload: { code: 'P1', name: 'P', items: baseItems() } })).json().id;
  const mine = baseItems().map((i) => (i.key === 'c-db' ? { ...i, data: { ...(i.data as object), port: 1 }, dirty: true } : i));
  const sync = (await app.inject({ method: 'POST', url: `/api/v1/teams/${team.id}/projects/${pid}/sync`, headers: auth(bob.token), payload: { base: 1, items: mine } })).json();
  assert.equal(sync.canWrite, false);
  assert.deepEqual(sync.blocked.map((c: any) => c.key), ['c-db']);
  const c = await app.inject({ method: 'POST', url: `/api/v1/teams/${team.id}/projects/${pid}/commit`, headers: auth(bob.token), payload: { base: 1, items: mine } });
  assert.equal(c.statusCode, 403);
  assert.match(c.json().error.message, /只读/);
});

test('team log + secret access are visible to the team admin, and carry no secret values', async () => {
  const { app, admin, alice, bob, team, add } = await world();
  await add(alice, 'admin');
  await add(bob, 'viewer', { canExport: true });
  const pid = (await app.inject({ method: 'POST', url: `/api/v1/teams/${team.id}/projects`, headers: auth(alice.token), payload: { code: 'P1', name: 'P', items: baseItems() } })).json().id;
  await app.inject({ url: `/api/v1/teams/${team.id}/projects/${pid}`, headers: auth(bob.token) });
  await app.inject({ method: 'POST', url: `/api/v1/teams/${team.id}/projects/${pid}/export`, headers: auth(bob.token), payload: { secrets: 1 } });
  await app.inject({ method: 'PATCH', url: `/api/v1/admin/teams/${team.id}/members/${bob.id}`, headers: auth(admin), payload: { canExport: false } });

  const r = (await app.inject({ url: `/api/v1/admin/teams/${team.id}/log`, headers: auth(alice.token) })).json();
  const actions = r.log.map((l: any) => l.action);
  for (const a of ['team.create', 'member.add', 'project.share', 'project.export', 'member.update']) assert.ok(actions.includes(a), a);
  const upd = r.log.find((l: any) => l.action === 'member.update');
  assert.deepEqual([upd.actor, upd.detail.user, upd.detail.from.canExport, upd.detail.to.canExport], ['admin', 'bob', true, false]);
  assert.deepEqual(r.access.map((a: any) => [a.user, a.action]), [['bob', 'export'], ['bob', 'download']]);
  assert.ok(!JSON.stringify(r).includes('Prod-Pass-9f3!'), 'no secret values in logs');
  // last sync time is shown in the member list
  const det = (await app.inject({ url: `/api/v1/admin/teams/${team.id}`, headers: auth(admin) })).json();
  assert.ok(det.members.find((m: any) => m.username === 'bob').lastSync);
  assert.equal(det.projects[0].sharedBy, 'alice');
  assert.equal(det.projects[0].secrets, 1);
  assert.equal(det.projects[0].conns, 2);
});

test('input validation: unknown kinds, oversized items, bad codes, non-string secrets', async () => {
  const { app, alice, team, add } = await world();
  await add(alice, 'admin');
  const share = (p: any) => app.inject({ method: 'POST', url: `/api/v1/teams/${team.id}/projects`, headers: auth(alice.token), payload: p });
  assert.match((await share({ code: '智慧', name: 'x', items: [] })).json().error.message, /编号格式/);
  assert.match((await share({ code: 'P1', name: 'x', items: [{ kind: 'evil', key: 'k', data: 1 }] })).json().error.message, /类型不认识/);
  assert.match((await share({ code: 'P1', name: 'x', items: [{ kind: 'conn', key: '', data: 1 }] })).json().error.message, /key 不合法/);
  assert.match((await share({ code: 'P1', name: 'x', items: [{ kind: 'secret', key: 'k', data: 'x'.repeat(300_000) }] })).json().error.message, /内容过大/);
  assert.match((await share({ code: 'P1', name: 'x', items: [{ kind: 'secret', key: 'k', data: { a: 1 } }] })).json().error.message, /必须是字符串/);
  assert.equal((await share({ code: 'P1', name: '', items: [] })).statusCode, 400);
  assert.equal((await app.inject({ url: `/api/v1/teams/${team.id}/projects/not-a-uuid`, headers: auth(alice.token) })).statusCode, 404);
  assert.equal((await app.inject({ url: '/api/v1/teams/00000000-0000-0000-0000-000000000000', headers: auth(alice.token) })).statusCode, 403);
  assert.equal((await app.inject({ url: '/api/v1/teams/xx', headers: auth(alice.token) })).statusCode, 404);
});
