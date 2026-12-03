import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../store';
import { Api } from '../api';
import { buildPack, sealPack, openPack, previewImport, applyPack, planExport } from '../pack';
import { Connection } from '../types';

const FIX = path.resolve(__dirname, '../../../src/main/tests/fixtures/certs');

function mkApi() {
  const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'sd-pack-')));
  s.unlock('master-123');
  return { s, api: new Api(s, () => undefined) };
}
const base = (envId: string, name: string, extra: Partial<Connection> = {}): Connection => ({
  id: '', envId, name, type: 'ssh', host: '10.0.0.1', port: 22, username: 'root', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0, ...extra,
});
const sec = (s: Store) => ({ get: (k: any, id: string) => s.getSecret(k, id) });
const sink = (s: Store) => ({ data: s.data, get: (k: any, id: string) => s.getSecret(k, id), set: (k: any, id: string, v: any) => s.setSecret(k, id, v), save: () => s.save() });

/** A's machine: project liteaiss with a jump host in another project, a cert and passwords. */
function seedA() {
  const { s, api } = mkApi();
  api.saveProject({ name: 'ops' });
  api.saveProject({ name: 'liteaiss' });
  const opsDev = s.data.envs.find((e) => e.kind === 'dev' && s.data.projects.find((p) => p.id === e.projectId)!.name === 'ops')!;
  const env = (k: string) => s.data.envs.find((e) => e.kind === k && s.data.projects.find((p) => p.id === e.projectId)!.name === 'liteaiss')!;
  const jump = api.saveConnection(base(opsDev.id, 'bastion', { host: '61.1.1.10', username: 'ops' }), 'jump-pw');
  api.importCert('ca.pem', fs.readFileSync(path.join(FIX, 'ca.pem'), 'utf8'), undefined, undefined, env('test').id);
  const ca = s.data.certs[0];
  api.importCert('id_me', fs.readFileSync(path.join(FIX, 'id_ed25519'), 'utf8'));
  const myKey = s.data.certs[1];
  api.saveConnection(base(env('prod').id, 'app-01', { host: '172.16.28.9', jumpChain: [jump.id], authMethod: 'key', keyId: myKey.id }));
  api.saveConnection(base(env('test').id, 'es-test', { type: 'es', host: '172.16.28.70', port: 9200, username: 'elastic', es: { auth: 'basic' }, tls: { enabled: true, verify: 'verify-ca', caId: ca.id } }), 'es-pw');
  api.saveConnection(base(env('dev').id, 'redis-dev', { type: 'redis', host: '172.16.28.131', port: 6379 }), 'redis-pw');
  const projectId = s.data.projects.find((p) => p.name === 'liteaiss')!.id;
  const envIds = s.data.envs.filter((e) => e.projectId === projectId).map((e) => e.id);
  return { s, api, projectId, envIds, jump, myKey, ca };
}

test('export plan pulls in jump hosts from other projects and flags personal keys in 通用', () => {
  const a = seedA();
  const p = planExport(a.s.data, { projectId: a.projectId, envIds: a.envIds, certs: true, secrets: true, commands: false });
  assert.equal(p.conns.length, 3);
  assert.deepEqual(p.jumps.map((j) => j.name), ['bastion']);
  assert.equal(p.certs.length, 2);
  assert.deepEqual(p.personal.map((x) => x.name), ['id_me']);
});

test('seal/open round-trip; wrong passphrase and short passphrase rejected', () => {
  const a = seedA();
  const pack = buildPack(a.s.data, sec(a.s), { projectId: a.projectId, envIds: a.envIds, certs: true, secrets: true, commands: false, exportedBy: 'zhangsan' });
  assert.throws(() => sealPack(pack, 'short'), /8 位/);
  const blob = sealPack(pack, 'export-pass-1');
  assert.ok(!blob.toString('utf8').includes('es-pw'), 'password must not be readable in the file');
  assert.throws(() => openPack(blob, 'nope-nope-nope'), /口令不对/);
  const back = openPack(blob, 'export-pass-1');
  assert.equal(back.exportedBy, 'zhangsan');
  assert.equal(back.conns.find((c) => c.name === 'es-test')!.password, 'es-pw');
});

test('import into a fresh machine: project, envs, conns, jump, certs and secrets all wired', () => {
  const a = seedA();
  const pack = openPack(sealPack(buildPack(a.s.data, sec(a.s), { projectId: a.projectId, envIds: a.envIds, certs: true, secrets: true, commands: false, exportedBy: 'a' }), 'pw-12345678'), 'pw-12345678');
  const b = mkApi();
  const pv = previewImport(b.s.data, sec(b.s), pack);
  assert.equal(pv.localProjectId, undefined);
  assert.ok(pv.rows.every((r) => r.status === 'new'));
  const r = applyPack(sink(b.s), pack, { picked: pv.rows.map((x) => x.key), overwrite: [], commands: false });
  assert.equal(r.added, 4); // 3 conns + jump host
  assert.equal(r.certsAdded, 2);
  const d = b.s.data;
  const app = d.connections.find((c) => c.name === 'app-01')!;
  const jump = d.connections.find((c) => c.name === 'bastion')!;
  assert.deepEqual(app.jumpChain, [jump.id]);
  assert.equal(b.s.getSecret('passwords', jump.id), 'jump-pw');
  assert.ok(app.keyId && b.s.getSecret('certs', app.keyId)!.includes('OPENSSH'));
  const es = d.connections.find((c) => c.name === 'es-test')!;
  assert.equal(b.s.getSecret('passwords', es.id), 'es-pw');
  const ca = d.certs.find((c) => c.id === es.tls!.caId)!;
  assert.equal(d.envs.find((e) => e.id === ca.envId)!.name, '测试');
  assert.equal(d.envs.find((e) => e.id === es.envId)!.name, '测试');
});

test('merge into existing project: same / diff / new, keep-mine by default, overwrite when chosen', () => {
  const a = seedA();
  const pack = buildPack(a.s.data, sec(a.s), { projectId: a.projectId, envIds: a.envIds, certs: true, secrets: true, commands: false, exportedBy: 'a' });
  const b = mkApi();
  b.api.saveProject({ name: 'liteaiss' });
  const env = (k: string) => b.s.data.envs.find((e) => e.kind === k)!;
  // es-test differs by host (and B has no TLS); redis-dev identical including password; app-01 missing.
  const esB = b.api.saveConnection(base(env('test').id, 'es-test', { type: 'es', host: '172.16.28.71', port: 9200, username: 'elastic', es: { auth: 'basic' } }), 'old-pw');
  const rdB = b.api.saveConnection(base(env('dev').id, 'redis-dev', { type: 'redis', host: '172.16.28.131', port: 6379 }), 'redis-pw');
  // B already has the same bastion (same host/user) under another name.
  b.api.saveProject({ name: 'mine' });
  const mineDev = b.s.data.envs.filter((e) => e.kind === 'dev')[1];
  const jumpB = b.api.saveConnection(base(mineDev.id, 'my-bastion', { host: '61.1.1.10', username: 'ops' }));

  const pv = previewImport(b.s.data, sec(b.s), pack);
  const st = Object.fromEntries(pv.rows.filter((r) => r.kind !== 'cert').map((r) => [r.name, r.status]));
  assert.deepEqual(st, { 'app-01': 'new', 'es-test': 'diff', 'redis-dev': 'same', bastion: 'reuse' });
  const esRow = pv.rows.find((r) => r.name === 'es-test')!;
  assert.ok(esRow.diffs!.some((x) => x.includes('172.16.28.71 → 172.16.28.70')), esRow.diffs!.join());
  assert.ok(esRow.diffs!.includes('密码不同'));
  assert.ok(esRow.diffs!.includes('包里开了 TLS'), esRow.diffs!.join());

  // Default (no overwrite): es-test keeps B's host and password.
  const all = pv.rows.map((r) => r.key);
  let r = applyPack(sink(b.s), pack, { picked: all, overwrite: [], targetProjectId: pv.localProjectId, commands: false });
  assert.equal(r.kept, 1);
  assert.equal(b.s.data.connections.find((c) => c.id === esB.id)!.host, '172.16.28.71');
  assert.equal(b.s.getSecret('passwords', esB.id), 'old-pw');
  // app-01 uses B's existing bastion; no duplicate bastion was created.
  const app = b.s.data.connections.find((c) => c.name === 'app-01')!;
  assert.deepEqual(app.jumpChain, [jumpB.id]);
  assert.equal(b.s.data.connections.filter((c) => c.host === '61.1.1.10').length, 1);
  assert.equal(b.s.data.connections.filter((c) => c.name === 'redis-dev').length, 1);
  assert.equal(b.s.data.connections.find((c) => c.id === rdB.id)!.host, '172.16.28.131');

  // Overwrite chosen: es-test takes the pack's host and password, keeps its local id.
  const pv2 = previewImport(b.s.data, sec(b.s), pack, pv.localProjectId);
  const esKey = pv2.rows.find((x) => x.name === 'es-test')!.key;
  r = applyPack(sink(b.s), pack, { picked: [esKey], overwrite: [esKey], targetProjectId: pv.localProjectId, commands: false });
  assert.equal(r.updated, 1);
  assert.equal(b.s.data.connections.find((c) => c.id === esB.id)!.host, '172.16.28.70');
  assert.equal(b.s.getSecret('passwords', esB.id), 'es-pw');
  // Overwriting brings the pack's TLS config, pointing at the imported CA.
  const esNow = b.s.data.connections.find((c) => c.id === esB.id)!;
  assert.ok(esNow.tls?.enabled && b.s.data.certs.some((c) => c.id === esNow.tls!.caId));
  // Certs with identical content are reused, not duplicated.
  assert.equal(b.s.data.certs.filter((c) => c.name === 'ca.pem').length, 1);
});

test('excluded personal key: connection keeps no dangling key reference; no secrets option drops passwords', () => {
  const a = seedA();
  const pack = buildPack(a.s.data, sec(a.s), { projectId: a.projectId, envIds: a.envIds, certs: true, secrets: false, commands: false, excludeCerts: [a.myKey.id], exportedBy: 'a' });
  assert.equal(pack.certs.length, 1);
  assert.equal(pack.conns.find((c) => c.name === 'app-01')!.keyId, undefined);
  assert.ok(pack.conns.every((c) => c.password === undefined));
});

test('stale references (deleted jump host, deleted cert, missing PEM) do not break export', () => {
  const a = seedA();
  const d = a.s.data;
  // A connection pointing at a jump host and a cert that no longer exist.
  d.connections.push({ ...base(a.envIds[0], 'stale', { jumpChain: ['gone-jump'], authMethod: 'key', keyId: 'gone-cert' }), id: 'stale-id' });
  // A cert whose PEM vanished from the vault.
  a.s.setSecret('certs', a.ca.id, undefined);
  const pack = buildPack(d, sec(a.s), { projectId: a.projectId, envIds: a.envIds, certs: true, secrets: true, commands: false, exportedBy: 'a' });
  const stale = pack.conns.find((c) => c.name === 'stale')!;
  assert.deepEqual(stale.jumpChain, []);
  assert.equal(stale.keyId, undefined);
  assert.ok(!pack.certs.some((c) => c.id === a.ca.id));
  assert.equal(pack.conns.find((c) => c.name === 'es-test')!.tls!.caId, undefined);
  assert.deepEqual(pack.skipped!.map((s) => s.name), ['ca.pem']);
});

test('web consoles travel with the pack and land in the matching env, without duplicates', () => {
  const a = seedA();
  const testEnv = a.s.data.envs.find((e) => e.projectId === a.projectId && e.kind === 'test')!;
  a.s.data.consoles = [{ id: 'c1', envId: testEnv.id, name: 'Nacos', url: 'http://{ip}:8848/nacos', note: 'nacos/nacos' }];
  const pack = buildPack(a.s.data, sec(a.s), { projectId: a.projectId, envIds: a.envIds, certs: false, secrets: false, commands: false, exportedBy: 'a' });
  assert.equal(pack.consoles!.length, 1);
  const b = mkApi();
  let r = applyPack(sink(b.s), pack, { picked: pack.conns.map((c) => c.id), overwrite: [], commands: false });
  assert.equal(r.consoles, 1);
  const c = b.s.data.consoles![0];
  assert.equal(b.s.data.envs.find((e) => e.id === c.envId)!.name, '测试');
  assert.equal(c.note, 'nacos/nacos');
  // Importing again into the same project doesn't duplicate it.
  r = applyPack(sink(b.s), pack, { picked: [], overwrite: [], targetProjectId: r.projectId, commands: false });
  assert.equal(r.consoles, 0);
  assert.equal(b.s.data.consoles!.length, 1);
});

test('a picked connection brings its unticked jump host along', () => {
  const a = seedA();
  const pack = buildPack(a.s.data, sec(a.s), { projectId: a.projectId, envIds: a.envIds, certs: false, secrets: true, commands: false, exportedBy: 'a' });
  const b = mkApi();
  const appKey = pack.conns.find((c) => c.name === 'app-01')!.id;
  applyPack(sink(b.s), pack, { picked: [appKey], overwrite: [], commands: false });
  const app = b.s.data.connections.find((c) => c.name === 'app-01')!;
  assert.equal(app.jumpChain.length, 1);
  assert.equal(b.s.data.connections.find((c) => c.id === app.jumpChain[0])!.name, 'bastion');
});

test('new project name collision gets a suffix instead of merging silently', () => {
  const a = seedA();
  const pack = buildPack(a.s.data, sec(a.s), { projectId: a.projectId, envIds: a.envIds, certs: false, secrets: false, commands: false, exportedBy: 'a' });
  const b = mkApi();
  b.api.saveProject({ name: 'liteaiss' });
  const pv = previewImport(b.s.data, sec(b.s), pack, null);
  assert.ok(pv.rows.filter((r) => r.kind === 'conn').every((r) => r.status === 'new'));
  applyPack(sink(b.s), pack, { picked: pv.rows.map((r) => r.key), overwrite: [], commands: false });
  assert.deepEqual(b.s.data.projects.map((p) => p.name).sort(), ['liteaiss', 'liteaiss（导入）']);
});
