import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { build, blankRequest, fromCurl, toCurl, cleanRequest, checkType, type ApiRequest } from '../apiclient';
import { encodeMultipart, resolveBody, guessType, MAX_UPLOAD } from '../httpbody';
import { httpSend } from '../httpsend';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-apibody-'));
const png = path.join(tmp, '截图 1.png');
fs.writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 0, 255]));
const txt = path.join(tmp, 'note.txt');
fs.writeFileSync(txt, 'hello\r\nworld');

const req = (o: Partial<ApiRequest>): ApiRequest => cleanRequest({ ...blankRequest('p'), method: 'POST', url: 'http://h/x', ...o });

/** A real HTTP server that records exactly what arrived. */
async function withServer(fn: (url: string, last: () => { headers: http.IncomingHttpHeaders; body: Buffer }) => Promise<void>) {
  let got: { headers: http.IncomingHttpHeaders; body: Buffer } | undefined;
  const srv = http.createServer((q, s) => { const parts: Buffer[] = []; q.on('data', (d) => parts.push(d)); q.on('end', () => { got = { headers: q.headers, body: Buffer.concat(parts) }; s.end('ok'); }); });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  try { await fn(`http://127.0.0.1:${(srv.address() as any).port}/up`, () => got!); } finally { srv.close(); }
}

/** Minimal multipart parser for checking what was sent. */
function parseMultipart(body: Buffer, ct: string) {
  const boundary = /boundary=(.+)$/.exec(ct)![1];
  const out: { name: string; filename?: string; type?: string; data: Buffer }[] = [];
  const sep = Buffer.from(`--${boundary}`);
  let i = body.indexOf(sep);
  while (i >= 0) {
    const next = body.indexOf(sep, i + sep.length);
    if (next < 0) break;
    const chunk = body.subarray(i + sep.length + 2, next - 2); // skip CRLF after boundary, drop CRLF before next
    const he = chunk.indexOf('\r\n\r\n');
    const head = chunk.subarray(0, he).toString('utf8');
    const name = /name="([^"]*)"/.exec(head)![1];
    const fn = /filename="([^"]*)"/.exec(head)?.[1];
    const type = /Content-Type: (.+)/i.exec(head)?.[1]?.trim();
    out.push({ name, filename: fn, type, data: chunk.subarray(he + 4) });
    i = next;
  }
  return out;
}

test('type checks: integer / number / boolean; {vars} and blank are left alone', () => {
  assert.equal(checkType('integer', '42'), null);
  assert.equal(checkType('integer', '-7'), null);
  assert.match(checkType('integer', '4.2') ?? '', /整数/);
  assert.match(checkType('integer', 'abc') ?? '', /整数/);
  assert.equal(checkType('number', '3.14'), null);
  assert.match(checkType('number', 'x1') ?? '', /数字/);
  assert.equal(checkType('boolean', 'TRUE'), null);
  assert.match(checkType('boolean', 'yes') ?? '', /true/);
  assert.equal(checkType('integer', '{page}'), null);
  assert.equal(checkType('integer', ''), null);
  assert.equal(checkType('string', 'anything'), null);
});

test('type errors are collected after variable substitution', () => {
  const b = build(req({ params: [{ key: 'page', value: '{p}', on: true, type: 'integer' }], bodyKind: 'form', form: [{ key: 'ok', value: 'maybe', on: true, type: 'boolean' }] }), { p: 'two' });
  assert.equal(b.typeErrors.length, 2);
  assert.match(b.typeErrors[0], /参数「page」要整数/);
  assert.match(b.typeErrors[1], /表单字段「ok」要 true 或 false/);
  assert.equal(build(req({ params: [{ key: 'page', value: '{p}', on: true, type: 'integer' }] }), { p: '2' }).typeErrors.length, 0);
});

test('multipart over the wire: text + files (Chinese filename), correct Content-Type, exact bytes', async () => {
  const r = req({ bodyKind: 'multipart', form: [
    { key: 'title', value: '{t}', on: true },
    { key: 'pic', value: png, on: true, type: 'file' },
    { key: 'doc', value: txt, on: true, type: 'file', filename: 'renamed.txt', contentType: 'text/x-log' },
    { key: 'skip', value: 'no', on: false },
  ] });
  const b = resolveBody(build(r, { t: '巡检报告' }));
  await withServer(async (url, last) => {
    await httpSend({ ...b, url }, false);
    const g = last();
    assert.match(String(g.headers['content-type']), /^multipart\/form-data; boundary=----ShellDeck[0-9a-f]+$/);
    assert.equal(Number(g.headers['content-length']), g.body.length);
    const parts = parseMultipart(g.body, String(g.headers['content-type']));
    assert.deepEqual(parts.map((p) => p.name), ['title', 'pic', 'doc'], 'disabled row left out');
    assert.equal(parts[0].data.toString('utf8'), '巡检报告');
    assert.equal(parts[1].filename, '截图 1.png');
    assert.equal(parts[1].type, 'image/png');
    assert.deepEqual(parts[1].data, fs.readFileSync(png), 'binary bytes intact (0x00, 0xff, CRLF)');
    assert.equal(parts[2].filename, 'renamed.txt');
    assert.equal(parts[2].type, 'text/x-log');
    assert.equal(parts[2].data.toString(), 'hello\r\nworld');
    assert.match(g.body.toString('latin1'), /filename\*=UTF-8''%E6%88%AA%E5%9B%BE%201\.png/, 'RFC 5987 name for non-ASCII');
  });
});

test('multipart: a user Content-Type without boundary is replaced (it would break the body)', () => {
  const b = resolveBody(build(req({ bodyKind: 'multipart', headers: [{ key: 'Content-Type', value: 'multipart/form-data', on: true }], form: [{ key: 'a', value: '1', on: true }] }), {}));
  const cts = b.headers.filter(([k]) => k.toLowerCase() === 'content-type');
  assert.equal(cts.length, 1);
  assert.match(cts[0][1], /boundary=/);
});

test('binary over the wire: whole file is the body, type guessed unless set', async () => {
  const b = resolveBody(build(req({ bodyKind: 'binary', binaryPath: png }), {}));
  await withServer(async (url, last) => {
    await httpSend({ ...b, url }, false);
    assert.equal(last().headers['content-type'], 'image/png');
    assert.deepEqual(last().body, fs.readFileSync(png));
  });
  const own = resolveBody(build(req({ bodyKind: 'binary', binaryPath: png, headers: [{ key: 'Content-Type', value: 'application/octet-stream', on: true }] }), {}));
  assert.deepEqual(own.headers.filter(([k]) => k.toLowerCase() === 'content-type'), [['Content-Type', 'application/octet-stream']]);
});

test('raw with a type: XML / HTML / JavaScript / text set their Content-Type', () => {
  for (const [rawType, ct] of [['xml', 'application/xml'], ['html', 'text/html'], ['javascript', 'application/javascript'], ['text', 'text/plain'], ['json', 'application/json']] as const) {
    const b = build(req({ bodyKind: 'raw', rawType, body: '<a/>' }), {});
    assert.deepEqual(b.headers.find(([k]) => k === 'Content-Type'), ['Content-Type', ct], rawType);
  }
});

test('GraphQL: { query, variables } as JSON; bad variables JSON is reported', () => {
  const b = build(req({ bodyKind: 'graphql', body: 'query($id:ID!){ user(id:$id){ name } }', graphqlVars: '{"id":"{uid}"}' }), { uid: '42' });
  assert.deepEqual(JSON.parse(b.body!.toString()), { query: 'query($id:ID!){ user(id:$id){ name } }', variables: { id: '42' } });
  assert.throws(() => build(req({ bodyKind: 'graphql', body: '{ a }', graphqlVars: '{nope' }), {}), /不是合法 JSON/);
});

test('file problems are explained: missing, a folder, too big', () => {
  assert.throws(() => resolveBody(build(req({ bodyKind: 'binary', binaryPath: path.join(tmp, 'nope.bin') }), {})), /文件不存在/);
  assert.throws(() => resolveBody(build(req({ bodyKind: 'binary', binaryPath: tmp }), {})), /不是文件/);
  assert.throws(() => encodeMultipart([{ kind: 'file', name: 'f', path: '/big' }], () => Buffer.alloc(0), () => ({ size: MAX_UPLOAD + 1, isFile: true })), /文件太大/);
});

test('curl import: -F text + file (type, filename), --data-binary @file', () => {
  const r = fromCurl(`curl -X POST http://10.0.0.1:8080/upload -F 'name=张三' -F 'file=@/data/a.jpg;type=image/jpeg;filename=b.jpg' -H 'Content-Type: multipart/form-data'`, 'p');
  assert.equal(r.bodyKind, 'multipart');
  assert.deepEqual(r.form, [
    { key: 'name', value: '张三', on: true },
    { key: 'file', value: '/data/a.jpg', on: true, type: 'file', filename: 'b.jpg', contentType: 'image/jpeg' },
  ]);
  assert.ok(!r.headers.some((x) => /content-type/i.test(x.key)), 'boundary-less multipart header dropped');
  const bin = fromCurl(`curl http://h/put --data-binary @/tmp/pkg.tar.gz`, 'p');
  assert.equal(bin.bodyKind, 'binary');
  assert.equal(bin.binaryPath, '/tmp/pkg.tar.gz');
  assert.equal(bin.method, 'POST');
});

test('curl export: -F rows and --data-binary @path round-trip', () => {
  const r = req({ bodyKind: 'multipart', form: [{ key: 'a', value: '1', on: true }, { key: 'f', value: png, on: true, type: 'file', contentType: 'image/png' }] });
  const c = toCurl(build(r, {}));
  assert.match(c, /-F a=1/);
  assert.match(c, /-F 'f=@.*截图 1\.png;type=image\/png'/);
  assert.ok(!/Content-Type: multipart/.test(c));
  const back = fromCurl(c, 'p');
  assert.equal(back.bodyKind, 'multipart');
  assert.equal(back.form[1].value, png);
  assert.match(toCurl(build(req({ bodyKind: 'binary', binaryPath: '/x/y.bin' }), {})), /--data-binary @\/x\/y\.bin/);
});

test('cleanRequest keeps the new fields and drops unknown values', () => {
  const c = cleanRequest({ ...blankRequest('p'), bodyKind: 'multipart', rawType: 'nope' as any, binaryPath: '/a', graphqlVars: '{}',
    form: [{ key: 'k', value: 'v', on: true, type: 'integer' }, { key: 'x', value: '/f', on: true, type: 'weird' as any }] });
  assert.equal(c.bodyKind, 'multipart');
  assert.equal(c.rawType, 'json');
  assert.equal(c.form[0].type, 'integer');
  assert.equal(c.form[1].type, undefined);
  assert.equal(cleanRequest({ ...blankRequest('p'), bodyKind: 'nonsense' as any }).bodyKind, 'none');
});

test('guessType', () => {
  assert.equal(guessType('a.JSON'), 'application/json');
  assert.equal(guessType('report.xlsx'), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  assert.equal(guessType('noext'), 'application/octet-stream');
});
