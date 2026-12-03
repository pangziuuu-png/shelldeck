const { app, BrowserWindow } = require('electron');
app.disableHardwareAcceleration();
setTimeout(() => app.exit(1), 15000);
app.whenReady().then(async () => {
  const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } });
  w.webContents.setWindowOpenHandler(() => ({ action: 'allow', overrideBrowserWindowOptions: { show: false } }));
  await w.loadURL('about:blank');
  const r = await w.webContents.executeJavaScript(`(()=>{const c=window.open('about:blank','x');const i=document.createElement('input');c.document.body.append(c.document.adoptNode(i));return {mainCtor: i instanceof HTMLInputElement, childCtor: i instanceof c.HTMLInputElement, proto: Object.getPrototypeOf(i)===HTMLInputElement.prototype, tag:i.tagName}})()`);
  console.log('INST', JSON.stringify(r));
  app.quit();
});
