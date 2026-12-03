// Prototype check: move a live xterm pane into a child window (window.open, same renderer) and back.
const { app, BrowserWindow } = require('electron');
const fs = require('fs'), path = require('path');
app.disableHardwareAcceleration();
setTimeout(() => { console.log('TIMEOUT'); app.exit(1); }, 50000);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 900, height: 600, show: true, webPreferences: { contextIsolation: true, sandbox: true } });
  let child;
  win.webContents.setWindowOpenHandler(({ url, frameName }) => {
    console.log('open', url, frameName);
    return { action: 'allow', overrideBrowserWindowOptions: { width: 700, height: 420, show: true, autoHideMenuBar: true } };
  });
  win.webContents.on('did-create-window', (w) => { child = w; });
  win.webContents.on('console-message', (_e, l, m) => { if (l >= 2) console.log('CONSOLE ' + m.slice(0, 200)); });
  await win.loadFile(path.join(__dirname, 'popout-dist', 'index.html'));
  const js = (c) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));${c}})()`).catch((e) => 'JSERR ' + e);
  await js(`for(let i=0;i<50&&!window.__ready;i++)await s(100);`);
  console.log('before', JSON.stringify(await js(`return window.__state()`)));
  await js(`window.__popOut();await s(1500);`);
  console.log('child', JSON.stringify(await js(`return window.__state()`)));
  if (child) {
    child.setSize(1000, 500); await wait(800);
    console.log('after resize', JSON.stringify(await js(`return window.__state()`)));
    fs.mkdirSync(path.join(__dirname, 'shots55'), { recursive: true });
    fs.writeFileSync(path.join(__dirname, 'shots55', 'child.png'), (await child.webContents.capturePage()).toPNG());
    // Type into the child terminal with real key events.
    child.webContents.focus(); await wait(200);
    for (const ch of 'hello') child.webContents.sendInputEvent({ type: 'char', keyCode: ch });
    await wait(400);
    console.log('final typed', JSON.stringify(await js(`return window.__typed`)));
    // Close the child: pane must come back.
    child.close(); await wait(800);
    console.log('back', JSON.stringify(await js(`return window.__state()`)));
    fs.writeFileSync(path.join(__dirname, 'shots55', 'main.png'), (await win.webContents.capturePage()).toPNG());
  }
  app.quit();
});
