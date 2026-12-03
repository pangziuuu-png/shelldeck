// v0.24 toolbox in the real renderer: every tool with real input, results checked, screenshots.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
app.disableHardwareAcceleration();
const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's41-'))); s.unlock('demo-master');
let win;
const api = new Api(s, (ch, ...a) => win && !win.isDestroyed() && win.webContents.send(ch, ...a));
api.saveProject({ name: 'liteaiss', code: 'LITEAISS' });
s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...a) => { try { return { ok: true, value: await api[m](...a) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem', 'bg:read', 'bg:pick', 'bg:clear', 'update:info']) ipcMain.handle(ch, () => null);
// File hashing goes through main: use the real implementation shape.
const crypto = require('crypto');
const hashFile = path.join(os.tmpdir(), 's41-hash.txt');
fs.writeFileSync(hashFile, 'The quick brown fox jumps over the lazy dog');
ipcMain.handle('tools:hashFile', (_e, p) => { const b = fs.readFileSync(p); return { name: path.basename(p), size: b.length, md5: crypto.createHash('md5').update(b).digest('hex'), sha1: crypto.createHash('sha1').update(b).digest('hex'), sha256: crypto.createHash('sha256').update(b).digest('hex') }; });
ipcMain.handle('tools:pickHashFile', () => hashFile);
let saved = null;
ipcMain.handle('tools:saveBytes', (_e, name, bytes) => { saved = { name, n: bytes.length }; return 'C:\\tmp\\decoded.bin'; });
const pre = path.join(__dirname, 'shot-preload-tools.js');
fs.writeFileSync(pre, fs.readFileSync(path.join(__dirname, 'shot-preload.js'), 'utf8').replace('  update: {', "  tools: { hashFile: (p) => ipcRenderer.invoke('tools:hashFile', p), pickHashFile: () => ipcRenderer.invoke('tools:pickHashFile'), saveBytes: (n, b) => ipcRenderer.invoke('tools:saveBytes', n, b) },\n  update: {"));
const out = path.join(__dirname, 'shots41'); fs.mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (n) => { await wait(350); fs.writeFileSync(path.join(out, n + '.png'), (await win.webContents.capturePage()).toPNG()); };
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&(!t||x.textContent.includes(t)));const setv=(el,v)=>{el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}))};${code}})()`).catch((e) => { console.log('JSERR ' + String(e).slice(0, 200)); return 'ERR'; });
const tool = (name) => js(`q('.tl-it','${name}').click();await s(300);`);
app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1500, height: 900, show: true, webPreferences: { preload: pre, contextIsolation: true } });
  win.webContents.on('console-message', (_e, l, m) => { if (l >= 2) console.log('CONSOLE ' + m.slice(0, 200)); });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(700);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');if(pw){pw.value='demo-master';document.querySelector('.lock .btn.pri').click();}await s(2200);`);
  const res = {};
  await js(`[...document.querySelectorAll('.rail>.rb')].find(x=>x.title==='工具箱').click();await s(600);`);
  res.list = await js(`return [...document.querySelectorAll('.tl-it')].map(x=>x.textContent)`);
  // JSON
  await js(`setv(document.querySelector('.tl-pane textarea'),'{"code":0,"data":{"token":"eyJhbGciOi...","expire":1795662096,"list":[{"id":1,"name":"app-01","ok":true},{"id":2,"name":"db","ok":false}]},"msg":null}');await s(200);`);
  res.jsonStatus = await js(`return document.querySelector('.tl-pane .tl-st').textContent`);
  res.jsonLines = await js(`return document.querySelectorAll('.tl-gut > div').length`);
  res.jsonHint = await js(`return document.querySelector('.tl-hint')?.textContent`);
  await shot('01-json');
  await js(`setv(document.querySelector('.tl-pane textarea'),'{\\n  "a": 1,\\n}');await s(200);`);
  res.jsonError = await js(`return document.querySelector('.tl-pane .tl-st').textContent + ' | ' + document.querySelector('.tl-errline')?.innerText.replace(/\\n/g,' / ')`);
  await shot('02-json-error');
  // search
  await js(`setv(document.querySelector('.tl-search'),'sha');await s(200);`);
  res.search = await js(`return [...document.querySelectorAll('.tl-it')].map(x=>x.textContent)`);
  await js(`setv(document.querySelector('.tl-search'),'');await s(200);`);
  // Base64 -> JSON hand-off
  await tool('Base64');
  await js(`setv(document.querySelector('.tl-tool textarea'),'eyJ1c2VyIjoi5byg5LiJIiwicm9sZSI6ImFkbWluIn0=');await s(200);`);
  res.b64 = await js(`return document.querySelectorAll('.tl-tool textarea')[1].value + ' | ' + document.querySelector('.tl-tool .tl-st').textContent`);
  await shot('03-base64');
  await js(`setv(document.querySelector('.tl-tool textarea'),'iVBORw0KGgoAAAANSUhEUg==');await s(200);`);
  res.b64Binary = await js(`return document.querySelector('.tl-tool .tl-st').textContent`);
  await js(`q('.tl-st .tl-cp','另存为文件').click();await s(300);`);
  res.savedBytes = saved;
  await js(`setv(document.querySelector('.tl-tool textarea'),'eyJ1c2VyIjoi5byg5LiJIiwicm9sZSI6ImFkbWluIn0=');await s(200);q('.tl-cp','用 JSON 工具打开').click();await s(600);`);
  res.handoff = await js(`return [document.querySelector('.tl-it.on')?.textContent, document.querySelector('.tl-pane .tl-st')?.textContent]`);
  // URL
  await tool('URL');
  await js(`setv(document.querySelector('.tl-tool textarea'),'https://x.com/api?name=%E5%BC%A0%E4%B8%89&q=a+b&page=2');await s(200);`);
  res.url = await js(`return [...document.querySelectorAll('.tl-ptr')].map(r=>r.innerText.replace(/\\n/g,' '))`);
  await shot('04-url');
  // JWT
  await tool('JWT');
  await js(`setv(document.querySelector('.tl-tool textarea'),'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ6aGFuZ3NhbiIsImV4cCI6MTc5NTY2MjA5Nn0.k3Jx9Qw');await s(200);`);
  res.jwt = await js(`return document.querySelector('.tl-kv')?.innerText.replace(/\\n/g,' | ')`);
  res.jwtWarn = await js(`return document.querySelector('.tl-warn')?.textContent`);
  await shot('05-jwt');
  // Hash text + compare, then file
  await tool('哈希');
  await js(`setv(document.querySelector('.tl-tool textarea'),'The quick brown fox jumps over the lazy dog');await s(400);setv(document.querySelector('.tl-tool input.mono'),'SHA256: D7A8FBB307D7809469CA9ABCB0082E4F8D5651E46D3CDB762D02D0BF37C9E592');await s(200);`);
  res.hashText = await js(`return document.querySelector('.tl-kv')?.innerText.replace(/\\n/g,' ')`);
  res.hashVerdict = await js(`return [...document.querySelectorAll('.tl-tool .tl-st')].pop()?.textContent`);
  await shot('06-hash');
  await js(`q('.tl-seg span','文件').click();await s(200);document.querySelector('.tl-drop').click();await s(600);`);
  res.hashFile = await js(`return document.querySelector('.tl-kv')?.innerText.replace(/\\n/g,' ').slice(0,60)`);
  // Time
  await tool('时间戳');
  await js(`const i=document.querySelectorAll('.tl-tool input.in');setv(i[0],'1795662096123');await s(100);setv(i[1],'2026-11-26 11:01:36');await s(200);`);
  res.time = await js(`return [...document.querySelectorAll('.tl-kv')].map(k=>k.innerText.replace(/\\n/g,' ').slice(0,140))`);
  await shot('07-time');
  // Subnet
  await tool('子网');
  await js(`const i=document.querySelectorAll('.tl-tool input.in');setv(i[0],'172.16.28.0/22');await s(100);setv(i[1],'172.16.30.15');await s(200);`);
  res.subnet = await js(`return document.querySelector('.tl-kv')?.innerText.replace(/\\n/g,' ').slice(0,200)`);
  res.subnetIn = await js(`return [...document.querySelectorAll('.tl-tool .tl-st')].pop()?.textContent`);
  await shot('08-subnet');
  // Diff
  await tool('文本对比');
  await js(`const t=document.querySelectorAll('.tl-tool textarea');setv(t[0],'server.port=8080\\nurl=jdbc:mysql://10.8.1.30:3306/app\\nredis=10.8.1.40\\nlevel=INFO');setv(t[1],'server.port=8080\\nurl=jdbc:mysql://10.8.1.31:3306/app\\nredis=10.8.1.40\\nlevel=DEBUG\\nfeature=true');await s(300);`);
  res.diff = await js(`return document.querySelector('.tl-bar .tl-st')?.textContent + ' | ' + [...document.querySelectorAll('.tl-diff > div')].map(d=>d.className||'=').join(',')`);
  await shot('09-diff');
  // Tool state survives switching tools; nothing persisted to localStorage / disk.
  await tool('JSON');
  res.jsonKept = await js(`return document.querySelector('.tl-pane textarea').value.length > 0`);
  res.storage = await js(`return Object.keys(localStorage).filter(k=>/tool|json|b64|jwt/i.test(k))`);
  console.log('RES ' + JSON.stringify(res, null, 1));
  console.log('DONE');
  fs.rmSync(pre, { force: true });
  api.closeAll(); app.quit();
});
app.on('window-all-closed', () => app.quit());
