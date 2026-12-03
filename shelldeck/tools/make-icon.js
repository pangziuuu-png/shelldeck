// Builds build/icon.ico (+ build/icon.png) from the chosen app icon: design/v32c-icon.html option 11,
// "日落渐变" (stacked cards, orange -> pink). Run with Electron: `electron tools/make-icon.js`.
// Sizes >= 48 use the full drawing; 16-32 use the simplified one (fewer, thicker shapes) so the icon
// still reads at small sizes. The .ico holds PNG images (supported by Windows Vista and later).
const { app, BrowserWindow } = require('electron');
const fs = require('fs'), path = require('path');

const P = { face: '#1f0f14', grad: ['#ffb347', '#ff5e8a'] };
const defs = `<defs>
  <linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${P.grad[0]}"/><stop offset="1" stop-color="${P.grad[1]}"/></linearGradient>
  <linearGradient id="gb" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${P.grad[0]}" stop-opacity=".55"/><stop offset="1" stop-color="${P.grad[1]}" stop-opacity=".55"/></linearGradient>
  <linearGradient id="gm" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${P.grad[0]}" stop-opacity=".8"/><stop offset="1" stop-color="${P.grad[1]}" stop-opacity=".8"/></linearGradient></defs>`;
const big = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">${defs}
  <rect x="44" y="20" width="168" height="120" rx="22" fill="url(#gb)"/>
  <rect x="28" y="48" width="200" height="140" rx="24" fill="url(#gm)"/>
  <rect x="12" y="80" width="232" height="160" rx="28" fill="${P.face}" stroke="url(#g)" stroke-width="6"/>
  <path d="M52 132 L92 160 L52 188" fill="none" stroke="url(#g)" stroke-width="18" stroke-linecap="round" stroke-linejoin="round"/>
  <rect x="106" y="180" width="54" height="16" rx="8" fill="url(#g)"/></svg>`;
const small = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16">${defs}
  <rect x="3" y="1" width="10" height="6" rx="1.5" fill="url(#gm)"/>
  <rect x="0.5" y="4.5" width="15" height="11" rx="2.5" fill="${P.face}" stroke="url(#g)"/>
  <path d="M3.5 8 L6 10 L3.5 12" fill="none" stroke="url(#g)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

const SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];

/** ICO container with PNG entries. */
function ico(pngs) {
  const head = Buffer.alloc(6); head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(pngs.length, 4);
  const dir = Buffer.alloc(16 * pngs.length);
  let off = 6 + dir.length;
  pngs.forEach(({ size, data }, i) => {
    const o = i * 16;
    dir.writeUInt8(size >= 256 ? 0 : size, o); dir.writeUInt8(size >= 256 ? 0 : size, o + 1);
    dir.writeUInt8(0, o + 2); dir.writeUInt8(0, o + 3);
    dir.writeUInt16LE(1, o + 4); dir.writeUInt16LE(32, o + 6);
    dir.writeUInt32LE(data.length, o + 8); dir.writeUInt32LE(off, o + 12);
    off += data.length;
  });
  return Buffer.concat([head, dir, ...pngs.map((p) => p.data)]);
}

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const out = path.join(__dirname, '..', 'build');
  const pngs = [];
  // One offscreen window, one page; each size is drawn into the top-left corner and captured.
  const w = new BrowserWindow({ width: 300, height: 300, show: false, frame: false, transparent: true, useContentSize: true, webPreferences: { offscreen: true } });
  const page = path.join(require('os').tmpdir(), 'sd-icon.html');
  fs.writeFileSync(page, '<html><body style="margin:0;background:transparent;overflow:hidden"><div id="c"></div></body></html>');
  await w.loadFile(page);
  for (const size of SIZES) {
    const svg = (size <= 32 ? small : big).replace('<svg ', `<svg width="${size}" height="${size}" style="display:block" `);
    await w.webContents.executeJavaScript(`document.getElementById('c').innerHTML=${JSON.stringify(svg)};new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))`);
    await new Promise((r) => setTimeout(r, 150));
    let img = await w.webContents.capturePage({ x: 0, y: 0, width: size, height: size });
    if (img.getSize().width !== size) img = img.resize({ width: size, height: size, quality: 'best' });
    pngs.push({ size, data: img.toPNG() });
  }
  w.destroy();
  fs.writeFileSync(path.join(out, 'icon.ico'), ico(pngs));
  fs.writeFileSync(path.join(out, 'icon.png'), pngs.find((p) => p.size === 256).data);
  fs.writeFileSync(path.join(out, 'icon.svg'), big);
  console.log('wrote', pngs.map((p) => `${p.size}:${p.data.length}`).join(' '));
  app.quit();
});
