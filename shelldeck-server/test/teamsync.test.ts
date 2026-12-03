import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canExportProject, canManageTeam, canShareProject, canWriteProject, normalizeMembership, permissions, plan, summarize,
  type ClientItem, type ServerItem,
} from '../src/teamsync.js';

const sv = (key: string, revision: number, data: unknown = { name: key }, extra: Partial<ServerItem> = {}): ServerItem => ({ kind: 'conn', key, data, revision, ...extra });
const cl = (key: string, data: unknown = { name: key }, extra: Partial<ClientItem> = {}): ClientItem => ({ kind: 'conn', key, data, ...extra });

test('nothing changed on either side: up to date', () => {
  const p = plan({ base: 5, serverRevision: 5, server: [sv('a', 3), sv('b', 4)], client: [cl('a'), cl('b')] });
  assert.deepEqual([p.pull.length, p.push.length, p.conflicts.length], [0, 0, 0]);
  assert.equal(p.upToDate, true);
});

test('server-only change pulls; local-only change pushes', () => {
  const p = plan({ base: 5, serverRevision: 7, server: [sv('a', 7, { name: 'a2' }), sv('b', 4)], client: [cl('a'), cl('b', { name: 'b-local' }, { dirty: true })] });
  assert.deepEqual(p.pull.map((c) => c.key), ['a']);
  assert.deepEqual(p.push.map((c) => c.key), ['b']);
  assert.equal(p.conflicts.length, 0);
  assert.equal(p.upToDate, false);
});

test('both sides changed the same item: conflict, nothing auto-merged', () => {
  const input = {
    base: 5, serverRevision: 7,
    server: [sv('a', 7, { host: '10.8.1.21' }, { updatedBy: '李四', updatedAt: '2026-11-26T10:24:00Z' })],
    client: [cl('a', { host: '10.8.1.22' }, { dirty: true })],
  };
  const p = plan(input);
  assert.equal(p.pull.length, 0);
  assert.equal(p.push.length, 0);
  assert.deepEqual(p.conflicts, [{ kind: 'conn', key: 'a', mine: { host: '10.8.1.22' }, theirs: { host: '10.8.1.21' }, mineDeleted: false, theirsDeleted: false, theirsBy: '李四', theirsAt: '2026-11-26T10:24:00Z' }]);
  // Resolution per item.
  const mine = plan({ ...input, resolutions: { 'conn:a': 'mine' } });
  assert.deepEqual([mine.push.map((c) => c.data), mine.pull.length, mine.conflicts.length], [[{ host: '10.8.1.22' }], 0, 0]);
  const theirs = plan({ ...input, resolutions: { 'conn:a': 'theirs' } });
  assert.deepEqual([theirs.pull.map((c) => c.data), theirs.push.length, theirs.conflicts.length], [[{ host: '10.8.1.21' }], 0, 0]);
});

test('deletes propagate as tombstones, both directions', () => {
  // Deleted on the server.
  let p = plan({ base: 5, serverRevision: 6, server: [sv('a', 6, null, { deleted: true })], client: [cl('a')] });
  assert.deepEqual(p.pull, [{ kind: 'conn', key: 'a', data: null, deleted: true, updatedBy: undefined, updatedAt: undefined }]);
  // Deleted locally.
  p = plan({ base: 5, serverRevision: 5, server: [sv('a', 3)], client: [cl('a', null, { dirty: true, deleted: true })] });
  assert.deepEqual(p.push, [{ kind: 'conn', key: 'a', data: null, deleted: true }]);
  // Deleted on both sides -> conflict only if contents differ; same intent is still a conflict row the
  // user can resolve either way (both end up deleted).
  p = plan({ base: 5, serverRevision: 6, server: [sv('a', 6, null, { deleted: true })], client: [cl('a', null, { dirty: true, deleted: true })] });
  assert.equal(p.conflicts.length, 1);
  assert.equal(p.conflicts[0].mineDeleted && p.conflicts[0].theirsDeleted, true);
  // Locally deleted item the server never had: dropped silently.
  p = plan({ base: 0, serverRevision: 0, server: [], client: [cl('ghost', null, { dirty: true, deleted: true })] });
  assert.deepEqual([p.push.length, p.pull.length, p.conflicts.length], [0, 0, 0]);
});

test('first sync (base 0) pulls everything the server has and pushes local additions', () => {
  const p = plan({ base: 0, serverRevision: 4, server: [sv('a', 2), sv('b', 4)], client: [cl('c', { name: 'c' }, { dirty: true })] });
  assert.deepEqual(p.pull.map((c) => c.key), ['a', 'b']);
  assert.deepEqual(p.push.map((c) => c.key), ['c']);
});

test('read-only member: uploads are blocked, not silently dropped', () => {
  const p = plan({ base: 5, serverRevision: 7, readOnly: true, server: [sv('a', 7, { name: 'a2' })], client: [cl('a'), cl('b', { name: 'b' }, { dirty: true })] });
  assert.deepEqual(p.pull.map((c) => c.key), ['a']);
  assert.equal(p.push.length, 0);
  assert.deepEqual(p.blocked.map((c) => c.key), ['b']);
  // A conflict resolved as "mine" is blocked too.
  const p2 = plan({ base: 5, serverRevision: 7, readOnly: true, server: [sv('a', 7)], client: [cl('a', { x: 1 }, { dirty: true })], resolutions: { 'conn:a': 'mine' } });
  assert.deepEqual([p2.push.length, p2.blocked.length], [0, 1]);
});

test('secrets are ciphertext and sync by revision like anything else', () => {
  const p = plan({
    base: 5, serverRevision: 8,
    server: [{ kind: 'secret', key: 'conn:a:password', data: 'CIPHER-SERVER', revision: 8, updatedBy: '李四' }],
    client: [{ kind: 'secret', key: 'conn:a:password', data: 'CIPHER-MINE', dirty: true }],
  });
  assert.equal(p.conflicts.length, 1);
  assert.equal(p.conflicts[0].kind, 'secret');
  const s = summarize(plan({ base: 5, serverRevision: 8, server: [{ kind: 'secret', key: 'k', data: 'C', revision: 8 }], client: [] }));
  assert.equal(s.pull.secrets, 1);
});

test('summary counts for the sync dialog', () => {
  const p = plan({
    base: 5, serverRevision: 9,
    server: [sv('a', 9), sv('b', 9, null, { deleted: true }), sv('same', 1)],
    client: [cl('a'), cl('b'), cl('same'), cl('new', { name: 'n' }, { dirty: true })],
  });
  const s = summarize(p);
  assert.deepEqual(s.pull, { added: 0, updated: 1, removed: 1, secrets: 0 });
  assert.deepEqual(s.push, { added: 0, updated: 1, removed: 0, secrets: 0 });
  assert.equal(s.conflicts, 0);
});

test('roles: write / manage follow the role; per-project grant overrides it', () => {
  assert.equal(canWriteProject('admin'), true);
  assert.equal(canWriteProject('editor'), true);
  assert.equal(canWriteProject('viewer'), false);
  assert.equal(canWriteProject('editor', 'read'), false);
  assert.equal(canWriteProject('viewer', 'write'), true);
  assert.equal(canManageTeam('admin'), true);
  assert.equal(canManageTeam('editor'), false);
  assert.equal(canManageTeam('viewer'), false);
});

test('upload and export are separate flags (design v28 权限总表)', () => {
  const v = (role: 'admin' | 'editor' | 'viewer', canUpload = false, canExport = false) => ({ role, canUpload, canExport });
  // upload: admin always; editor only when ticked; viewer never, even if the flag is somehow set
  assert.equal(canShareProject(v('admin')), true);
  assert.equal(canShareProject(v('editor')), false);
  assert.equal(canShareProject(v('editor', true)), true);
  assert.equal(canShareProject(v('viewer', true)), false);
  // export: admin always; anyone else only when ticked (a viewer may be allowed to export)
  assert.equal(canExportProject(v('admin')), true);
  assert.equal(canExportProject(v('editor')), false);
  assert.equal(canExportProject(v('viewer', false, true)), true);
});

test('normalizeMembership: admins get both flags, viewers can never upload', () => {
  assert.deepEqual(normalizeMembership({ role: 'admin', canUpload: false, canExport: false }), { role: 'admin', canUpload: true, canExport: true });
  assert.deepEqual(normalizeMembership({ role: 'viewer', canUpload: true, canExport: true }), { role: 'viewer', canUpload: false, canExport: true });
  assert.deepEqual(normalizeMembership({ role: 'editor', canUpload: true, canExport: false }), { role: 'editor', canUpload: true, canExport: false });
});

test('permissions(): what the client shows', () => {
  assert.deepEqual(permissions({ role: 'viewer', canUpload: false, canExport: false }),
    { role: 'viewer', download: true, write: false, upload: false, export: false, manage: false });
  assert.deepEqual(permissions({ role: 'editor', canUpload: true, canExport: true }),
    { role: 'editor', download: true, write: true, upload: true, export: true, manage: false });
  // a read grant on one project narrows write but not the team-level flags
  assert.equal(permissions({ role: 'editor', canUpload: true, canExport: true }, 'read').write, false);
});
