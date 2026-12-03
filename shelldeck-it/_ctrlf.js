// Does Ctrl+F open the terminal search bar (a) on a fresh tab, (b) after a pop-out round trip?
const base = require('fs').readFileSync(require('path').join(__dirname, 'shot55.js'), 'utf8');
const probe = `
  const ctrlF = async (label) => {
    await js(\`document.querySelectorAll('.term-pane2.on input[placeholder*="搜索终端"]').forEach(i=>i.closest('div')?.remove());document.querySelector('.term-pane2.on .xterm-helper-textarea').focus();await s(150);\`);
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'F', modifiers: ['control'] });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'F', modifiers: ['control'] });
    await wait(500);
    const r = await js(\`return {bar: !!document.querySelector('input[placeholder*="搜索终端"]'), focus: document.activeElement?.className, key: localStorage.getItem('sd.settings')?.match(/"search":"[^"]*"/)?.[0]}\`);
    console.log('CTRLF', label, JSON.stringify(r));
  };`;
let s = base.replace("  // ---- drag the tab out of the window with real mouse input", probe + "\n  await ctrlF('fresh');\n  // ---- drag the tab out of the window with real mouse input");
s = s.replace("  // The visible rows only show the last screenful", "  await ctrlF('after-roundtrip');\n  // The visible rows only show the last screenful");
require('fs').writeFileSync(require('path').join(__dirname, '_s55f.js'), s);
