// Prints the stack of the error thrown when the Redis "new key" dialog opens.
const fs = require('fs');
const f = fs.readdirSync('../shelldeck/dist/renderer/assets').find((x) => x.startsWith('index-') && x.endsWith('.js'));
const s = fs.readFileSync('../shelldeck/dist/renderer/assets/' + f, 'utf8');
const i = s.indexOf('新建 Key');
console.log(s.slice(Math.max(0, i - 2500), i + 200).replace(/;/g, ';\n').split('\n').filter((l) => /replace/.test(l)).join('\n'));
