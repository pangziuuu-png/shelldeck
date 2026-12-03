// Offscreen render of the monitor process table at a given device scale factor, then measure
// how many device pixels the left and right outer lines take, and their darkness.
const { app, BrowserWindow } = require('electron');
const fs = require('fs'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const scale = Number(process.argv[2] || 1.25);
const fix = process.argv[3] === 'fix';
app.disableHardwareAcceleration();
const out = path.join(__dirname, 'shots53'); fs.mkdirSync(out, { recursive: true });
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 420, height: 260, show: false, webPreferences: { offscreen: true, zoomFactor: 1 } });
  win.webContents.setFrameRate(10);
  await win.loadFile(path.join(APP, 'renderer', 'index.html'));
  // A zoom factor makes Chromium lay out and snap borders exactly as on a display at that scale:
  // 1 CSS px = `scale` device px, and the captured image is in device pixels.
  win.webContents.setZoomFactor(scale);
  await new Promise((r) => setTimeout(r, 500));
  const box = await win.webContents.executeJavaScript(`(async()=>{
    document.documentElement.setAttribute('data-theme','light');
    document.body.innerHTML='';
    ${fix ? `const st=document.createElement('style');st.textContent=${JSON.stringify(fs.existsSync(path.join(__dirname, '_fix.css')) ? fs.readFileSync(path.join(__dirname, '_fix.css'), 'utf8') : '')};document.head.appendChild(st);` : ''}
    const m=document.createElement('div');m.className='mon';m.style.cssText='position:fixed;left:${process.env.X || '0'}px;top:0;width:${process.env.W || '383'}px;height:250px;background:var(--bg)';
    m.innerHTML='<div class="mon-body"><table class="mon-tbl"><thead><tr><th>PID</th><th>进程</th><th class="n">CPU</th><th class="n">内存</th></tr></thead><tbody>'+
      [['4137','coma','50.1%','95 MB'],['1959192','mediamtx','11.0%','37 MB'],['1871073','vcmd','7.7%','79 MB'],['56385','CGO_DYN','5.4%','2.1 GB']].map(r=>'<tr>'+r.map((c,i)=>'<td'+(i>1?' class="n"':'')+'>'+c+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
    document.body.appendChild(m);await new Promise(r=>setTimeout(r,200));
    const t=m.querySelector('table').getBoundingClientRect();return {x:t.left,y:t.top,w:t.width,h:t.height,dpr:devicePixelRatio};
  })()`);
  await new Promise((r) => setTimeout(r, 400));
  const img = await win.webContents.capturePage();
  const W = img.getSize().width, k = W / (await win.webContents.executeJavaScript('innerWidth'));
  const bmp = img.toBitmap();
  const y = Math.round((box.y + box.h * 0.6) * k);
  const lum = (x) => { const i = (y * W + x) * 4; return Math.round((bmp[i] + bmp[i + 1] + bmp[i + 2]) / 3); };
  const bg = lum(Math.round((box.x + 30) * k));
  // Profile around each edge: list luminance of 6 pixels across the edge.
  const prof = (cx) => Array.from({ length: 9 }, (_, i) => lum(cx - 4 + i));
  const L = prof(Math.round(box.x * k)), R = prof(Math.round((box.x + box.w) * k) - 3);
  const ink = (p) => p.reduce((s, v) => s + Math.max(0, bg - v), 0); // total darkness across the edge
  fs.writeFileSync(path.join(out, `edge-${scale}${fix ? '-fix' : ''}.png`), img.toPNG());
  // "px" = how many device pixels are noticeably darker than the background at each edge.
  const px = (p) => p.filter((v) => v < bg - 12).length;
  console.log(JSON.stringify({ scale, k, x: box.x, w: box.w, bg, left: L, right: R, pxL: px(L), pxR: px(R), inkL: ink(L), inkR: ink(R) }));
  app.quit();
});
