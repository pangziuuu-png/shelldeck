// What does setCertificateVerifyProc receive for a self-signed cert, and does accepting it work with net.fetch?
const { app, net, session } = require('electron');
const path = require('path'), os = require('os');
const { spawn } = require('child_process');
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const E2E = path.join(os.tmpdir(), 'sd-e2e');
  const p = spawn('node', [path.join(__dirname, 'upd-server.mjs'), '18945', path.join(E2E, 'cert.pem'), path.join(E2E, 'key.pem')], { cwd: __dirname });
  await new Promise((r) => p.stdout.on('data', (d) => /READY/.test(String(d)) && r()));
  const ses = session.fromPartition('probe-x');
  const seen = [];
  ses.setCertificateVerifyProc((req, cb) => { seen.push({ host: req.hostname, fp: req.certificate.fingerprint, verify: req.verificationResult, err: req.errorCode }); cb(0); });
  try { const r = await net.fetch('https://127.0.0.1:18945/healthz', { session: ses }); console.log('fetch with session', r.status, await r.text()); } catch (e) { console.log('fetch err', e.message); }
  try { const r = await ses.fetch('https://127.0.0.1:18945/healthz'); console.log('ses.fetch', r.status, await r.text()); } catch (e) { console.log('ses.fetch err', e.message); }
  console.log('SEEN', JSON.stringify(seen));
  p.kill(); app.exit(0);
});
