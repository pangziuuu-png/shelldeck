import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isIpv4, validHost, checkHost, parsePorts, portName, parsePing, pingStats, portRow, stateLabel,
  remotePortScript, parseRemotePorts, remotePingScript, remoteListenScript, parseListen,
  remoteDnsScript, parseRemoteDns, parseNetstatWin, MAX_PORTS,
} from '../netprobe';

test('isIpv4', () => {
  for (const ok of ['0.0.0.0', '1.2.3.4', '172.16.28.131', '255.255.255.255']) assert.equal(isIpv4(ok), true, ok);
  for (const bad of ['256.1.1.1', '1.2.3', '1.2.3.4.5', '01.2.3.4', 'a.b.c.d', '']) assert.equal(isIpv4(bad), false, bad);
  assert.equal(isIpv4(' 1.2.3.4 '), true, 'surrounding spaces are trimmed');
});

test('validHost accepts IPs and DNS names, rejects anything shell-ish', () => {
  for (const ok of ['172.16.28.131', 'nacos.example.com', 'app-01', 'a', 'x1.y2.z3']) assert.equal(validHost(ok), true, ok);
  for (const bad of ['', '1.2.3', '300.1.1.1', 'a b', 'a;b', 'a|b', '$(id)', '`id`', 'a&&b', '-lead', 'trail-', 'a..b', 'a/b']) {
    assert.equal(validHost(bad), false, bad);
  }
});

test('checkHost messages', () => {
  assert.equal(checkHost('172.16.28.131'), null);
  assert.equal(checkHost('  nacos.example.com '), null);
  assert.match(checkHost('')!, /请填/);
  assert.match(checkHost('a;rm -rf /')!, /不允许的字符/);
  assert.match(checkHost('$(id)')!, /不允许的字符/);
  assert.match(checkHost('300.1.1.1')!, /不是合法/);
});

test('parsePorts: lists, ranges, host:port, dedupe, caps', () => {
  assert.deepEqual((parsePorts('22') as any).ports, [22]);
  assert.deepEqual((parsePorts('22, 3306 6379，9092') as any).ports, [22, 3306, 6379, 9092]);
  assert.deepEqual((parsePorts('172.16.28.131:3306') as any).ports, [3306]);
  assert.deepEqual((parsePorts('8000-8003') as any).ports, [8000, 8001, 8002, 8003]);
  assert.deepEqual((parsePorts('22,22,22') as any).ports, [22], 'de-duplicated');
  // order follows what the user typed
  assert.deepEqual((parsePorts('9092,22') as any).ports, [9092, 22]);
  const bad = (s: string) => { const r = parsePorts(s); assert.equal(r.ok, false, s); return (r as any).error as string; };
  assert.match(bad(''), /请填端口/);
  assert.match(bad('0'), /端口/);
  assert.match(bad('65536'), /端口/);
  assert.match(bad('abc'), /端口不对/);
  assert.match(bad('8010-8000'), /写反/);
  assert.match(bad('1-9999'), new RegExp(String(MAX_PORTS)));
  assert.match(bad(Array.from({ length: MAX_PORTS + 1 }, (_, i) => 1000 + i).join(',')), new RegExp(String(MAX_PORTS)));
});

test('portName knows the middleware we actually deploy', () => {
  assert.equal(portName(3306), 'MySQL');
  assert.equal(portName(8848), 'Nacos');
  assert.equal(portName(9092), 'Kafka');
  assert.equal(portName(6379), 'Redis');
  assert.equal(portName(54321), '');
});

test('parsePing: Linux reply', () => {
  const r = parsePing('PING 172.16.28.131 (172.16.28.131) 56(84) bytes of data.\n64 bytes from 172.16.28.131: icmp_seq=1 ttl=64 time=1.42 ms\n\n--- 172.16.28.131 ping statistics ---\n1 packets transmitted, 1 received, 0% packet loss, time 0ms\nrtt min/avg/max/mdev = 1.420/1.420/1.420/0.000 ms\n');
  assert.equal(r.ok, true);
  assert.equal((r as any).ms, 1.42);
  assert.equal((r as any).ttl, 64);
  assert.equal((r as any).from, '172.16.28.131');
});

test('parsePing: Windows Chinese reply and "<1ms"', () => {
  const r = parsePing('\n正在 Ping 172.16.28.131 具有 32 字节的数据:\n来自 172.16.28.131 的回复: 字节=32 时间<1ms TTL=128\n\n172.16.28.131 的 Ping 统计信息:\n    数据包: 已发送 = 1，已接收 = 1，丢失 = 0 (0% 丢失)，\n');
  assert.equal(r.ok, true);
  assert.equal((r as any).ms, 1);
  assert.equal((r as any).under, true);
  assert.equal((r as any).ttl, 128);
});

test('parsePing: Windows English reply', () => {
  const r = parsePing('Reply from 10.8.1.21: bytes=32 time=12ms TTL=117\n');
  assert.equal(r.ok, true);
  assert.equal((r as any).ms, 12);
  assert.equal((r as any).under, undefined);
});

test('parsePing: failures are classified, and a summary line is never read as a reply', () => {
  const to = parsePing('\n正在 Ping 172.16.28.200 具有 32 字节的数据:\n请求超时。\n\n    数据包: 已发送 = 1，已接收 = 0，丢失 = 1 (100% 丢失)，\n');
  assert.equal(to.ok, false);
  assert.equal((to as any).reason, 'timeout');
  const to2 = parsePing('PING x 56 bytes\n\n--- x ping statistics ---\n1 packets transmitted, 0 received, 100% packet loss, time 0ms\n');
  assert.equal(to2.ok, false);
  assert.equal((to2 as any).reason, 'timeout');
  const un = parsePing('From 10.8.1.1 icmp_seq=1 Destination Host Unreachable\n');
  assert.equal(un.ok, false);
  assert.equal((un as any).reason, 'unreachable');
  const dnsFail = parsePing('ping: nosuch.example: Name or service not known\n');
  assert.equal(dnsFail.ok, false);
  assert.equal((dnsFail as any).reason, 'dns');
  const dnsWin = parsePing('Ping 请求找不到主机 nosuch.example。请检查该名称，然后重试。\n');
  assert.equal((dnsWin as any).reason, 'dns');
  // The stats block alone (no reply line) must not be mistaken for a 0 ms reply.
  const stats = parsePing('--- x ping statistics ---\nrtt min/avg/max/mdev = 1.000/1.000/1.000/0.000 ms\n0 packets received\n');
  assert.equal(stats.ok, false);
});

test('pingStats', () => {
  assert.deepEqual(pingStats([]), { sent: 0, recv: 0, lossPct: 0 });
  assert.deepEqual(pingStats([1, 3, 2]), { sent: 3, recv: 3, lossPct: 0, min: 1, max: 3, avg: 2, jitter: 1.5 });
  const s = pingStats([2, null, null, 4]);
  assert.equal(s.sent, 4);
  assert.equal(s.recv, 2);
  assert.equal(s.lossPct, 50);
  assert.equal(s.avg, 3);
  assert.deepEqual(pingStats([null]), { sent: 1, recv: 0, lossPct: 100 });
});

test('portRow fills the well-known name and an explanation', () => {
  const open = portRow('1.2.3.4', 3306, 'open', 7);
  assert.equal(open.name, 'MySQL');
  assert.equal(open.note, '');
  assert.match(portRow('1.2.3.4', 9092, 'refused').note, /服务没启动/);
  assert.match(portRow('1.2.3.4', 8848, 'timeout').note, /防火墙/);
  assert.equal(stateLabel('refused'), '拒绝');
  assert.equal(stateLabel('timeout'), '超时');
});

test('remote scripts contain only the validated target and no user text', () => {
  const s = remotePortScript('172.16.28.131', [22, 9092], 3);
  assert.match(s, /\/dev\/tcp\/172\.16\.28\.131\/\$p/);
  assert.match(s, /for p in 22 9092; do/);
  assert.match(s, /nc -z -w 3/);
  assert.match(remotePingScript('app-01', 2), /ping -n -c 1 -W 2 app-01/);
  // timeoutSec is clamped, so a bogus value can't become part of the command
  assert.match(remotePortScript('a', [1], 999), /-w 30/);
  assert.match(remotePortScript('a', [1], 0), /-w 1/);
  assert.match(remoteListenScript(), /ss -ltnpH/);
  assert.match(remoteDnsScript('x.example'), /getent ahosts x\.example/);
});

const M = '@@SD@@';
test('parseRemotePorts: devtcp exit codes map to open / refused / timeout', () => {
  const out = [`${M}mode devtcp 1`, `${M}p 22 0 1000 1008`, `${M}p 9092 1 2000 2003`, `${M}p 8848 124 3000 6000`, `${M}end`].join('\n');
  const r = parseRemotePorts(out, '1.2.3.4', [22, 9092, 8848], 3);
  assert.equal(r.mode, 'devtcp');
  assert.equal(r.note, undefined);
  assert.deepEqual(r.rows.map((x) => x.state), ['open', 'refused', 'timeout']);
  assert.equal(r.rows[0].ms, 8);
  assert.equal(r.rows[2].ms, 3000);
});

test('parseRemotePorts: nc splits refused from filtered by elapsed time, and says so', () => {
  const out = [`${M}mode nc 1`, `${M}p 9092 1 1000 1010`, `${M}p 8848 1 2000 5000`, `${M}end`].join('\n');
  const r = parseRemotePorts(out, '1.2.3.4', [9092, 8848], 3);
  assert.equal(r.rows[0].state, 'refused');
  assert.equal(r.rows[1].state, 'timeout');
  assert.match(r.rows[1].note, /nc/);
  assert.match(r.note!, /nc/);
});

test('parseRemotePorts: no tool at all, and a missing line', () => {
  const none = parseRemotePorts([`${M}mode none 0`, `${M}p 22 255 0 0`, `${M}end`].join('\n'), 'h', [22]);
  assert.equal(none.rows[0].state, 'error');
  assert.match(none.note!, /nc/);
  const gap = parseRemotePorts([`${M}mode devtcp 1`, `${M}end`].join('\n'), 'h', [22, 80]);
  assert.deepEqual(gap.rows.map((r) => r.state), ['error', 'error']);
  assert.match(gap.rows[0].note, /没有返回/);
});

test('parseRemotePorts: without the timeout command, a long wait is reported as timeout', () => {
  const out = [`${M}mode devtcp 0`, `${M}p 8848 1 1000 9000`, `${M}p 9092 1 1000 1050`, `${M}end`].join('\n');
  const r = parseRemotePorts(out, 'h', [8848, 9092], 3);
  assert.equal(r.rows[0].state, 'timeout');
  assert.equal(r.rows[1].state, 'refused');
  assert.match(r.note!, /timeout/);
});

test('parseListen: ss with and without the process column', () => {
  const rows = parseListen([
    `${M}listen`,
    'LISTEN 0      128          0.0.0.0:22        0.0.0.0:*    users:(("sshd",pid=902,fd=3))',
    'LISTEN 0      4096       127.0.0.1:6379      0.0.0.0:*    users:(("redis-server",pid=1200,fd=6))',
    'LISTEN 0      50               [::]:3306         [::]:*',
    `${M}end`,
  ].join('\n'));
  assert.deepEqual(rows.map((r) => [r.port, r.addr, r.proc, r.name]), [
    [22, '所有网卡', 'sshd', 'SSH'],
    [3306, '所有网卡', '', 'MySQL'],
    [6379, '只本机', 'redis-server', 'Redis'],
  ]);
});

test('parseListen: netstat output', () => {
  const rows = parseListen([
    'Active Internet connections (only servers)',
    'Proto Recv-Q Send-Q Local Address  Foreign Address  State   PID/Program name',
    'tcp        0      0 0.0.0.0:8848   0.0.0.0:*        LISTEN  2201/java',
    'tcp6       0      0 :::9092        :::*             LISTEN  3300/java',
  ].join('\n'));
  assert.deepEqual(rows.map((r) => [r.port, r.proc, r.name]), [[8848, 'java', 'Nacos'], [9092, 'java', 'Kafka']]);
});

test('parseRemoteDns', () => {
  const ok = parseRemoteDns([`${M}dns`, '172.16.28.131  STREAM nacos.example.com', '172.16.28.132  STREAM', `${M}resolv`, '10.8.1.1', '114.114.114.114', `${M}end`].join('\n'), 'nacos.example.com');
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.addrs, ['172.16.28.131', '172.16.28.132']);
  assert.deepEqual(ok.servers, ['10.8.1.1', '114.114.114.114']);
  const bad = parseRemoteDns([`${M}dns`, 'FAILED', `${M}resolv`, '10.8.1.1', `${M}end`].join('\n'), 'nosuch');
  assert.equal(bad.ok, false);
  assert.match(bad.error!, /解析不出来/);
  // empty answer is a failure too
  assert.equal(parseRemoteDns(`${M}dns\n\n${M}resolv\n${M}end`, 'x').ok, false);
});

test('parseNetstatWin keeps only listening TCP rows', () => {
  const rows = parseNetstatWin([
    'Active Connections',
    '  Proto  Local Address          Foreign Address        State           PID',
    '  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1012',
    '  TCP    127.0.0.1:6379         0.0.0.0:0              LISTENING       7788',
    '  TCP    192.168.1.5:52133      93.184.216.34:443      ESTABLISHED     4420',
    '  UDP    0.0.0.0:5353           *:*                                    1500',
  ].join('\n'));
  assert.deepEqual(rows.map((r) => [r.port, r.addr, r.proc]), [[135, '所有网卡', 'pid 1012'], [6379, '只本机', 'pid 7788']]);
});
