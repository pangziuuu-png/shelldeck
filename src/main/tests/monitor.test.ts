import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSample, procName, findings, MONITOR_SCRIPT, Sample } from '../monitor';

const M = '@@SD@@';
/** A realistic CentOS 7 sample. `cpu` and `net` vary so two samples give rates. */
function centos(cpu: { total: number; idle: number }, rx: number, tx: number) {
  const user = cpu.total - cpu.idle;
  return [
    `${M}uname`, 'Linux', '3.10.0-1160.el7.x86_64', 'app-01',
    `${M}os`, 'CentOS Linux 7 (Core)',
    `${M}nproc`, '8',
    `${M}uptime`, '1052345.12 8012345.33',
    `${M}loadavg`, '3.02 2.71 2.40 3/812 22311',
    `${M}stat`, `cpu  ${user} 0 0 ${cpu.idle} 0 0 0 0 0 0`,
    `${M}meminfo`,
    'MemTotal:       16266572 kB', 'MemFree:          612000 kB', 'MemAvailable:    2277000 kB',
    'Buffers:          102400 kB', 'Cached:          1900000 kB', 'SwapTotal:       2097148 kB', 'SwapFree:        1900000 kB',
    `${M}netdev`,
    `    lo: 9000000 1000 0 0 0 0 0 0 9000000 1000 0 0 0 0 0 0`,
    `  eth0: ${rx} 50000 0 0 0 0 0 0 ${tx} 40000 0 0 0 0 0 0`,
    `docker0: 5000 10 0 0 0 0 0 0 5000 10 0 0 0 0 0 0`,
    `${M}df`,
    'Filesystem     1024-blocks      Used Available Capacity Mounted on',
    '/dev/vda1        51473888  21000000  29000000      42% /',
    '/dev/vdb1       206293688 140000000  58000000      71% /data',
    '/dev/vdc1        20511312  18600000   1800000      91% /var/log',
    `${M}dfi`,
    'Filesystem      Inodes  IUsed   IFree IUse% Mounted on',
    '/dev/vda1      3276800 200000 3076800    7% /',
    '/dev/vdb1     13107200 12500000 607200   96% /data',
    '/dev/vdc1      1310720  50000 1260720    4% /var/log',
    `${M}ps`,
    ' 2741 22.4 3250000 java /usr/bin/java -Xms2g -jar /opt/nacos/target/nacos-server.jar --spring.config.location=x',
    ' 3105  9.8 2500000 java /usr/bin/java -jar powerjob-server-4.3.6.jar',
    ' 1880  3.1 1250000 redis-server /usr/bin/redis-server 0.0.0.0:6379',
    ' 9999  0.5   2000 ps ps -eo pid=,pcpu=,rss=,comm=,args= --sort=-pcpu',
    ` 1442  2.0 4800000 mysqld /usr/sbin/mysqld --basedir=/usr`,
    `${M}psmem`,
    ` 1442  2.0 4800000 mysqld /usr/sbin/mysqld --basedir=/usr`,
    ' 2741 22.4 3250000 java /usr/bin/java -jar /opt/nacos/target/nacos-server.jar',
    `${M}sockstat`, 'TCP: inuse 1284 orphan 0 tw 312 alloc 1300 mem 40',
    `${M}tcpstates`, '      1 State', '    960 ESTAB', '    312 TIME-WAIT', '     12 LISTEN',
    `${M}listen`,
    'LISTEN 0      128          *:8848       *:*    users:(("java",pid=2741,fd=12))',
    'LISTEN 0      511    0.0.0.0:6379 0.0.0.0:*    users:(("redis-server",pid=1880,fd=6))',
    'LISTEN 0      128       [::]:22       [::]:*    users:(("sshd",pid=1000,fd=4))',
    'LISTEN 0      128          *:8848       *:*    users:(("java",pid=2741,fd=13))',
    `${M}estab`, '    212 8848', '     86 6379',
    `${M}end`,
  ].join('\n');
}

test('script is fixed text with no interpolation points and only read-only tools', () => {
  assert.ok(!/\$\{/.test(MONITOR_SCRIPT), 'no template holes');
  for (const bad of ['rm ', 'kill', '> /', 'tee ', 'chmod', 'mkfs', 'dd ']) assert.ok(!MONITOR_SCRIPT.includes(bad), bad);
});

test('first sample: host info, memory by MemAvailable, disks, procs, tcp, listen; no rates yet', () => {
  const s = parseSample(centos({ total: 1000, idle: 600 }, 1_000_000, 500_000), undefined, 1000) as Sample;
  assert.equal(s.ok, true);
  assert.deepEqual(s.host, { name: 'app-01', os: 'CentOS Linux 7 (Core)', kernel: '3.10.0-1160.el7.x86_64', cores: 8, uptimeSec: 1052345.12 });
  assert.deepEqual(s.load, [3.02, 2.71, 2.4]);
  assert.equal(s.cpuPct, undefined);
  assert.equal(Math.round(s.mem.usedPct), 86);
  assert.equal(s.mem.swapUsedKb, 2097148 - 1900000);
  // Disks sorted fullest first, with inode %.
  assert.deepEqual(s.disks.map((d) => [d.mount, d.pct, d.inodePct]), [['/var/log', 91, 4], ['/data', 71, 96], ['/', 42, 7]]);
  // Monitoring's own ps is filtered out; java shows the app.
  assert.deepEqual(s.procsCpu.map((p) => p.name), ['java (nacos)', 'java (powerjob)', 'redis-server', 'mysqld']);
  assert.equal(s.procsMem[0].name, 'mysqld');
  assert.deepEqual(s.tcp, { total: 1284, estab: 960, timeWait: 312 });
  // Duplicate 8848 (v4+v6 fds) collapsed; per-port connection counts; sorted by port.
  assert.deepEqual(s.listen.map((l) => [l.port, l.proc, l.conns]), [[22, 'sshd', 0], [6379, 'redis-server', 86], [8848, 'java', 212]]);
  // Real interface first, docker/lo after or absent.
  assert.equal(s.net[0].iface, 'eth0');
  assert.ok(!s.net.some((n) => n.iface === 'lo'));
  assert.equal(s.net[0].rxBps, undefined);
});

test('second sample computes CPU % and network rates; counter reset gives no spike', () => {
  const a = parseSample(centos({ total: 1000, idle: 600 }, 1_000_000, 500_000), undefined, 1000) as Sample;
  const b = parseSample(centos({ total: 1400, idle: 848 }, 13_400_000, 3_600_000), a.raw, 4000) as Sample; // 3 s later
  assert.equal(Math.round(b.cpuPct!), 38); // 1 - 248/400
  assert.equal(Math.round(b.net[0].rxBps! / 1e6 * 10) / 10, 4.1);
  assert.equal(Math.round(b.net[0].txBps! / 1e6 * 10) / 10, 1.0);
  // Interface restarted: counters dropped. No negative or huge rate.
  const c = parseSample(centos({ total: 1500, idle: 900 }, 10, 10), b.raw, 7000) as Sample;
  assert.equal(c.net[0].rxBps, undefined);
});

test('findings: memory, swap, load, disk and inode, each with words', () => {
  const s = parseSample(centos({ total: 1000, idle: 600 }, 1, 1), undefined) as Sample;
  const f = findings(s).map((x) => `${x.level}:${x.text}`);
  assert.ok(f.some((x) => /^warn:内存用了 86%/.test(x)), f.join());
  assert.ok(f.some((x) => /Swap 在用/.test(x)));
  assert.ok(f.some((x) => /^warn:\/var\/log 磁盘 91%/.test(x)));
  assert.ok(f.some((x) => /^crit:\/data inode 用了 96%/.test(x)));
  assert.ok(!f.some((x) => /负载/.test(x)), 'load 3.02 on 8 cores is fine');
});

test('non-Linux and truncated output are reported, never thrown', () => {
  const bsd = parseSample(`${M}uname\nFreeBSD\n13.2\nfw\n${M}end`, undefined);
  assert.deepEqual(bsd, { ok: false, reason: '这台是 FreeBSD，监控目前只支持 Linux' });
  assert.equal((parseSample(`${M}uname\nLinux\n`, undefined) as any).ok, false);
  // Restricted shell: /proc unreadable.
  assert.match((parseSample(`${M}uname\nLinux\n5\nx\n${M}stat\n${M}end`, undefined) as any).reason, /proc/);
});

test('netstat fallback (no ss) for listen ports', () => {
  const out = centos({ total: 1, idle: 0 }, 1, 1)
    .replace(/@@SD@@listen[\s\S]*?@@SD@@estab/, `${M}listen\ntcp        0      0 0.0.0.0:3306            0.0.0.0:*               LISTEN      1442/mysqld\n${M}estab`);
  const s = parseSample(out, undefined) as Sample;
  assert.deepEqual(s.listen.map((l) => [l.port, l.proc]), [[3306, 'mysqld']]);
});

test('procName recognises common middleware and plain jars', () => {
  assert.equal(procName('java', '/usr/bin/java -jar /opt/x/xxl-job-admin-2.4.0.jar'), 'java (xxl-job)');
  assert.equal(procName('java', 'java -jar order-service-1.2.3.jar'), 'java (order-service)');
  assert.equal(procName('nginx', 'nginx: master process'), 'nginx');
});
