import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { auth, dev, release, setup } from './helpers.js';

process.env.NODE_ENV = 'test';

test('auth: login, me, wrong password, lockout, logout', async () => {
  const { app, loginAs } = await setup();
  const t = await loginAs();
  assert.match(t, /^sds_/);
  const me = await app.inject({ url: '/api/v1/auth/me', headers: auth(t) });
  assert.equal(me.json().username, 'admin');
  assert.equal((await app.inject({ url: '/api/v1/admin/releases' })).statusCode, 401);
  assert.equal((await app.inject({ url: '/api/v1/admin/releases', headers: auth('sds_forged') })).statusCode, 401);
  const wrong = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username: 'admin', password: 'nope' } });
  assert.equal(wrong.statusCode, 401);
  assert.equal(wrong.json().error.message, '用户名或密码不对');
  // Unknown user gets the same answer.
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username: 'ghost', password: 'nope' } })).json().error.code, 'bad_credentials');
  for (let i = 0; i < 3; i++) await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username: 'admin', password: 'nope' } });
  const locked = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username: 'admin', password: 'nope' } });
  assert.equal(locked.statusCode, 423);
  // Even the right password is refused while locked.
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username: 'admin', password: 'Admin-pass-123' } })).statusCode, 423);
  // Existing session still works; logout ends it.
  await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: auth(t) });
  assert.equal((await app.inject({ url: '/api/v1/auth/me', headers: auth(t) })).statusCode, 401);
});

test('release lifecycle: draft -> upload -> publish -> check -> latest.yml -> download', async () => {
  const { app, loginAs } = await setup();
  const t = await loginAs();
  const bytes = crypto.randomBytes(50_000);
  const id = await release(app, t, '0.21.0', { bytes, portable: true });
  const sha = crypto.createHash('sha512').update(bytes).digest('base64');

  const chk = await app.inject({ url: `/api/v1/update/check?version=0.20.0&device=${dev(1)}` });
  const j = chk.json();
  assert.equal(j.update, true);
  assert.equal(j.version, '0.21.0');
  assert.equal(j.notes, '说明 0.21.0');
  assert.equal(j.file.sha512, sha);
  assert.equal(j.file.size, bytes.length);
  assert.match(j.file.url, /^https:\/\/upd\.example\.com\/files\/[0-9a-f-]{36}\/ShellDeck%20Setup%200\.21\.0\.exe$/);
  // Portable clients get the portable exe.
  const port = (await app.inject({ url: `/api/v1/update/check?version=0.20.0&portable=1&device=${dev(1)}` })).json();
  assert.match(port.file.name, /portable/);
  // Up to date.
  assert.equal((await app.inject({ url: `/api/v1/update/check?version=0.21.0` })).json().update, false);
  assert.equal((await app.inject({ url: `/api/v1/update/check?version=garbage` })).statusCode, 400);

  // electron-updater feed.
  const yml = await app.inject({ url: `/update/win-x64/stable/latest.yml?device=${dev(1)}`, headers: { 'x-client-version': '0.20.0' } });
  assert.equal(yml.statusCode, 200);
  assert.match(yml.body, /^version: "0\.21\.0"$/m);
  assert.ok(yml.body.includes(`sha512: "${sha}"`));
  assert.match(yml.body, /size: 50000/);

  // Download: full, single range, multi range.
  const url = new URL(j.file.url).pathname;
  const full = await app.inject({ url });
  assert.equal(full.statusCode, 200);
  assert.ok(full.rawPayload.equals(bytes));
  assert.equal(full.headers['accept-ranges'], 'bytes');
  const part = await app.inject({ url, headers: { range: 'bytes=100-199' } });
  assert.equal(part.statusCode, 206);
  assert.equal(part.headers['content-range'], `bytes 100-199/${bytes.length}`);
  assert.ok(part.rawPayload.equals(bytes.subarray(100, 200)));
  const multi = await app.inject({ url, headers: { range: 'bytes=0-9,1000-1009' } });
  assert.equal(multi.statusCode, 206);
  assert.match(String(multi.headers['content-type']), /^multipart\/byteranges; boundary=/);
  assert.ok(multi.rawPayload.includes(bytes.subarray(1000, 1010)));
  assert.equal((await app.inject({ url, headers: { range: 'bytes=999999-' } })).statusCode, 416);
  // Wrong name for the id -> 404 (ids aren't enumerable through names).
  assert.equal((await app.inject({ url: url.replace('ShellDeck', 'Other') })).statusCode, 404);

  // Withdraw: no longer offered or downloadable.
  await app.inject({ method: 'PATCH', url: `/api/v1/admin/releases/${id}`, headers: auth(t), payload: { status: 'withdrawn' } });
  assert.equal((await app.inject({ url: `/api/v1/update/check?version=0.20.0` })).json().update, false);
  assert.equal((await app.inject({ url })).statusCode, 404);
});

test('publish guards: needs installer, no re-upload after publish, duplicate version, bad names, size limit, checksum', async () => {
  const { app, loginAs } = await setup();
  const t = await loginAs();
  const c = await app.inject({ method: 'POST', url: '/api/v1/admin/releases', headers: auth(t), payload: { version: '0.21.0' } });
  const id = c.json().id;
  const pub = await app.inject({ method: 'POST', url: `/api/v1/admin/releases/${id}/publish`, headers: auth(t), payload: {} });
  assert.equal(pub.json().error.code, 'missing_installer');
  const put = (q: string, body: Buffer, extra: Record<string, string> = {}) => app.inject({ method: 'PUT', url: `/api/v1/admin/releases/${id}/files?${q}`, headers: { ...auth(t), 'content-type': 'application/octet-stream', ...extra }, payload: body });
  assert.equal((await put('kind=nsis&name=..%2Fevil.exe', Buffer.from('x'))).statusCode, 400);
  assert.equal((await put('kind=nsis&name=setup.bat', Buffer.from('x'))).statusCode, 400);
  assert.equal((await put('kind=other&name=a.exe', Buffer.from('x'))).statusCode, 400);
  const big = await put('kind=nsis&name=a.exe', Buffer.alloc(6 * 1024 * 1024));
  assert.equal(big.statusCode, 413);
  const badSum = await put('kind=nsis&name=a.exe&sha512=AAAA', Buffer.from('abc'));
  assert.equal(badSum.json().error.code, 'checksum');
  assert.equal((await put('kind=nsis&name=a.exe', Buffer.from('abc'))).statusCode, 200);
  assert.equal((await app.inject({ method: 'POST', url: `/api/v1/admin/releases/${id}/publish`, headers: auth(t), payload: {} })).statusCode, 200);
  assert.equal((await put('kind=nsis&name=a.exe', Buffer.from('changed'))).json().error.code, 'not_draft');
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/admin/releases', headers: auth(t), payload: { version: '0.21.0' } })).statusCode, 409);
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/admin/releases', headers: auth(t), payload: { version: 'v0.22' } })).statusCode, 400);
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/admin/releases', headers: auth(t), payload: { version: '0.22.0', minVersion: '0.23.0' } })).statusCode, 400);
  // Published releases can't be deleted, only withdrawn.
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/v1/admin/releases/${id}`, headers: auth(t) })).json().error.code, 'not_draft');
});

test('rollout and forced update through the API', async () => {
  const { app, loginAs } = await setup();
  const t = await loginAs();
  await release(app, t, '0.21.0');
  const id22 = await release(app, t, '0.22.0', { rollout: 20 });
  const got = await Promise.all(Array.from({ length: 200 }, (_, i) => app.inject({ url: `/api/v1/update/check?version=0.21.0&device=${dev(i)}` }).then((r) => r.json().update)));
  const n = got.filter(Boolean).length;
  assert.ok(n > 20 && n < 65, `~20% of 200 got the update: ${n}`);
  // Raise to 100%.
  await app.inject({ method: 'PATCH', url: `/api/v1/admin/releases/${id22}`, headers: auth(t), payload: { rollout: 100 } });
  assert.equal((await app.inject({ url: `/api/v1/update/check?version=0.21.0&device=${dev(999)}` })).json().version, '0.22.0');
  // Forced: 0.23.0 requires >= 0.23.0, at 0% rollout it still reaches old clients.
  await release(app, t, '0.23.0', { rollout: 0, minVersion: '0.23.0' });
  const f = (await app.inject({ url: `/api/v1/update/check?version=0.21.0&device=${dev(5)}` })).json();
  assert.equal(f.mandatory, true);
  assert.equal(f.version, '0.23.0');
  const yml = await app.inject({ url: `/update/win-x64/stable/latest.yml?device=${dev(5)}`, headers: { 'x-client-version': '0.21.0' } });
  assert.match(yml.body, /mandatory: true/);
  // Pause it: back to 0.22.0 and not mandatory.
  const id23 = (await app.inject({ url: '/api/v1/admin/releases', headers: auth(t) })).json().find((r: any) => r.version === '0.23.0').id;
  await app.inject({ method: 'PATCH', url: `/api/v1/admin/releases/${id23}`, headers: auth(t), payload: { status: 'paused' } });
  const after = (await app.inject({ url: `/api/v1/update/check?version=0.21.0&device=${dev(5)}` })).json();
  assert.equal(after.mandatory, false);
  assert.equal(after.version, '0.22.0');
  // Bad status transition.
  assert.equal((await app.inject({ method: 'PATCH', url: `/api/v1/admin/releases/${id23}`, headers: auth(t), payload: { status: 'draft' } })).statusCode, 409);
});

test('beta channel and electron-updater feed when up to date', async () => {
  const { app, loginAs } = await setup();
  const t = await loginAs();
  await release(app, t, '0.21.0');
  await release(app, t, '0.22.0-beta.1', { channel: 'beta' });
  assert.equal((await app.inject({ url: '/api/v1/update/check?version=0.21.0' })).json().update, false);
  assert.equal((await app.inject({ url: '/api/v1/update/check?version=0.21.0&channel=beta' })).json().version, '0.22.0-beta.1');
  // Up to date: feed returns the client's own version so the updater says "no update".
  const yml = await app.inject({ url: '/update/win-x64/stable/latest.yml', headers: { 'x-client-version': '0.21.0' } });
  assert.match(yml.body, /^version: "0\.21\.0"$/m);
  assert.equal((await app.inject({ url: '/update/win-x64/stable/../../etc/passwd' })).statusCode, 404);
  assert.equal((await app.inject({ url: '/update/linux/stable/latest.yml' })).statusCode, 404);
});

test('publish token: can publish, cannot manage users or read stats; revocable', async () => {
  const { app, loginAs } = await setup();
  const t = await loginAs();
  const tok = (await app.inject({ method: 'POST', url: '/api/v1/admin/tokens', headers: auth(t), payload: { name: 'ci' } })).json();
  assert.match(tok.token, /^sdt_/);
  await release(app, tok.token, '0.21.0');
  assert.equal((await app.inject({ url: '/api/v1/admin/users', headers: auth(tok.token) })).statusCode, 403);
  assert.equal((await app.inject({ url: '/api/v1/admin/stats', headers: auth(tok.token) })).statusCode, 403);
  assert.equal((await app.inject({ method: 'PATCH', url: `/api/v1/admin/releases/${crypto.randomUUID()}`, headers: auth(tok.token), payload: { rollout: 1 } })).statusCode, 403);
  // Listing never returns token values.
  const list = (await app.inject({ url: '/api/v1/admin/tokens', headers: auth(t) })).body;
  assert.ok(!list.includes(tok.token));
  await app.inject({ method: 'DELETE', url: `/api/v1/admin/tokens/${tok.id}`, headers: auth(t) });
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/admin/releases', headers: auth(tok.token), payload: { version: '0.22.0' } })).statusCode, 401);
});

test('users: create member (no admin access), weak password refused, keep last admin, disable kills sessions', async () => {
  const { app, loginAs } = await setup();
  const t = await loginAs();
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/admin/users', headers: auth(t), payload: { username: 'bob', password: 'short' } })).json().error.code, 'weak_password');
  const bob = (await app.inject({ method: 'POST', url: '/api/v1/admin/users', headers: auth(t), payload: { username: 'bob', password: 'Bob-pass-1234' } })).json();
  const bt = await loginAs('bob', 'Bob-pass-1234');
  assert.equal((await app.inject({ url: '/api/v1/admin/releases', headers: auth(bt) })).statusCode, 403);
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/admin/users', headers: auth(t), payload: { username: 'bob', password: 'Bob-pass-1234' } })).statusCode, 409);
  const me = (await app.inject({ url: '/api/v1/auth/me', headers: auth(t) })).json();
  assert.equal((await app.inject({ method: 'PATCH', url: `/api/v1/admin/users/${me.id}`, headers: auth(t), payload: { disabled: true } })).json().error.code, 'last_admin');
  await app.inject({ method: 'PATCH', url: `/api/v1/admin/users/${bob.id}`, headers: auth(t), payload: { disabled: true } });
  assert.equal((await app.inject({ url: '/api/v1/auth/me', headers: auth(bt) })).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username: 'bob', password: 'Bob-pass-1234' } })).statusCode, 403);
});

test('change password keeps this session, ends others', async () => {
  const { app, loginAs } = await setup();
  const a = await loginAs(), b = await loginAs();
  const r = await app.inject({ method: 'POST', url: '/api/v1/auth/password', headers: auth(a), payload: { oldPassword: 'Admin-pass-123', newPassword: 'New-pass-4567' } });
  assert.equal(r.statusCode, 200);
  assert.equal((await app.inject({ url: '/api/v1/auth/me', headers: auth(a) })).statusCode, 200);
  assert.equal((await app.inject({ url: '/api/v1/auth/me', headers: auth(b) })).statusCode, 401);
  assert.ok(await loginAs('admin', 'New-pass-4567'));
});

test('stats and audit', async () => {
  const { app, loginAs } = await setup();
  const t = await loginAs();
  await release(app, t, '0.21.0');
  for (let i = 0; i < 5; i++) await app.inject({ url: `/api/v1/update/check?version=0.20.0&device=${dev(i)}` });
  for (let i = 5; i < 7; i++) await app.inject({ url: `/api/v1/update/check?version=0.21.0&portable=1&device=${dev(i)}` });
  await app.inject({ url: `/api/v1/update/check?version=0.20.0&device=bad id!` }); // ignored, not an error
  const s = (await app.inject({ url: '/api/v1/admin/stats', headers: auth(t) })).json();
  assert.equal(s.total, 7);
  assert.deepEqual(s.byVersion.map((r: any) => [r.version, r.n, r.portable]), [['0.21.0', 2, 2], ['0.20.0', 5, 0]]);
  const a = (await app.inject({ url: '/api/v1/admin/audit', headers: auth(t) })).json();
  const actions = a.map((x: any) => x.action);
  for (const want of ['login', 'release.create', 'release.upload', 'release.publish']) assert.ok(actions.includes(want), want);
  // Passwords never land in the audit log.
  assert.ok(!JSON.stringify(a).includes('Admin-pass-123'));
});

test('draft delete removes stored files', async () => {
  const { app, loginAs, dir } = await setup();
  const t = await loginAs();
  const id = await release(app, t, '0.21.0', { publish: false });
  const count = () => fs.readdirSync(path.join(dir, 'releases', id)).filter((f) => !f.includes('.part-')).length;
  assert.equal(count(), 2);
  await app.inject({ method: 'DELETE', url: `/api/v1/admin/releases/${id}`, headers: auth(t) });
  assert.equal(count(), 0);
});

test('admin UI is served with a strict CSP; client routes fall back to index', async () => {
  const { app } = await setup();
  assert.equal((await app.inject({ url: '/' })).statusCode, 302);
  const idx = await app.inject({ url: '/admin/' });
  assert.equal(idx.statusCode, 200);
  assert.match(String(idx.headers['content-type']), /text\/html/);
  assert.match(String(idx.headers['content-security-policy']), /script-src 'self'/);
  assert.doesNotMatch(String(idx.headers['content-security-policy']), /unsafe-inline|unsafe-eval/);
  assert.equal(idx.headers['x-content-type-options'], 'nosniff');
  assert.match((await app.inject({ url: '/admin/admin.js' })).headers['content-type'] as string, /javascript/);
  assert.match((await app.inject({ url: '/admin/releases' })).body, /<div id="app">/);
  // No path traversal through the file param.
  assert.doesNotMatch((await app.inject({ url: '/admin/..%2F..%2Fpackage.json' })).body, /"name"/);
});

test('stats summary, devices list and rollout reach', async () => {
  const { app, loginAs } = await setup();
  const t = await loginAs();
  await release(app, t, '0.21.0');
  const id = await release(app, t, '0.22.0', { rollout: 30, minVersion: '0.21.0' });
  for (let i = 0; i < 40; i++) await app.inject({ url: `/api/v1/update/check?version=${i < 10 ? '0.20.0' : '0.21.0'}&device=${dev(i)}&portable=${i % 4 === 0 ? 1 : 0}` });
  const s = (await app.inject({ url: '/api/v1/admin/stats', headers: auth(t) })).json();
  assert.equal(s.total, 40);
  assert.equal(s.portable, 10);
  assert.equal(s.minVersion, '0.21.0');
  assert.equal(s.mustUpdate, 10, '10 devices below 0.21.0');
  assert.deepEqual(s.latestStable, { version: '0.22.0', rollout: 30 });
  const d = (await app.inject({ url: '/api/v1/admin/devices?version=0.20.0', headers: auth(t) })).json();
  assert.equal(d.total, 40);
  assert.equal(d.devices.length, 10);
  const r = (await app.inject({ url: `/api/v1/admin/releases/${id}/reach`, headers: auth(t) })).json();
  assert.equal(r.eligible, 40);
  assert.equal(r.reach[100], 40);
  assert.ok(r.reach[10] <= r.reach[30] && r.reach[30] <= r.reach[50], 'nested buckets');
  // Reach for 30% matches what the update check actually hands out to the 0.21.0 devices (not forced).
  const got = (await Promise.all(Array.from({ length: 30 }, (_, i) => app.inject({ url: `/api/v1/update/check?version=0.21.0&device=${dev(i + 10)}` }).then((x) => x.json().version === '0.22.0')))).filter(Boolean).length;
  const want = (await Promise.all(Array.from({ length: 30 }, async (_, i) => (await import('../src/update.js')).inRollout({ id, rollout: 30 }, dev(i + 10))))).filter(Boolean).length;
  assert.equal(got, want);
  assert.equal((await app.inject({ url: '/api/v1/admin/devices', headers: auth(await (async () => { const tok = (await app.inject({ method: 'POST', url: '/api/v1/admin/tokens', headers: auth(t), payload: { name: 'x' } })).json().token; return tok; })()) })).statusCode, 403);
});

test('feed uses versioned /dl URLs; old + new blockmap URLs derived by electron-updater resolve', async () => {
  const { app, loginAs } = await setup();
  const t = await loginAs();
  await release(app, t, '0.21.0');
  const bytes = crypto.randomBytes(4000);
  await release(app, t, '0.22.0', { bytes });
  const yml = (await app.inject({ url: '/update/win-x64/stable/latest.yml', headers: { 'x-client-version': '0.21.0' } })).body;
  const m = /url: "([^"]+)"/.exec(yml)!;
  assert.equal(m[1], 'https://upd.example.com/dl/win-x64/0.22.0/ShellDeck%20Setup%200.22.0.exe');
  const p = new URL(m[1]).pathname;
  const full = await app.inject({ url: p });
  assert.equal(full.statusCode, 200);
  assert.ok(full.rawPayload.equals(bytes));
  // electron-updater: new = url + ".blockmap"; old = same with the version swapped.
  assert.equal((await app.inject({ url: `${p}.blockmap` })).statusCode, 200);
  assert.equal((await app.inject({ url: `${p.replace(/0\.22\.0/g, '0.21.0')}.blockmap` })).statusCode, 200);
  assert.equal((await app.inject({ url: p, headers: { range: 'bytes=0-9' } })).statusCode, 206);
  // Withdrawn / unknown / traversal.
  assert.equal((await app.inject({ url: '/dl/win-x64/9.9.9/ShellDeck%20Setup%209.9.9.exe' })).statusCode, 404);
  assert.equal((await app.inject({ url: '/dl/win-x64/0.22.0/..%2F..%2Fetc%2Fpasswd' })).statusCode, 404);
  const id = (await app.inject({ url: '/api/v1/admin/releases', headers: auth(t) })).json().find((r: any) => r.version === '0.22.0').id;
  await app.inject({ method: 'PATCH', url: `/api/v1/admin/releases/${id}`, headers: auth(t), payload: { status: 'withdrawn' } });
  assert.equal((await app.inject({ url: p })).statusCode, 404);
});

test('login rate limit: a client cannot dodge it by faking X-Forwarded-For (one trusted proxy hop)', async () => {
  const { app } = await setup({ trustProxy: 1 });
  const bad = (i: number) => app.inject({
    method: 'POST', url: '/api/v1/auth/login', remoteAddress: '10.0.0.5',
    // nginx would overwrite this; even when appended, only the hop nginx saw is trusted.
    headers: { 'x-forwarded-for': `1.2.3.${i}, 198.51.100.7` },
    payload: { username: `nobody${i}`, password: 'wrong-password' },
  });
  const codes: number[] = [];
  for (let i = 0; i < 24; i++) codes.push((await bad(i)).statusCode);
  // 20 per IP per minute: the spoofed first entries rotate, but the real client IP does not.
  assert.ok(codes.slice(20).every((c) => c === 429), JSON.stringify(codes));
});
