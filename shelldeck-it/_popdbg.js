// Debug the tab drag: log pointer events on the tab and whether the tab element survives.
const base = require('fs').readFileSync(require('path').join(__dirname, 'shot55.js'), 'utf8');
const patched = base.replace("// ---- drag the tab out of the window with real mouse input", `// debug
  await js(\`window.__ev=[];const t=q('.tabs .tab','log-server');window.__tab=t;for(const k of ['pointerdown','pointermove','pointerup','mousedown'])t.addEventListener(k,e=>{if(window.__ev.length<30)window.__ev.push(k+':'+Math.round(e.clientX)+','+Math.round(e.clientY))},true);\`);
  // ---- drag the tab out of the window with real mouse input`).replace("const ghost = await js(", "console.log('DBG', JSON.stringify(await js(`return {ev:window.__ev, same: window.__tab===q('.tabs .tab','log-server'), connected: window.__tab.isConnected, tabs: document.querySelectorAll('.tabs .tab').length}`)));\n  const ghost = await js(");
require('fs').writeFileSync(require('path').join(__dirname, '_s55dbg.js'), patched);
