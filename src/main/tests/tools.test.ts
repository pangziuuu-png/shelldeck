import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { b64decode, b64encode, diffLines, fmtDate, fmtUtc, inSubnet, jsonTool, jwtDecode, parseTime, remaining, sameHash, subnet, timestampHint, urlDecode, urlEncode } from '../tools';

test('JSON: format / minify / sort / escape / errors in Chinese with line+col', () => {
  const src = '{"b":2,"a":{"y":[1,2],"x":null}}';
  const f = jsonTool(src, 'format', 2);
  assert.ok(f.ok);
  if (f.ok) { assert.equal(f.out, '{\n  "b": 2,\n  "a": {\n    "y": [\n      1,\n      2\n    ],\n    "x": null\n  }\n}'); assert.equal(f.depth, 3); }
  const s = jsonTool(src, 'minify', 2, true);
  assert.ok(s.ok && s.out === '{"a":{"x":null,"y":[1,2]},"b":2}');
  const tab = jsonTool('{"a":1}', 'format', '\t');
  assert.ok(tab.ok && tab.out === '{\n\t"a": 1\n}');
  // Errors.
  const e1 = jsonTool('{\n  "a": 1,\n}', 'format');
  assert.ok(!e1.ok && e1.error.line === 3 && /字段名|逗号/.test(e1.error.message), JSON.stringify(e1));
  const e2 = jsonTool('{"a": [1, 2}', 'format');
  assert.ok(!e2.ok && /少了逗号或 \]/.test(e2.error.message), JSON.stringify(e2));
  const e3 = jsonTool('{"a": 1', 'format');
  assert.ok(!e3.ok && /不完整/.test(e3.error.message));
  const e4 = jsonTool("{'a': 1}", 'format');
  assert.ok(!e4.ok);
  // Escape / unescape round trip, with and without quotes.
  const esc = jsonTool('他说 "hi"\n第二行', 'escape');
  assert.ok(esc.ok && esc.out === '"他说 \\"hi\\"\\n第二行"');
  const un = jsonTool(esc.ok ? esc.out : '', 'unescape');
  assert.ok(un.ok && un.out === '他说 "hi"\n第二行');
  const un2 = jsonTool('{\\"a\\":1}', 'unescape');
  assert.ok(un2.ok && un2.out === '{"a":1}');
  assert.ok(jsonTool('   ', 'format').ok);
});

test('timestamp hints only for plausible unix times', () => {
  assert.equal(timestampHint(1795662096), fmtDate(new Date(1795662096000)));
  assert.equal(timestampHint(1795662096123), fmtDate(new Date(1795662096123), true));
  assert.equal(timestampHint(8080), null);
  assert.equal(timestampHint(1.5), null);
  assert.equal(timestampHint(99999999999999), null);
});

test('Base64: UTF-8, URL-safe, missing padding, binary, bad input', () => {
  assert.equal(b64encode('{"user":"张三","role":"admin"}'), 'eyJ1c2VyIjoi5byg5LiJIiwicm9sZSI6ImFkbWluIn0=');
  const d = b64decode('eyJ1c2VyIjoi5byg5LiJIiwicm9sZSI6ImFkbWluIn0=');
  assert.ok(d.ok && 'text' in d && d.text === '{"user":"张三","role":"admin"}' && d.isJson);
  // URL-safe + no padding.
  const raw = '??>>~~ 中文';
  const us = b64encode(raw, true);
  assert.ok(!/[+/=]/.test(us));
  const back = b64decode(us);
  assert.ok(back.ok && 'text' in back && back.text === raw);
  // Whitespace / newlines in pasted input are fine.
  const wrapped = b64encode('hello world').replace(/(.{4})/g, '$1\n');
  const w = b64decode(wrapped);
  assert.ok(w.ok && 'text' in w && w.text === 'hello world');
  // Binary (PNG header) -> hex view, not garbage text.
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).toString('base64');
  const bin = b64decode(png);
  assert.ok(bin.ok && 'binary' in bin && bin.binary.length === 12 && bin.hex.startsWith('00000000  89 50 4e 47'));
  assert.ok(!b64decode('abc$').ok);
  assert.ok(!b64decode('abcde').ok, 'length 5 (mod 4 = 1) is invalid');
  // Matches Node's own implementation on random data.
  for (let i = 0; i < 20; i++) {
    const s = crypto.randomBytes(1 + i * 7).toString('hex') + '中';
    assert.equal(b64encode(s), Buffer.from(s).toString('base64'));
  }
});

test('URL: encode / decode / params table', () => {
  assert.equal(urlEncode('a b&c=中'), 'a%20b%26c%3D%E4%B8%AD');
  const r = urlDecode('https://x.com/api?name=%E5%BC%A0%E4%B8%89&q=a+b&empty=&flag#frag');
  assert.ok(r.ok);
  if (r.ok) {
    assert.equal(r.text, 'https://x.com/api?name=张三&q=a b&empty=&flag#frag');
    assert.deepEqual(r.params, [['name', '张三'], ['q', 'a b'], ['empty', ''], ['flag', '']]);
  }
  const p = urlDecode('a=1&b=2');
  assert.ok(p.ok && p.params.length === 2);
  assert.ok(!urlDecode('%E4%B8').ok);
});

test('JWT: decode parts, Bearer prefix, expiry, bad tokens', () => {
  const tok = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ6aGFuZ3NhbiIsImV4cCI6MTc5NTY2MjA5Nn0.k3Jx9Qw';
  const r = jwtDecode(`Bearer ${tok}`);
  assert.ok(r.ok);
  if (r.ok) {
    assert.equal(r.info.alg, 'HS256');
    assert.equal(r.info.payload.sub, 'zhangsan');
    assert.equal(r.info.exp, 1795662096);
    assert.equal(r.info.signature, 'k3Jx9Qw');
  }
  const now = 1795662096000 - (1 * 3600 + 52 * 60) * 1000;
  assert.deepEqual(remaining(1795662096, now), { expired: false, text: '还剩 1 小时 52 分' });
  assert.deepEqual(remaining(1795662096, 1795662096000 + 3 * 86400000), { expired: true, text: '已过期 3 天' });
  assert.ok(!jwtDecode('not-a-jwt').ok);
  assert.match((jwtDecode('a.b.c') as any).error, /Base64|JSON/);
  const noJson = Buffer.from('hello').toString('base64url');
  assert.match((jwtDecode(`${noJson}.${noJson}.x`) as any).error, /不是 JSON/);
});

test('time: seconds vs ms, dates both ways, invalid dates', () => {
  assert.deepEqual(parseTime('1795662096'), { ok: true, ms: 1795662096000, unit: 's' });
  assert.deepEqual(parseTime('1795662096123'), { ok: true, ms: 1795662096123, unit: 'ms' });
  const local = parseTime('2026-11-26 11:01:36');
  assert.ok(local.ok && local.unit === 'date' && fmtDate(new Date(local.ms)) === '2026-11-26 11:01:36');
  const iso = parseTime('2026-11-26T03:01:36.123Z');
  assert.ok(iso.ok && iso.ms === 1795662096123);
  const tz = parseTime('2026-11-26 11:01:36+0800');
  assert.ok(tz.ok && tz.ms === 1795662096000);
  assert.ok(parseTime('2026/11/26').ok);
  assert.ok(!parseTime('2026-02-30 10:00:00').ok, 'Feb 30 does not exist');
  assert.ok(!parseTime('banana').ok);
  assert.equal(fmtUtc(new Date(1795662096123), true), '2026-11-26 03:01:36.123Z');
  assert.equal(fmtUtc(new Date(1795662096000)), '2026-11-26 03:01:36Z');
});

test('subnet: CIDR, host inside, mask form, /31 /32, membership, errors', () => {
  const r = subnet('172.16.28.0/22');
  assert.ok(r.ok);
  if (r.ok) {
    assert.deepEqual([r.s.network, r.s.broadcast, r.s.firstHost, r.s.lastHost, r.s.hosts, r.s.mask, r.s.wildcard], ['172.16.28.0', '172.16.31.255', '172.16.28.1', '172.16.31.254', 1022, '255.255.252.0', '0.0.3.255']);
    assert.equal(inSubnet(r.s, '172.16.30.15'), true);
    assert.equal(inSubnet(r.s, '172.16.32.1'), false);
    assert.equal(inSubnet(r.s, 'x'), null);
  }
  const h = subnet('10.8.1.21/24');
  assert.ok(h.ok && h.s.network === '10.8.1.0' && h.s.hosts === 254);
  const m = subnet('192.168.1.130 255.255.255.192');
  assert.ok(m.ok && m.s.prefix === 26 && m.s.network === '192.168.1.128' && m.s.broadcast === '192.168.1.191');
  const p31 = subnet('10.0.0.0/31');
  assert.ok(p31.ok && p31.s.hosts === 2 && p31.s.firstHost === '10.0.0.0');
  const p32 = subnet('10.0.0.5');
  assert.ok(p32.ok && p32.s.hosts === 1 && p32.s.network === '10.0.0.5');
  const all = subnet('0.0.0.0/0');
  assert.ok(all.ok && all.s.broadcast === '255.255.255.255');
  assert.ok(!subnet('10.0.0.0/33').ok);
  assert.ok(!subnet('300.1.1.1/24').ok);
  assert.match((subnet('10.0.0.0 255.0.255.0') as any).error, /不连续/);
});

test('diff: line LCS, ignore whitespace, counts', () => {
  const a = 'server.port=8080\nurl=jdbc:mysql://10.8.1.30:3306/app\nredis=10.8.1.40\nlevel=INFO';
  const b = 'server.port=8080\nurl=jdbc:mysql://10.8.1.31:3306/app\nredis=10.8.1.40\nlevel=DEBUG\nfeature=true';
  const d = diffLines(a, b);
  assert.deepEqual([d.added, d.removed], [3, 2]);
  assert.deepEqual(d.lines.map((l) => l.op).join(''), ' -+ -++');
  const ws = diffLines('a  =  1\nb=2', 'a = 1\nb=2', true);
  assert.deepEqual([ws.added, ws.removed], [0, 0]);
  assert.deepEqual([diffLines('', '').added, diffLines('x', 'x').removed], [0, 0]);
});

test('hash compare tolerates case, prefixes, spaces', () => {
  const h = 'd7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592';
  assert.ok(sameHash(h, h.toUpperCase()));
  assert.ok(sameHash(`sha256: ${h}`, h));
  assert.ok(!sameHash(h, h.slice(0, -1) + '3'));
  assert.ok(!sameHash('', ''));
});

test('md5Hex matches Node for empty, ASCII, UTF-8, block boundaries and random data', async () => {
  const { md5Hex } = await import('../tools');
  const check = (b: Buffer) => assert.equal(md5Hex(new Uint8Array(b)), crypto.createHash('md5').update(b).digest('hex'));
  check(Buffer.from(''));
  check(Buffer.from('The quick brown fox jumps over the lazy dog'));
  check(Buffer.from('密码 😀 中文'));
  for (const n of [55, 56, 57, 63, 64, 65, 119, 120, 128, 1000]) check(crypto.randomBytes(n));
});
