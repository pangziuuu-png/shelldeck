// Measures the actual drawn thickness (in device pixels) of a monitor table's left and right edge,
// at several display scale factors, by scanning a row of the captured image.
const { app, BrowserWindow } = require('electron');
const fs = require('fs'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const scale = Number(process.argv[2] || 1.25);
app.commandLine.appendSwitch('force-device-scale-factor', String(scale));
app.disableHardwareAcceleration();
const out = path.join(__dirname, 'shots53'); fs.mkdirSync(out, { recursive: true });
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 600, height: 400, show: true, webPreferences: { contextIsolation: true } });
  await win.loadFile(path.join(APP, 'renderer', 'index.html'));
  await new Promise((r) => setTimeout(r, 600));
  // Monitor panel markup as rendered by monitorPanel.ts, with odd widths like the real side panel.
  const box = await win.webContents.executeJavaScript(`(async()=>{
    document.documentElement.setAttribute('data-theme','light');
    document.body.innerHTML='';
    const m=document.createElement('div');m.className='mon';m.style.cssText='position:fixed;left:7.3px;top:5px;width:373.6px;height:300px;background:var(--bg)';
    m.innerHTML='<div class="mon-body"><table class="mon-tbl"><thead><tr><th>PID</th><th>进程</th><th class="n">CPU</th><th class="n">内存</th></tr></thead><tbody>'+
      [['4137','coma','50.1%','95 MB'],['1959192','mediamtx','11.0%','37 MB'],['1871073','vcmd','7.7%','79 MB']].map(r=>'<tr>'+r.map((c,i)=>'<td'+(i>1?' class="n"':'')+'>'+c+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
    document.body.appendChild(m);await new Promise(r=>setTimeout(r,100));
    const t=m.querySelector('table').getBoundingClientRect();return {x:t.left,y:t.top,w:t.width,h:t.height,dpr:devicePixelRatio};
  })()`);
  const img = await win.webContents.capturePage();
  const k = img.getSize().width / (await win.webContents.executeJavaScript('innerWidth'));
  const bmp = img.toBitmap(); // BGRA
  const W = img.getSize().width;
  const y = Math.round((box.y + box.h / 2) * k);
  const dark = (x) => { const i = (y * W + x) * 4; return bmp[i] + bmp[i + 1] + bmp[i + 2] < 3 * 235; };
  // Count consecutive non-background pixels at the left edge and at the right edge of the table.
  const run = (from, dir) => { let x = from, n = 0; while (!dark(x) && Math.abs(x - from) < 12) x += dir; while (dark(x) && n < 10) { n++; x += dir; } return n; };
  const left = run(Math.floor(box.x * k) - 4, 1);
  const right = run(Math.ceil((box.x + box.w) * k) + 4, -1);
  fs.writeFileSync(path.join(out, `scale-${scale}.png`), img.crop({ x: 0, y: 0, width: Math.round(400 * k), height: Math.round(150 * k) }).toPNG());
  console.log(JSON.stringify({ scale, dpr: box.dpr, left, right, box }));
  app.quit();
});
