import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { setup, auth } from './helpers.js';
import { hashPassword } from '../src/auth.js';

const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');

async function withUsers() {
  const s = await setup();
  const admin = await s.loginAs();
  const mk = async (name: string) => {
    const id = crypto.randomUUID();
    await s.db.query(`INSERT INTO users(id, username, password_hash, role) VALUES ($1,$2,$3,'member')`, [id, name, await hashPassword('Member-pass-123')]);
    return { id, token: await s.loginAs(name, 'Member-pass-123') };
  };
  const alice = await mk('alice'), bob = await mk('bob');
  const team = crypto.randomUUID();
  await s.db.query(`INSERT INTO teams(id, name) VALUES ($1,'交付一组')`, [team]);
  await s.db.query(`INSERT INTO team_members(team_id, user_id, role) VALUES ($1,$2,'editor')`, [team, alice.id]);
  return { ...s, admin, alice, bob, team };
}

async function uploadFile(app: any, token: string, pkgId: string, version: string, body: Buffer, chunk = 7) {
  const c = await app.inject({ method: 'POST', url: `/api/v1/admin/packages/${pkgId}/versions`, headers: auth(token), payload: { version, fileName: `pkg-${version}.tar.gz`, size: body.length } });
  assert.equal(c.statusCode, 200, c.body);
  const vid = c.json().id;
  for (let off = c.json().received; off < body.length; off += chunk) {
    const r = await app.inject({ method: 'PUT', url: `/api/v1/admin/package-versions/${vid}/chunk?offset=${off}`, headers: { ...auth(token), 'content-type': 'application/octet-stream' }, payload: body.subarray(off, off + chunk) });
    assert.equal(r.statusCode, 200, r.body);
  }
  const f = await app.inject({ method: 'POST', url: `/api/v1/admin/package-versions/${vid}/finish`, headers: auth(token), payload: { sha256: sha(body) } });
  assert.equal(f.statusCode, 200, f.body);
  return vid as string;
}

test('admin creates a package, uploads in chunks, a member sees and downloads it with the right sha256', async () => {
  const { app, admin, bob } = await withUsers();
  const p = await app.inject({ method: 'POST', url: '/api/v1/admin/packages', headers: auth(admin), payload: { name: 'Wireshark', category: 'pc', archs: ['win'], description: '抓包' } });
  assert.equal(p.statusCode, 200, p.body);
  const body = crypto.randomBytes(50);
  const vid = await uploadFile(app, admin, p.json().id, '4.4.2', body);
  const list = await app.inject({ method: 'GET', url: '/api/v1/packages', headers: auth(bob.token) });
  const w = list.json().packages.find((x: any) => x.name === 'Wireshark');
  assert.equal(w.version.version, '4.4.2');
  assert.equal(w.version.sha256, sha(body));
  assert.equal(w.version.size, 50);
  const dl = await app.inject({ method: 'GET', url: `/api/v1/packages/${vid}/file/pkg-4.4.2.tar.gz`, headers: auth(bob.token) });
  assert.equal(dl.statusCode, 200);
  assert.equal(sha(dl.rawPayload), sha(body));
  // Resume: Range from the middle.
  const part = await app.inject({ method: 'GET', url: `/api/v1/packages/${vid}/file/pkg-4.4.2.tar.gz`, headers: { ...auth(bob.token), range: 'bytes=20-' } });
  assert.equal(part.statusCode, 206);
  assert.ok(part.rawPayload.equals(body.subarray(20)));
});

test('downloading needs a signed-in account; members cannot manage packages', async () => {
  const { app, admin, bob } = await withUsers();
  assert.equal((await app.inject({ method: 'GET', url: '/api/v1/packages' })).statusCode, 401);
  const r = await app.inject({ method: 'POST', url: '/api/v1/admin/packages', headers: auth(bob.token), payload: { name: 'x', category: 'pc' } });
  assert.equal(r.statusCode, 403);
  const p = await app.inject({ method: 'POST', url: '/api/v1/admin/packages', headers: auth(admin), payload: { name: '7-Zip', category: 'pc', archs: ['win'] } });
  const vid = await uploadFile(app, admin, p.json().id, '24.09', Buffer.from('7zip-installer'));
  assert.equal((await app.inject({ method: 'GET', url: `/api/v1/packages/${vid}/file/pkg-24.09.tar.gz` })).statusCode, 401);
});

test('team-only packages are visible to that team only (and to admins)', async () => {
  const { app, admin, alice, bob, team } = await withUsers();
  const p = await app.inject({ method: 'POST', url: '/api/v1/admin/packages', headers: auth(admin), payload: { name: 'AISS 2.3.0 安装包', category: 'server', archs: ['aarch64'], teamIds: [team] } });
  const vid = await uploadFile(app, admin, p.json().id, '2.3.0', Buffer.from('aiss'));
  const names = async (t: string) => (await app.inject({ method: 'GET', url: '/api/v1/packages', headers: auth(t) })).json().packages.map((x: any) => x.name);
  assert.ok((await names(alice.token)).includes('AISS 2.3.0 安装包'));
  assert.ok(!(await names(bob.token)).includes('AISS 2.3.0 安装包'));
  assert.ok((await names(admin)).includes('AISS 2.3.0 安装包'));
  assert.equal((await app.inject({ method: 'GET', url: `/api/v1/packages/${vid}/file/pkg-2.3.0.tar.gz`, headers: auth(bob.token) })).statusCode, 404, 'not downloadable by guessing the id');
});

test('chunked upload: wrong offset refused, an interrupted upload resumes, a bad checksum is wiped', async () => {
  const { app, admin } = await withUsers();
  const p = await app.inject({ method: 'POST', url: '/api/v1/admin/packages', headers: auth(admin), payload: { name: 'k3s', category: 'server', archs: ['aarch64'] } });
  const body = crypto.randomBytes(30);
  const c = await app.inject({ method: 'POST', url: `/api/v1/admin/packages/${p.json().id}/versions`, headers: auth(admin), payload: { version: '1.31.4', fileName: 'k3s.tar.gz', size: 30 } });
  const vid = c.json().id;
  const put = (off: number, b: Buffer) => app.inject({ method: 'PUT', url: `/api/v1/admin/package-versions/${vid}/chunk?offset=${off}`, headers: { ...auth(admin), 'content-type': 'application/octet-stream' }, payload: b });
  assert.equal((await put(0, body.subarray(0, 10))).statusCode, 200);
  assert.equal((await put(5, body.subarray(5, 15))).statusCode, 409, 'overlapping chunk refused');
  // "Reconnect": asking for the same version again returns where to continue.
  const again = await app.inject({ method: 'POST', url: `/api/v1/admin/packages/${p.json().id}/versions`, headers: auth(admin), payload: { version: '1.31.4', fileName: 'k3s.tar.gz', size: 30 } });
  assert.equal(again.json().id, vid);
  assert.equal(again.json().received, 10);
  assert.equal((await app.inject({ method: 'POST', url: `/api/v1/admin/package-versions/${vid}/finish`, headers: auth(admin), payload: {} })).statusCode, 409, 'cannot finish early');
  await put(10, body.subarray(10));
  const bad = await app.inject({ method: 'POST', url: `/api/v1/admin/package-versions/${vid}/finish`, headers: auth(admin), payload: { sha256: '0'.repeat(64) } });
  assert.equal(bad.statusCode, 400);
  const st = (await app.inject({ method: 'GET', url: '/api/v1/admin/packages', headers: auth(admin) })).json().packages[0].versions[0];
  assert.equal(st.received, 0, 'corrupted upload cleared, start again');
  assert.equal(st.status, 'uploading');
  // Too much data for the declared size.
  await put(0, body);
  assert.equal((await put(30, Buffer.from('x'))).statusCode, 413);
});

test('withdrawn package / version is hidden from clients; newest ready version wins', async () => {
  const { app, admin, bob } = await withUsers();
  const p = (await app.inject({ method: 'POST', url: '/api/v1/admin/packages', headers: auth(admin), payload: { name: 'Notepad++', category: 'pc', archs: ['win'] } })).json();
  await uploadFile(app, admin, p.id, '8.6.9', Buffer.from('old'));
  await new Promise((r) => setTimeout(r, 15));
  const v2 = await uploadFile(app, admin, p.id, '8.7.4', Buffer.from('new'));
  const ver = async () => (await app.inject({ method: 'GET', url: '/api/v1/packages', headers: auth(bob.token) })).json().packages.find((x: any) => x.name === 'Notepad++')?.version?.version;
  assert.equal(await ver(), '8.7.4');
  await app.inject({ method: 'PATCH', url: `/api/v1/admin/package-versions/${v2}`, headers: auth(admin), payload: { status: 'withdrawn' } });
  assert.equal(await ver(), '8.6.9', 'falls back to the previous version');
  await app.inject({ method: 'PATCH', url: `/api/v1/admin/packages/${p.id}`, headers: auth(admin), payload: { withdrawn: true } });
  assert.equal(await ver(), undefined);
});

test('external links: need a url, no versions; duplicate names refused; release token can manage packages', async () => {
  const { app, admin, db } = await withUsers();
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/admin/packages', headers: auth(admin), payload: { name: 'Docker', category: 'link' } })).statusCode, 400);
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/admin/packages', headers: auth(admin), payload: { name: 'Docker', category: 'link', url: 'javascript:alert(1)' } })).statusCode, 400);
  const l = await app.inject({ method: 'POST', url: '/api/v1/admin/packages', headers: auth(admin), payload: { name: 'Docker', category: 'link', url: 'https://download.docker.com/linux/static/stable/' } });
  assert.equal(l.statusCode, 200);
  assert.equal((await app.inject({ method: 'POST', url: `/api/v1/admin/packages/${l.json().id}/versions`, headers: auth(admin), payload: { version: '1', fileName: 'a.tgz', size: 1 } })).statusCode, 400);
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/admin/packages', headers: auth(admin), payload: { name: 'docker', category: 'pc' } })).statusCode, 409, 'names are unique, case-insensitive');
  // A publish token (release:publish) can upload packages from the command line.
  const { sha256: h, newToken } = await import('../src/auth.js');
  const tok = newToken('sdt');
  await db.query(`INSERT INTO api_tokens(id, name, token_hash, scopes) VALUES ($1,'ci',$2,'{release:publish}')`, [crypto.randomUUID(), h(tok)]);
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/admin/packages', headers: auth(tok), payload: { name: 'JDK 17', category: 'pc', archs: ['win'] } })).statusCode, 200);
  // Path / name checks.
  const p = (await app.inject({ method: 'GET', url: '/api/v1/admin/packages', headers: auth(admin) })).json().packages.find((x: any) => x.name === 'JDK 17');
  assert.equal((await app.inject({ method: 'POST', url: `/api/v1/admin/packages/${p.id}/versions`, headers: auth(admin), payload: { version: '17', fileName: '../../etc/passwd', size: 5 } })).statusCode, 400);
});
