#!/usr/bin/env node
/**
 * Upload a file to the server's 工具包 (packages), for big files and scripts.
 *
 *   set SHELLDECK_SERVER=https://172.16.28.99:8443
 *   set SHELLDECK_TOKEN=sdt_...                       (the publish token)
 *   set SHELLDECK_CA=path\to\server.pem               (self-signed server; or SHELLDECK_INSECURE=1)
 *   node tools/pkg-upload.js --name "AISS 2.3.0 安装包" --version 2.3.0 --category server \
 *        --arch aarch64 [--desc "说明"] [--post-cmd "cd {dir} && tar -xzf {file}"] <file>
 *
 * Creates the package if it doesn't exist (by name), then uploads the file as a new version in
 * chunks. Interrupted? Run the same command again: it continues where it stopped.
 * Visibility by team is set in the admin page.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const https = require('https');
const http = require('http');

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const flags = new Set(['name', 'version', 'category', 'arch', 'desc', 'post-cmd']);
const file = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--') && flags.has(args[i - 1].slice(2)))).pop();
const server = (process.env.SHELLDECK_SERVER || '').replace(/\/+$/, '');
const token = process.env.SHELLDECK_TOKEN || '';
const name = opt('name'), version = opt('version'), category = opt('category', 'server');
if (!server || !token) { console.error('需要环境变量 SHELLDECK_SERVER 和 SHELLDECK_TOKEN'); process.exit(2); }
if (!name || !version || !file) { console.error('用法: node tools/pkg-upload.js --name <名称> --version <版本> [--category pc|server] [--arch win,x86_64,aarch64] [--desc 说明] [--post-cmd 命令] <文件>'); process.exit(2); }
if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { console.error(`文件不存在：${file}`); process.exit(2); }

const u = new URL(server);
const mod = u.protocol === 'https:' ? https : http;
const tls = u.protocol === 'https:' ? (process.env.SHELLDECK_CA ? { ca: fs.readFileSync(process.env.SHELLDECK_CA) } : process.env.SHELLDECK_INSECURE ? { rejectUnauthorized: false } : {}) : {};

function req(method, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const isBuf = Buffer.isBuffer(body);
    const data = body === undefined ? undefined : isBuf ? body : Buffer.from(JSON.stringify(body));
    const r = mod.request({ method, host: u.hostname, port: u.port, path: p, ...tls, timeout: 600000,
      headers: { authorization: `Bearer ${token}`, ...(data ? { 'content-type': isBuf ? 'application/octet-stream' : 'application/json', 'content-length': data.length } : {}), ...headers } }, (res) => {
      let s = ''; res.on('data', (d) => (s += d)); res.on('end', () => {
        let j = null; try { j = JSON.parse(s); } catch { /* */ }
        if (res.statusCode >= 400) { const e = new Error(j?.error?.message || `HTTP ${res.statusCode}`); e.status = res.statusCode; e.code = j?.error?.code; return reject(e); }
        resolve(j);
      });
    });
    r.on('timeout', () => r.destroy(new Error('请求超时')));
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

(async () => {
  const size = fs.statSync(file).size;
  const fileName = path.basename(file);
  process.stdout.write(`计算 SHA-256 …`);
  const sum = await new Promise((res, rej) => { const h = crypto.createHash('sha256'); fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej); });
  console.log(` ${sum.slice(0, 16)}…`);
  const list = await req('GET', '/api/v1/admin/packages');
  let p = list.packages.find((x) => x.name.toLowerCase() === name.toLowerCase());
  if (!p) {
    const archs = (opt('arch', category === 'pc' ? 'win' : '') || '').split(',').map((s) => s.trim()).filter(Boolean);
    p = await req('POST', '/api/v1/admin/packages', { name, category, archs, description: opt('desc', ''), postCmd: opt('post-cmd') || null });
    console.log(`新建工具包「${p.name}」`);
  }
  const v = await req('POST', `/api/v1/admin/packages/${p.id}/versions`, { version, fileName, size });
  const chunk = v.chunkMb * 1048576;
  let off = v.received;
  if (off) console.log(`接着上次传：已有 ${(off / 1048576).toFixed(1)} MB`);
  const fd = fs.openSync(file, 'r');
  const t0 = Date.now(), start = off;
  try {
    while (off < size) {
      const n = Math.min(chunk, size - off);
      const buf = Buffer.alloc(n);
      fs.readSync(fd, buf, 0, n, off);
      let tries = 0;
      for (;;) {
        try { off = (await req('PUT', `/api/v1/admin/package-versions/${v.id}/chunk?offset=${off}`, buf)).received; break; }
        catch (e) {
          const m = /已有 (\d+) 字节/.exec(e.message);
          if (e.code === 'offset' && m) { off = Number(m[1]); break; }
          if (++tries >= 5) throw e;
          console.log(`\n  ${e.message}，${tries * 3} 秒后重试`);
          await new Promise((r) => setTimeout(r, tries * 3000));
        }
      }
      const sec = (Date.now() - t0) / 1000 || 1;
      process.stdout.write(`\r上传 ${fileName}  ${(off / 1048576).toFixed(1)} / ${(size / 1048576).toFixed(1)} MB  ${Math.floor((off / size) * 100)}%  ${((off - start) / 1048576 / sec).toFixed(1)} MB/s   `);
    }
  } finally { fs.closeSync(fd); }
  console.log('\n服务器校验中 …');
  const done = await req('POST', `/api/v1/admin/package-versions/${v.id}/finish`, { sha256: sum });
  console.log(`✓ ${name} ${version} 已上传，SHA-256 一致（${done.sha256.slice(0, 16)}…）`);
})().catch((e) => { console.error(`\n✗ ${e.message}`); process.exit(1); });
