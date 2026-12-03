// Screenshot the user's Open Design prototype (reference design) for SSH / MySQL / Redis tabs, at the
// same window size and theme as shot59-61, so they can be compared side by side with the real app.
const { app, BrowserWindow } = require('electron');
const fs = require('fs'), path = require('path');
const REF = process.argv.find((a) => a.endsWith('index.html'));
app.disableHardwareAcceleration();
setTimeout(() => { console.log('TIMEOUT'); app.exit(1); }, 60000);
const out = path.join(__dirname, 'shotsref'); fs.mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1440, height: 860, show: true, webPreferences: { contextIsolation: true, sandbox: true } });
  win.webContents.on('console-message', (_e, l, m) => { if (l >= 2) console.log('CONSOLE ' + m.slice(0, 200)); });
  await win.loadFile(REF); await wait(1200);
  const js = (c) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));${c}})()`).catch((e) => 'JSERR ' + e);
  const shot = async (n) => { await wait(900); fs.writeFileSync(path.join(out, n + '.png'), (await win.webContents.capturePage()).toPNG()); };
  // Unlock if the prototype starts locked.
  await js(`const pw=document.querySelector('#lockT')?.closest('div')?.querySelector('input');if(pw){pw.value='x';pw.form?.requestSubmit?.();document.querySelector('.lock .btn.pri, [data-x="unlock"]')?.click();}await s(500);`);
  for (const [cid, n] of (process.env.REF_SET === '2' ? [['c4', 'ref-kafka'], ['c9', 'ref-es'], ['c10', 'ref-nacos'], ['c11', 'ref-zk']] : [['c1', 'ref-ssh'], ['c2', 'ref-mysql'], ['c7', 'ref-redis']])) {
    const r = await js(`if(typeof openConn!=='function')return 'no openConn';openConn('${cid}');await s(1200);return document.querySelector('.ctool .nm')?.textContent`);
    console.log(n, r);
    await shot(n);
  }
  console.log('DONE');
  app.exit(0);
});
