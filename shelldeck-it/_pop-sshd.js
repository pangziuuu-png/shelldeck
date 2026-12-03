// Minimal SSH server for the pop-out test: echoes input, prints a numbered line every 200 ms,
// answers "size" with the last window-change, and logs window-change to stdout (JSON lines).
const fs = require('fs'), path = require('path');
const { Server, utils } = require('ssh2');
const keyFile = path.join(__dirname, 'host_key');
if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, utils.generateKeyPairSync('ed25519').private);
const PORT = Number(process.argv[2] || 2233);
new Server({ hostKeys: [fs.readFileSync(keyFile)] }, (client) => {
  client.on('authentication', (ctx) => (ctx.method === 'password' && ctx.username === 'test' && ctx.password === 'test' ? ctx.accept() : ctx.reject(['password'])));
  client.on('ready', () => {
    client.on('session', (accept) => {
      const s = accept();
      let size = { cols: 0, rows: 0 };
      s.on('pty', (a, _r, info) => { size = { cols: info.cols, rows: info.rows }; console.log(JSON.stringify({ ev: 'pty', ...size })); a && a(); });
      s.on('window-change', (a, _r, info) => { size = { cols: info.cols, rows: info.rows }; console.log(JSON.stringify({ ev: 'resize', ...size })); a && a(); });
      s.on('exec', (a, _r, info) => { const ch = a(); ch.write(''); ch.exit(0); ch.end(); void info; });
      s.on('shell', (a) => {
        const ch = a();
        ch.write('pop test shell\r\n$ ');
        let n = 0, line = '';
        const t = setInterval(() => ch.write(`\r\nlog ${++n} INFO request ok\r\n$ ${line}`), 200);
        ch.on('data', (d) => {
          const str = d.toString();
          for (const c of str) {
            if (c === '\r' || c === '\n') {
              if (!line) continue;
              console.log(JSON.stringify({ ev: 'line', line }));
              ch.write(`\r\n${line === 'size' ? `size ${size.cols}x${size.rows}` : `you typed: ${line}`}\r\n$ `);
              line = '';
            } else { line += c; ch.write(c); }
          }
        });
        ch.on('close', () => clearInterval(t));
      });
    });
  });
}).listen(PORT, '127.0.0.1', () => console.log(JSON.stringify({ ev: 'listening', port: PORT })));
