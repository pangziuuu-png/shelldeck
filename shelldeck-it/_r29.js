const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const DESIGN = path.join(__dirname, '..', 'design');
const SRC = path.join(DESIGN, 'v29-tools2.html');
const OUT = path.join(DESIGN, 'v29-tools2');
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: 1600, height: 1000, show: false, webPreferences: { offscreen: true } });
  await w.loadFile(SRC);
  await new Promise((r) => setTimeout(r, 1200));
  const h = await w.webContents.executeJavaScript('document.body.scrollHeight');
  w.setContentSize(1600, Math.min(h, 16000));
  await new Promise((r) => setTimeout(r, 700));
  const full = await w.webContents.capturePage();
  fs.writeFileSync(OUT + '.png', full.toPNG());
  const boxes = await w.webContents.executeJavaScript(`(() => { const out=[]; let cur=null;
    document.querySelectorAll('.cap,.shot,.rule,.capd').forEach(el=>{ const r=el.getBoundingClientRect();
      if(el.classList.contains('cap')){ if(cur) out.push(cur); cur={top:r.top,bottom:r.bottom}; } else if(cur){ cur.bottom=Math.max(cur.bottom,r.bottom); } });
    if(cur) out.push(cur); return out; })()`);
  boxes.forEach((b, i) => {
    const y = Math.max(0, Math.floor(b.top) - 12);
    const ht = Math.min(Math.ceil(b.bottom - y) + 20, full.getSize().height - y);
    fs.writeFileSync(`${OUT}-${i + 1}.png`, full.crop({ x: 0, y, width: 1600, height: ht }).toPNG());
    console.log(`${OUT}-${i + 1}.png`, ht);
  });
  app.quit();
});
