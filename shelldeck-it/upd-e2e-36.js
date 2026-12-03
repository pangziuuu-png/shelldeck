// End-to-end updater test against a LOCAL throwaway server (never 172.16.28.99), nothing installed:
//  - local HTTPS server (own self-signed cert) with 0.36.1 + 0.36.2 published
//  - the real dist/main updater (Updater + electron-updater NsisUpdater) running in Electron as if
//    packaged (app.isPackaged faked, resourcesPath -> a temp dir holding update.json + the local cert)
//  - check -> available 0.36.2; download -> sha512-verified file in the updater cache;
//    quitAndInstall is intercepted (we assert it would run the downloaded installer silently)
//  - pinning: a server with a different self-signed cert is rejected; probe() reads its fingerprint
//  - portable path: downloads ShellDeck-0.36.2-portable.exe next to a fake exe dir and verifies it
// Usage: electron upd-e2e.js
const { app, net } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');
app.disableHardwareAcceleration();
const ROOT = path.join(__dirname, '..');
const E2E = path.join(os.tmpdir(), 'sd-e2e');
const PORT = 18943, BAD_PORT = 18944;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const sha512 = (f) => crypto.createHash('sha512').update(fs.readFileSync(f)).digest('base64');

function startServer(port, cert, key) {
  const p = spawn('node', [path.join(__dirname, 'upd-server.mjs'), String(port), cert, key], { cwd: __dirname });
  return new Promise((res, rej) => {
    let buf = '';
    p.stdout.on('data', (d) => { buf += d; const m = /READY (\d+) (\S+)/.exec(buf); if (m) res({ p, token: m[2] }); });
    p.stderr.on('data', (d) => process.stderr.write(d));
    p.on('exit', (c) => rej(new Error(`server exited ${c}`)));
  });
}
function publish(token, version, dir, extraName) {
  return execFileSync('node', [path.join(ROOT, 'shelldeck', 'tools', 'publish.js'), '--notes', `测试 ${version}`], {
    cwd: path.join(ROOT, 'shelldeck'), encoding: 'utf8',
    env: { ...process.env, SHELLDECK_SERVER: `https://127.0.0.1:${PORT}`, SHELLDECK_TOKEN: token, SHELLDECK_CA: path.join(E2E, 'cert.pem'), SHELLDECK_RELEASE_SRC: dir, SHELLDECK_VERSION: version },
  });
}

app.whenReady().then(async () => {
  const res = {};
  // Second cert for the "wrong server" case.
  const bad = path.join(E2E, 'bad'); fs.mkdirSync(bad, { recursive: true });
  if (!fs.existsSync(path.join(bad, 'cert.pem'))) execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '3', '-keyout', path.join(bad, 'key.pem'), '-out', path.join(bad, 'cert.pem'), '-subj', '/CN=Evil', '-addext', 'subjectAltName=IP:127.0.0.1'], { env: { ...process.env, MSYS_NO_PATHCONV: '1' } });
  const srv = await startServer(PORT, path.join(E2E, 'cert.pem'), path.join(E2E, 'key.pem'));
  const evil = await startServer(BAD_PORT, path.join(bad, 'cert.pem'), path.join(bad, 'key.pem'));
  // Publish 0.36.1 and 0.36.2 from release/ (real installers + blockmaps); portable for 0.36.2 = copy of 0.36.1 portable renamed.
  const rel = path.join(ROOT, 'shelldeck', 'release');
  const port362 = path.join(E2E, 'rel362'); fs.mkdirSync(port362, { recursive: true });
  for (const f of ['ShellDeck Setup 0.36.2.exe', 'ShellDeck Setup 0.36.2.exe.blockmap']) fs.copyFileSync(path.join(rel, f), path.join(port362, f));
  fs.copyFileSync(path.join(rel, 'ShellDeck-0.36.2-portable.exe'), path.join(port362, 'ShellDeck-0.36.2-portable.exe'));
  res.pub361 = publish(srv.token, '0.36.1', rel).trim().split('\n').pop();
  res.pub362 = publish(srv.token, '0.36.2', port362).trim().split('\n').pop();

  // Fake a packaged 0.36.1 app: resourcesPath with update config + app-update.yml, temp data dir.
  const resDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-res-'));
  fs.mkdirSync(path.join(resDir, 'update'));
  fs.copyFileSync(path.join(E2E, 'cert.pem'), path.join(resDir, 'update', 'server.pem'));
  fs.writeFileSync(path.join(resDir, 'update', 'update.json'), JSON.stringify({ server: `https://127.0.0.1:${PORT}`, certFile: 'server.pem' }));
  fs.writeFileSync(path.join(resDir, 'app-update.yml'), `provider: generic\nurl: https://127.0.0.1:${PORT}/update/win-x64/stable\nupdaterCacheDirName: shelldeck-updater-e2e\n`);
  Object.defineProperty(process, 'resourcesPath', { value: resDir });
  Object.defineProperty(app, 'isPackaged', { get: () => true });
  app.getVersion = () => '0.36.1';
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-data-'));
  const { Updater } = require(path.join(ROOT, 'shelldeck', 'dist', 'main', 'updater'));
  const states = [];
  const u = new Updater(dataDir, (s) => states.push(s.phase), false);
  res.config = (({ deviceId, ...c }) => ({ ...c, deviceId: deviceId.slice(0, 6) }))(u.config());
  // 1) check
  let s = await u.check(true);
  res.check = s.phase === 'available' ? { version: s.info.version, notes: s.info.notes, size: s.info.size } : s;
  // 2) download through electron-updater (generic feed, pinned cert)
  let installCall = null;
  await u.download();
  for (let i = 0; i < 120 && !['downloaded', 'error'].includes(u.state.phase); i++) await wait(500);
  res.afterDownload = u.state.phase === 'error' ? u.state.error : u.state.phase;
  res.phases = [...new Set(states)];
  // Downloaded installer in the updater cache must match the published one byte for byte.
  const cacheRoot = path.join(process.env.LOCALAPPDATA, 'shelldeck-updater-e2e', 'pending');
  const got = fs.existsSync(cacheRoot) ? fs.readdirSync(cacheRoot).filter((f) => f.endsWith('.exe')) : [];
  res.cacheFiles = got;
  if (got[0]) res.downloadedMatches = sha512(path.join(cacheRoot, got[0])) === sha512(path.join(port362, 'ShellDeck Setup 0.36.2.exe'));
  // 3) install hand-off: intercept the spawn electron-updater would do.
  const nsis = u['nsis'];
  if (nsis) {
    // spawnLog is what actually launches the installer; stub it so nothing is installed here.
    nsis.spawnLog = (file, args) => { installCall = { exe: path.basename(file), args, cached: fs.existsSync(file) || file.includes('elevate') }; return Promise.resolve(true); };
    const origQuit = app.quit; app.quit = () => {};
    const started = u.install(); await wait(1200);
    app.quit = origQuit;
    res.installReturned = started;
  }
  res.install = installCall;
  // 4) skip-version and "up to date"
  app.getVersion = () => '0.36.2';
  const u2 = new Updater(fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-data-')), () => {}, false);
  res.upToDate = (await u2.check(true)).phase;
  // 5) pinning: point at the evil server (different cert) -> rejected
  app.getVersion = () => '0.36.1';
  const ev = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-data-'));
  fs.writeFileSync(path.join(ev, 'update.json'), JSON.stringify({ server: `https://127.0.0.1:${BAD_PORT}`, pins: [u.config().pins[0]] }));
  const u3 = new Updater(ev, () => {}, false);
  const r3 = await u3.check(true);
  res.evilRejected = r3.phase === 'error' ? r3.error : r3.phase;
  // probe() shows the evil server's own fingerprint (different from the pinned one)
  const pr = await u3.probe(`https://127.0.0.1:${BAD_PORT}`);
  res.probe = { ok: pr.ok, selfSigned: pr.selfSigned, differs: pr.fingerprint !== u.config().pins[0], fp: pr.fingerprint.slice(0, 11) };
  // 6) portable path: downloads next to a fake exe dir, verified
  const exeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-port-'));
  process.env.PORTABLE_EXECUTABLE_DIR = exeDir;
  const u4 = new Updater(fs.mkdtempSync(path.join(os.tmpdir(), 'sd-e2e-data-')), () => {}, true);
  const c4 = await u4.check(true);
  res.portableOffer = c4.phase === 'available' ? c4.info.fileName : c4;
  await u4.download();
  for (let i = 0; i < 120 && !['downloaded', 'error'].includes(u4.state.phase); i++) await wait(500);
  res.portable = u4.state.phase === 'downloaded' ? { file: path.basename(u4.state.file), matches: sha512(u4.state.file) === sha512(path.join(port362, 'ShellDeck-0.36.2-portable.exe')), noPart: !fs.readdirSync(exeDir).some((f) => f.endsWith('.part')) } : u4.state;
  delete process.env.PORTABLE_EXECUTABLE_DIR;
  console.log('RES ' + JSON.stringify(res, null, 1));
  srv.p.kill(); evil.p.kill();
  fs.rmSync(path.join(process.env.LOCALAPPDATA, 'shelldeck-updater-e2e'), { recursive: true, force: true });
  app.exit(0);
});
