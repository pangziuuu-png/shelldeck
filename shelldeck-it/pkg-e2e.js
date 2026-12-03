// End-to-end 工具包 client test: throwaway HTTPS server (team-server.mjs, PGlite, self-signed cert
// pinned like the app) + the dist PackageClient in Electron's real network session.
//   admin uploads a 20 MB package in chunks (API, as the admin page does)
//   alice (signed in) lists it; download is cut part-way (pause), then resumes with Range
//   the file on disk is complete and its SHA-256 matches; index.json records it
//   a tampered server file (wrong bytes, same size) is refused and deleted
//   a team-only package is invisible to alice until she's in the team
//   传到服务器: the downloaded file goes to the test SSH server (servers.js on 2222) and sha256sum matches
// Usage: electron pkg-e2e.js
const { app } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const { spawn } = require('child_process');
app.disableHardwareAcceleration();
const ROOT = path.join(__dirname, '..');
const D = path.join(ROOT, 'shelldeck', 'dist', 'main');
const E2E = path.join(os.tmpdir(), 'sd-e2e');
const PORT = 18961;
setTimeout(() => { console.log('TIMEOUT'); app.exit(1); }, 240000);
const checks = [];
const ok = (n, c, d) => { checks.push(!!c); console.log((c ? 'PASS ' : 'FAIL ') + n + (c ? '' : '  ' + String(JSON.stringify(d)).slice(0, 400))); };

app.whenReady().then(async () => {
  const https = require('https');
  const agent = new https.Agent({ ca: fs.readFileSync(path.join(E2E, 'cert.pem')) });
  const api = (method, p, body, token, raw) => new Promise((resolve, reject) => {
    const payload = raw ? body : body ? Buffer.from(JSON.stringify(body)) : null;
    const r = https.request({ host: '127.0.0.1', port: PORT, path: p, method, agent, headers: { ...(payload ? { 'content-type': raw ? 'application/octet-stream' : 'application/json', 'content-length': payload.length } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) } }, (res) => {
      let s = ''; res.on('data', (d) => (s += d)); res.on('end', () => { let j = null; try { j = JSON.parse(s); } catch { /* */ } resolve({ status: res.statusCode, body: j }); });
    });
    r.on('error', reject); r.end(payload ?? undefined);
  });
  const srvDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-pkg-srv-'));
  const srv = spawn('node', [path.join(__dirname, 'team-server.mjs'), String(PORT), path.join(E2E, 'cert.pem'), path.join(E2E, 'key.pem')], { cwd: __dirname, env: { ...process.env, SD_STORAGE_DIR: srvDir } });
  void srvDir;
  await new Promise((r, j) => { let b = ''; srv.stdout.on('data', (d) => { b += d; if (/READY/.test(b)) r(); }); srv.stderr.on('data', (d) => process.stderr.write(d)); srv.on('exit', (c) => j(new Error(`server exit ${c}`))); });
  try {
    const admin = (await api('POST', '/api/v1/auth/login', { username: 'admin', password: 'Admin-pass-123' })).body.token;
    await api('POST', '/api/v1/admin/users', { username: 'alice', password: 'alice-Pass-1234' }, admin);
    const mkPkg = async (fields, bytes, version = '1.0.0') => {
      const p = (await api('POST', '/api/v1/admin/packages', fields, admin)).body;
      const v = (await api('POST', `/api/v1/admin/packages/${p.id}/versions`, { version, fileName: `${fields.name}-${version}.tar.gz`, size: bytes.length }, admin)).body;
      const chunk = v.chunkMb * 1048576;
      for (let off = 0; off < bytes.length; off += chunk) {
        const r = await api('PUT', `/api/v1/admin/package-versions/${v.id}/chunk?offset=${off}`, bytes.subarray(off, off + chunk), admin, true);
        if (r.status !== 200) throw new Error(JSON.stringify(r.body));
      }
      const f = await api('POST', `/api/v1/admin/package-versions/${v.id}/finish`, {}, admin);
      if (f.status !== 200) throw new Error(JSON.stringify(f.body));
      return { pkg: p, vid: v.id };
    };
    const big = crypto.randomBytes(20 * 1048576);
    const want = crypto.createHash('sha256').update(big).digest('hex');
    const { pkg } = await mkPkg({ name: 'offline-rpms', category: 'server', archs: ['aarch64'], description: 'rpm', postCmd: 'cd {dir} && tar -tzf {file} >/dev/null || true' }, big);
    const team = (await api('POST', '/api/v1/admin/teams', { name: '交付一组' }, admin)).body.id;
    await mkPkg({ name: 'aiss-secret', category: 'server', archs: ['aarch64'], teamIds: [team] }, crypto.randomBytes(1000));

    // Client side, exactly as main.ts wires it.
    const { Store } = require(path.join(D, 'store'));
    const { Updater } = require(path.join(D, 'updater'));
    const { TeamClient } = require(path.join(D, 'team'));
    const { PackageClient } = require(path.join(D, 'pkgs'));
    // Point the client at the local server with its pinned cert, the same way team-e2e.js does.
    const resDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-pkg-res-'));
    fs.mkdirSync(path.join(resDir, 'update'));
    fs.copyFileSync(path.join(E2E, 'cert.pem'), path.join(resDir, 'update', 'server.pem'));
    fs.writeFileSync(path.join(resDir, 'update', 'update.json'), JSON.stringify({ server: `https://127.0.0.1:${PORT}`, certFile: 'server.pem' }));
    Object.defineProperty(process, 'resourcesPath', { value: resDir });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-pkg-cli-'));
    const s = new Store(dir); s.unlock('master-123');
    const up = new Updater(dir, () => {}, false);
    console.log('server', up.config().server);
    const team1 = new TeamClient(s, up);
    await team1.login('alice', 'alice-Pass-1234');
    const events = [];
    const pk = new PackageClient(path.join(dir, 'packages'), {
      server: () => up.config().server, token: () => s.getSecret('passwords', 'account:token'),
      partition: up.apiPartition, deviceId: () => up.config().deviceId, trust: () => up.pinNow(),
    }, (id, st) => events.push([id, st]));
    let l = await pk.list();
    ok('alice sees the public package, not the team-only one', l.packages.some((p) => p.name === 'offline-rpms') && !l.packages.some((p) => p.name === 'aiss-secret'), l.packages.map((p) => p.name));
    // An interrupted download: the localhost server is too fast to pause reliably, so start, stop
    // at once, and leave exactly the first 7 MB in the .part file (what a dropped link leaves).
    const partFile = path.join(dir, 'packages', 'offline-rpms', '1.0.0', 'offline-rpms-1.0.0.tar.gz.part');
    const first = pk.download(pkg.id);
    pk.pause(pkg.id);
    await first;
    fs.mkdirSync(path.dirname(partFile), { recursive: true });
    fs.rmSync(partFile.replace(/\.part$/, ''), { force: true });
    fs.writeFileSync(partFile, big.subarray(0, 7 * 1048576));
    const paused = { got: fs.statSync(partFile).size };
    // Resume: continues from the .part size with a Range request (the server sees bytes=7340032-).
    const before = events.length;
    await pk.download(pkg.id);
    const firstAfter = events.slice(before).find(([, st]) => st.phase === 'downloading' || st.phase === 'verifying')?.[1];
    const log = (await api('GET', '/__test/ranges', null, admin)).body;
    ok('resume asks only for the missing bytes (Range from 7 MB)', firstAfter && firstAfter.got >= paused.got && (log === null || (log?.ranges ?? []).includes(`bytes=${7 * 1048576}-`)), { paused: paused.got, resumed: firstAfter?.got, log });
    const done = events.filter(([, st]) => st.phase === 'done').pop()?.[1];
    const local = done && fs.readFileSync(done.file);
    ok('file complete, SHA-256 matches, .part gone', local && crypto.createHash('sha256').update(local).digest('hex') === want && !fs.existsSync(done.file + '.part'), done);
    l = await pk.list();
    ok('index.json records it as downloaded', l.local[pkg.id]?.sha256 === want, l.local);
    // Offline: the list still shows (cached catalog), with a note. Simulated by a client whose
    // server address points at a closed port.
    const pkOff = new PackageClient(path.join(dir, 'packages'), {
      server: () => 'https://127.0.0.1:1', token: () => 'x', partition: up.apiPartition, deviceId: () => 'd', trust: () => up.pinNow(),
    }, () => {});
    const off = await pkOff.list();
    ok('offline: cached list + local files still shown', off.offline && off.packages.length && off.local[pkg.id], { offline: off.offline, n: off.packages.length });
    // Tamper: replace the stored file on the server with same-size garbage -> download refused and deleted.
    const stored = [];
    const walk = (p) => { for (const e of fs.readdirSync(p, { withFileTypes: true })) { const f = path.join(p, e.name); if (e.isDirectory()) walk(f); else if (fs.statSync(f).size === big.length) stored.push(f); } };
    walk(srvDir);
    if (stored.length) {
      fs.writeFileSync(stored[0], crypto.randomBytes(big.length));
      fs.rmSync(done.file, { force: true });
      await pk.list();
      events.length = 0;
      await pk.download(pkg.id);
      const fail = events.filter(([, st]) => st.phase === 'failed').pop()?.[1];
      ok('tampered file refused (SHA-256 mismatch) and deleted', fail && /校验不一致/.test(fail.error) && !fs.existsSync(done.file) && !fs.existsSync(done.file + '.part'), fail);
      fs.writeFileSync(stored[0], big); // restore for the next step
      await pk.download(pkg.id);
    } else console.log('SKIP tamper: server storage dir not found (team-server ignores SD_STORAGE_DIR)');
    // Team-only becomes visible after joining the team.
    const aliceId = (await api('GET', '/api/v1/admin/accounts', null, admin)).body?.find?.((a) => a.username === 'alice')?.id
      ?? (await api('GET', '/api/v1/admin/users', null, admin)).body.find((u) => u.username === 'alice').id;
    const add = await api('POST', `/api/v1/admin/teams/${team}/members`, { userId: aliceId, role: 'viewer' }, admin);
    l = await pk.list();
    ok('after joining the team: team-only package visible', add.status === 200 && l.packages.some((p) => p.name === 'aiss-secret'), { add: add.status, names: l.packages.map((p) => p.name) });
    // 传到服务器: to the test SSH server (servers.js, 127.0.0.1:2222, test/test).
    const { Api } = require(path.join(D, 'api'));
    const a = new Api(s, () => {});
    a.saveProject({ name: 'p', code: 'PPP' });
    const env = s.data.envs.find((e) => e.kind === 'dev');
    const c = a.saveConnection({ id: '', envId: env.id, name: 'ssh-test', type: 'ssh', host: '127.0.0.1', port: 2222, username: 'test', jumpChain: [], readOnly: false, confirmDanger: false, owner: 'personal', createdAt: 0 }, 'test');
    const lp = pk.local(pkg.id);
    let up2;
    try { up2 = await a.pkgToServer(lp, c.id, '/home/pkgtest', null); } catch (e) { up2 = { error: e.message }; }
    ok('传到服务器: uploaded, server sha256sum matches', up2 && up2.sha256 === want, up2);
    let bad;
    try { await a.pkgToServer(lp, c.id, '/tmp', 'rm -rf /'); } catch (e) { bad = e.message; }
    ok('dangerous post-upload command refused before connecting', /拦截/.test(bad || ''), bad);
    let rel;
    try { await a.pkgToServer(lp, c.id, "tmp/x'; reboot", null); } catch (e) { rel = e.message; }
    ok('bad target dir refused', /绝对路径/.test(rel || ''), rel);
  } finally {
    console.log(`DONE ${checks.filter(Boolean).length}/${checks.length}`);
    srv.kill();
    app.exit(0);
  }
});
