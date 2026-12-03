// Render design/v41-conn-place.html: full page + one PNG per figure.
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const DESIGN = path.join(__dirname, '..', 'design');
const SRC = path.join(DESIGN, 'v41-conn-place.html');
const OUT = path.join(DESIGN, 'v41-conn-place');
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
  const k = full.getSize().width / 1600;
  const boxes = await w.webContents.executeJavaScript(`(() => { const out=[]; let cur=null;
    document.querySelectorAll('.cap,.shot,.capd,.row').forEach(el=>{ const r=el.getBoundingClientRect();
      if(el.classList.contains('cap')){ if(cur) out.push(cur); cur={top:r.top,bottom:r.bottom}; } else if(cur){ cur.bottom=Math.max(cur.bottom,r.bottom); } });
    if(cur) out.push(cur); return out; })()`);
  boxes.forEach((b, i) => {
    const y = Math.max(0, Math.floor((b.top - 12) * k));
    const ht = Math.min(Math.ceil((b.bottom + 20) * k) - y, full.getSize().height - y);
    fs.writeFileSync(`${OUT}-${i + 1}.png`, full.crop({ x: 0, y, width: full.getSize().width, height: ht }).toPNG());
    console.log(`${OUT}-${i + 1}.png`, ht);
  });
  app.quit();
});
