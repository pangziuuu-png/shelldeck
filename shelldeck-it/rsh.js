// Tiny remote helper over ssh2 (from shelldeck's node_modules).
//   node rsh.js exec "<command>"          run a command, print stdout/stderr, exit with its code
//   node rsh.js put <local> <remote>      upload a file via SFTP
// Host/user from RSH_HOST/RSH_USER, password from RSH_PASS (env only, never written to disk).
const path = require('path');
const { Client } = require(path.join(__dirname, '..', 'shelldeck', 'node_modules', 'ssh2'));
const [mode, a, b] = process.argv.slice(2);
const c = new Client();
c.on('ready', () => {
  if (mode === 'exec') {
    c.exec(a, (err, st) => {
      if (err) { console.error(err.message); process.exit(1); }
      st.on('data', (d) => process.stdout.write(d));
      st.stderr.on('data', (d) => process.stderr.write(d));
      st.on('close', (code) => { c.end(); process.exitCode = code ?? 0; });
    });
  } else if (mode === 'putx') {
    // No SFTP needed: pipe the bytes into `cat` on the remote side, then compare sha256.
    const fs = require('fs'), crypto = require('crypto');
    const buf = fs.readFileSync(a);
    const want = crypto.createHash('sha256').update(buf).digest('hex');
    c.exec(`cat > '${b.replace(/'/g, '')}' && sha256sum '${b.replace(/'/g, '')}'`, (err, st) => {
      if (err) { console.error(err.message); process.exit(1); }
      let out = '';
      st.on('data', (d) => (out += d));
      st.stderr.on('data', (d) => process.stderr.write(d));
      st.on('close', () => { c.end(); const ok = out.startsWith(want); console.log(ok ? `uploaded ${b} (${buf.length} bytes, sha256 ok)` : `checksum mismatch: ${out}`); process.exitCode = ok ? 0 : 1; });
      st.end(buf);
    });
  } else if (mode === 'put') {
    c.sftp((err, sftp) => {
      if (err) { console.error(err.message); process.exit(1); }
      sftp.fastPut(a, b, (e) => { if (e) { console.error(e.message); process.exitCode = 1; } else console.log(`uploaded ${b}`); c.end(); });
    });
  }
}).on('error', (e) => { console.error(`ssh error: ${e.message}`); process.exit(1); })
  .connect({ host: process.env.RSH_HOST, port: 22, username: process.env.RSH_USER, password: process.env.RSH_PASS, readyTimeout: 15000 });
