import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../store';
import { Api } from '../api';
import { autoGroup, Connection } from '../types';

function setup() {
  const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'sd-move-')));
  s.unlock('master-123');
  const api = new Api(s, () => undefined);
  api.saveProject({ name: 'A' });
  api.saveProject({ name: 'B' });
  const env = (p: string, k: string) => s.data.envs.find((e) => e.kind === k && s.data.projects.find((x) => x.id === e.projectId)!.name === p)!;
  const mk = (envId: string, name: string, type: Connection['type'], extra: Partial<Connection> = {}) =>
    api.saveConnection({ id: '', envId, name, type, host: '10.0.0.1', port: 1, jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0, ...extra });
  return { s, api, env, mk };
}

test('autoGroup maps every connection type', () => {
  assert.equal(autoGroup('ssh'), 'server');
  assert.equal(autoGroup('mysql'), 'database');
  assert.equal(autoGroup('pg'), 'database');
  assert.equal(autoGroup('redis'), 'cache');
  for (const t of ['kafka', 'es', 'zk', 'nacos'] as const) assert.equal(autoGroup(t), 'middleware');
});

test('move within an env changes only the group; null resets to automatic', () => {
  const { s, api, env, mk } = setup();
  const r = mk(env('A', 'dev').id, 'redis', 'redis');
  api.moveItem({ kind: 'conn', id: r.id, envId: r.envId, group: 'other' });
  assert.equal(s.data.connections[0].group, 'other');
  assert.equal(s.data.connections[0].envId, env('A', 'dev').id);
  api.moveItem({ kind: 'conn', id: r.id, envId: r.envId, group: null });
  assert.equal(s.data.connections[0].group, undefined);
  assert.throws(() => api.moveItem({ kind: 'conn', id: r.id, envId: r.envId, group: 'bogus' as any }), /分组/);
});

test('move to another env and another project; into prod turns read-only on, out never turns it off', () => {
  const { s, api, env, mk } = setup();
  const r = mk(env('A', 'dev').id, 'redis', 'redis');
  api.moveItem({ kind: 'conn', id: r.id, envId: env('A', 'test').id });
  assert.equal(s.data.connections[0].envId, env('A', 'test').id);
  assert.equal(s.data.connections[0].readOnly, false);
  const res = api.moveItem({ kind: 'conn', id: r.id, envId: env('B', 'prod').id });
  assert.equal(res.readOnlyOn, true);
  assert.equal(s.data.connections[0].readOnly, true);
  // Moving out of prod keeps read-only: no silent loosening of protection.
  api.moveItem({ kind: 'conn', id: r.id, envId: env('B', 'dev').id });
  assert.equal(s.data.connections[0].readOnly, true);
  assert.throws(() => api.moveItem({ kind: 'conn', id: r.id, envId: 'nope' }), /环境/);
});

test('open sessions see the new read-only flag (same object)', () => {
  const { s, api, env, mk } = setup();
  const r = mk(env('A', 'dev').id, 'redis', 'redis');
  const held = s.data.connections.find((c) => c.id === r.id)!; // what a session keeps a reference to
  api.moveItem({ kind: 'conn', id: r.id, envId: env('A', 'prod').id });
  assert.equal(held.readOnly, true);
});

test('consoles: move across envs clears a stale ipFrom; moving the SSH clears consoles that pinned it', () => {
  const { s, api, env, mk } = setup();
  const sshA = mk(env('A', 'test').id, 'ssh-a', 'ssh');
  const [c] = api.consoleSave({ id: '', envId: env('A', 'test').id, name: 'Nacos', url: 'http://{ip}:8848', ipFrom: sshA.id });
  // A second console in another env pinning the same SSH is impossible via saveEntry; simulate legacy data.
  const [c2] = api.consoleSave({ id: '', envId: env('A', 'dev').id, name: 'Other', url: 'http://{ip}:1' });
  s.data.consoles!.find((x) => x.id === c2.id)!.ipFrom = sshA.id;
  api.moveItem({ kind: 'console', id: c.id, envId: env('B', 'test').id, group: 'other' });
  const moved = s.data.consoles!.find((x) => x.id === c.id)!;
  assert.equal(moved.envId, env('B', 'test').id);
  assert.equal(moved.ipFrom, undefined);
  assert.equal(moved.group, 'other');
  api.moveItem({ kind: 'conn', id: sshA.id, envId: env('B', 'dev').id });
  assert.equal(s.data.consoles!.find((x) => x.id === c2.id)!.ipFrom, undefined);
});
