// Put a monitor table inside the real panes container (where autoGrid runs) and see what it becomes.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = process.env.APPDIR || path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
app.disableHardwareAcceleration();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'm4-'));
const s = new Store(tmp); s.unlock('demo-master');
let win;
const a = new Api(s, () => {});
a.saveProject({ name: 'p', code: 'PP' }); s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...x) => { try { return { ok: true, value: await a[m](...x) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem', 'bg:read', 'bg:pick', 'bg:clear', 'update:info', 'update:busy']) ipcMain.handle(ch, () => null);
for (const m of ['status', 'login', 'logout', 'overview', 'localState', 'share', 'download', 'preview', 'sync', 'detach']) ipcMain.handle('team:' + m, () => ({ ok: true, value: { loggedIn: false } }));
setTimeout(() => { console.log('TIMEOUT'); app.exit(1); }, 25000);
app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1200, height: 700, show: true, webPreferences: { preload: path.join(APP, 'main', 'preload.js'), contextIsolation: true, sandbox: false } });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await new Promise((r) => setTimeout(r, 800));
  const r = await win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));
    const pw=document.querySelector('.lock input');if(pw){pw.value='demo-master';document.querySelector('.lock .btn.pri').click();}await s(2500);
    document.documentElement.setAttribute('data-theme','light');
    // panesEl has no class: it's the grid next to the tab bar inside .main.
    const panes=[...document.querySelectorAll('div')].find(d=>d.style.display==='grid'&&d.style.minHeight==='0px');
    if(!panes) return {err:'panes not found'};
    const m=document.createElement('div');m.className='mon';m.style.cssText='position:fixed;left:0;top:0;width:400px;height:300px;z-index:9999;background:var(--bg)';
    m.innerHTML='<div class="mon-body"><table class="mon-tbl"><thead><tr><th>PID</th><th>进程</th><th class="n">CPU</th><th class="n">内存</th></tr></thead><tbody><tr><td>4137</td><td>coma</td><td class="n">50.1%</td><td class="n">95 MB</td></tr><tr><td>1959192</td><td>mediamtx</td><td class="n">11.0%</td><td class="n">37 MB</td></tr></tbody></table></div>';
    panes.appendChild(m);await s(600);
    const t=m.querySelector('table');const c=getComputedStyle(t);const td=t.rows[1].cells[0], tdl=t.rows[1].cells[3];
    const cs=(e)=>{const x=getComputedStyle(e);return {l:x.borderLeftWidth+' '+x.borderLeftColor,r:x.borderRightWidth+' '+x.borderRightColor}};
    // Total drawn width of the outer left and right edge = table border + edge cell border on that side.
    const px=(v)=>parseFloat(v)||0;
    const edgeL=px(c.borderLeftWidth)+px(getComputedStyle(td).borderLeftWidth);
    const edgeR=px(c.borderRightWidth)+px(getComputedStyle(tdl).borderRightWidth);
    // Same for a data grid table in the same pane (history-like).
    const g=document.createElement('table');g.innerHTML='<tr><th>a</th><th>b</th></tr><tr><td>1</td><td>2</td></tr>';m.appendChild(g);await s(400);
    const gc=getComputedStyle(g), g1=g.rows[1].cells[0], g2=g.rows[1].cells[1];
    const gL=px(gc.borderLeftWidth)+px(getComputedStyle(g1).borderLeftWidth), gR=px(gc.borderRightWidth)+px(getComputedStyle(g2).borderRightWidth);
    const gT=px(gc.borderTopWidth)+px(getComputedStyle(g.rows[0].cells[0]).borderTopWidth), gB=px(gc.borderBottomWidth)+px(getComputedStyle(g2).borderBottomWidth);
    return {dg:t.classList.contains('dg'), monEdges:{left:edgeL,right:edgeR}, gridIsDg:g.classList.contains('dg'), gridEdges:{left:gL,right:gR,top:gT,bottom:gB}};
  })()`);
  console.log(JSON.stringify(r));
  fs.mkdirSync(path.join(__dirname, 'shots53'), { recursive: true });
  const img = await win.webContents.capturePage();
  const k = img.getSize().width / (await win.webContents.executeJavaScript('innerWidth'));
  fs.writeFileSync(path.join(__dirname, 'shots53', `mon4${process.env.TAG || ''}.png`), img.crop({ x: 0, y: 0, width: Math.round(400 * k), height: Math.round(120 * k) }).resize({ width: 800, quality: 'best' }).toPNG());
  app.quit();
});
