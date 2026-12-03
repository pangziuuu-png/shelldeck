// Does net.request({session}) honour the session's setCertificateVerifyProc? (electron-updater uses it.)
const { app, net, session } = require('electron');
const path = require('path'), os = require('os');
const { spawn } = require('child_process');
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const E2E = path.join(os.tmpdir(), 'sd-e2e');
  const p = spawn('node', [path.join(__dirname, 'upd-server.mjs'), '18946', path.join(E2E, 'cert.pem'), path.join(E2E, 'key.pem')], { cwd: __dirname });
  await new Promise((r) => p.stdout.on('data', (d) => /READY/.test(String(d)) && r()));
  const ses = session.fromPartition('electron-updater', { cache: false });
  let called = 0;
  ses.setCertificateVerifyProc((req, cb) => { called++; cb(0); });
  const out = await new Promise((resolve) => {
    const r = net.request({ url: 'https://127.0.0.1:18946/healthz', session: ses });
    r.on('response', (res) => { let b = ''; res.on('data', (d) => (b += d)); res.on('end', () => resolve(`net.request ${res.statusCode} ${b}`)); });
    r.on('error', (e) => resolve(`net.request err ${e.message}`));
    r.end();
  });
  console.log(out, '| verifyProc calls:', called);
  p.kill(); app.exit(0);
});
