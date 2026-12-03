// Render the user's Open Design page (read-only, offline) to PNGs so it can be looked at.
const { app, BrowserWindow, session } = require('electron');
const path = require('path');
const fs = require('fs');
const SRC = 'C:/Users/Administrator/AppData/Roaming/Open Design/namespaces/release-stable-win/data/projects/730ba5aa-d1f8-4b28-b369-e59c46d9cf3b/index.html';
const OUT = path.join(__dirname, 'od');
fs.mkdirSync(OUT, { recursive: true });
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  // Offline: block any network fetch the page might try.
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !d.url.startsWith('file:') && !d.url.startsWith('data:') && !d.url.startsWith('devtools:') }));
  const w = new BrowserWindow({ width: 1600, height: 1000, show: false, webPreferences: { offscreen: true, javascript: true } });
  await w.loadFile(SRC);
  await new Promise((r) => setTimeout(r, 1500));
  const h = await w.webContents.executeJavaScript('Math.max(document.body.scrollHeight, document.documentElement.scrollHeight)');
  const H = Math.min(h, 12000);
  w.setContentSize(1600, H);
  await new Promise((r) => setTimeout(r, 800));
  const full = await w.webContents.capturePage();
  const sz = full.getSize();
  const step = Math.round(sz.height / H * 1000);
  for (let y = 0, i = 1; y < sz.height; y += step, i++) fs.writeFileSync(path.join(OUT, `p${i}.png`), full.crop({ x: 0, y, width: sz.width, height: Math.min(step, sz.height - y) }).toPNG());
  console.log('height', h, 'parts', Math.ceil(sz.height / step));
  app.quit();
});
