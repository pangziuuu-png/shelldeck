const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
app.disableHardwareAcceleration();
setTimeout(() => { console.log('TIMEOUT'); app.exit(1); }, 30000);
ipcMain.handle('api:monitorSample', () => ({ ok: true, value: { ok: false, reason: 'x' } }));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1000, height: 660, show: true, webPreferences: { preload: path.join(__dirname, 'mon-preload.js'), contextIsolation: true, sandbox: false } });
  await win.loadFile(path.join(__dirname, 'montest-dist', 'index.html'));
  const js = (c) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));${c}})()`).catch((e) => 'JSERR ' + e);
  await js(`for(let i=0;i<50&&!window.__ready;i++)await s(100);localStorage.clear();window.__rebuildGrid(0);await s(300);`);
  const st = () => js(`const t=document.querySelector('table.dg');return {w:[...t.rows[0].cells].map(c=>Math.round(c.getBoundingClientRect().width)), cols:[...t.querySelectorAll('col')].map(c=>c.style.width+'/'+c.dataset.w), tw:t.style.width, saved:localStorage.getItem('sd.cols.t-drag')}`);
  console.log('start', JSON.stringify(await st()));
  const h0 = await js(`const t=document.querySelector('table.dg');const rz=t.rows[0].cells[0].querySelector('.dg-rz').getBoundingClientRect();return {x:rz.left+rz.width/2,y:rz.top+rz.height/2}`);
  const send = (type, x, y, extra = {}) => win.webContents.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1, ...extra });
  send('mouseMove', h0.x, h0.y); await wait(50); send('mouseDown', h0.x, h0.y); await wait(50);
  for (let i = 1; i <= 6; i++) { send('mouseMove', h0.x + i * 20, h0.y, { modifiers: ['leftButtonDown'] }); await wait(60); }
  console.log('mid', JSON.stringify(await st()));
  send('mouseUp', h0.x + 120, h0.y); await wait(200);
  console.log('after up', JSON.stringify(await st()));
  await js(`window.__rebuildGrid(1);await s(300);`);
  console.log('after rebuild', JSON.stringify(await st()));
  app.quit();
});
