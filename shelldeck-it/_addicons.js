// Copy line icons from the Open Design prototype into shelldeck/src/renderer/icons.ts.
// Usage: node _addicons.js <prototype index.html> <icons.ts> name1 name2 ...
const fs = require('fs');
const [ref, target, ...names] = process.argv.slice(2);
const html = fs.readFileSync(ref, 'utf8');
let ts = fs.readFileSync(target, 'utf8');
const added = [];
for (const n of names) {
  const m = html.match(new RegExp(`<symbol id="i-${n}"[^>]*>([\\s\\S]*?)</symbol>`));
  if (!m) { console.log('missing in design:', n); continue; }
  if (new RegExp(`^\\s+'?${n}'?:`, 'm').test(ts)) { console.log('already present:', n); continue; }
  const body = m[1].replace(/'/g, '"').trim();
  const key = /^[a-z]+$/.test(n) ? n : `'${n}'`;
  ts = ts.replace(/\n};\n\/\*\* Thicker strokes/, `\n  ${key}: '${body}',\n};\n/** Thicker strokes`);
  added.push(n);
}
fs.writeFileSync(target, ts);
console.log('added:', added.join(' '));
