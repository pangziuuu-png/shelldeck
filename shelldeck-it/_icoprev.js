// Decode build/icon.ico entries and draw them on light + dark backgrounds, enlarged 4x, for review.
const { app, BrowserWindow } = require('electron');
const fs = require('fs'), path = require('path');
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const buf = fs.readFileSync(path.join(__dirname, '..', 'shelldeck', 'build', 'icon.ico'));
  const n = buf.readUInt16LE(4); const ims = [];
  for (let i = 0; i < n; i++) { const o = 6 + i * 16; const sz = buf[o] || 256; const len = buf.readUInt32LE(o + 8), off = buf.readUInt32LE(o + 12); ims.push({ sz, b64: buf.subarray(off, off + len).toString('base64'), png: buf.subarray(off + 1, off + 4).toString() }); }
  const cell = (bg) => `<div style="background:${bg};display:flex;gap:18px;align-items:flex-end;padding:14px;border-radius:8px;margin-bottom:10px">${ims.map((m) => `<div style="text-align:center;font:10px sans-serif;color:#888"><img src="data:image/png;base64,${m.b64}" style="width:${Math.min(m.sz, 64) * (m.sz <= 32 ? 3 : 1)}px;image-rendering:pixelated;display:block"><br>${m.sz}</div>`).join('')}</div>`;
  const html = `<body style="margin:10px;background:#555">${cell('#f3f4f6')}${cell('#1b1f26')}${cell('#202020')}</body>`;
  const p = path.join(require('os').tmpdir(), 'icoprev.html'); fs.writeFileSync(p, html);
  const w = new BrowserWindow({ width: 900, height: 420, show: false, webPreferences: { offscreen: true } });
  await w.loadFile(p); await new Promise((r) => setTimeout(r, 600));
  fs.writeFileSync(path.join(__dirname, 'shots53', 'icon-sizes.png'), (await w.webContents.capturePage()).toPNG());
  console.log('entries', ims.map((m) => m.sz + (m.png === 'PNG' ? '' : '!')).join(','));
  app.quit();
});
