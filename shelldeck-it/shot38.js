// v0.22 update UI in the real renderer: title-bar pill, bottom-right card (available / downloading /
// downloaded, installed + portable), restart warning with session counts, mandatory dialog that can't be
// closed, and Settings -> 升级与服务器 (status, prefs, change server with fingerprint confirmation).
// The update IPC is stubbed here (the real client<->server path is covered by upd-e2e.js).
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
app.disableHardwareAcceleration();
const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's38-'))); s.unlock('demo-master');
let win;
const api = new Api(s, (ch, ...a) => win && !win.isDestroyed() && win.webContents.send(ch, ...a));
api.saveProject({ name: 'liteaiss', code: 'LITEAISS' });
const dev = s.data.envs.find((e) => e.kind === 'dev');
api.saveConnection({ id: '', envId: dev.id, name: 'app-01', type: 'ssh', host: '10.1.1.1', port: 22, username: 'root', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 }, 'x');
s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...a) => { try { return { ok: true, value: await api[m](...a) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem', 'bg:read', 'bg:pick', 'bg:clear']) ipcMain.handle(ch, () => null);

// ---- update stub -------------------------------------------------------------
const OFFER = { version: '0.22.1', notes: '· 新增：检查更新、自动升级\n· 项目编号：导入时按编号对应\n· 修复：背景图下拉框透明', mandatory: false, minVersion: null, size: 81727427, portable: false, fileName: 'ShellDeck Setup 0.22.1.exe' };
let cfg = { server: 'https://172.16.28.99:8443', pins: ['6F:2A:91:3C:8D:4E:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:01:02:03:04:05:06:07:08:C4:0E'], channel: 'stable', autoCheck: true, deviceId: 'sd-k3Jx9…', source: 'builtin' };
let state = { phase: 'none', lastCheck: Date.now() };
let portable = false;
let busy = { sessions: 3, transfers: 1 };
const calls = [];
const push = (s) => { state = s; win && !win.isDestroyed() && win.webContents.send('update:state', s); };
const info = () => ({ version: '0.22.0', portable, state, config: cfg, builtin: { server: 'https://172.16.28.99:8443', pins: cfg.pins } });
ipcMain.handle('update:info', () => info());
ipcMain.handle('update:check', () => { calls.push('check'); push({ phase: 'none', lastCheck: Date.now() }); return info(); });
ipcMain.handle('update:download', () => { calls.push('download'); push({ phase: 'downloading', info: { ...OFFER, portable }, percent: 46, transferred: 13_000_000, total: 28_100_000, bytesPerSecond: 4_400_000 }); return true; });
ipcMain.handle('update:cancel', () => { calls.push('cancel'); push({ phase: 'available', info: { ...OFFER, portable } }); return true; });
ipcMain.handle('update:skip', (_e, v) => { calls.push('skip:' + v); push({ phase: 'none', lastCheck: Date.now() }); return true; });
ipcMain.handle('update:busy', () => busy);
ipcMain.handle('update:install', () => { calls.push('install'); return true; });
ipcMain.handle('update:showFile', () => { calls.push('showFile'); return true; });
ipcMain.handle('update:prefs', (_e, p) => { calls.push('prefs:' + JSON.stringify(p)); cfg = { ...cfg, ...p }; return info(); });
ipcMain.handle('update:probe', (_e, srv) => {
  calls.push('probe:' + srv);
  if (/10\.20\.1\.8/.test(srv)) return { server: srv.replace(/\/$/, ''), ok: true, fingerprint: '91:7C:0B:3E:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:A8:12', selfSigned: true };
  if (/upd\.example\.com/.test(srv)) return { server: srv.replace(/\/$/, ''), ok: true, fingerprint: 'CA:FE', selfSigned: false };
  return { server: srv, ok: false, fingerprint: '', selfSigned: false, error: '连不上服务器（端口没开或服务没启动）' };
});
ipcMain.handle('update:setServer', (_e, srv, fp) => { calls.push(`setServer:${srv}:${fp.slice(0, 11)}`); cfg = { ...cfg, server: srv, pins: fp && fp !== 'CA:FE' ? [fp] : [], source: 'user' }; return info(); });
ipcMain.handle('update:resetServer', () => { calls.push('resetServer'); cfg = { ...cfg, server: 'https://172.16.28.99:8443', source: 'builtin' }; return info(); });

const out = path.join(__dirname, 'shots38'); fs.mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (n) => { await wait(350); fs.writeFileSync(path.join(out, n + '.png'), (await win.webContents.capturePage()).toPNG()); };
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&(!t||x.textContent.includes(t)));const setv=(el,v)=>{el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}))};${code}})()`).catch((e) => { console.log('JSERR ' + String(e).slice(0, 200)); return 'ERR'; });
app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1500, height: 920, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  win.webContents.on('console-message', (_e, l, m) => { if (l >= 2) console.log('CONSOLE ' + m.slice(0, 200)); });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(700);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');if(pw){pw.value='demo-master';document.querySelector('.lock .btn.pri').click();}await s(2200);`);
  const res = {};
  res.noPillWhenUpToDate = await js(`return getComputedStyle(document.querySelector('.up-pill')).display === 'none' && !document.querySelector('.up-card')`);
  // 1) available
  push({ phase: 'available', info: OFFER }); await wait(500);
  res.pill = await js(`return document.querySelector('.up-pill')?.textContent`);
  res.card = await js(`return document.querySelector('.up-card')?.innerText.replace(/\\n/g,' | ')`);
  await shot('01-available');
  // 2) downloading
  await js(`q('.up-card .btn','下载').click();await s(600);`);
  res.downloading = await js(`return document.querySelector('.up-card')?.innerText.replace(/\\n/g,' | ')`);
  res.pillDownloading = await js(`return document.querySelector('.up-pill')?.textContent`);
  res.progWidth = await js(`return document.querySelector('.up-prog b').style.width`);
  await shot('02-downloading');
  // 3) downloaded -> restart prompt warns about open sessions
  push({ phase: 'downloaded', info: OFFER }); await wait(500);
  res.downloaded = await js(`return document.querySelector('.up-card')?.innerText.replace(/\\n/g,' | ')`);
  await shot('03-downloaded');
  await js(`q('.up-card .btn.pri','立即重启升级').click();await s(700);`);
  res.restartDlg = await js(`return document.querySelector('.mask .dlg')?.innerText.replace(/\\n/g,' | ')`);
  await shot('04-restart-confirm');
  await js(`q('.mask .btn','取消').click();await s(300);`);
  res.installNotCalledOnCancel = !calls.includes('install');
  await js(`q('.up-card .btn.pri','立即重启升级').click();await s(600);q('.mask .btn.pri','立即重启升级').click();await s(600);`);
  res.installCalled = calls.includes('install');
  // 4) 关闭软件时再装 + skip
  push({ phase: 'available', info: OFFER }); await wait(400);
  await js(`q('.up-card .btn.ghost','跳过这个版本').click();await s(500);`);
  res.skipCall = calls.find((c) => c.startsWith('skip:'));
  res.cardGoneAfterSkip = await js(`return !document.querySelector('.up-card')`);
  // 5) portable variant
  portable = true;
  push({ phase: 'available', info: { ...OFFER, portable: true, fileName: 'ShellDeck-0.22.1-portable.exe' } }); await wait(500);
  res.portableCard = await js(`return document.querySelector('.up-card')?.innerText.replace(/\\n/g,' | ')`);
  await shot('05-portable-available');
  push({ phase: 'downloaded', info: { ...OFFER, portable: true }, file: 'D:\\工具\\ShellDeck-0.22.1-portable.exe' }); await wait(500);
  res.portableDone = await js(`return document.querySelector('.up-card')?.innerText.replace(/\\n/g,' | ')`);
  await shot('06-portable-downloaded');
  await js(`q('.up-card .btn.pri','打开所在文件夹').click();await s(300);`);
  res.showFileCalled = calls.includes('showFile');
  portable = false;
  // 6) mandatory: dialog with no close button, Esc does nothing
  push({ phase: 'available', info: { ...OFFER, mandatory: true, minVersion: '0.21.0' } }); await wait(700);
  res.forceDlg = await js(`return document.querySelector('.up-force .dlg')?.innerText.replace(/\\n/g,' | ')`);
  res.forceNoClose = await js(`const x=document.querySelector('.up-force .dlg-head .x');return !x || getComputedStyle(x).display==='none'`);
  await shot('07-mandatory');
  await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));await s(300);`);
  res.forceStillThere = await js(`return !!document.querySelector('.up-force')`);
  await js(`q('.up-force .btn.pri','下载并升级').click();await s(400);`);
  push({ phase: 'downloading', info: { ...OFFER, mandatory: true }, percent: 72, transferred: 20_000_000, total: 28_100_000, bytesPerSecond: 3_000_000 }); await wait(500);
  res.forceProgress = await js(`return document.querySelector('.up-force .up-pmeta')?.textContent`);
  await shot('08-mandatory-downloading');
  push({ phase: 'downloaded', info: { ...OFFER, mandatory: true } }); await wait(800);
  res.forceRestart = await js(`return document.querySelector('.mask .dlg')?.innerText.replace(/\\n/g,' | ')`);
  res.forceRestartOneButton = await js(`return [...document.querySelectorAll('.mask .dlg-foot .btn')].map(b=>b.textContent)`);
  await shot('09-mandatory-restart');
  res.forceRestartNoClose = await js(`const x=document.querySelector('.mask .dlg-head .x');return !x || getComputedStyle(x).display==='none'`);
  // Closing it is not allowed: the dialog comes straight back.
  await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));await s(700);`);
  res.forceRestartReturns = await js(`return !!document.querySelector('.mask .dlg')`);
  await js(`q('.mask .btn.pri','立即重启升级').click();await s(500);`);
  // 7) settings page
  push({ phase: 'none', lastCheck: Date.now() }); await wait(600);
  await js(`document.querySelectorAll('.mask').forEach(m=>m.remove());await s(200);`);
  await js(`[...document.querySelectorAll('.rail>.rb')].find(x=>x.title==='设置').click();await s(600);q('.set-nav div','升级与服务器').click();await s(800);`);
  res.setNav = await js(`return [...document.querySelectorAll('.set-nav div')].map(d=>d.textContent)`);
  res.setBody = await js(`return document.querySelector('.ups')?.innerText.replace(/\\n/g,' | ')`);
  await shot('10-settings');
  await js(`q('.ups .btn.pri','检查更新').click();await s(600);`);
  res.checkCalled = calls.includes('check');
  await js(`[...document.querySelectorAll('.ups .ck-row input')][1].click();await s(500);`);
  res.betaPref = calls.find((c) => c.includes('beta'));
  // change server: bad address, then self-signed with fingerprint confirm
  await js(`q('.ups .btn','修改服务器…').click();await s(500);`);
  await js(`setv(document.querySelector('.ups input.mono'),'https://10.20.1.9:8443');q('.ups .btn','测试连接').click();await s(700);`);
  res.probeFail = await js(`return document.querySelector('.ups .bad')?.textContent`);
  res.saveDisabledOnFail = await js(`return q('.ups .btn','保存').disabled`);
  await shot('11-server-error');
  await js(`const i=document.querySelector('.ups input.mono');setv(i,'');await s(100);setv(i,'https://10.20.1.8:8443');await s(200);q('.ups .btn','测试连接').click();await s(900);`);
  res.trustBox = await js(`return document.querySelector('.ups-trust')?.innerText.replace(/\\n/g,' | ')`);
  res.saveLabel = await js(`return q('.ups .btn','信任并保存')?.textContent`);
  await shot('12-server-trust');
  await js(`q('.ups .btn','信任并保存').click();await s(800);`);
  res.setServerCall = calls.find((c) => c.startsWith('setServer:'));
  res.afterSave = await js(`return document.querySelector('.ups')?.innerText.replace(/\\n/g,' | ')`);
  await shot('13-server-saved');
  res.calls = calls;
  console.log('RES ' + JSON.stringify(res, null, 1));
  console.log('DONE');
  api.closeAll(); app.quit();
});
app.on('window-all-closed', () => app.quit());
