// Same probe through the DevTools protocol, which drives real browser input (like Playwright).
const { app, BrowserWindow } = require('electron');
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 800, height: 400, show: true });
  await win.loadURL('data:text/html,<div id=h style="position:absolute;left:100px;top:0;width:20px;height:400px;background:red"></div><script>window.log=[];const h=document.getElementById("h");for(const t of ["pointerdown","pointermove","pointerup"])h.addEventListener(t,e=>log.push(t+":"+e.clientX));h.addEventListener("pointerdown",e=>h.setPointerCapture(e.pointerId));</script>');
  await new Promise((r) => setTimeout(r, 500));
  const dbg = win.webContents.debugger;
  dbg.attach('1.3');
  const m = (type, x, extra = {}) => dbg.sendCommand('Input.dispatchMouseEvent', { type, x, y: 100, button: 'left', ...extra });
  await m('mouseMoved', 110, { button: 'none' });
  await m('mousePressed', 110, { clickCount: 1, buttons: 1 });
  await m('mouseMoved', 130, { buttons: 1 });
  await m('mouseMoved', 300, { buttons: 1 });
  await m('mouseReleased', 300, { clickCount: 1, buttons: 0 });
  await new Promise((r) => setTimeout(r, 300));
  console.log('EVENTS', JSON.stringify(await win.webContents.executeJavaScript('window.log')));
  app.quit();
});
