// End-to-end team test (design/v28-team3.html): a throwaway HTTPS server (PGlite, own self-signed
// cert, a real master key) + real TeamClients with separate data dirs, running the dist main-process
// code inside Electron, talking over the pinned certificate exactly like the app.
//
//   admin (API, as the web UI does): create team, add alice as editor+upload, bob as viewer
//   alice: login, upload a project (passwords, a private key, a jump host)
//   server: raw rows contain no plaintext; secret_access records every read
//   bob: download -> everything restored incl. secrets; project is read-only locally (edits refused)
//   alice edits -> sync; bob 「更新」 pulls it; bob cannot export (no permission), personal export fine
//   admin grants bob export -> after refresh bob can export, and it's logged
//   admin removes bob -> on refresh his copy locks (no connect / no export), then he removes it
// Usage: electron team-e2e.js
const { app } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawn } = require('child_process');
app.disableHardwareAcceleration();
const ROOT = path.join(__dirname, '..');
const D = path.join(ROOT, 'shelldeck', 'dist', 'main');
const E2E = path.join(os.tmpdir(), 'sd-e2e');
const PORT = 18951;

app.whenReady().then(async () => {
  const res = {};
  const fail = [];
  const check = (name, ok, detail = '') => { res[name] = ok ? 'OK' : `FAIL ${detail}`; if (!ok) fail.push(name); };
  const https = require('https');
  const agent = new https.Agent({ ca: fs.readFileSync(path.join(E2E, 'cert.pem')) });
  // Content-Length matters: without it node sends a chunked body, which a DELETE with JSON doesn't get.
  const api = (method, p, body, token) => new Promise((resolve, reject) => {
    const payload = body ? Buffer.from(JSON.stringify(body)) : null;
    const r = https.request({ host: '127.0.0.1', port: PORT, path: p, method, agent, headers: { ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) } }, (s) => { let b = ''; s.on('data', (d) => (b += d)); s.on('end', () => { let j = null; try { j = b ? JSON.parse(b) : null; } catch { j = { raw: b.slice(0, 200) }; } resolve({ status: s.statusCode, body: j }); }); });
    r.on('error', reject); r.end(payload ?? undefined);
  });
  const srv = spawn('node', [path.join(__dirname, 'team-server.mjs'), String(PORT), path.join(E2E, 'cert.pem'), path.join(E2E, 'key.pem')], { cwd: __dirname });
  await new Promise((r, j) => { let b = ''; srv.stdout.on('data', (d) => { b += d; if (/READY/.test(b)) r(); }); srv.stderr.on('data', (d) => process.stderr.write(d)); srv.on('exit', (c) => j(new Error('team server exited ' + c))); });
  try {
    const admin = (await api('POST', '/api/v1/auth/login', { username: 'admin', password: 'Admin-pass-123' })).body.token;
    const ids = {};
    for (const u of ['alice', 'bob']) ids[u] = (await api('POST', '/api/v1/admin/users', { username: u, password: `${u}-Pass-1234` }, admin)).body.id;
    const T = (await api('POST', '/api/v1/admin/teams', { name: '交付一部' }, admin)).body.id;
    await api('POST', `/api/v1/admin/teams/${T}/members`, { userId: ids.alice, role: 'editor', canUpload: true }, admin);
    await api('POST', `/api/v1/admin/teams/${T}/members`, { userId: ids.bob, role: 'viewer' }, admin);

    // Two clients, separate data dirs, both pointing at the local server with its pinned cert.
    const { Store } = require(path.join(D, 'store'));
    const { Api } = require(path.join(D, 'api'));
    const { TeamClient } = require(path.join(D, 'team'));
    const { Updater } = require(path.join(D, 'updater'));
    const resDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-team-res-'));
    fs.mkdirSync(path.join(resDir, 'update'));
    fs.copyFileSync(path.join(E2E, 'cert.pem'), path.join(resDir, 'update', 'server.pem'));
    fs.writeFileSync(path.join(resDir, 'update', 'update.json'), JSON.stringify({ server: `https://127.0.0.1:${PORT}`, certFile: 'server.pem' }));
    Object.defineProperty(process, 'resourcesPath', { value: resDir });
    const client = (name) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), `sd-team-${name}-`));
      const s = new Store(dir); s.unlock('master-123');
      const a = new Api(s, () => {});
      const team = new TeamClient(s, new Updater(dir, () => {}, false));
      a.exportCheck = (tid, tpid, n) => team.exportCheck(tid, tpid, n);
      return { s, api: a, team, dir };
    };
    const A = client('a'), B = client('b');

    // ---- alice: a project with passwords, a jump host, a key
    A.api.saveProject({ name: '某市智慧园区', code: 'YF-ZHYQ-2026-018', note: '甲方：城投' });
    const pa = A.s.data.projects[0];
    const prodA = A.s.data.envs.find((e) => e.projectId === pa.id && e.kind === 'prod');
    const testA = A.s.data.envs.find((e) => e.projectId === pa.id && e.kind === 'test');
    const base = (envId, name, extra = {}) => ({ id: '', envId, name, type: 'ssh', host: '10.0.0.1', port: 22, username: 'root', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0, ...extra });
    const bastion = A.api.saveConnection(base(prodA.id, 'bastion', { host: '61.1.1.10' }), 'Bastion-PW-7731');
    A.api.saveConnection(base(prodA.id, 'app-01', { host: '10.8.1.21', jumpChain: [bastion.id] }), 'App-PW-2290');
    A.s.data.certs.push({ id: 'k1', name: 'deploy.key', kind: 'ssh-key', owner: 'personal', createdAt: 0, envId: testA.id });
    A.s.setSecret('certs', 'k1', '-----BEGIN OPENSSH PRIVATE KEY-----\nSECRETKEYBODY\n-----END OPENSSH PRIVATE KEY-----');
    A.api.saveConnection(base(testA.id, 'db-01', { host: '10.8.2.5', authMethod: 'key', keyId: 'k1' }));
    A.s.save();

    await A.team.login('alice', 'alice-Pass-1234');
    const ovA = await A.team.overview();
    check('alice sees her team with upload permission', ovA.teams[0]?.permissions.upload === true && ovA.teams[0].permissions.role === 'editor');
    const up = await A.team.share(pa.id, T);
    check('alice uploads', up.items > 5, JSON.stringify(up));

    // ---- server side: no plaintext anywhere
    const dump = JSON.stringify((await api('GET', '/__test/dump')).body);
    check('db has no plaintext passwords or keys', !['Bastion-PW-7731', 'App-PW-2290', 'SECRETKEYBODY'].some((v) => dump.includes(v)));
    check('db secrets are server ciphertext', /"ciphertext":"S1\.1\./.test(dump));

    // ---- bob (viewer) downloads
    await B.team.login('bob', 'bob-Pass-1234');
    const ovB = await B.team.overview();
    const tp = ovB.teams[0].projects[0];
    check('bob sees the project, read-only', tp && tp.permissions.write === false && ovB.teams[0].permissions.export === false);
    const dl = await B.team.download(T, tp.id);
    const pb = B.s.data.projects.find((p) => p.id === dl.projectId);
    const bc = (n) => B.s.data.connections.find((c) => c.name === n);
    check('secrets restored on bob', B.s.getSecret('passwords', bc('app-01').id) === 'App-PW-2290' && B.s.getSecret('passwords', bc('bastion').id) === 'Bastion-PW-7731');
    check('private key restored on bob', /SECRETKEYBODY/.test(B.s.getSecret('certs', bc('db-01').keyId) || ''));
    check('jump chain re-linked', bc('app-01').jumpChain[0] === bc('bastion').id);
    check('bob copy is read-only', pb.team.readOnly === true);
    let refused = '';
    try { B.api.saveConnection({ ...bc('app-01'), port: 2222 }); } catch (e) { refused = e.message; }
    check('bob cannot edit a read-only team project', /只读/.test(refused), refused);

    // ---- alice changes a port and a password; bob 「更新」
    const appA = A.s.data.connections.find((c) => c.name === 'app-01');
    A.api.saveConnection({ ...appA, port: 2200 }, 'App-PW-NEW-55');
    const sA = await A.team.sync(pa.id, {}, true);
    check('alice syncs her change', sA.pushed === 2, JSON.stringify(sA));
    const sB = await B.team.sync(pb.id, {}, false);
    check('bob update pulls port + new password', bc('app-01').port === 2200 && B.s.getSecret('passwords', bc('app-01').id) === 'App-PW-NEW-55', JSON.stringify(sB));

    // ---- export rules
    const exportDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-team-exp-'));
    const exp = (C, p) => C.api.exportProject({ projectId: p.id, envIds: C.s.data.envs.filter((e) => e.projectId === p.id).map((e) => e.id), certs: true, secrets: true, commands: false, passphrase: 'Pack-pass-123', dir: exportDir });
    let e1 = '';
    try { await exp(B, pb); } catch (e) { e1 = e.message; }
    check('bob cannot export (no permission)', /导出离线包/.test(e1), e1);
    B.api.saveProject({ name: '我自己的', code: 'BOB-OWN' });
    const own = B.s.data.projects.find((p) => p.code === 'BOB-OWN');
    check('bob can still export his own project', !!(await exp(B, own)).file);
    // admin grants export
    await api('PATCH', `/api/v1/admin/teams/${T}/members/${ids.bob}`, { canExport: true }, admin);
    await B.team.overview();
    const r2 = await exp(B, pb);
    check('after grant + refresh, bob exports', fs.existsSync(r2.file));
    const access = (await api('GET', '/__test/dump')).body.access.map((a) => `${a.user_name}:${a.action}`);
    check('server logged download, sync and export', access.includes('bob:download') && access.includes('bob:sync') && access.includes('bob:export'), access.join(','));

    // ---- admin removes bob: his copy locks on next refresh
    await api('DELETE', `/api/v1/admin/teams/${T}/members/${ids.bob}`, null, admin);
    const ov3 = await B.team.overview();
    check('refresh reports the project as revoked', ov3.revoked.includes(pb.name) && !!B.s.data.projects.find((p) => p.id === pb.id).team.revoked, JSON.stringify(ov3.revoked));
    let e3 = '';
    try { await B.api.openSession(bc('app-01').id); } catch (e) { e3 = e.message; }
    check('revoked: connecting is refused', /锁定/.test(e3), e3);
    let e4 = '';
    try { await exp(B, B.s.data.projects.find((p) => p.id === pb.id)); } catch (e) { e4 = e.message; }
    check('revoked: export is refused', /锁定/.test(e4), e4);
    B.api.deleteProject(pb.id);
    check('revoked copy can be removed, with its passwords', !B.s.data.projects.some((p) => p.id === pb.id) && !B.s.data.connections.some((c) => c.name === 'app-01'));
    check('bob own project untouched', B.s.data.projects.some((p) => p.code === 'BOB-OWN'));

    // ---- 误删恢复: admin deletes alice's project; her copy is NOT locked and offers the choices
    const delRes = await api('DELETE', `/api/v1/admin/teams/${T}/projects/${A.s.data.projects.find((p) => p.id === pa.id).team.teamProjectId}`, { confirm: 'YF-ZHYQ-2026-018' }, admin);
    check('admin moves it to the bin', delRes.body?.inBin === true, `${delRes.status} ${JSON.stringify(delRes.body)} tp=${A.s.data.projects.find((p) => p.id === pa.id).team.teamProjectId}`);
    const ovD = await A.team.overview();
    const tA = A.s.data.projects.find((p) => p.id === pa.id).team;
    check('deleted on server: copy marked deleted, not locked', tA.revoked?.reason === 'deleted' && ovD.deleted.includes(pa.name) && !ovD.revoked.includes(pa.name), JSON.stringify(tA.revoked));
    let canOpen = '';
    try { await A.api.openSession('no-such-conn'); } catch (e) { canOpen = e.message; }
    const appA2 = A.s.data.connections.find((c) => c.name === 'app-01');
    let openErr = '';
    try { await A.api.openSession(appA2.id); } catch (e) { openErr = e.message; }
    check('deleted copy can still connect (no lock error)', !/锁定/.test(openErr), openErr);
    void canOpen;
    // Choice 1: 重新上传到团队 (same code is free because the old one is in the bin)
    const re = await A.team.share(pa.id, T);
    const tA2 = A.s.data.projects.find((p) => p.id === pa.id).team;
    check('re-upload creates a fresh team project, unlocked', re.items > 5 && !tA2.revoked && tA2.teamProjectId !== tA.teamProjectId, JSON.stringify(re));
    const binList = (await api('GET', `/api/v1/admin/teams/${T}`, null, admin)).body.projects;
    const binned = binList.find((p) => p.deletedAt);
    check('old one is still in the bin', !!binned && binList.filter((p) => !p.deletedAt).length === 1);
    const rest = await api('POST', `/api/v1/admin/teams/${T}/projects/${binned.id}/restore`, null, admin);
    check('restore refused while the re-upload holds the code', rest.body?.error?.code === 'code_taken', JSON.stringify(rest.body));
    // Choice 2: delete again, admin restores from the bin -> copy unlocks by itself
    await api('DELETE', `/api/v1/admin/teams/${T}/projects/${tA2.teamProjectId}`, { confirm: 'YF-ZHYQ-2026-018' }, admin);
    await A.team.overview();
    check('deleted again', A.s.data.projects.find((p) => p.id === pa.id).team.revoked?.reason === 'deleted');
    await api('POST', `/api/v1/admin/teams/${T}/projects/${tA2.teamProjectId}/restore`, null, admin);
    const ovR = await A.team.overview();
    check('restore from the bin unlocks the copy on refresh', !A.s.data.projects.find((p) => p.id === pa.id).team.revoked && ovR.restored.includes(pa.name));
    // Choice 3: delete once more, then 转为我的项目
    await api('DELETE', `/api/v1/admin/teams/${T}/projects/${tA2.teamProjectId}`, { confirm: 'YF-ZHYQ-2026-018' }, admin);
    await A.team.overview();
    A.team.detach(pa.id);
    const pa3 = A.s.data.projects.find((p) => p.id === pa.id);
    let editErr = '';
    try { A.api.saveConnection({ ...A.s.data.connections.find((c) => c.name === 'app-01'), port: 2299 }); } catch (e) { editErr = e.message; }
    check('转为我的项目: personal, editable, passwords kept', !pa3.team && pa3.owner === 'personal' && !editErr && A.s.getSecret('passwords', A.s.data.connections.find((c) => c.name === 'app-01').id) === 'App-PW-NEW-55', editErr);

    // ---- logout = offline mode, local still works
    await A.team.logout();
    const stA = await A.team.status();
    check('logout: offline, project still there', stA.loggedIn === false && A.s.data.projects.length === 1);
    // cleanup temp data dirs (never the user's)
    for (const C of [A, B]) fs.rmSync(C.dir, { recursive: true, force: true });
    fs.rmSync(exportDir, { recursive: true, force: true });
    fs.rmSync(resDir, { recursive: true, force: true });
  } catch (e) {
    res.crash = String(e && e.stack || e);
    fail.push('crash');
  }
  console.log(JSON.stringify(res, null, 1));
  console.log(fail.length ? `FAILED: ${fail.join(', ')}` : 'ALL PASSED');
  srv.kill();
  app.quit();
});
