// List lines that still contain decorative glyphs / emoji (excluding → and ·, which are text).
// Usage: node _glyphs.js file1.ts ...
const fs = require('fs');
const re = /[←-→↔-⇿⌀-⏿①-➿⬀-⯿＋\u{1F300}-\u{1FAFF}]/u;
for (const f of process.argv.slice(2)) {
  fs.readFileSync(f, 'utf8').split('\n').forEach((l, i) => { if (re.test(l)) console.log(`${f}:${i + 1}: ${l.trim().slice(0, 150)}`); });
}
