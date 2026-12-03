const fs = require('fs'), path = require('path');
const base = fs.readFileSync(path.join(__dirname, 'shot58.js'), 'utf8');
const at = "  const f = await js(";
if (!base.includes(at)) throw new Error('anchor');
const probe = "  console.log('DBG', JSON.stringify(await js(`return {active:document.querySelector('.tab.on')?.textContent, panes:[...document.querySelectorAll('.pane')].map(p=>p.className+'|'+(p.firstElementChild?.className||'')).slice(0,6), home:!!document.querySelector('.home'), homeVisible:!!document.querySelector('.home')?.offsetParent, homeKids:document.querySelector('.home')?.children.length, homeHtml:(document.querySelector('.home')?.innerHTML||'').slice(0,300)}`)));\n";
fs.writeFileSync(path.join(__dirname, '_s58dbg.js'), base.replace(at, probe + at));
