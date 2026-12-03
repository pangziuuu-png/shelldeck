// tcpdump commands: 抓包 chip in the command library, and the SSH terminal's command picker lists them
// and fills ${port}.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
const ports = JSON.parse(fs.readFileSync(path.join(__dirname, 'ports.json'), 'utf8'));
app.disableHardwareAcceleration();
const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's30-'))); s.unlock('demo-master');
let win;
const api = new Api(s, (ch, ...a) => win && !win.isDestroyed() && win.webContents.send(ch, ...a));
api.saveProject({ name: 'p' });
api.saveConnection({ id: '', envId: s.data.envs[2].id, name: 'app-01', type: 'ssh', host: '127.0.0.1', port: ports.ssh, username: 'test', authMethod: 'password', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 }, 'test');
s.save(); s.lock();
const typed = [];
const ow = api.shellWrite.bind(api);
api.shellWrite = (sid, d) => { typed.push(d); return ow(sid, d); };
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...a) => { try { return { ok: true, value: await api[m](...a) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem']) ipcMain.handle(ch, () => null);
async function shot(name) { fs.mkdirSync(path.join(__dirname, 'shots30'), { recursive: true }); fs.writeFileSync(path.join(__dirname, 'shots30', name + '.png'), (await win.webContents.capturePage()).toPNG()); }
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&x.textContent.includes(t));${code}})()`).catch((e) => { console.log('JSERR ' + String(e).slice(0, 200)); return 'ERR'; });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1400, height: 900, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  win.webContents.on('console-message', (_e, l, msg) => { if (l >= 2) console.log('CONSOLE ' + msg.slice(0, 200)); });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(700);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');pw.value='demo-master';document.querySelector('.lock .btn.pri').click();await s(1800);`);
  const res = {};
  // Command library: the 抓包 chip filters to the tcpdump commands.
  await js(`[...document.querySelectorAll('.rail>.rb')].find(x=>x.title.startsWith('命令库')).click();await s(500);`);
  res.chips = await js(`return [...document.querySelectorAll('.chips span')].map(x=>x.textContent);`);
  await js(`q('.chips span','抓包').click();await s(300);`);
  res.libTitles = await js(`return [...document.querySelectorAll('.cmd-card .t')].map(x=>x.textContent.trim());`);
  await shot('01-library');
  // SSH terminal: the toolbar 命令库 picker includes them, and filling ${port} types the right command.
  await js(`[...document.querySelectorAll('.rail>.rb')].find(x=>x.title.startsWith('项目')).click();await s(400);`);
  await js(`[...document.querySelectorAll('.side .h')].find(r=>r.textContent.includes('app-01')).dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(2500);`);
  res.toolbarBtns = await js(`return [...document.querySelectorAll('.pane.on .term-tools button, .pane.on .tools button')].map(b=>b.textContent.trim());`);
  await js(`const b=[...document.querySelectorAll('.pane.on button')].find(b=>b.textContent.includes('命令库'));b&&b.click();await s(600);`);
  res.pickerItems = await js(`return [...document.querySelectorAll('.mask .cmd-card')].map(x=>x.querySelector('.t')?.textContent.trim()).filter(t=>/抓|tcpdump|网卡/.test(t||''));`);
  res.pickerHasTcpdump = res.pickerItems.some((t) => t.includes('抓某个端口的包'));
  await js(`const card=[...document.querySelectorAll('.mask .cmd-card')].find(x=>x.textContent.includes('抓某个端口的包'));card&&card.click();await s(600);`);
  res.fillDialog = await js(`return document.querySelector('.mask .dlg-head')?.textContent;`);
  await js(`const i=document.querySelector('.mask input');if(i){i.value='8848';i.dispatchEvent(new Event('input'));}await s(200);`);
  await shot('02-fill-port');
  await js(`const b=[...document.querySelectorAll('.mask .btn.pri')].pop();b&&b.click();await s(800);`);
  res.typed = typed.join('');
  console.log('RES ' + JSON.stringify(res, null, 1));
  console.log('DONE');
  api.closeAll(); app.quit();
});
app.on('window-all-closed', () => app.quit());
