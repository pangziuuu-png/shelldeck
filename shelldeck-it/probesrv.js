// Minimal SSH server for the 网络探测 harness: shell + exec answering the netprobe.ts
// scripts with output shaped like the real tools. Prints its port as "PORT <n>".
const fs = require('fs'), path = require('path');
const { Server, utils } = require('ssh2');
const keyFile = path.join(__dirname, 'host_key');
if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, utils.generateKeyPairSync('ed25519').private);
const M = '@@SD@@';

const srv = new Server({ hostKeys: [fs.readFileSync(keyFile)] }, (client) => {
  client.on('authentication', (ctx) => (ctx.username === 'test' && (ctx.method === 'none' || ctx.password === 'test') ? ctx.accept() : ctx.reject()));
  client.on('session', (accept) => {
    const session = accept();
    session.on('pty', (a) => a && a());
    session.on('window-change', (a) => a && a());
    session.on('shell', (a) => {
      const ch = a();
      ch.write('Last login: Wed Nov 26 2026\r\n');
      const prompt = () => ch.write('[root@app-01 ~]# ');
      prompt();
      ch.on('data', (d) => { const t = d.toString(); if (t.includes('\r')) { ch.write('\r\n'); prompt(); } else ch.write(t); });
    });
    session.on('exec', (a, _r, info) => {
      const ch = a();
      const cmd = info.command;
      const send = (text) => { ch.write(text); ch.exit(0); ch.end(); };
      let m;
      if ((m = /ping -n -c 1 -W \d+ (\S+)/.exec(cmd))) {
        const host = m[1];
        return send(`PING ${host} (${host}) 56(84) bytes of data.\n64 bytes from ${host}: icmp_seq=1 ttl=63 time=1.6 ms\n\n--- ${host} ping statistics ---\n1 packets transmitted, 1 received, 0% packet loss, time 0ms\nrtt min/avg/max/mdev = 1.600/1.600/1.600/0.000 ms\n`);
      }
      if ((m = /for p in ([\d ]+); do/.exec(cmd))) {
        const code = { 22: 0, 3306: 0, 6379: 0, 9092: 1, 8848: 124 };
        const lines = m[1].trim().split(/\s+/).map(Number).map((p) => {
          const r = code[p] ?? 1;
          return `${M}p ${p} ${r} 1000 ${1000 + (r === 0 ? 2 : r === 124 ? 3000 : 3)}`;
        });
        return send([`${M}mode devtcp 1`, ...lines, `${M}end`, ''].join('\n'));
      }
      if (/ss -ltnpH/.test(cmd)) {
        return send([`${M}listen`,
          'LISTEN 0      128          0.0.0.0:22   0.0.0.0:*    users:(("sshd",pid=902,fd=3))',
          'LISTEN 0      128             *:8848       *:*    users:(("java",pid=2741,fd=12))',
          'LISTEN 0      511    127.0.0.1:6379 0.0.0.0:*    users:(("redis-server",pid=1880,fd=6))',
          'LISTEN 0      70       0.0.0.0:3306 0.0.0.0:*    users:(("mysqld",pid=1442,fd=30))',
          `${M}end`, ''].join('\n'));
      }
      if ((m = /getent ahosts (\S+)/.exec(cmd))) {
        return send([`${M}dns`, `172.16.28.131  STREAM ${m[1]}`, '172.16.28.132  STREAM', `${M}resolv`, '10.8.1.1', '114.114.114.114', `${M}end`, ''].join('\n'));
      }
      return send(`ran: ${cmd}\n`);
    });
    session.on('sftp', (a) => { const s = a(); s.on('REALPATH', (id) => s.name(id, [{ filename: '/root', longname: '/root', attrs: {} }])); s.on('OPENDIR', (id) => s.status(id, 4)); });
  });
});
srv.listen(0, '127.0.0.1', () => console.log('PORT ' + srv.address().port));
