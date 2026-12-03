// Probe: with a background image set, find screen points where no panel colour covers the image.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
const { Appearance } = require(path.join(APP, 'main', 'appearance'));
const ports = JSON.parse(fs.readFileSync(path.join(__dirname, 'ports.json'), 'utf8'));
app.disableHardwareAcceleration();
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 's34p-'));
const s = new Store(dataDir); s.unlock('demo-master');
let win;
const api = new Api(s, (ch, ...a) => win && !win.isDestroyed() && win.webContents.send(ch, ...a));
api.saveProject({ name: 'liteaiss' });
const dev = s.data.envs.find((e) => e.kind === 'dev');
api.saveConnection({ id: '', envId: dev.id, name: 'app-01', type: 'ssh', host: '127.0.0.1', port: ports.ssh, username: 'test', authMethod: 'password', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 }, 'test');
s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...a) => { try { return { ok: true, value: await api[m](...a) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem']) ipcMain.handle(ch, () => null);
const look = new Appearance(dataDir);
const name = look.importImage(process.argv[process.argv.length - 1]);
ipcMain.handle('bg:read', (_e, n) => { const f = look.read(String(n)); return f ? `data:${f.mime};base64,${f.data.toString('base64')}` : null; });
ipcMain.handle('bg:pick', () => ({ ok: true, value: null }));
ipcMain.handle('bg:clear', () => {});
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&x.textContent.includes(t));${code}})()`).catch((e) => { console.log('JSERR ' + String(e).slice(0, 200)); return 'ERR'; });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const PROBE = `
const al=(el)=>{const c=getComputedStyle(el).backgroundColor;if(c.includes('/'))return Number(c.split('/').pop().replace(')',''));const m=c.match(/rgba\\(([^)]+)\\)/);if(m)return Number(m[1].split(',')[3]);return (c.startsWith('rgb(')||c.startsWith('color('))?1:0;};
const holes=new Map();
for(let y=60;y<innerHeight-30;y+=40)for(let x=20;x<innerWidth;x+=40){
  let el=document.elementFromPoint(x,y);if(!el)continue;const leaf=el;let tot=0;
  while(el&&el!==document.body&&el!==document.documentElement){const a=al(el);tot=1-(1-tot)*(1-a);el=el.parentElement;}
  if(tot<0.3){const k=(leaf.className&&typeof leaf.className==='string'?'.'+leaf.className.split(' ').join('.'):leaf.tagName)+' < '+[...(function*(e){let n=e.parentElement;for(let i=0;i<3&&n;i++,n=n.parentElement)yield (n.className&&typeof n.className==='string'?'.'+n.className.split(' ')[0]:n.tagName)})(leaf)].join(' < ');holes.set(k,(holes.get(k)||0)+1);}
}
return [...holes].sort((a,b)=>b[1]-a[1]).slice(0,8);`;
app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1500, height: 920, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(700);
  await js(`localStorage.clear();localStorage.setItem('sd.settings',JSON.stringify({bgImage:${JSON.stringify(name)}}));location.reload();`);
  await wait(1200);
  await js(`const pw=document.querySelector('.lock input');pw.value='demo-master';document.querySelector('.lock .btn.pri').click();await s(1800);`);
  const res = {};
  res.lock = 'checked separately';
  const rails = await js(`return [...document.querySelectorAll('.rail>.rb')].map(x=>x.title).filter(Boolean);`);
  for (const t of rails) {
    if (t.includes('锁')) continue;
    await js(`[...document.querySelectorAll('.rail>.rb')].find(x=>x.title===${JSON.stringify(t)}).click();await s(700);`);
    res[t] = await js(PROBE);
  }
  await js(`[...document.querySelectorAll('.side .h')].find(r=>r.textContent.includes('app-01'))?.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(2500);`);
  res.ssh = await js(PROBE);
  await js(`q('.side .grp.api-node','接口')?.click();await s(900);`);
  res.api = await js(PROBE);
  console.log('RES ' + JSON.stringify(res, null, 1));
  api.closeAll(); app.quit();
});
