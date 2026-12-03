const { app, BrowserWindow } = require('electron');
const path = require('path'), fs = require('fs');
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: 1600, height: 1000, show: false, webPreferences: { offscreen: true } });
  await w.loadFile(path.join(__dirname, '..', 'design', 'v32b-icon.html'));
  await new Promise((r) => setTimeout(r, 1200));
  const h = await w.webContents.executeJavaScript('document.body.scrollHeight');
  w.setContentSize(1600, h);
  await new Promise((r) => setTimeout(r, 800));
  fs.writeFileSync(path.join(__dirname, '..', 'design', 'v32b-icon.png'), (await w.webContents.capturePage()).toPNG());
  console.log('h', h);
  app.quit();
});
