// tsc doesn't copy non-TS files: migrations (dist/src/migrations) and the admin UI (dist/admin).
import fs from 'node:fs';
import path from 'node:path';
const copy = (src, dst, ok) => {
  fs.mkdirSync(dst, { recursive: true });
  for (const f of fs.readdirSync(src)) if (ok(f)) fs.copyFileSync(path.join(src, f), path.join(dst, f));
};
copy(path.resolve('src/migrations'), path.resolve('dist/src/migrations'), (f) => f.endsWith('.sql'));
copy(path.resolve('admin'), path.resolve('dist/admin'), (f) => /\.(html|js|css|svg)$/.test(f));
