// Strip leading decorative glyphs (＋ ⚠ ▶ ⌘ ⏱ ⟳ ⇩ ✓ ✗ ⛔ 💡) from UI string literals in the given files.
// Only touches the start of a quoted string or template, followed by a space.
// Usage: node _deglyph.js file1.ts file2.ts ...
const fs = require('fs');
const G = '＋⚠▶⌘⏱⟳⇩✓✗⛔💡⧉✎🗑📁📄🔑▾▸▴⊞⚡◎●■';
const re = new RegExp(`(['\`])([${G}]\\uFE0F?) `, 'gu');
for (const f of process.argv.slice(2)) {
  const src = fs.readFileSync(f, 'utf8');
  let n = 0;
  const out = src.replace(re, (_m, q) => { n++; return q; });
  fs.writeFileSync(f, out);
  console.log(f, n);
}
