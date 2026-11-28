// Delete dist/main/**/*.js whose source .ts no longer exists. tsc never removes outputs for deleted
// sources, so without this a removed module (e.g. teamcrypto.ts in v0.26) keeps shipping in the asar
// and its stale test keeps running. Runs before every main build.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const out = path.join(root, 'dist', 'main');
const src = path.join(root, 'src', 'main');
let removed = 0;
const walk = (dir) => {
  if (!fs.existsSync(dir)) return;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { walk(p); continue; }
    const m = /^(.*)\.js(\.map)?$/.exec(e.name);
    if (!m) continue;
    const rel = path.relative(out, path.join(dir, m[1]));
    if (fs.existsSync(path.join(src, `${rel}.ts`))) continue;
    fs.rmSync(p);
    removed++;
    console.log(`removed stale ${path.relative(root, p)}`);
  }
};
walk(out);
if (!removed) console.log('dist/main: nothing stale');
