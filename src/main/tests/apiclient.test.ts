import test from 'node:test';
import assert from 'node:assert/strict';
import { blankRequest, build, fromCurl, toCurl, shellWords, usedVars, cleanRequest, historySnapshot, jsonPath, runExtract, ApiRequest } from '../apiclient';

const req = (p: Partial<ApiRequest>): ApiRequest => ({ ...blankRequest('p1'), ...p });

test('build: {vars}, params, auth, body kinds, content-type defaults', () => {
  const b = build(req({
    method: 'POST', url: 'http://{ip}:8080/api/alarm?x=1',
    params: [{ key: 'level', value: '{lv}', on: true }, { key: 'off', value: '1', on: false }],
    headers: [{ key: 'X-Tenant-Id', value: '{tenant}', on: true }],
    auth: { kind: 'bearer', token: '{token}' },
    bodyKind: 'json', body: '{"a":"{tenant}"}',
  }), { ip: '172.16.28.131', lv: 'ERROR', tenant: '2001', token: 'abc' });
  assert.equal(b.url, 'http://172.16.28.131:8080/api/alarm?x=1&level=ERROR');
  assert.deepEqual(b.headers, [['X-Tenant-Id', '2001'], ['Authorization', 'Bearer abc'], ['Content-Type', 'application/json']]);
  assert.equal(b.body!.toString(), '{"a":"2001"}');
  assert.deepEqual(b.missing, []);
  // Unknown var reported, left as-is.
  const m = build(req({ url: 'http://{ip}/{nope}' }), { ip: '1.2.3.4' });
  assert.deepEqual(m.missing, ['nope']);
  // GET never sends a body; form encodes; basic auth.
  assert.equal(build(req({ method: 'GET', bodyKind: 'json', body: '{}' }), { ip: 'h' }).body, undefined);
  const f = build(req({ method: 'POST', bodyKind: 'form', form: [{ key: 'a b', value: '中', on: true }], auth: { kind: 'basic', user: 'u', pass: 'p' } }), { ip: 'h' });
  assert.equal(f.body!.toString(), 'a+b=%E4%B8%AD');
  assert.ok(f.headers.some(([k, v]) => k === 'Authorization' && v === `Basic ${Buffer.from('u:p').toString('base64')}`));
  // An explicit header wins over the auth setting.
  const own = build(req({ headers: [{ key: 'authorization', value: 'X', on: true }], auth: { kind: 'bearer', token: 't' } }), { ip: 'h' });
  assert.equal(own.headers.filter(([k]) => k.toLowerCase() === 'authorization').length, 1);
  assert.throws(() => build(req({ url: 'ftp://h/' }), {}), /http/);
  // Scheme-less URLs default to http.
  assert.equal(build(req({ url: '{ip}:9000/x' }), { ip: '10.0.0.1' }).url, 'http://10.0.0.1:9000/x');
});

test('shellWords: quotes, escapes, line continuations', () => {
  assert.deepEqual(shellWords(`curl 'a b' "c \\"d\\"" e\\ f \\\n -H 'x: y'`), ['curl', 'a b', 'c "d"', 'e f', '-H', 'x: y']);
  assert.throws(() => shellWords(`curl 'oops`), /引号/);
});

test('fromCurl: Chrome "Copy as cURL" with JSON body, bearer, query, env host -> {ip}', () => {
  const cmd = `curl 'http://172.16.28.131:8080/api/login?from=web' \\
  -H 'Accept: application/json, text/plain, */*' \\
  -H 'Authorization: Bearer eyJhbGc.x.y' \\
  -H 'Content-Type: application/json;charset=UTF-8' \\
  --data-raw '{"username":"admin","password":"p@ss"}' \\
  --compressed \\
  --insecure`;
  const r = fromCurl(cmd, 'p1', '172.16.28.131');
  assert.equal(r.method, 'POST');
  assert.equal(r.url, 'http://{ip}:8080/api/login');
  assert.deepEqual(r.params, [{ key: 'from', value: 'web', on: true }]);
  assert.deepEqual(r.auth, { kind: 'bearer', token: 'eyJhbGc.x.y' });
  assert.equal(r.bodyKind, 'json');
  assert.equal(JSON.parse(r.body).username, 'admin');
  assert.ok(!r.headers.some((h) => /authorization|content-type/i.test(h.key)), JSON.stringify(r.headers));
  assert.ok(r.insecure);
  assert.equal(r.name, 'POST /api/login');
});

test('fromCurl: explicit method, form data, basic auth, -G, unknown host kept', () => {
  const r = fromCurl(`curl -X PUT -u admin:secret -d 'a=1&b=2' http://10.0.0.5/x`, 'p1', '172.16.28.131');
  assert.equal(r.method, 'PUT');
  assert.equal(r.url, 'http://10.0.0.5/x');
  assert.equal(r.bodyKind, 'form');
  assert.deepEqual(r.form.map((x) => [x.key, x.value]), [['a', '1'], ['b', '2']]);
  assert.deepEqual(r.auth, { kind: 'basic', user: 'admin', pass: 'secret' });
  const g = fromCurl(`curl -G -d 'q=1' http://h/s`, 'p1');
  assert.equal(g.method, 'GET');
  assert.deepEqual(g.params, [{ key: 'q', value: '1', on: true }]);
  assert.throws(() => fromCurl('wget http://h', 'p1'), /curl/);
  assert.throws(() => fromCurl('curl -s', 'p1'), /地址/);
});

test('toCurl round-trips through fromCurl', () => {
  const b = build(req({ method: 'POST', url: 'http://{ip}:8080/a', headers: [{ key: 'X', value: "it's", on: true }], bodyKind: 'json', body: '{"k":"v w"}' }), { ip: '10.1.1.1' });
  const c = toCurl(b, true);
  assert.match(c, /^curl -X POST http:\/\/10\.1\.1\.1:8080\/a /);
  const back = fromCurl(c, 'p1', '10.1.1.1');
  assert.equal(back.method, 'POST');
  assert.equal(back.url, 'http://{ip}:8080/a');
  assert.deepEqual(back.headers.find((h) => h.key === 'X'), { key: 'X', value: "it's", on: true });
  assert.equal(JSON.parse(back.body).k, 'v w');
  assert.ok(back.insecure);
});

test('jsonPath: dots, indexes, $ prefix, objects as JSON, missing paths', () => {
  const d = { data: { token: 'abc', list: [{ id: 7 }, { id: 9 }], user: { name: 'a' } }, ok: true };
  assert.deepEqual(jsonPath(d, 'data.token'), { ok: true, value: 'abc' });
  assert.deepEqual(jsonPath(d, '$.data.list[1].id'), { ok: true, value: '9' });
  assert.deepEqual(jsonPath(d, 'data.user'), { ok: true, value: '{"name":"a"}' });
  assert.deepEqual(jsonPath(d, 'ok'), { ok: true, value: 'true' });
  assert.equal(jsonPath(d, 'data.nope').ok, false);
  assert.equal(jsonPath(d, 'data.token.deeper').ok, false);
  assert.equal(jsonPath([{ a: 1 }], '[0].a').ok, true);
});

test('runExtract: 2xx only, JSON and header sources, per-rule errors', () => {
  const rules: any[] = [
    { var: 'token', from: 'json', path: 'data.token', on: true },
    { var: 'trace', from: 'header', path: 'X-Trace-Id', on: true },
    { var: 'gone', from: 'json', path: 'data.missing', on: true },
    { var: 'off', from: 'json', path: 'data.token', on: false },
  ];
  const r = runExtract(rules, 200, [['X-Trace-Id', 't-1']], '{"data":{"token":"abc"}}');
  assert.deepEqual(r.map((x) => [x.var, x.ok, x.value]), [['token', true, 'abc'], ['trace', true, 't-1'], ['gone', false, undefined]]);
  assert.ok(runExtract(rules, 401, [], '{"data":{"token":"x"}}').every((x) => !x.ok && /401/.test(x.error!)));
  assert.equal(runExtract([rules[0]], 200, [], 'not json')[0].error, '响应不是 JSON');
  assert.throws(() => cleanRequest(req({ extract: [{ var: 'ip', from: 'json', path: 'a', on: true }] })), /ip/);
});

test('usedVars, cleanRequest limits, history never stores inline secrets', () => {
  assert.deepEqual(usedVars(req({ url: 'http://{ip}/{a}', headers: [{ key: 'T', value: '{token}', on: true }, { key: 'Off', value: '{x}', on: false }] })).sort(), ['a', 'ip', 'token']);
  assert.throws(() => cleanRequest(req({ method: 'TRACE' as any })), /方法/);
  const c = cleanRequest(req({ name: '  ', bodyKind: 'bogus' as any, route: 'x' as any }));
  assert.equal(c.name, '未命名'); assert.equal(c.bodyKind, 'none'); assert.equal(c.route, 'auto'); assert.ok(c.id);
  const h = historySnapshot(req({ auth: { kind: 'basic', user: 'u', pass: 'plain' } }));
  assert.equal(h.auth.pass, '••••');
  assert.equal(historySnapshot(req({ auth: { kind: 'bearer', token: '{token}' } })).auth.token, '{token}');
  assert.equal(historySnapshot(req({ auth: { kind: 'bearer', token: 'raw-token' } })).auth.token, '••••');
});
