import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../store';
import { Api } from '../api';
import { reconcile, editBlock, useBlock, ProjectLocked, detachProject, isDeletedOnServer } from '../teamlock';

const mk = () => { const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'sd-tl-'))); s.unlock('master-123'); return { s, api: new Api(s, () => undefined) }; };
const conn = (envId: string, name: string, extra: object = {}) => ({ id: '', envId, name, type: 'ssh' as const, host: '10.0.0.1', port: 22, username: 'root', jumpChain: [] as string[], readOnly: false, confirmDanger: true, owner: 'personal' as const, createdAt: 0, ...extra });

/** One personal project and one team project, each with a connection and a console. */
function world() {
  const { s, api } = mk();
  api.saveProject({ name: '我的项目', code: 'MINE' });
  api.saveProject({ name: '团队项目', code: 'TEAM-1' });
  const [mine, team] = s.data.projects;
  const env = (p: typeof mine, kind = 'test') => s.data.envs.find((e) => e.projectId === p.id && e.kind === kind)!;
  const myConn = api.saveConnection(conn(env(mine).id, 'my-app'), 'pw1');
  const teamConn = api.saveConnection(conn(env(team).id, 'team-app'), 'pw2');
  const teamJump = api.saveConnection(conn(env(team).id, 'team-bastion'), 'pw3');
  teamConn.jumpChain = [teamJump.id];
  s.data.consoles = [{ id: 'cs1', envId: env(team).id, name: 'Nacos', url: 'http://x:8848' }];
  (team as any).team = { teamId: 'T', teamProjectId: 'TP', base: 1, synced: {} };
  s.save();
  return { s, api, mine, team, env, myConn, teamConn, teamJump };
}
const locked = (f: () => unknown, reason: 'readOnly' | 'revoked') =>
  assert.throws(f, (e: unknown) => e instanceof ProjectLocked && e.reason === reason);

test('a writable team project behaves like a personal one', () => {
  const W = world();
  assert.equal(editBlock(W.team), null);
  W.api.saveConnection({ ...W.teamConn, port: 2222 });
  assert.equal(W.s.data.connections.find((c) => c.id === W.teamConn.id)!.port, 2222);
});

test('read-only team project: every edit path refuses; personal projects untouched', () => {
  const W = world();
  (W.team as any).team.readOnly = true;
  locked(() => W.api.saveConnection({ ...W.teamConn, port: 2222 }), 'readOnly');
  locked(() => W.api.saveConnection(conn(W.env(W.team).id, 'new-one')), 'readOnly');
  locked(() => W.api.deleteConnection(W.teamConn.id), 'readOnly');
  locked(() => W.api.saveProject({ id: W.team.id, name: '改名' }), 'readOnly');
  locked(() => W.api.saveEnv({ ...W.env(W.team), name: '改名' }), 'readOnly');
  locked(() => W.api.consoleSave({ id: 'cs1', envId: W.env(W.team).id, name: 'x', url: 'http://y' } as any), 'readOnly');
  locked(() => W.api.consoleDelete('cs1'), 'readOnly');
  // Moving into or out of a read-only project is an edit of it.
  locked(() => W.api.moveItem({ kind: 'conn', id: W.myConn.id, envId: W.env(W.team).id }), 'readOnly');
  locked(() => W.api.moveItem({ kind: 'conn', id: W.teamConn.id, envId: W.env(W.mine).id }), 'readOnly');
  // Saving a connection that lives in the team project into a personal env (i.e. moving it) too.
  locked(() => W.api.saveConnection({ ...W.teamConn, envId: W.env(W.mine).id }), 'readOnly');
  assert.equal(W.s.data.connections.find((c) => c.id === W.teamConn.id)!.port, 22, 'nothing changed');
  // Still usable: read-only is about editing, not connecting.
  assert.equal(useBlock(W.team), null);
  // Personal project unaffected.
  W.api.saveConnection({ ...W.myConn, port: 2200 });
  W.api.saveProject({ id: W.mine.id, name: '我的项目（改）' });
  assert.equal(W.mine.name, '我的项目（改）');
});

test('revoked team project: no connecting, no editing; can still be removed from this machine', async () => {
  const W = world();
  (W.team as any).team.revoked = { at: 1, reason: 'removed' };
  locked(() => W.api.saveConnection({ ...W.teamConn, port: 2222 }), 'revoked');
  await assert.rejects(W.api.openSession(W.teamConn.id), (e: unknown) => e instanceof ProjectLocked && e.reason === 'revoked');
  // Delete the whole project: allowed, including connections that are each other's jump host.
  W.api.deleteProject(W.team.id);
  assert.equal(W.s.data.projects.some((p) => p.id === W.team.id), false);
  assert.equal(W.s.data.connections.some((c) => c.id === W.teamConn.id || c.id === W.teamJump.id), false);
  assert.equal(W.s.getSecret('passwords', W.teamConn.id), undefined, 'its passwords are gone too');
  assert.equal(W.s.getSecret('passwords', W.myConn.id), 'pw1', 'other projects keep theirs');
});

test('export: personal projects never ask the server; team projects must, and a refusal stops the write', async () => {
  const W = world();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-tl-exp-'));
  const opts = (p: { id: string }) => ({ projectId: p.id, envIds: W.s.data.envs.filter((e) => e.projectId === p.id).map((e) => e.id), certs: false, secrets: true, commands: false, passphrase: 'pack-pass-123', dir });
  const asked: [string, string, number][] = [];
  // Not signed in: no exportCheck hook at all.
  const r1 = await W.api.exportProject(opts(W.mine));
  assert.ok(fs.existsSync(r1.file), 'personal export works offline');
  await assert.rejects(W.api.exportProject(opts(W.team)), /登录/);
  // Signed in, server refuses.
  W.api.exportCheck = async (t, p, n) => { asked.push([t, p, n]); throw new Error('你没有「导出离线包」权限'); };
  await assert.rejects(W.api.exportProject(opts(W.team)), /导出离线包/);
  assert.deepEqual(asked, [['T', 'TP', 2]], 'asked with the right ids and secret count');
  assert.equal(fs.readdirSync(dir).filter((f) => f.startsWith('团队项目')).length, 0, 'nothing written when refused');
  // Server allows.
  W.api.exportCheck = async () => undefined;
  const r2 = await W.api.exportProject(opts(W.team));
  assert.ok(fs.existsSync(r2.file));
  // Personal export never calls the hook.
  asked.length = 0;
  W.api.exportCheck = async (t, p, n) => { asked.push([t, p, n]); };
  await W.api.exportProject(opts(W.mine));
  assert.equal(asked.length, 0);
  // Revoked team project: refused before even asking.
  (W.team as any).team.revoked = { at: 1, reason: 'removed' };
  await assert.rejects(W.api.exportProject(opts(W.team)), (e: unknown) => e instanceof ProjectLocked);
  assert.equal(asked.length, 0);
});

test('deleted on the server: copy stays usable, edits wait for the user\'s choice, detach makes it personal', async () => {
  const W = world();
  const t = (W.team as any).team;
  // The server lists the project as deleted (in the admin's bin).
  const r = reconcile(W.s.data, new Map([['T', { name: '交付一部', perms: { write: true, upload: true, export: true }, projects: new Map(), deleted: new Set(['TP']) }]]), 500);
  // Reported as deleted, not as locked: the UI words it as 「本机副本还能用」.
  assert.deepEqual(r.deleted, ['团队项目']);
  assert.deepEqual(r.revoked, []);
  assert.equal(t.revoked.reason, 'deleted');
  assert.equal(isDeletedOnServer(W.team), true);
  // Still usable: connecting isn't blocked.
  assert.equal(useBlock(W.team), null);
  // Not editable until the user picks (re-upload or 转为我的项目): edits could never sync anywhere.
  assert.throws(() => W.api.saveConnection({ ...W.teamConn, port: 2222 }), /已被管理员删除/);
  // 转为我的项目: the link goes, everything local stays, and it behaves like a personal project.
  detachProject(W.team);
  assert.equal((W.team as any).team, undefined);
  assert.equal(W.team.owner, 'personal');
  W.api.saveConnection({ ...W.teamConn, port: 2222 });
  assert.equal(W.s.data.connections.find((c) => c.id === W.teamConn.id)!.port, 2222);
  assert.equal(W.s.getSecret('passwords', W.teamConn.id), 'pw2', 'passwords kept');
});

test('reconcile: a deleted project that gets restored unlocks; deleted then archived becomes locked', () => {
  const W = world();
  const t = (W.team as any).team;
  const team = (projects: Map<string, { write: boolean }>, deleted: string[] = []) => new Map([['T', { name: 'x', perms: { write: true, upload: false, export: false }, projects, deleted: new Set(deleted) }]]);
  reconcile(W.s.data, team(new Map(), ['TP']), 1);
  assert.equal(t.revoked.reason, 'deleted');
  // Admin restores it from the bin.
  const r = reconcile(W.s.data, team(new Map([['TP', { write: true }]])), 2);
  assert.deepEqual(r.restored, ['团队项目']);
  assert.equal(t.revoked, undefined);
  // Deleted, then restored and archived instead: the reason updates to the locking one.
  reconcile(W.s.data, team(new Map(), ['TP']), 3);
  const r2 = reconcile(W.s.data, team(new Map()), 4);
  assert.equal(t.revoked.reason, 'archived');
  // deleted (usable) -> archived (locked) is news to the user: reported as newly locked.
  assert.deepEqual(r2.revoked, ['团队项目']);
  assert.ok(r2.changed > 0);
  // Same state again: nothing reported.
  assert.deepEqual(reconcile(W.s.data, team(new Map()), 5).revoked, []);
  assert.notEqual(useBlock(W.team), null, 'archived locks it');
});

test('reconcile: lost access locks, regained access unlocks, read-only follows the server', () => {
  const W = world();
  const t = (W.team as any).team;
  const vis = (write: boolean) => new Map([['T', { name: '交付一部', perms: { write, upload: false, export: true }, projects: new Map([['TP', { write }]]) }]]);
  // Server says I'm a viewer: becomes read-only.
  let r = reconcile(W.s.data, vis(false), 100);
  assert.equal(t.readOnly, true);
  assert.equal(t.teamName, '交付一部');
  assert.deepEqual(t.perms, { write: false, upload: false, export: true });
  assert.ok(r.changed > 0);
  // Same answer again: no changes reported (so the caller doesn't rewrite the store).
  assert.equal(reconcile(W.s.data, vis(false), 101).changed, 0);
  // Project taken down (team still visible, project gone).
  r = reconcile(W.s.data, new Map([['T', { name: '交付一部', perms: { write: false, upload: false, export: true }, projects: new Map() }]]), 200);
  assert.deepEqual(r.revoked, ['团队项目']);
  assert.deepEqual(t.revoked, { at: 200, reason: 'archived' });
  // Back again, now as an editor.
  r = reconcile(W.s.data, vis(true), 300);
  assert.deepEqual(r.restored, ['团队项目']);
  assert.equal(t.revoked, undefined);
  assert.equal(t.readOnly, false);
  // Removed from the team entirely.
  reconcile(W.s.data, new Map(), 400);
  assert.equal(t.revoked.reason, 'removed');
  // Personal projects are never touched.
  assert.equal((W.mine as any).team, undefined);
});
