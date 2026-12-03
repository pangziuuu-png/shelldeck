import test from 'node:test';
import assert from 'node:assert/strict';
import iconv from 'iconv-lite';
import {
  repairMojibake, guessEncoding, plausibility, parseHex, toHex, decodeBytes,
  parseXml, xmlToJson, jsonToXml, XmlError, XML_DEFAULTS,
  parseCsv, guessType, quoteIdent, sqlLiteral, csvToSql,
  runRegex, regexCompatNotes, REGEX_SNIPPETS,
} from '../tools2';

const enc = (s: string, e: string) => Uint8Array.from(iconv.encode(s, e === 'latin1' ? 'latin1' : e));

// ---------------------------------------------------------------- encoding
test('mojibake: UTF-8 shown as GBK is repaired and ranked first', () => {
  const orig = '数据库连接失败：密码错误';
  const garbled = iconv.decode(Buffer.from(orig, 'utf8'), 'gbk');
  assert.notEqual(garbled, orig);
  const r = repairMojibake(garbled, enc);
  assert.equal(r[0].text, orig);
  assert.match(r[0].why, /UTF-8.*GBK/);
});

test('mojibake: GBK shown as UTF-8 (lossy) does not crash and normal text stays first', () => {
  const r = repairMojibake('正常的中文日志 OK', enc);
  assert.equal(r[0].text, '正常的中文日志 OK', 'already-correct text wins');
});

test('mojibake: UTF-8 shown as Latin-1', () => {
  const orig = '设备离线';
  const garbled = Buffer.from(orig, 'utf8').toString('latin1');
  const r = repairMojibake(garbled, enc);
  assert.equal(r[0].text, orig);
});

test('plausibility prefers real Chinese over mojibake', () => {
  const orig = '用户登录成功';
  const garbled = iconv.decode(Buffer.from(orig, 'utf8'), 'gbk');
  assert.ok(plausibility(orig) > plausibility(garbled));
  assert.equal(plausibility(''), 0);
});

test('guessEncoding: BOM, strict UTF-8, GBK file', () => {
  assert.equal(guessEncoding(Uint8Array.from([0xef, 0xbb, 0xbf, 0x61])).enc, 'utf-8');
  assert.equal(guessEncoding(Uint8Array.from(Buffer.from('设备,端口\n', 'utf8'))).enc, 'utf-8');
  const gbk = guessEncoding(Uint8Array.from(iconv.encode('设备名称,端口\n东门枪机,554\n', 'gbk')));
  assert.equal(gbk.enc, 'gb18030');
  assert.equal(gbk.text, '设备名称,端口\n东门枪机,554\n');
});

test('hex round trip accepts common notations', () => {
  const b = Uint8Array.from(Buffer.from('你好', 'utf8'));
  assert.equal(toHex(b), 'e4 bd a0 e5 a5 bd');
  for (const s of ['e4 bd a0 e5 a5 bd', 'e4bda0e5a5bd', '0xe4,0xbd,0xa0,0xe5,0xa5,0xbd', '\\xe4\\xbd\\xa0\\xe5\\xa5\\xbd', 'E4:BD:A0:E5:A5:BD']) {
    assert.deepEqual(parseHex(s), b, s);
  }
  assert.equal(parseHex('e4b'), null);
  assert.equal(parseHex('zz'), null);
  assert.equal(decodeBytes(b, 'utf-8'), '你好');
});

// ---------------------------------------------------------------- XML
test('XML -> JSON: attributes, repeated elements become an array, text, namespace stripped', () => {
  const xml = `<?xml version="1.0"?><soap:Envelope xmlns:soap="http://x"><Response code="0"><device id="C-1">东门 1 号</device><device id="C-2">东门 2 号</device><total>2</total></Response></soap:Envelope>`;
  const j = JSON.parse(xmlToJson(xml));
  assert.deepEqual(j, { Envelope: { Response: { '@code': '0', device: [{ '@id': 'C-1', '#text': '东门 1 号' }, { '@id': 'C-2', '#text': '东门 2 号' }], total: '2' } } });
});

test('XML -> JSON options: types, keepNs, attrs as object / dropped, single child as array', () => {
  const xml = '<a x="1"><n>5</n><b>true</b></a>';
  assert.deepEqual(JSON.parse(xmlToJson(xml, { ...XML_DEFAULTS, types: true })), { a: { '@x': 1, n: 5, b: true } });
  assert.deepEqual(JSON.parse(xmlToJson(xml, { ...XML_DEFAULTS, attrs: 'obj' })), { a: { _attr: { x: '1' }, n: '5', b: 'true' } });
  assert.deepEqual(JSON.parse(xmlToJson(xml, { ...XML_DEFAULTS, attrs: 'drop' })), { a: { n: '5', b: 'true' } });
  assert.deepEqual(JSON.parse(xmlToJson('<a><n>5</n></a>', { ...XML_DEFAULTS, arrays: true })), { a: { n: ['5'] } });
  assert.ok(xmlToJson('<s:a xmlns:s="u"/>', { ...XML_DEFAULTS, keepNs: true }).includes('"s:a"'));
});

test('XML: entities, CDATA, comments; leading zeros stay text even with types on', () => {
  const j = JSON.parse(xmlToJson('<a><!-- c --><t>&lt;b&gt; &amp; &#x4e2d;&#25991;</t><c><![CDATA[<raw> & ]]></c><code>00123</code></a>', { ...XML_DEFAULTS, types: true }));
  assert.equal(j.a.t, '<b> & 中文');
  assert.equal(j.a.c, '<raw> &');
  assert.equal(j.a.code, '00123');
});

test('XML errors carry a line and a Chinese reason; no entity expansion attack surface', () => {
  const bad = (src: string, re: RegExp) => { try { parseXml(src); assert.fail('should throw'); } catch (e) { assert.ok(e instanceof XmlError); assert.match((e as Error).message, re); } };
  bad('<a><b></a>', /不配对/);
  bad('<a>', /没有对应/);
  bad('<a x=1/>', /引号/);
  bad('<a/><b/>', /只能有一个根元素/);
  bad('<a>&nbsp;</a>', /不认识的实体/);
  bad('<!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><a>&x;</a>', /DOCTYPE/);
  try { parseXml('<a>\n<b>\n</c></a>'); } catch (e) { assert.equal((e as XmlError).line, 3); }
});

test('JSON -> XML: round trip, escaping, invalid tag names reported', () => {
  const x = jsonToXml('{"Envelope":{"device":[{"@id":"C-1","#text":"A & B"},{"@id":"C-\\"2","#text":"<x>"}],"total":2}}');
  assert.match(x, /<device id="C-1">A &amp; B<\/device>/);
  assert.match(x, /<device id="C-&quot;2">&lt;x&gt;<\/device>/);
  assert.deepEqual(JSON.parse(xmlToJson(x)).Envelope.device[0], { '@id': 'C-1', '#text': 'A & B' });
  assert.throws(() => jsonToXml('{"1bad":1}'), /标签名/);
  assert.throws(() => jsonToXml('{oops'), /JSON 格式不对/);
  assert.match(jsonToXml('[1,2]'), /<root>1<\/root>\s*<root>2<\/root>/);
});

// ---------------------------------------------------------------- CSV -> SQL
test('CSV parser: quotes, escaped quotes, newline in a field, CRLF, BOM, delimiter detection', () => {
  const { rows, delim } = parseCsv('﻿id,name,note\r\n1,"O\'Neil, Jr.","line1\nline2"\r\n2,"say ""hi""",\r\n');
  assert.equal(delim, ',');
  assert.deepEqual(rows, [['id', 'name', 'note'], ['1', "O'Neil, Jr.", 'line1\nline2'], ['2', 'say "hi"', '']]);
  assert.equal(parseCsv('a\tb\n1\t2').delim, '\t');
  assert.equal(parseCsv('a;b\n1;2').delim, ';');
});

test('column type guessing keeps codes with leading zeros as text', () => {
  assert.equal(guessType(['1', '22', '']), 'int');
  assert.equal(guessType(['1.5', '2']), 'decimal');
  assert.equal(guessType(['2026-11-27 09:00:00']), 'datetime');
  assert.equal(guessType(['2026-11-27']), 'date');
  assert.equal(guessType(['true', 'FALSE']), 'bool');
  assert.equal(guessType(['00123', '00456']), 'text', 'leading zeros');
  assert.equal(guessType(['13800138000']), 'int');
  assert.equal(guessType(['123456789012345678']), 'text', 'too long for a safe integer: an ID number');
  assert.equal(guessType(['', '']), 'text');
});

test('SQL literals and identifiers are escaped per dialect (no injection)', () => {
  assert.equal(sqlLiteral("O'Neil", 'text', 'mysql', 'null'), "'O''Neil'");
  assert.equal(sqlLiteral('a\\b', 'text', 'mysql', 'null'), "'a\\\\b'", 'MySQL backslash');
  assert.equal(sqlLiteral('a\\b', 'text', 'pg', 'null'), "'a\\b'", 'PostgreSQL keeps backslash');
  assert.equal(sqlLiteral("x'); DROP TABLE t; --", 'text', 'pg', 'null'), "'x''); DROP TABLE t; --'");
  assert.equal(sqlLiteral('', 'text', 'mysql', 'empty'), "''");
  assert.equal(sqlLiteral('', 'int', 'mysql', 'empty'), 'NULL', 'empty number is always NULL');
  assert.equal(sqlLiteral('true', 'bool', 'pg', 'null'), 'TRUE');
  assert.equal(sqlLiteral('true', 'bool', 'mysql', 'null'), '1');
  assert.equal(sqlLiteral('2026-11-27 09:00:00', 'datetime', 'oracle', 'null'), "TO_TIMESTAMP('2026-11-27 09:00:00', 'YYYY-MM-DD HH24:MI:SS')");
  assert.equal(quoteIdent('na`me', 'mysql'), '`na``me`');
  assert.equal(quoteIdent('na"me', 'pg'), '"na""me"');
  assert.throws(() => quoteIdent('  ', 'mysql'), /不能为空/);
});

test('csvToSql: batched INSERT, CREATE TABLE, UPDATE by key, Oracle one row per statement', () => {
  const header = ['id', 'name', 'port'];
  const rows = [['C1', "东门 O'Neil", '554'], ['C2', '西门', '']];
  const types = ['text', 'text', 'int'] as const;
  const ins = csvToSql(header, rows, { table: 't_device', dialect: 'mysql', mode: 'insert', batch: 100, emptyAs: 'null', types: [...types] });
  assert.equal(ins, "INSERT INTO `t_device` (`id`, `name`, `port`) VALUES\n  ('C1', '东门 O''Neil', 554),\n  ('C2', '西门', NULL);");
  const ora = csvToSql(header, rows, { table: 'T', dialect: 'oracle', mode: 'insert', batch: 100, emptyAs: 'null', types: [...types] });
  assert.equal(ora.split('\n').length, 2, 'Oracle: one INSERT per row');
  const cr = csvToSql(header, rows, { table: 't', dialect: 'pg', mode: 'create', batch: 1, emptyAs: 'null', types: [...types] });
  assert.match(cr, /CREATE TABLE "t" \(\n  "id" VARCHAR\(255\),\n  "name" VARCHAR\(255\),\n  "port" BIGINT\n\);/);
  assert.match(cr, /INSERT INTO "t"/);
  const up = csvToSql(header, rows, { table: 't', dialect: 'mysql', mode: 'update', batch: 1, emptyAs: 'null', types: [...types], key: 0 });
  assert.equal(up.split('\n')[0], "UPDATE `t` SET `name` = '东门 O''Neil', `port` = 554 WHERE `id` = 'C1';");
  assert.throws(() => csvToSql(['only'], [['x']], { table: 't', dialect: 'mysql', mode: 'update', batch: 1, emptyAs: 'null', types: ['text'], key: 0 }), /没有可以更新/);
});

// ---------------------------------------------------------------- regex
test('regex: groups, named groups, flags, replace', () => {
  const log = '2026-11-27 09:13:02 ERROR to 10.8.1.30\n2026-11-27 09:13:05 INFO ok\n2026-11-27 09:13:08 WARN from 10.8.1.31';
  const r = runRegex('(\\d{4}-\\d{2}-\\d{2} [\\d:]+) (ERROR|WARN) .*?(\\d+\\.\\d+\\.\\d+\\.\\d+)', 'g', log, '$2 $3');
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.matches.length, 2);
  assert.deepEqual(r.matches[1].groups, ['2026-11-27 09:13:08', 'WARN', '10.8.1.31']);
  assert.equal(r.replaced, 'ERROR 10.8.1.30\n2026-11-27 09:13:05 INFO ok\nWARN 10.8.1.31');
  const n = runRegex('(?<lvl>ERROR|WARN)', 'gi', 'error warn');
  assert.ok(n.ok && n.matches[0].named?.lvl === 'error');
});

test('regex: zero-width matches terminate, huge result is capped, errors in Chinese', () => {
  const z = runRegex('', 'g', 'abc');
  assert.ok(z.ok && z.matches.length === 0, 'empty pattern = nothing');
  const w = runRegex('\\b', 'g', 'a b c');
  assert.ok(w.ok && w.matches.length === 6, 'word boundaries, no infinite loop');
  const big = runRegex('a', 'g', 'a'.repeat(5000));
  assert.ok(big.ok && big.truncated && big.matches.length === 2000);
  const e = runRegex('(abc', 'g', 'x');
  assert.ok(!e.ok && /括号/.test(e.error));
  const e2 = runRegex('[z-a]', 'g', 'x');
  assert.ok(!e2.ok && /范围写反/.test(e2.error));
});

test('regex: compatibility notes for Java / Python syntax, and snippets all compile and match', () => {
  assert.ok(regexCompatNotes('(?P<x>a)').some((n) => /Python/.test(n)));
  assert.ok(regexCompatNotes('(?i)abc').some((n) => /行内标记/.test(n)));
  assert.ok(regexCompatNotes('a*+').some((n) => /占有量词/.test(n)));
  assert.deepEqual(regexCompatNotes('\\d+'), []);
  const samples: Record<string, string> = {
    IPv4: '10.8.1.30', 手机号: '13800138000', 身份证: '11010519491231002X', 日期时间: '2026-11-27 09:13:02',
    日志级别: 'ERROR', 邮箱: 'ops@example.com', URL: 'https://a.b/c?d=1', 端口: 'host:3306',
  };
  for (const s of REGEX_SNIPPETS) {
    const r = runRegex(s.re, 'g', samples[s.label]);
    assert.ok(r.ok && r.matches.length >= 1, s.label);
  }
  // IPv4 snippet must reject an out-of-range octet.
  const ip = REGEX_SNIPPETS.find((s) => s.label === 'IPv4')!;
  const r = runRegex(`^${ip.re}$`, '', '10.8.1.300');
  assert.ok(r.ok && r.matches.length === 0);
});
