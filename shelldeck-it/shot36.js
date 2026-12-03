// Live admin UI on 172.16.28.99: log in as admin (password read over SSH, never stored), take screenshots
// of every page, open the 0.20.0 drawer. Read-only: nothing is saved, published or withdrawn.
const { app, BrowserWindow, session } = require('electron');
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { execFileSync } = require('child_process');
app.disableHardwareAcceleration();
const CA = path.join(__dirname, '..', 'shelldeck-server', '.local', 'server.pem');
const BASE = 'https://172.16.28.99:8443';
const out = path.join(__dirname, 'shots36'); fs.mkdirSync(out, { recursive: true });
const fp = new crypto.X509Certificate(fs.readFileSync(CA)).fingerprint256;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  session.defaultSession.setCertificateVerifyProc((r, cb) => cb(r.hostname === '172.16.28.99' && r.certificate.fingerprint === `sha256/${Buffer.from(fp.replace(/:/g, ''), 'hex').toString('base64')}` ? 0 : -2));
  const pw = execFileSync('node', [path.join(__dirname, 'rsh.js'), 'exec', 'sed -n "s/^admin password: //p" /root/shelldeck-credentials.txt'], { env: { ...process.env, MSYS_NO_PATHCONV: '1' }, encoding: 'utf8' }).trim();
  const win = new BrowserWindow({ width: 1680, height: 960, show: true });
  const errors = [];
  win.webContents.on('console-message', (_e, l, m) => { if (l >= 2) errors.push(m); });
  const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&(!t||x.textContent.includes(t)));const setv=(el,v)=>{el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}))};${code}})()`).catch((e) => { errors.push(String(e)); });
  const shot = async (n) => { await wait(400); fs.writeFileSync(path.join(out, n + '.png'), (await win.webContents.capturePage()).toPNG()); };
  await win.loadURL(BASE + '/'); await wait(1000);
  win.webContents.setZoomFactor(Math.min(1, (await win.webContents.executeJavaScript('innerWidth')) / 1600)); await wait(300);
  const res = { url: await js('return location.href') };
  await shot('01-login');
  await win.webContents.executeJavaScript(`(()=>{const i=document.querySelectorAll('.lbox input');i[0].value='admin';i[0].dispatchEvent(new Event('input'));i[1].value=${JSON.stringify(pw)};i[1].dispatchEvent(new Event('input'));document.querySelector('.lbox .btn').click();})()`);
  await wait(2000);
  res.loggedIn = await js(`return !!document.querySelector('.nav')`);
  await shot('02-overview');
  await js(`location.hash='#/releases';await s(1000);const r=[...document.querySelectorAll('.tr.rel:not(.th)')][0];r&&r.click();await s(1200);`);
  res.releases = await js(`return [...document.querySelectorAll('.tr.rel:not(.th)')].map(r=>r.innerText.replace(/\\n/g,' '))`);
  await shot('03-releases');
  for (const [hash, name] of [['devices', '04-devices'], ['users', '05-users'], ['tokens', '06-tokens'], ['audit', '07-audit']]) { await js(`location.hash='#/${hash}';await s(1000);`); await shot(name); }
  await js(`q('.me>button').click();await s(200);q('.menu div','退出登录').click();await s(800);`);
  res.loggedOut = await js(`return !!document.querySelector('.lbox')`);
  res.errors = errors;
  console.log('RES ' + JSON.stringify(res, null, 1));
  app.quit();
});
