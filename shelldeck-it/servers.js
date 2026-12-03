// Starts test servers for ShellDeck integration testing:
//  - SSH server on 127.0.0.1:2222 (user test / pw test, or ed25519 key) with shell, exec,
//    SFTP (rooted at ./sftp-root) and direct-tcpip forwarding (acts as jump host).
//  - Redis (redis-memory-server), PostgreSQL (PGlite socket), MySQL (mysql-memory-server).
// Writes ports to ./ports.json. Ctrl+C to stop.
const fs = require('fs');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');
const { Server, utils } = require('ssh2');

const HERE = __dirname;
const keyFile = path.join(HERE, 'host_key');
if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, utils.generateKeyPairSync('ed25519').private);
const userKeyFile = path.join(HERE, 'user_key');
if (!fs.existsSync(userKeyFile)) {
  const kp = utils.generateKeyPairSync('ed25519', { comment: 'shelldeck-test' });
  fs.writeFileSync(userKeyFile, kp.private);
  fs.writeFileSync(userKeyFile + '.pub', kp.public);
}
const allowedPub = utils.parseKey(fs.readFileSync(userKeyFile + '.pub'));
const SFTP_ROOT = path.join(HERE, 'sftp-root');
fs.mkdirSync(SFTP_ROOT, { recursive: true });
fs.writeFileSync(path.join(SFTP_ROOT, 'hello.txt'), 'hello from shelldeck test\n');
fs.mkdirSync(path.join(SFTP_ROOT, 'logs'), { recursive: true });
fs.writeFileSync(path.join(SFTP_ROOT, 'logs', 'app.log'), 'INFO started\nERROR redis timeout\n');

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// Remote side of rz/sz. `rz` receives files into SFTP_ROOT/<cwd-tail>; `sz <file>`
// sends a file from SFTP_ROOT. While active, channel input is fed to zmodem.
const Zmodem = require('zmodem.js');
function zmodemPeer(ch, cmd, cwd) {
  return new Promise((resolve, reject) => {
    const rel = cwd.replace(/^\/home\/test\/?/, '');
    const dir = path.join(SFTP_ROOT, rel);
    let session;
    const onData = (d) => { try { session.consume(Array.from(d)); } catch (e) { cleanup(); reject(e); } };
    const cleanup = () => { ch.removeListener('data', onData); ch.__zmodem = false; };
    ch.__zmodem = true;
    ch.on('data', onData);
    const sender = (octets) => ch.write(Buffer.from(octets));
    if (cmd === 'rz') {
      // We are the receiver: announce ZRINIT; the client's Sentry detects it and sends.
      session = new Zmodem.Session.Receive();
      session.set_sender(sender);
      const got = [];
      session.on('offer', (offer) => {
        const name = path.basename(offer.get_details().name);
        offer.accept().then((chunks) => {
          fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(path.join(dir, name), Buffer.concat(chunks.map((c) => Buffer.from(c))));
          got.push(name);
        });
      });
      session.on('session_end', () => { cleanup(); log('rz received:', got.join(',')); ch.write(`\r\nrz done: ${got.join(',')}\r\n`); resolve(); });
      session.start();
    } else {
      // We are the sender: emit ZRQINIT, the client's Sentry detects a receive session.
      const file = path.join(SFTP_ROOT, cmd.slice(3).trim().replace(/^\/+/, ''));
      if (!fs.existsSync(file)) { cleanup(); ch.write(`sz: ${file}: not found\r\n`); return resolve(); }
      const buf = fs.readFileSync(file);
      // Like lsz: announce ZRQINIT, then a Sentry on the reply detects the
      // client's ZRINIT and hands us a ready Send session.
      const sentry = new Zmodem.Sentry({
        to_terminal: () => undefined,
        sender,
        on_retract: () => undefined,
        on_detect: (det) => {
          const s = det.confirm();
          s.send_offer({ name: path.basename(file), size: buf.length, mtime: new Date() }).then(async (xfer) => {
            if (xfer) { xfer.send(new Uint8Array(buf)); await xfer.end(); }
            await s.close();
            cleanup();
            log('sz sent:', path.basename(file));
            resolve();
          }).catch((e) => { cleanup(); reject(e); });
        },
      });
      session = sentry; // onData feeds the sentry
      sender(Zmodem.Header.build('ZRQINIT').to_hex());
    }
  });
}

function startSsh(port) {
  const { STATUS_CODE: SC } = utils.sftp;
  const srv = new Server({ hostKeys: [fs.readFileSync(keyFile)] }, (client) => {
    client.on('authentication', (ctx) => {
      if (ctx.username !== 'test') return ctx.reject();
      if (ctx.method === 'password' && ctx.password === 'test') return ctx.accept();
      if (ctx.method === 'publickey' && ctx.key.algo === allowedPub.type && Buffer.compare(ctx.key.data, allowedPub.getPublicSSH()) === 0) {
        if (!ctx.signature) return ctx.accept();
        return allowedPub.verify(ctx.blob, ctx.signature, ctx.hashAlgo) ? ctx.accept() : ctx.reject();
      }
      ctx.reject(['password', 'publickey']);
    });
    client.on('ready', () => {
      client.on('tcpip', (accept, reject, info) => {
        const sock = net.connect(info.destPort, info.destIP, () => {
          const ch = accept();
          sock.pipe(ch).pipe(sock);
          ch.on('close', () => sock.destroy());
        });
        sock.on('error', () => reject());
      });
      client.on('session', (accept) => {
        const session = accept();
        let pty = null;
        session.on('pty', (a, _r, info) => { pty = info; a && a(); });
        session.on('window-change', (a) => a && a());
        session.on('env', (a) => a && a());
        session.on('shell', (a) => {
          const ch = a();
          // Fake interactive shell: echo input, handle a few commands, emit OSC7 cwd.
          let cwd = '/home/test';
          let buf = '';
          const prompt = () => ch.write(`\x1b]7;sd:${cwd}\x07test@jump:${cwd}$ `);
          ch.write(`Welcome to ShellDeck test server (pty ${pty ? pty.cols + 'x' + pty.rows : 'none'})\r\n`);
          prompt();
          ch.on('data', (d) => {
            if (ch.__zmodem) return; // zmodem peer owns the channel
            for (const c of d.toString()) {
              if (c === '\r' || c === '\n') {
                if (c === '\n' && !buf) continue;
                ch.write('\r\n');
                const cmd = buf.trim();
                buf = '';
                if (cmd === 'exit') return ch.end();
                // Simulate a network drop: kill the TCP connection without a clean SSH close.
                if (cmd === '__drop') { client._sock && client._sock.destroy(); return; }
                // Minimal lrzsz stand-ins built on zmodem.js, so rz/sz can be tested end to end.
                if (cmd === 'rz' || cmd.startsWith('sz ')) {
                  zmodemPeer(ch, cmd, cwd).then(() => prompt()).catch((e) => { ch.write(`\r\nzmodem error: ${e.message || e}\r\n`); prompt(); });
                  return;
                }
                if (cmd.startsWith('cd ')) {
                  // Strip one level of single/double quotes like a real shell would.
                  let arg = cmd.slice(3).trim();
                  const m = /^'(.*)'$/.exec(arg) || /^"(.*)"$/.exec(arg);
                  if (m) arg = m[1].replace(/'\\''/g, "'");
                  cwd = arg.startsWith('/') ? arg : `${cwd}/${arg}`;
                }
                else if (cmd === 'pwd') ch.write(cwd + '\r\n');
                else if (cmd) ch.write(`ran: ${cmd}\r\n`);
                log('shell cmd:', JSON.stringify(cmd));
                prompt();
              } else if (c === '\x15') { buf = ''; ch.write('\r\x1b[K'); prompt(); }
              else if (c === '\x7f') { if (buf) { buf = buf.slice(0, -1); ch.write('\b \b'); } }
              else if (c >= ' ') { buf += c; ch.write(c); }
              else if (c === '\x03') { buf = ''; ch.write('^C\r\n'); prompt(); }
            }
          });
        });
        // exec: the host monitor script. This test server isn't a real Linux, so it answers with a
        // CentOS-shaped sample whose counters advance on each call (CPU and network rates move).
        session.on('exec', (a, _r, info) => {
          const ch = a();
          // 网络探测 (netprobe.ts) scripts: answer with output shaped like the real tools.
          if (/ping -n -c 1/.test(info.command)) {
            const host = /ping -n -c 1 -W \d+ (\S+)/.exec(info.command)[1];
            ch.write(`PING ${host} (${host}) 56(84) bytes of data.\n64 bytes from ${host}: icmp_seq=1 ttl=63 time=1.6 ms\n\n--- ${host} ping statistics ---\n1 packets transmitted, 1 received, 0% packet loss, time 0ms\n`);
            ch.exit(0); return ch.end();
          }
          if (/for p in /.test(info.command)) {
            // Pretend bash /dev/tcp works and `timeout` exists: 22/3306/6379 open, 9092 refused, 8848 filtered.
            const ports = /for p in ([\d ]+); do/.exec(info.command)[1].trim().split(/\s+/).map(Number);
            const code = { 22: 0, 3306: 0, 6379: 0, 9092: 1, 8848: 124 };
            const M = '@@SD@@';
            ch.write([`${M}mode devtcp 1`, ...ports.map((p) => { const r = code[p] ?? 1; return `${M}p ${p} ${r} 1000 ${1000 + (r === 0 ? 2 : r === 124 ? 3000 : 3)}`; }), `${M}end`, ''].join('\n'));
            ch.exit(0); return ch.end();
          }
          if (/ss -ltnpH/.test(info.command)) {
            const M = '@@SD@@';
            ch.write([`${M}listen`,
              'LISTEN 0      128          0.0.0.0:22   0.0.0.0:*    users:(("sshd",pid=902,fd=3))',
              'LISTEN 0      128             *:8848       *:*    users:(("java",pid=2741,fd=12))',
              'LISTEN 0      511    127.0.0.1:6379 0.0.0.0:*    users:(("redis-server",pid=1880,fd=6))',
              `${M}end`, ''].join('\n'));
            ch.exit(0); return ch.end();
          }
          if (/getent ahosts/.test(info.command)) {
            const host = /getent ahosts (\S+)/.exec(info.command)[1];
            const M = '@@SD@@';
            ch.write([`${M}dns`, `172.16.28.131  STREAM ${host}`, `172.16.28.132  STREAM`, `${M}resolv`, '10.8.1.1', '114.114.114.114', `${M}end`, ''].join('\n'));
            ch.exit(0); return ch.end();
          }
          // 工具包 → 传到服务器 (api.pkgToServer): mkdir -p and sha256sum, inside SFTP_ROOT.
          const inRoot = (p) => { const abs = path.join(SFTP_ROOT, p.replace(/^\/+/, '')); if (!abs.startsWith(SFTP_ROOT)) throw new Error('escape'); return abs; };
          const mk = /^mkdir -p '([^']*)'$/.exec(info.command);
          if (mk) { fs.mkdirSync(inRoot(mk[1]), { recursive: true }); ch.exit(0); return ch.end(); }
          const sh = /^sha256sum '([^']*)'/.exec(info.command);
          if (sh) {
            const f = inRoot(sh[1]);
            if (!fs.existsSync(f)) { ch.stderr.write('No such file\n'); ch.exit(1); return ch.end(); }
            ch.write(`${require('crypto').createHash('sha256').update(fs.readFileSync(f)).digest('hex')}  ${sh[1]}\n`);
            ch.exit(0); return ch.end();
          }
          if (!info.command.includes('@@SD@@')) { ch.write(`ran: ${info.command}\n`); ch.exit(0); return ch.end(); }
          global.__monN = (global.__monN || 0) + 1;
          const n = global.__monN;
          // Cumulative CPU ticks: each sample adds 1000 ticks, of which `busy` are non-idle (30–46%).
          const busy = 300 + (n % 5) * 40;
          global.__monBusy = (global.__monBusy || 0) + busy;
          const total = n * 1000, idle = total - global.__monBusy;
          // Counters must only grow (like the kernel's); a drop means "interface reset" to the parser.
          global.__monRx = (global.__monRx || 0) + (9 + (n % 4) * 2) * 1048576 * 3;
          global.__monTx = (global.__monTx || 0) + (2 + (n % 3)) * 1048576 * 3;
          const rx = global.__monRx, tx = global.__monTx;
          const M = '@@SD@@';
          ch.write([
            `${M}uname`, 'Linux', '3.10.0-1160.el7.x86_64', 'app-01',
            `${M}os`, 'CentOS Linux 7 (Core)', `${M}nproc`, '8',
            `${M}uptime`, '1052345.12 8012345.33', `${M}loadavg`, '3.02 2.71 2.40 3/812 22311',
            `${M}stat`, `cpu  ${total - idle} 0 0 ${idle} 0 0 0 0 0 0`,
            `${M}meminfo`, 'MemTotal:       16266572 kB', 'MemFree:          612000 kB', 'MemAvailable:    2277000 kB',
            'Buffers:          102400 kB', 'Cached:          1900000 kB', 'SwapTotal:       2097148 kB', 'SwapFree:        2097148 kB',
            `${M}netdev`, `    lo: 9000000 1000 0 0 0 0 0 0 9000000 1000 0 0 0 0 0 0`, `  eth0: ${rx} 50000 0 0 0 0 0 0 ${tx} 40000 0 0 0 0 0 0`,
            `${M}df`, 'Filesystem     1024-blocks      Used Available Capacity Mounted on',
            '/dev/vda1        51473888  21000000  29000000      42% /', '/dev/vdb1       206293688 140000000  58000000      71% /data',
            '/dev/vdc1        20511312  18600000   1800000      91% /var/log',
            `${M}dfi`, 'Filesystem      Inodes  IUsed   IFree IUse% Mounted on', '/dev/vda1      3276800 200000 3076800    7% /',
            '/dev/vdb1     13107200 400000 12707200    3% /data', '/dev/vdc1      1310720  50000 1260720    4% /var/log',
            `${M}ps`, ' 2741 22.4 3250000 java /usr/bin/java -jar /opt/nacos/target/nacos-server.jar', ' 3105  9.8 2500000 java /usr/bin/java -jar powerjob-server-4.3.6.jar',
            ' 1880  3.1 1250000 redis-server /usr/bin/redis-server 0.0.0.0:6379', ' 1442  2.0 4800000 mysqld /usr/sbin/mysqld',
            `${M}psmem`, ' 1442  2.0 4800000 mysqld /usr/sbin/mysqld', ' 2741 22.4 3250000 java /usr/bin/java -jar /opt/nacos/target/nacos-server.jar',
            `${M}sockstat`, 'TCP: inuse 1284 orphan 0 tw 312 alloc 1300 mem 40',
            `${M}tcpstates`, '      1 State', '    960 ESTAB', '    312 TIME-WAIT', '     12 LISTEN',
            `${M}listen`, 'LISTEN 0      128          *:8848       *:*    users:(("java",pid=2741,fd=12))',
            'LISTEN 0      511    0.0.0.0:6379 0.0.0.0:*    users:(("redis-server",pid=1880,fd=6))',
            `${M}estab`, '    212 8848', '     86 6379', `${M}end`, '',
          ].join('\n'));
          ch.exit(0);
          ch.end();
        });
        session.on('sftp', (a) => {
          const sftp = a();
          const handles = new Map();
          let hid = 0;
          const real = (p) => {
            const n = path.posix.normalize('/' + p).replace(/\/+$/, '') || '/';
            const abs = path.join(SFTP_ROOT, n);
            if (!abs.startsWith(SFTP_ROOT)) throw new Error('escape');
            return { n, abs };
          };
          const attrs = (st) => ({ mode: st.mode, uid: 0, gid: 0, size: st.size, atime: st.atimeMs / 1000 | 0, mtime: st.mtimeMs / 1000 | 0 });
          const H = (v) => { const b = Buffer.alloc(4); b.writeUInt32BE(++hid); handles.set(hid, v); return b; };
          const G = (b) => handles.get(b.readUInt32BE(0));
          sftp.on('REALPATH', (id, p) => {
            let n = p === '.' || p === '' ? '/home' : p;
            try { n = real(n).n; } catch { return sftp.status(id, SC.FAILURE); }
            sftp.name(id, [{ filename: n, longname: n, attrs: {} }]);
          });
          sftp.on('STAT', (id, p) => { try { sftp.attrs(id, attrs(fs.statSync(real(p).abs))); } catch { sftp.status(id, SC.NO_SUCH_FILE); } });
          sftp.on('LSTAT', (id, p) => { try { sftp.attrs(id, attrs(fs.lstatSync(real(p).abs))); } catch { sftp.status(id, SC.NO_SUCH_FILE); } });
          sftp.on('OPENDIR', (id, p) => {
            try { const { abs } = real(p); fs.readdirSync(abs); sftp.handle(id, H({ dir: abs, done: false })); }
            catch { sftp.status(id, SC.NO_SUCH_FILE); }
          });
          sftp.on('READDIR', (id, h) => {
            const d = G(h);
            if (!d || d.done) return sftp.status(id, SC.EOF);
            d.done = true;
            sftp.name(id, fs.readdirSync(d.dir).map((f) => ({ filename: f, longname: f, attrs: attrs(fs.statSync(path.join(d.dir, f))) })));
          });
          sftp.on('OPEN', (id, p, flags) => {
            try {
              const mode = flags & utils.sftp.OPEN_MODE.WRITE ? 'w' : 'r';
              sftp.handle(id, H({ fd: fs.openSync(real(p).abs, mode) }));
            } catch { sftp.status(id, SC.FAILURE); }
          });
          sftp.on('FSTAT', (id, h) => sftp.attrs(id, attrs(fs.fstatSync(G(h).fd))));
          sftp.on('READ', (id, h, off, len) => {
            const b = Buffer.alloc(len);
            const n = fs.readSync(G(h).fd, b, 0, len, off);
            n ? sftp.data(id, b.subarray(0, n)) : sftp.status(id, SC.EOF);
          });
          sftp.on('WRITE', (id, h, off, data) => { fs.writeSync(G(h).fd, data, 0, data.length, off); sftp.status(id, SC.OK); });
          sftp.on('CLOSE', (id, h) => { const v = G(h); if (v?.fd !== undefined) fs.closeSync(v.fd); handles.delete(h.readUInt32BE(0)); sftp.status(id, SC.OK); });
          sftp.on('MKDIR', (id, p) => { try { fs.mkdirSync(real(p).abs); sftp.status(id, SC.OK); } catch { sftp.status(id, SC.FAILURE); } });
          sftp.on('RMDIR', (id, p) => { try { fs.rmdirSync(real(p).abs); sftp.status(id, SC.OK); } catch { sftp.status(id, SC.FAILURE); } });
          sftp.on('REMOVE', (id, p) => { try { fs.unlinkSync(real(p).abs); sftp.status(id, SC.OK); } catch { sftp.status(id, SC.FAILURE); } });
          sftp.on('RENAME', (id, a2, b2) => { try { fs.renameSync(real(a2).abs, real(b2).abs); sftp.status(id, SC.OK); } catch { sftp.status(id, SC.FAILURE); } });
          sftp.on('SETSTAT', (id) => sftp.status(id, SC.OK));
          sftp.on('FSETSTAT', (id) => sftp.status(id, SC.OK));
        });
      });
    });
    client.on('error', () => undefined);
  });
  return new Promise((r) => srv.listen(port, '127.0.0.1', () => { log('SSH on', port); r(srv); }));
}

async function startRedis() {
  const { RedisMemoryServer } = require('redis-memory-server');
  const r = await RedisMemoryServer.create({ instance: { ip: '127.0.0.1', args: ['--requirepass', 'redispw'] } });
  const port = await r.getPort();
  log('Redis on', port);
  return port;
}

async function startPg() {
  const { PGlite } = require('@electric-sql/pglite');
  const { PGLiteSocketServer } = require('@electric-sql/pglite-socket');
  const db = await PGlite.create();
  await db.exec("CREATE TABLE t_alarm (id serial primary key, level text, msg text, at timestamptz default now()); INSERT INTO t_alarm (level, msg) VALUES ('ERROR','redis timeout'),('WARN','slow query'),('INFO','中文告警测试');");
  const srv = new PGLiteSocketServer({ db, port: 55432, host: '127.0.0.1' });
  await srv.start();
  log('PG on', 55432);
  return 55432;
}

async function startMysql() {
  try {
    const { createDB } = require('mysql-memory-server');
    const db = await createDB({ version: '8.4.x', dbName: 'shop', logLevel: 'ERROR' });
    log('MySQL on', db.port, 'user', db.username);
    return { port: db.port, user: db.username };
  } catch (e) {
    log('MySQL unavailable:', e.message);
    return null;
  }
}

(async () => {
  await startSsh(2222);
  const out = { ssh: 2222 };
  const tasks = [
    startRedis().then((p) => (out.redis = p)).catch((e) => log('Redis failed', e.message)),
    startPg().then((p) => (out.pg = p)).catch((e) => log('PG failed', e.message)),
  ];
  if (!process.argv.includes('--no-mysql')) tasks.push(startMysql().then((m) => (out.mysql = m)));
  await Promise.all(tasks);
  fs.writeFileSync(path.join(HERE, 'ports.json'), JSON.stringify(out, null, 2));
  log('READY', JSON.stringify(out));
})();
