// v0.20 background image in the real UI: pick via settings (stubbed dialog -> real Appearance copy),
// panels translucent, popups opaque, terminal solid by default, see-through option, remove,
// survives restart (reload), and the original file can be deleted.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
const { Appearance } = require(path.join(APP, 'main', 'appearance'));
const ports = JSON.parse(fs.readFileSync(path.join(__dirname, 'ports.json'), 'utf8'));
app.disableHardwareAcceleration();
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 's34-'));
const s = new Store(dataDir); s.unlock('demo-master');
let win;
const api = new Api(s, (ch, ...a) => win && !win.isDestroyed() && win.webContents.send(ch, ...a));
api.saveProject({ name: 'liteaiss' });
const dev = s.data.envs.find((e) => e.kind === 'dev');
api.saveConnection({ id: '', envId: dev.id, name: 'app-01', type: 'ssh', host: '127.0.0.1', port: ports.ssh, username: 'test', authMethod: 'password', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 }, 'test');
s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...a) => { try { return { ok: true, value: await api[m](...a) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem']) ipcMain.handle(ch, () => null);
// Same handlers as main.ts, with the file dialog replaced by a temp copy of the user's image.
const look = new Appearance(dataDir);
const srcImg = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 's34src-')), 'wall.png');
fs.copyFileSync(process.argv[process.argv.length - 1], srcImg);
let pickPath = srcImg;
ipcMain.handle('bg:pick', () => { try { return { ok: true, value: look.importImage(pickPath) }; } catch (e) { return { ok: false, error: e.message }; } });
ipcMain.handle('bg:read', (_e, name) => { const f = look.read(String(name)); return f ? `data:${f.mime};base64,${f.data.toString('base64')}` : null; });
ipcMain.handle('bg:clear', () => look.cleanup());
const out = path.join(__dirname, 'shots34'); fs.mkdirSync(out, { recursive: true });
async function shot(name) { fs.writeFileSync(path.join(out, name + '.png'), (await win.webContents.capturePage()).toPNG()); }
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&x.textContent.includes(t));${code}})()`).catch((e) => { console.log('JSERR ' + String(e).slice(0, 200)); return 'ERR'; });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const unlock = () => js(`const pw=document.querySelector('.lock input');pw.value='demo-master';document.querySelector('.lock .btn.pri').click();await s(1800);`);
const alphaOf = (sel) => js(`const el=document.querySelector(${JSON.stringify(sel)});if(!el)return 'none';const c=getComputedStyle(el).backgroundColor;if(c.includes('/'))return Number(c.split('/').pop().replace(')',''));const m=c.match(/rgba\\(([^)]+)\\)/);if(m)return Number(m[1].split(',')[3]);return (c.startsWith('rgb(')||c.startsWith('color('))?1:c;`);
app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1500, height: 920, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  win.webContents.on('console-message', (_e, l, msg) => { if (l >= 2) console.log('CONSOLE ' + msg.slice(0, 200)); });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(700);
  await js(`localStorage.clear();document.documentElement.dataset.theme;`);
  await unlock();
  const res = {};
  res.noBgAtStart = await js(`return !document.documentElement.classList.contains('has-bg') && !document.getElementById('sd-bg');`);
  // Settings -> pick image.
  await js(`[...document.querySelectorAll('.rail>.rb')].find(x=>x.title==='设置').click();await s(500);`);
  res.section = await js(`return [...document.querySelectorAll('.set-body .sec')].map(x=>x.textContent);`);
  res.slidersDisabledBefore = await js(`return [...document.querySelectorAll('.bgset input[type=range]')].every(x=>x.disabled);`);
  await js(`q('.bgset .btn','选择图片').click();await s(1200);`);
  res.hasBg = await js(`return document.documentElement.classList.contains('has-bg') && !!document.getElementById('sd-bg');`);
  res.stored = fs.readdirSync(path.join(dataDir, 'appearance'));
  res.preview = await js(`return document.querySelector('.bgset .pvw').style.backgroundImage.startsWith('url("data:image/png');`);
  res.buttons = await js(`return [...document.querySelectorAll('.bgset .btn')].map(x=>x.textContent);`);
  res.panelAlpha = await alphaOf('.set-body');
  res.sideAlpha = await alphaOf('.rail');
  await shot('01-settings-picked');
  // Original can be deleted.
  fs.rmSync(srcImg);
  // Visibility slider -> panels more transparent.
  await js(`const r=document.querySelectorAll('.bgset input[type=range]')[0];r.value=60;r.dispatchEvent(new Event('input'));await s(200);`);
  res.panelAlphaAt60 = await alphaOf('.set-body');
  await shot('02-show-60');
  await js(`const r=document.querySelectorAll('.bgset input[type=range]')[0];r.value=28;r.dispatchEvent(new Event('input'));const b=document.querySelectorAll('.bgset input[type=range]')[1];b.value=6;b.dispatchEvent(new Event('input'));await s(200);`);
  res.blur = await js(`return document.getElementById('sd-bg').style.filter;`);
  // Popups stay opaque.
  await js(`[...document.querySelectorAll('.rail>.rb')].find(x=>x.title.startsWith('项目')||x.textContent==='▤').click();await s(300);`);
  await js(`document.querySelector('.side .grp')?.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:120,clientY:120}));await s(300);`);
  res.menuAlpha = await alphaOf('.ctxmenu');
  await js(`document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));document.querySelector('.ctxmenu')?.remove();await s(100);`);
  // Terminal: solid by default.
  await js(`[...document.querySelectorAll('.side .h')].find(r=>r.textContent.includes('app-01')).dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(2500);`);
  res.termViewportAlpha = await alphaOf('.pane.on .xterm-viewport');
  await shot('03-terminal-solid');
  // Theme switch keeps the image, recomputes colours.
  await js(`[...document.querySelectorAll('.rail>.rb')].find(x=>x.title==='设置').click();await s(400);q('.th','亮色').click();await s(300);`);
  res.lightHasBg = await js(`return document.documentElement.dataset.theme==='light' && document.documentElement.classList.contains('has-bg');`);
  res.lightPanelAlpha = await alphaOf('.set-body');
  await shot('04-light');
  // Terminal see-through.
  await js(`[...document.querySelectorAll('.bgset input[type=checkbox]')][0].click();await s(300);`);
  await js(`[...document.querySelectorAll('.tab')].find(t=>t.textContent.includes('app-01')).click();await s(500);`);
  res.termSeeThrough = await alphaOf('.pane.on .xterm-viewport');
  await shot('05-terminal-through');
  // Restart: setting persists, image read back from the copy (original already deleted).
  await win.webContents.reload(); await wait(900); await unlock();
  res.afterReload = await js(`await s(500);return document.documentElement.classList.contains('has-bg') && document.getElementById('sd-bg').style.backgroundImage.startsWith('url("data:image');`);
  // Invalid file is refused with a message.
  const bad = path.join(path.dirname(srcImg), 'evil.png'); fs.writeFileSync(bad, 'MZ\x90\x00not image'); pickPath = bad;
  await js(`[...document.querySelectorAll('.rail>.rb')].find(x=>x.title==='设置').click();await s(400);q('.bgset .btn','更换图片').click();await s(600);`);
  res.badToast = await js(`return [...document.querySelectorAll('.toast')].map(x=>x.textContent).join('|');`);
  res.stillHasBg = await js(`return document.documentElement.classList.contains('has-bg');`);
  // Remove.
  await js(`q('.bgset .btn','移除').click();await s(500);`);
  res.removed = await js(`return !document.documentElement.classList.contains('has-bg') && !document.getElementById('sd-bg') && !document.documentElement.style.getPropertyValue('--bg');`);
  res.storedAfterRemove = fs.existsSync(path.join(dataDir, 'appearance')) ? fs.readdirSync(path.join(dataDir, 'appearance')) : [];
  res.panelAlphaAfterRemove = await alphaOf('.set-body');
  await shot('06-removed');
  console.log('RES ' + JSON.stringify(res, null, 1));
  console.log('DONE');
  api.closeAll(); app.quit();
});
app.on('window-all-closed', () => app.quit());
