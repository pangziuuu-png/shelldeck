// Smoke test of the reworked team API on the LIVE server (172.16.28.99) with throwaway accounts,
// then full cleanup. A temporary admin (e2e_admin) creates a team, adds e2e_a as editor+upload and
// e2e_b as viewer; a real TeamClient uploads a tiny project, the other downloads it, read-only and
// export rules are checked, and the server's raw rows are inspected for plaintext.
// Everything created here is deleted at the end (team, users, temp admin).
const { app } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const { execFileSync } = require('child_process');
app.disableHardwareAcceleration();
const ROOT = path.join(__dirname, '..');
const D = path.join(ROOT, 'shelldeck', 'dist', 'main');
const R = path.join(__dirname, 'rsh.js');
const ssh = (cmd) => execFileSync('node', [R, 'exec', cmd], { env: { ...process.env, MSYS_NO_PATHCONV: '1' }, encoding: 'utf8' });
const psql = (sql) => ssh(`docker exec shelldeck-db-1 psql -U shelldeck -d shelldeck -tAc ${JSON.stringify(sql)}`).trim();

app.whenReady().then(async () => {
  const res = {};
  const fail = [];
  const check = (n, ok, d = '') => { res[n] = ok ? 'OK' : `FAIL ${d}`; if (!ok) fail.push(n); };
  const https = require('https');
  const agent = new https.Agent({ ca: fs.readFileSync(path.join(ROOT, 'shelldeck-server', '.local', 'server.pem')) });
  // Content-Length set explicitly: a chunked JSON body on DELETE is not read by the server.
  const api = (method, p, body, token) => new Promise((resolve, reject) => {
    const payload = body ? Buffer.from(JSON.stringify(body)) : null;
    const r = https.request({ host: '172.16.28.99', port: 8443, path: p, method, agent, headers: { ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) } }, (s) => { let b = ''; s.on('data', (d) => (b += d)); s.on('end', () => { let j = null; try { j = b ? JSON.parse(b) : null; } catch { j = { raw: b.slice(0, 200) }; } resolve({ status: s.statusCode, body: j }); }); });
    r.on('error', reject); r.end(payload ?? undefined);
  });
  const tmpPw = `E2e-adm-${crypto.randomBytes(9).toString('base64url')}`;
  let teamId = null;
  try {
    ssh(`cd /opt/shelldeck-server/deploy && docker compose -p shelldeck exec -T -e ADMIN_PASSWORD='${tmpPw}' server node dist/src/cli.js create-admin e2e_admin`);
    const adm = (await api('POST', '/api/v1/auth/login', { username: 'e2e_admin', password: tmpPw })).body.token;
    check('temp admin can log in', !!adm);
    const pw = () => `E2e-${crypto.randomBytes(9).toString('base64url')}`;
    const users = { e2e_a: pw(), e2e_b: pw() };
    const ids = {};
    for (const [u, p] of Object.entries(users)) ids[u] = (await api('POST', '/api/v1/admin/users', { username: u, password: p, displayName: u }, adm)).body.id;

    const t = await api('POST', '/api/v1/admin/teams', { name: 'E2E 临时团队' }, adm);
    teamId = t.body.id;
    check('admin creates a team', !!teamId, JSON.stringify(t.body));
    await api('POST', `/api/v1/admin/teams/${teamId}/members`, { userId: ids.e2e_a, role: 'editor', canUpload: true, canExport: true }, adm);
    const bAdd = await api('POST', `/api/v1/admin/teams/${teamId}/members`, { userId: ids.e2e_b, role: 'viewer' }, adm);
    check('admin adds members with flags', bAdd.body.role === 'viewer' && bAdd.body.canUpload === false, JSON.stringify(bAdd.body));
    check('admin page reports SECRET_KEY configured', (await api('GET', `/api/v1/admin/teams/${teamId}`, null, adm)).body.secretKey === true);

    // Real clients against the live server, with the pinned certificate.
    const { Store } = require(path.join(D, 'store'));
    const { Api } = require(path.join(D, 'api'));
    const { TeamClient } = require(path.join(D, 'team'));
    const { Updater } = require(path.join(D, 'updater'));
    const resDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-live-res-'));
    fs.mkdirSync(path.join(resDir, 'update'));
    fs.copyFileSync(path.join(ROOT, 'shelldeck-server', '.local', 'server.pem'), path.join(resDir, 'update', 'server.pem'));
    fs.writeFileSync(path.join(resDir, 'update', 'update.json'), JSON.stringify({ server: 'https://172.16.28.99:8443', certFile: 'server.pem' }));
    Object.defineProperty(process, 'resourcesPath', { value: resDir });
    const client = (name) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), `sd-live-${name}-`));
      const s = new Store(dir); s.unlock('master-123');
      const a = new Api(s, () => {});
      const team = new TeamClient(s, new Updater(dir, () => {}, false));
      a.exportCheck = (tid, tpid, n) => team.exportCheck(tid, tpid, n);
      return { s, api: a, team, dir };
    };
    const A = client('a'), B = client('b');
    const SECRET = `Live-PW-${crypto.randomBytes(6).toString('hex')}`;

    A.api.saveProject({ name: 'E2E 临时项目', code: 'E2E-TMP-001' });
    const pa = A.s.data.projects[0];
    const env = A.s.data.envs.find((e) => e.projectId === pa.id && e.kind === 'test');
    A.api.saveConnection({ id: '', envId: env.id, name: 'e2e-app', type: 'ssh', host: '10.0.0.9', port: 22, username: 'root', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 }, SECRET);
    A.s.save();
    await A.team.login('e2e_a', users.e2e_a);
    const ovA = await A.team.overview();
    check('client sees the team over the pinned cert', ovA.teams.some((x) => x.id === teamId));
    const sh = await A.team.share(pa.id, teamId);
    check('upload works on the live server', sh.items >= 3, JSON.stringify(sh));

    // The live database must hold ciphertext only.
    const raw = psql(`SELECT coalesce(string_agg(ciphertext, '|'), '') FROM team_secrets s JOIN team_projects p ON p.id = s.project_id WHERE p.team_id = '${teamId}'`);
    check('live db stores ciphertext only', raw.includes('S1.1.') && !raw.includes(SECRET), raw.slice(0, 60));
    const items = psql(`SELECT coalesce(string_agg(cast(i.data as text), '|'), '') FROM project_items i JOIN team_projects p ON p.id = i.project_id WHERE p.team_id = '${teamId}'`);
    check('live db item rows carry no password', !items.includes(SECRET));

    await B.team.login('e2e_b', users.e2e_b);
    const ovB = await B.team.overview();
    const tp = ovB.teams.find((x) => x.id === teamId).projects[0];
    const dl = await B.team.download(teamId, tp.id);
    const conn = B.s.data.connections.find((c) => c.name === 'e2e-app');
    check('viewer downloads and gets the password', B.s.getSecret('passwords', conn.id) === SECRET, JSON.stringify(dl));
    let ro = '';
    try { B.api.saveConnection({ ...conn, port: 2222 }); } catch (e) { ro = e.message; }
    check('viewer cannot edit locally', /只读/.test(ro), ro);
    const expDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-live-exp-'));
    const doExp = (C, p) => C.api.exportProject({ projectId: p.id, envIds: C.s.data.envs.filter((e) => e.projectId === p.id).map((e) => e.id), certs: false, secrets: true, commands: false, passphrase: 'Pack-pass-123', dir: expDir });
    let ex = '';
    try { await doExp(B, B.s.data.projects.find((p) => p.id === dl.projectId)); } catch (e) { ex = e.message; }
    check('viewer without the flag cannot export', /导出离线包/.test(ex), ex);
    check('uploader with the flag can export', !!(await doExp(A, pa)).file);
    const acc = psql(`SELECT coalesce(string_agg(user_name || ':' || action, ','), '') FROM secret_access WHERE team_id = '${teamId}'`);
    check('live server logged the reads', acc.includes('e2e_b:download') && acc.includes('e2e_a:export'), acc);

    // 回收站 on the live server: delete -> the viewer's copy is marked deleted (not locked) -> restore
    const tpid = A.s.data.projects.find((p) => p.id === pa.id).team.teamProjectId;
    const del = await api('DELETE', `/api/v1/admin/teams/${teamId}/projects/${tpid}`, { confirm: 'E2E-TMP-001' }, adm);
    check('live: delete moves to the bin', del.body?.inBin === true, JSON.stringify(del.body));
    await B.team.overview();
    const bCopy = B.s.data.projects.find((p) => p.id === dl.projectId);
    check('live: member copy marked deleted, still usable', bCopy.team.revoked?.reason === 'deleted');
    const rs = await api('POST', `/api/v1/admin/teams/${teamId}/projects/${tpid}/restore`, null, adm);
    await B.team.overview();
    check('live: restore from the bin unlocks the copy', rs.status === 200 && !B.s.data.projects.find((p) => p.id === dl.projectId).team.revoked, JSON.stringify(rs.body));

    for (const C of [A, B]) fs.rmSync(C.dir, { recursive: true, force: true });
    fs.rmSync(expDir, { recursive: true, force: true });
    fs.rmSync(resDir, { recursive: true, force: true });
  } catch (e) {
    res.crash = String((e && e.stack) || e);
    fail.push('crash');
  } finally {
    // Cleanup: delete everything this test created, leaving the user's real data alone.
    try {
      if (teamId) psql(`DELETE FROM teams WHERE id = '${teamId}'`);
      psql(`DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE username IN ('e2e_a','e2e_b','e2e_admin'))`);
      psql(`DELETE FROM audit_log WHERE actor_name IN ('e2e_a','e2e_b','e2e_admin')`);
      psql(`DELETE FROM users WHERE username IN ('e2e_a','e2e_b','e2e_admin')`);
      // Count only what this test could have created (real users' teams and projects are not ours to count).
      res.cleanup = psql(`SELECT 'users=' || (SELECT count(*) FROM users WHERE username LIKE 'e2e%') || ' teams=' || (SELECT count(*) FROM teams WHERE name LIKE 'E2E%') || ' projects=' || (SELECT count(*) FROM team_projects WHERE code = 'E2E-TMP-001')`);
      if (!/users=0 teams=0 projects=0/.test(res.cleanup)) fail.push('cleanup');
    } catch (e) { res.cleanupError = String(e.message || e); fail.push('cleanup'); }
  }
  console.log(JSON.stringify(res, null, 1));
  console.log(fail.length ? `FAILED: ${fail.join(', ')}` : 'ALL PASSED');
  app.quit();
});
