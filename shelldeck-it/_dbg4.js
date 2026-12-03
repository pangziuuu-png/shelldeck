const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
app.disableHardwareAcceleration();
setTimeout(() => { console.log('TIMEOUT'); app.exit(1); }, 20000);
ipcMain.handle('api:monitorSample', () => ({ ok: true, value: { ok: false, reason: 'x' } }));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1000, height: 660, show: true, webPreferences: { preload: path.join(__dirname, 'mon-preload.js'), contextIsolation: true, sandbox: false } });
  await win.loadFile(path.join(__dirname, 'montest-dist', 'index.html'));
  const r = await win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));for(let i=0;i<50&&!window.__ready;i++)await s(100);
    localStorage.setItem('sd.cols.t-drag', JSON.stringify({'时间':181}));window.__rebuildGrid(5);await s(400);
    const t=document.querySelector('table');return {dg:t.classList.contains('dg'), key:t.dataset.gridKey, cols:[...t.querySelectorAll('col')].map(c=>c.style.width+'/'+c.dataset.w), th0:JSON.stringify(t.rows[0].cells[0].childNodes[0].textContent), saved:localStorage.getItem('sd.cols.t-drag')}})()`);
  console.log(JSON.stringify(r)); app.quit();
});
