// Checks whether sendInputEvent produces pointer events, and whether the splitter handle reacts.
const { app, BrowserWindow } = require('electron');
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 800, height: 400, show: true });
  await win.loadURL('data:text/html,<div id=h style="position:absolute;left:100px;top:0;width:20px;height:400px;background:red"></div><script>window.log=[];const h=document.getElementById("h");for(const t of ["pointerdown","pointermove","pointerup","mousedown","mouseup"])h.addEventListener(t,e=>log.push(t+":"+e.clientX));</script>');
  await new Promise((r) => setTimeout(r, 500));
  win.focus();
  const wc = win.webContents;
  wc.sendInputEvent({ type: 'mouseMove', x: 110, y: 100 });
  wc.sendInputEvent({ type: 'mouseDown', x: 110, y: 100, button: 'left', clickCount: 1 });
  wc.sendInputEvent({ type: 'mouseMove', x: 150, y: 100, button: 'left', modifiers: ['leftButtonDown'] });
  wc.sendInputEvent({ type: 'mouseUp', x: 150, y: 100, button: 'left', clickCount: 1 });
  await new Promise((r) => setTimeout(r, 300));
  console.log('EVENTS', JSON.stringify(await wc.executeJavaScript('window.log')));
  app.quit();
});
