// Prints code at line 34, columns ~14048 and ~14850, of the renderer bundle.
const fs = require('fs');
const f = fs.readdirSync('../shelldeck/dist/renderer/assets').find((x) => x.startsWith('index-') && x.endsWith('.js'));
const line = fs.readFileSync('../shelldeck/dist/renderer/assets/' + f, 'utf8').split('\n')[33];
for (const c of [14048, 14850]) console.log(c, '>>', line.slice(c - 120, c + 160), '\n');
