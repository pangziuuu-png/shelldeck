// Monitor panel with more rows than fit (so .mon-body shows its scrollbar), at real device scale.
// Reports the gap between the table's right edge and the scrollbar, and saves a crop of both edges.
const { app, BrowserWindow } = require('electron');
const fs = require('fs'), path = require('path');
const APP = process.env.APPDIR || path.join(__dirname, '..', 'shelldeck', 'dist');
const scale = Number(process.argv[2] || 1.25);
app.commandLine.appendSwitch('force-device-scale-factor', String(scale));
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 420, height: 230, show: true, frame: false });
  await win.loadFile(path.join(APP, 'renderer', 'index.html'));
  win.webContents.setZoomFactor(1);
  await new Promise((r) => setTimeout(r, 500));
  const box = await win.webContents.executeJavaScript(`(async()=>{
    document.documentElement.setAttribute('data-theme','light');
    document.body.innerHTML='';
    const m=document.createElement('div');m.className='mon';m.style.cssText='position:fixed;left:0;top:0;width:400px;height:220px;background:var(--bg)';
    const rows=[];for(let i=0;i<14;i++)rows.push(['4137','coma','50.1%','95 MB']);
    m.innerHTML='<div class="mon-body"><table class="mon-tbl"><thead><tr><th>PID</th><th>进程</th><th class="n">CPU</th><th class="n">内存</th></tr></thead><tbody>'+rows.map(r=>'<tr>'+r.map((c,i)=>'<td'+(i>1?' class="n"':'')+'>'+c+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
    document.body.appendChild(m);await new Promise(r=>setTimeout(r,200));
    const b=m.querySelector('.mon-body');const t=m.querySelector('table').getBoundingClientRect();const br=b.getBoundingClientRect();
    return {tl:t.left,tr:t.right,bodyRight:br.right,scrollbar:b.offsetWidth-b.clientWidth,clientRight:br.left+b.clientWidth,pad:getComputedStyle(b).paddingRight};
  })()`);
  await new Promise((r) => setTimeout(r, 300));
  const img = await win.webContents.capturePage();
  fs.writeFileSync(path.join(__dirname, 'shots53', `scroll-${scale}.png`), img.toPNG());
  console.log(JSON.stringify({ scale, gap: Math.round((box.clientRight - box.tr) * 100) / 100, leftGap: box.tl, ...box }));
  app.quit();
});
