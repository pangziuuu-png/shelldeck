import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../store';
import { Api } from '../api';
import { applyItems, assignKeys, fingerprints, markDirty, plainSecrets, toItems, type TeamLink } from '../teamitems';

const mk = () => { const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'sd-ti-'))); s.unlock('master-123'); return { s, api: new Api(s, () => undefined) }; };
const sec = (s: Store) => ({ get: (k: any, id: string) => s.getSecret(k, id), set: (k: any, id: string, v: any) => s.setSecret(k, id, v) });
const conn = (envId: string, name: string, extra: object = {}) => ({ id: '', envId, name, type: 'ssh' as const, host: '10.0.0.1', port: 22, username: 'root', jumpChain: [] as string[], readOnly: false, confirmDanger: true, owner: 'personal' as const, createdAt: 0, ...extra });

/** A's machine: a project with a bastion + app behind it, a cert-backed connection, a console. */
function seedA() {
  const { s, api } = mk();
  api.saveProject({ name: '某市智慧园区', code: 'YF-ZHYQ-2026-018', note: '甲方：城投' });
  const p = s.data.projects[0];
  const prod = s.data.envs.find((e) => e.projectId === p.id && e.kind === 'prod')!;
  const test = s.data.envs.find((e) => e.projectId === p.id && e.kind === 'test')!;
  const bastion = api.saveConnection(conn(prod.id, 'bastion', { host: '61.1.1.10' }), 'bastion-pw');
  const app = api.saveConnection(conn(prod.id, 'app-01', { host: '10.8.1.21', jumpChain: [bastion.id] }), 'app-pw');
  // A cert (private key) used by a connection.
  s.data.certs.push({ id: 'k1', name: 'deploy.key', kind: 'ssh-key' as any, owner: 'personal', createdAt: 0, envId: prod.id });
  s.setSecret('certs', 'k1', '-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----');
  s.setSecret('passphrases', 'k1', 'key-pass');
  const keyed = api.saveConnection(conn(test.id, 'db-01', { host: '10.8.2.5', authMethod: 'key', keyId: 'k1' }));
  // Local-only connection never leaves the machine.
  const priv = api.saveConnection(conn(test.id, 'my-laptop-tunnel', { host: '127.0.0.1', localOnly: true }), 'private-pw');
  s.data.consoles = [{ id: 'cs1', envId: test.id, name: 'Nacos', url: 'http://{ip}:8848/nacos', ipFrom: keyed.id }];
  s.save();
  return { s, api, p, prod, test, bastion, app, keyed, priv };
}

test('A -> items -> B reproduces the project (envs, jump chain, cert refs, console, secrets)', () => {
  const A = seedA();
  assignKeys(A.s.data, A.p.id);
  const items = toItems(A.s.data, A.p.id, sec(A.s));
  // Secrets travel as plaintext (the server encrypts them), only as 'secret' items, never inside
  // connection data. Local-only connections and their passwords never leave the machine.
  const json = JSON.stringify(items);
  for (const v of ['private-pw', 'my-laptop-tunnel']) assert.ok(!json.includes(v), v);
  const nonSecret = JSON.stringify(items.filter((i) => i.kind !== 'secret'));
  for (const v of ['bastion-pw', 'app-pw', 'key-pass', 'OPENSSH']) assert.ok(!nonSecret.includes(v), `${v} only in secret items`);
  assert.equal(items.find((i) => i.kind === 'secret' && i.key === `conn:${(A.app as any).syncKey}:password`)?.data, 'app-pw');

  // B: an empty project with the same code, then apply everything.
  const B = mk();
  B.api.saveProject({ name: '临时名', code: 'YF-ZHYQ-2026-018' });
  const pb = B.s.data.projects[0];
  // B's project starts with 3 default envs without sync keys; a real download replaces them (see below).
  B.s.data.envs = B.s.data.envs.filter((e) => e.projectId !== pb.id);
  const counts = applyItems(B.s.data, pb.id, items, sec(B.s));
  assert.equal(pb.name, '某市智慧园区');
  assert.equal(pb.note, '甲方：城投');
  const envs = B.s.data.envs.filter((e) => e.projectId === pb.id);
  assert.deepEqual(envs.map((e) => e.kind).sort(), ['dev', 'prod', 'test']);
  const byName = (n: string) => B.s.data.connections.find((c) => c.name === n)!;
  assert.equal(byName('app-01').host, '10.8.1.21');
  assert.deepEqual(byName('app-01').jumpChain, [byName('bastion').id], 'jump chain re-linked to B-side ids');
  assert.equal(B.s.getSecret('passwords', byName('app-01').id), 'app-pw');
  assert.equal(B.s.getSecret('passwords', byName('bastion').id), 'bastion-pw');
  const keyId = byName('db-01').keyId!;
  assert.ok(keyId && keyId !== 'k1', 'cert ref re-linked to a B-side cert');
  assert.match(B.s.getSecret('certs', keyId)!, /OPENSSH/);
  assert.equal(B.s.getSecret('passphrases', keyId), 'key-pass');
  assert.equal(B.s.data.connections.some((c) => c.name === 'my-laptop-tunnel'), false);
  const cs = B.s.data.consoles!.find((c) => c.name === 'Nacos')!;
  assert.equal(cs.ipFrom, byName('db-01').id, 'console ipFrom re-linked');
  assert.equal(byName('app-01').envId, envs.find((e) => e.kind === 'prod')!.id);
  assert.ok(counts.added >= 6 && counts.secrets === 4, JSON.stringify(counts));
  // Keys are stable: building items again on B gives the same keys as A.
  const again = toItems(B.s.data, pb.id, sec(B.s)).map((i) => `${i.kind}:${i.key}`).sort();
  assert.deepEqual(again, items.map((i) => `${i.kind}:${i.key}`).sort());
});

test('dirty tracking: only real changes are uploaded; deletions become tombstones', () => {
  const A = seedA();
  assignKeys(A.s.data, A.p.id);
  const items0 = toItems(A.s.data, A.p.id, sec(A.s));
  const link: TeamLink = { teamId: 't', teamProjectId: 'p', base: 1, synced: fingerprints(items0, plainSecrets(A.s.data, A.p.id, sec(A.s))) };
  // Nothing changed: nothing dirty.
  const again = markDirty(toItems(A.s.data, A.p.id, sec(A.s)), plainSecrets(A.s.data, A.p.id, sec(A.s)), link);
  assert.equal(again.filter((i) => i.dirty).length, 0);
  // Change a port, a password, and delete a connection.
  A.app.port = 2222;
  A.s.setSecret('passwords', A.bastion.id, 'new-bastion-pw');
  A.api.deleteConnection(A.keyed.id);
  const changed = markDirty(toItems(A.s.data, A.p.id, sec(A.s)), plainSecrets(A.s.data, A.p.id, sec(A.s)), link);
  const dirty = changed.filter((i) => i.dirty).map((i) => `${i.kind}:${i.key.split(':').slice(0, 1)}${i.deleted ? ':deleted' : ''}`);
  const appKey = (A.app as any).syncKey, bKey = (A.bastion as any).syncKey, dbKey = (A.keyed as any).syncKey;
  assert.ok(changed.some((i) => i.kind === 'conn' && i.key === appKey && i.dirty && !i.deleted), 'app port change');
  assert.ok(changed.some((i) => i.kind === 'secret' && i.key === `conn:${bKey}:password` && i.dirty), 'bastion password change');
  assert.ok(changed.some((i) => i.kind === 'conn' && i.key === dbKey && i.deleted), 'db-01 tombstone');
  assert.ok(!changed.some((i) => i.kind === 'conn' && i.key === bKey && i.dirty), 'bastion itself unchanged');
  void dirty;
});

test('pulling deletions and updates; envs missing on this side are skipped, not misplaced', () => {
  const A = seedA();
  assignKeys(A.s.data, A.p.id);
  const appKey = (A.app as any).syncKey;
  const bKey = (A.bastion as any).syncKey;
  // Server says: app-01 moved to port 2200, bastion deleted, a connection in an unknown env arrives.
  applyItems(A.s.data, A.p.id, [
    { kind: 'conn', key: appKey, data: { ...toItems(A.s.data, A.p.id, sec(A.s)).find((i) => i.key === appKey)!.data as object, port: 2200 } },
    { kind: 'conn', key: bKey, deleted: true },
    { kind: 'conn', key: 'orphan', data: { name: 'orphan', type: 'ssh', host: 'x', port: 22, envKey: 'no-such-env' } },
  ], sec(A.s));
  assert.equal(A.s.data.connections.find((c) => c.name === 'app-01')!.port, 2200);
  assert.equal(A.s.data.connections.some((c) => c.name === 'bastion'), false);
  assert.deepEqual(A.s.data.connections.find((c) => c.name === 'app-01')!.jumpChain, [], 'jump to a deleted bastion is cleared');
  assert.equal(A.s.getSecret('passwords', A.bastion.id), undefined, 'deleted connection password removed');
  assert.equal(A.s.data.connections.some((c) => c.name === 'orphan'), false);
});
