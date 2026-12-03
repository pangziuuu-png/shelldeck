// Real device-scale render: force-device-scale-factor (what Windows display scaling sets),
// visible window, capture is in device pixels. Measures left / right / top / bottom outer line
// thickness and darkness of the monitor process table.
const { app, BrowserWindow } = require('electron');
const fs = require('fs'), path = require('path');
const APP = 'C:/Users/Administrator/AppData/Local/Temp/old302/dist';
const scale = Number(process.argv[2] || 1.25);
app.commandLine.appendSwitch('force-device-scale-factor', String(scale));
app.commandLine.appendSwitch('high-dpi-support', '1');
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 420, height: 230, show: true, frame: false, webPreferences: { zoomFactor: 1 } });
  await win.loadFile(path.join(APP, 'renderer', 'index.html'));
  win.webContents.setZoomFactor(1);
  await new Promise((r) => setTimeout(r, 500));
  const box = await win.webContents.executeJavaScript(`(async()=>{
    document.documentElement.setAttribute('data-theme','light');
    document.body.innerHTML='';
    const m=document.createElement('div');m.className='mon';m.style.cssText='position:fixed;left:${process.env.X || '0'}px;top:0;width:383px;height:220px;background:var(--bg)';
    m.innerHTML='<div class="mon-body"><table class="mon-tbl"><thead><tr><th>PID</th><th>进程</th><th class="n">CPU</th><th class="n">内存</th></tr></thead><tbody>'+
      [['4137','coma','50.1%','95 MB'],['1959192','mediamtx','11.0%','37 MB'],['1871073','vcmd','7.7%','79 MB'],['56385','CGO_DYN','5.4%','2.1 GB']].map(r=>'<tr>'+r.map((c,i)=>'<td'+(i>1?' class="n"':'')+'>'+c+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
    document.body.appendChild(m);await new Promise(r=>setTimeout(r,200));
    const t=m.querySelector('table').getBoundingClientRect();return {x:t.left,y:t.top,w:t.width,h:t.height,dpr:devicePixelRatio,iw:innerWidth};
  })()`);
  await new Promise((r) => setTimeout(r, 300));
  const img = await win.webContents.capturePage();
  const W = img.getSize().width, H = img.getSize().height, k = W / box.iw;
  const bmp = img.toBitmap();
  const at = (x, y) => { const i = (y * W + x) * 4; return Math.round((bmp[i] + bmp[i + 1] + bmp[i + 2]) / 3); };
  const bg = 255;
  // Thickness = darker-than-background pixels in a scan across the edge (between text rows).
  const yMid = Math.round((box.y + box.h * 0.62) * k), xMid = Math.round((box.x + box.w * 0.35) * k);
  const scanX = (x0, x1) => { let n = 0, ink = 0; for (let x = x0; x <= x1; x++) { const v = at(x, yMid); if (v < bg - 10) n++; ink += Math.max(0, bg - v); } return { n, ink }; };
  const scanY = (y0, y1) => { let n = 0, ink = 0; for (let y = y0; y <= y1; y++) { const v = at(xMid, y); if (v < bg - 10) n++; ink += Math.max(0, bg - v); } return { n, ink }; };
  const xl = Math.round(box.x * k), xr = Math.round((box.x + box.w) * k), yt = Math.round(box.y * k), yb = Math.round((box.y + box.h) * k);
  const r = { scale, dpr: box.dpr, k: Math.round(k * 100) / 100, left: scanX(xl - 3, xl + 2), right: scanX(xr - 3, xr + 2), top: scanY(yt - 3, yt + 2), bottom: scanY(yb - 3, yb + 2) };
  fs.mkdirSync(path.join(__dirname, 'shots53'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, 'shots53', `real-${scale}-${process.env.X || 0}.png`), img.toPNG());
  console.log(JSON.stringify(r));
  app.quit();
});
