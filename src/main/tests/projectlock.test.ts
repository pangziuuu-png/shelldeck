import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../store';
import { Api } from '../api';
import { ProjectSecretLocked, NeedPassword } from '../projectlock';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-plock-'));
  const s = new Store(dir);
  s.unlock('master-pw');
  const api = new Api(s, () => undefined);
  const a = api.saveProject({ name: 'A', code: 'AAA' } as any) as any;
  const b = api.saveProject({ name: 'B', code: 'BBB' } as any) as any;
  const pa = s.data.projects.find((p) => p.name === 'A')!;
  const pb = s.data.projects.find((p) => p.name === 'B')!;
  void a; void b;
  const envA = s.data.envs.find((e) => e.projectId === pa.id && e.kind === 'dev')!;
  const envB = s.data.envs.find((e) => e.projectId === pb.id && e.kind === 'dev')!;
  const base = { id: '', type: 'ssh', host: '10.0.0.1', port: 22, username: 'root', jumpChain: [], readOnly: false, confirmDanger: false, owner: 'personal', createdAt: 0 } as any;
  const ca = api.saveConnection({ ...base, envId: envA.id, name: 'a1' }, 'secret-a');
  const cb = api.saveConnection({ ...base, envId: envB.id, name: 'b1' }, 'secret-b');
  return { dir, s, api, pa, pb, ca, cb };
}

test('locking a project hides its secrets; other projects are unaffected', () => {
  const { s, api, pa, ca, cb } = setup();
  api.setProjectLock(pa.id, 'proj-pw');
  assert.equal(s.getSecret('passwords', ca.id), 'secret-a', 'still open right after setting');
  api.lockProject(pa.id);
  assert.throws(() => s.getSecret('passwords', ca.id), ProjectSecretLocked);
  assert.equal(s.getSecret('passwords', cb.id), 'secret-b');
  assert.equal(api.hasPassword(ca.id), false, 'hasPassword does not leak or throw');
});

test('wrong project password is refused; right one unlocks', () => {
  const { s, api, pa, ca } = setup();
  api.setProjectLock(pa.id, 'proj-pw');
  api.lockProject(pa.id);
  assert.throws(() => api.unlockProject(pa.id, 'nope'), /项目密码错误/);
  api.unlockProject(pa.id, 'proj-pw');
  assert.equal(s.getSecret('passwords', ca.id), 'secret-a');
});

test('the master password alone cannot read a locked project, even straight from the vault file', () => {
  const { dir, s, api, pa, ca } = setup();
  api.setProjectLock(pa.id, 'proj-pw');
  api.lockProject(pa.id);
  s.lock();
  const again = new Store(dir);
  again.unlock('master-pw');
  assert.throws(() => again.getSecret('passwords', ca.id), ProjectSecretLocked);
  // The decrypted master vault has no trace of the plaintext.
  const raw = JSON.stringify((again as any).vault);
  assert.doesNotMatch(raw, /secret-a/);
  again.unlockProject(pa.id, 'proj-pw');
  assert.equal(again.getSecret('passwords', ca.id), 'secret-a');
});

test('a password changed while unlocked survives a restart (never written in the clear)', () => {
  const { dir, s, api, pa, ca } = setup();
  api.setProjectLock(pa.id, 'proj-pw');
  s.setSecret('passwords', ca.id, 'changed-a');
  const raw = JSON.stringify(JSON.parse(require('../crypto').decrypt(fs.readFileSync(path.join(dir, 'vault.bin')), 'master-pw')));
  assert.doesNotMatch(raw, /changed-a|secret-a/, 'master vault on disk never has an open project\'s secrets');
  const again = new Store(dir);
  again.unlock('master-pw');
  again.unlockProject(pa.id, 'proj-pw');
  assert.equal(again.getSecret('passwords', ca.id), 'changed-a');
});

test('locked project: no connecting, no editing; deleting it is allowed and forgets the lock', async () => {
  const { s, api, pa, ca } = setup();
  api.setProjectLock(pa.id, 'proj-pw');
  api.lockProject(pa.id);
  await assert.rejects(api.openSession(ca.id), ProjectSecretLocked);
  assert.throws(() => api.saveConnection({ ...s.data.connections.find((c) => c.id === ca.id)!, name: 'x' }), ProjectSecretLocked);
  api.deleteProject(pa.id);
  assert.equal(s.hasProjectLock(pa.id), false);
});

test('removing the lock needs the password and puts secrets back under the master password', () => {
  const { s, api, pa, ca } = setup();
  api.setProjectLock(pa.id, 'proj-pw');
  api.lockProject(pa.id);
  assert.throws(() => api.removeProjectLock(pa.id, 'bad'), /项目密码错误/);
  api.removeProjectLock(pa.id, 'proj-pw');
  assert.equal(s.hasProjectLock(pa.id), false);
  assert.equal(s.getSecret('passwords', ca.id), 'secret-a');
  assert.equal(s.data.projects.find((p) => p.id === pa.id)!.lock, undefined);
});

test('locking ShellDeck locks every open project again', () => {
  const { dir, s, api, pa, ca } = setup();
  api.setProjectLock(pa.id, 'proj-pw');
  s.lock();
  s.unlock('master-pw');
  assert.throws(() => s.getSecret('passwords', ca.id), ProjectSecretLocked);
  void dir;
});

test('ask-password connection: nothing stored; opening without it asks', async () => {
  const { s, api, pa, ca } = setup();
  void pa;
  const c = s.data.connections.find((x) => x.id === ca.id)!;
  api.saveConnection({ ...c, askPassword: true }, 'ignored');
  assert.equal(s.getSecret('passwords', ca.id), undefined, 'stored password removed, new one ignored');
  await assert.rejects(api.openSession(ca.id), NeedPassword);
  // One-time password is memory only: present for the session, never in the vault file.
  s.setOneTime(ca.id, 'typed-now');
  assert.equal(s.getSecret('passwords', ca.id), 'typed-now');
  const raw = JSON.stringify((s as any).vault);
  assert.doesNotMatch(raw, /typed-now/);
  s.setOneTime(ca.id, undefined);
  assert.equal(s.getSecret('passwords', ca.id), undefined);
});

test('the UI never receives a locked project\'s connections, envs or history', () => {
  const { s, api, pa, ca, cb } = setup();
  s.addHistory({ connId: ca.id, kind: 'shell', text: 'cat /etc/secret' });
  api.setProjectLock(pa.id, 'proj-pw');
  api.lockProject(pa.id);
  const d = api.data();
  assert.ok(d.projects.some((p) => p.id === pa.id), 'the project itself (name, code) is listed');
  assert.ok(!d.connections.some((c) => c.id === ca.id));
  assert.ok(d.connections.some((c) => c.id === cb.id));
  assert.ok(!d.envs.some((e) => e.projectId === pa.id));
  assert.ok(!d.history.some((h) => h.connId === ca.id));
  // The stored data itself is untouched (it's only filtered on the way to the UI).
  assert.ok(s.data.connections.some((c) => c.id === ca.id));
  api.unlockProject(pa.id, 'proj-pw');
  assert.ok(api.data().connections.some((c) => c.id === ca.id));
});
