// Which element is under the point the harness presses, and is it inside the log-server tab?
const fs = require('fs'), path = require('path');
const base = fs.readFileSync(path.join(__dirname, 'shot55.js'), 'utf8');
const at = "  // ---- drag the tab out of the window with real mouse input";
if (!base.includes(at)) throw new Error('anchor');
const probe = "  console.log('DBG', JSON.stringify(await js(`const t=q('.tabs .tab','log-server');const r=t.getBoundingClientRect();const x=r.left+r.width/2,y=r.top+r.height/2;const el=document.elementFromPoint(x,y);return {x,y,tabs:[...document.querySelectorAll('.tabs .tab')].map(e=>e.textContent.slice(0,30)), hit:el?.tagName+'.'+el?.className, hitText:(el?.textContent||'').slice(0,40), inTab:t.contains(el), chain:(()=>{const a=[];let n=el;while(n&&a.length<6){a.push(n.tagName+'.'+(n.className&&n.className.baseVal===undefined?n.className:''));n=n.parentElement}return a})()}`)));\n";
fs.writeFileSync(path.join(__dirname, '_s55dbg.js'), base.replace(at, probe + at));
