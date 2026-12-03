// v0.12 cert center UI: tree by project/env, folder drop -> inline preview -> import, move by drag.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
const FIX = path.join(__dirname, '..', 'shelldeck', 'src', 'main', 'tests', 'fixtures', 'certs');
app.disableHardwareAcceleration();
const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's20-')));
store.unlock('demo-master');
let win;
const api = new Api(store, (ch, ...a) => win && win.webContents.send(ch, ...a));
api.saveProject({ name: 'liteaiss' });
api.saveProject({ name: '某银行项目' });
// One pre-existing shared cert so 通用 isn't empty and duplicate detection has something to hit.
api.importCert('root-ca.pem', fs.readFileSync(path.join(FIX, 'ca.pem'), 'utf8'));
store.save(); store.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...a) => { try { return { ok: true, value: await api[m](...a) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const c of ['dlg:openFiles', 'dlg:openText', 'diag', 'os:openLocal', 'os:showItem']) ipcMain.handle(c, () => null);
// The folder picker returns the fixture folder.
ipcMain.handle('dlg:saveDir', () => FIX);
async function shot(name) { fs.mkdirSync(path.join(__dirname, 'shots20'), { recursive: true }); fs.writeFileSync(path.join(__dirname, 'shots20', name + '.png'), (await win.webContents.capturePage()).toPNG()); }
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&x.textContent.includes(t));${code}})()`).catch((e) => { console.log('JSERR ' + String(e).slice(0, 200)); return 'ERR'; });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1500, height: 920, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  win.webContents.on('console-message', (_e, l, msg) => { if (l >= 2) console.log('CONSOLE ' + msg.slice(0, 200)); });
  await win.loadFile(path.join(APP, 'renderer', 'index.html'));
  await wait(700);
  const res = {};
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');pw.value='demo-master';document.querySelector('.lock .btn.pri').click();await s(1500);`);
  await js(`[...document.querySelectorAll('.rail>.rb')].find(x=>x.title.includes('证书')).click();await s(600);`);
  res.treeNodes = await js(`return [...document.querySelectorAll('.cert-center .tn')].map(x=>x.textContent.trim());`);
  res.commonCount = await js(`return document.querySelectorAll('.cert-center .ct-body tr').length-1;`);
  // Select liteaiss / 测试 and pick the folder via the 选择文件夹 button.
  await js(`const t=[...document.querySelectorAll('.cert-center .tn.l1')].filter(x=>x.offsetParent)[1];t.click();await s(300);`);
  res.head = await js(`return document.querySelector('.cert-center .ct-head').textContent;`);
  await shot('01-empty-env');
  await js(`q('.cert-center .ct-acts .btn','选择文件夹').click();await s(1200);`);
  res.previewRows = await js(`return [...document.querySelectorAll('.cert-center .ct-prev tr')].slice(1).map(r=>[r.children[1].querySelector('input')?.value??r.children[1].textContent, r.className, r.children[0].querySelector('input').checked]);`);
  res.importBtn = await js(`return q('.cert-center .ct-foot .btn.pri','导入').textContent;`);
  await shot('02-preview');
  // Fill the passphrase for enc.key, then import.
  await js(`const p=document.querySelector('.cert-center .ct-prev .in.pass');p.value='secret123';p.dispatchEvent(new Event('input'));await s(100);`);
  await js(`q('.cert-center .ct-foot .btn.pri','导入').click();await s(1200);`);
  res.afterImportRows = await js(`return [...document.querySelectorAll('.cert-center .ct-body tr')].slice(1).map(r=>r.children[0].textContent+' | '+r.children[1].textContent);`);
  res.toast = await js(`return [...document.querySelectorAll('.toast')].map(t=>t.textContent).join(' / ');`);
  await shot('03-imported');
  // Move kafka/client.crt to 通用 by dragging the row onto the tree node (DataTransfer is real here).
  await js(`const row=[...document.querySelectorAll('.cert-center .ct-body tr')].find(r=>r.textContent.includes('kafka/client.crt'));
    const dt=new DataTransfer();row.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:dt}));
    const tgt=document.querySelector('.cert-center .tn');tgt.dispatchEvent(new DragEvent('dragover',{bubbles:true,cancelable:true,dataTransfer:dt}));
    tgt.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}));await s(800);`);
  res.movedPlace = store.data.certs.find((c) => c.name === 'kafka/client.crt')?.envId === undefined;
  res.treeAfter = await js(`return [...document.querySelectorAll('.cert-center .tn')].map(x=>x.textContent.trim());`);
  // The connection editor groups certs: this environment first, then 通用.
  await js(`document.querySelector('.rail .side-toggle').classList.contains('on')||document.querySelector('.rail .side-toggle').click();await s(200);
    const env=[...document.querySelectorAll('.side .grp.i1')].filter(x=>x.offsetParent)[1];env.querySelector('.acts span').click();await s(600);
    const k=[...document.querySelectorAll('.mask .rad span')].find(x=>x.textContent==='私钥');if(k)k.click();await s(300);`);
  res.optgroups = await js(`return [...document.querySelectorAll('.mask optgroup')].map(g=>g.label+':'+g.children.length);`);
  await shot('04-conn-editor');
  console.log('RES ' + JSON.stringify(res, null, 1));
  console.log('DONE');
  api.closeAll(); app.quit();
});
app.on('window-all-closed', () => app.quit());
