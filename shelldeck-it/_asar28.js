const a = require('D:/Project/ShellDeck/shelldeck/node_modules/@electron/asar');
const P = 'D:/Project/ShellDeck/shelldeck/release/win-unpacked/resources/app.asar';
const files = a.listPackage(P).map((x) => x.replace(/\\/g, '/'));
const want = ['/dist/main/certparse.js', '/dist/main/certhost.js', '/dist/main/tools2.js', '/node_modules/iconv-lite/package.json'];
for (const w of want) console.log(w, files.includes(w) ? 'OK' : 'MISSING');
console.log('tests in asar:', files.filter((f) => f.startsWith('/dist/main/tests')).length);
const pkg = JSON.parse(a.extractFile(P, 'package.json').toString());
console.log('version', pkg.version, 'iconv dep', pkg.dependencies['iconv-lite']);
const r = files.filter((f) => /^\/dist\/renderer\/.*\.js$/.test(f));
let hit = 0, tools = 0;
for (const f of r) { const s = a.extractFile(P, f.slice(1).replace(///g, "\\")).toString(); if (s.includes('v0.28.0')) hit++; if (s.includes('tools:parseCert') || s.includes('parseCert')) tools++; }
console.log('renderer bundles with v0.28.0:', hit, 'with parseCert:', tools);
const main = a.extractFile(P, 'dist/main/main.js').toString();
console.log('main has tools:parseCert', main.includes('tools:parseCert'), 'tools:repair', main.includes('tools:repair'));
