// Debug: where does the second context menu open, and what does it contain?
const fs = require('fs'), path = require('path');
const base = fs.readFileSync(path.join(__dirname, 'shot56.js'), 'utf8');
const from = "await js(`q('.tabs .tab','log-server').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:400,clientY:60}));await s(200);q('.ctxmenu .mi','独立窗口').click();await s(2000);`);";
if (!base.includes(from)) throw new Error('anchor not found');
const to = [
  "console.log('DBG1', JSON.stringify(await js(`q('.tabs .tab','log-server').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:400,clientY:60}));await s(300);return {menuMain:[...document.querySelectorAll('.ctxmenu .mi')].map(m=>m.textContent)}`)));",
  "console.log('DBGPOP', JSON.stringify(await kjs(kids[0], `return {menuPop:[...document.querySelectorAll('.ctxmenu .mi')].map(m=>m.textContent)}`)));",
].join('\n  ');
fs.writeFileSync(path.join(__dirname, '_s56dbg.js'), base.replace(from, to));
