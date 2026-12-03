// End-to-end test of ../shelldeck/tools/pkg-upload.js against a real local server (HTTP):
// a 150 MB upload is killed part-way, then the same command resumes and finishes with a matching sha256.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'));
const srv = spawn('node', [path.join(here, 'ui-pkg-server.mjs')], { cwd: path.join(here, '..') });
const base = await new Promise((res, rej) => { let b = ''; srv.stdout.on('data', (d) => { b += d; const m = /READY (\S+)/.exec(b); if (m) res(m[1]); }); srv.on('exit', (c) => rej(new Error(`server exit ${c}`))); });
const tok = (await (await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'Admin-pass-123' }) })).json()).token;
const big = path.join(os.tmpdir(), `sd-big-${process.pid}.bin`);
const fd = fs.openSync(big, 'w');
for (let i = 0; i < 150; i++) fs.writeSync(fd, crypto.randomBytes(1048576));
fs.closeSync(fd);
const want = crypto.createHash('sha256').update(fs.readFileSync(big)).digest('hex');
const tool = path.join(here, '..', '..', 'shelldeck', 'tools', 'pkg-upload.js');
const env = { ...process.env, SHELLDECK_SERVER: base, SHELLDECK_TOKEN: tok };
const argv = [tool, '--name', 'Big Test', '--version', '1.0.0', '--category', 'server', '--arch', 'aarch64', big];
const run = (killAfterMs) => new Promise((res) => {
  const p = spawn('node', argv, { env });
  let out = '';
  p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (out += d));
  if (killAfterMs) {
    // Kill once at least one chunk has landed on the server.
    const iv = setInterval(async () => {
      const l = await (await fetch(`${base}/api/v1/admin/packages`, { headers: { authorization: `Bearer ${tok}` } })).json();
      const v = l.packages.find((x) => x.name === 'Big Test')?.versions[0];
      if (v && v.received > 0) { clearInterval(iv); p.kill(); }
    }, 100);
    p.on('exit', () => clearInterval(iv));
  }
  p.on('exit', (code) => res({ code, out }));
});
const first = await run(true);
const mid = (await (await fetch(`${base}/api/v1/admin/packages`, { headers: { authorization: `Bearer ${tok}` } })).json()).packages.find((x) => x.name === 'Big Test').versions[0];
console.log(`killed: exit=${first.code} server has ${mid.received} / ${mid.size} bytes, status ${mid.status}`);
const second = await run(false);
console.log(second.out.split(/\r|\n/).filter((l) => l && !/^上传 /.test(l)).join('\n'));
const pk = (await (await fetch(`${base}/api/v1/packages`, { headers: { authorization: `Bearer ${tok}` } })).json()).packages.find((x) => x.name === 'Big Test');
const okResume = /接着上次传/.test(second.out);
const okSum = pk?.version?.sha256 === want && pk.version.size === 150 * 1048576;
console.log(`${okResume ? 'PASS' : 'FAIL'} second run resumed instead of starting over`);
console.log(`${okSum ? 'PASS' : 'FAIL'} finished: server sha256 = local sha256, 150 MB`);
fs.rmSync(big, { force: true });
srv.kill();
process.exit(okResume && okSum && second.code === 0 ? 0 : 1);
