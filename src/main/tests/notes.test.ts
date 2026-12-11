import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { upsertNote, queryNotes, cleanTags, tagCounts, pruneLinks, noteFromSelection } from '../notes';
import { Store } from '../store';
import type { Note } from '../types';

test('new issue defaults to 未解决; title required; tags cleaned', () => {
  assert.throws(() => upsertNote([], { title: '  ' }), /标题不能为空/);
  const { list, note } = upsertNote([], { title: ' ES 分片未分配 ', tags: ['#ES', 'es', ' k3s ', ''] }, 1000);
  assert.equal(note.kind, 'issue');
  assert.equal(note.status, 'open');
  assert.equal(note.title, 'ES 分片未分配');
  assert.deepEqual(note.tags, ['es', 'k3s']);
  assert.equal(list.length, 1);
  assert.equal(note.createdAt, 1000);
});

test('solving sets solvedAt, reopening clears it; createdAt kept', () => {
  let { list, note } = upsertNote([], { title: 'a' }, 1000);
  ({ list, note } = upsertNote(list, { id: note.id, status: 'solved', title: 'a' }, 2000));
  assert.equal(note.status, 'solved');
  assert.equal(note.solvedAt, 2000);
  assert.equal(note.createdAt, 1000);
  ({ list, note } = upsertNote(list, { id: note.id, title: 'a2' }, 3000));
  assert.equal(note.solvedAt, 2000, 'editing a solved issue keeps its solvedAt');
  ({ list, note } = upsertNote(list, { id: note.id, status: 'open', title: 'a2' }, 4000));
  assert.equal(note.status, 'open');
  assert.equal(note.solvedAt, undefined);
  assert.equal(list.length, 1);
});

test('a solution has no status; editing a missing id fails', () => {
  const { note } = upsertNote([], { kind: 'solution', title: 's', status: 'solved' });
  assert.equal(note.status, undefined);
  assert.throws(() => upsertNote([], { id: 'nope', title: 'x' }), /不存在/);
});

test('query: every word must match; pinned, then open issues, then newest', () => {
  const mk = (title: string, o: Partial<Note>, at: number): Note => ({ id: title, kind: 'issue', title, body: '', tags: [], status: 'open', createdAt: at, updatedAt: at, ...o });
  const list = [
    mk('old-open', {}, 1), mk('new-solved', { status: 'solved' }, 9), mk('pinned-solved', { status: 'solved', pinned: true }, 2),
    mk('sol', { kind: 'solution', status: undefined, body: 'es 分片 重新分配', tags: ['es'] }, 5),
  ];
  assert.deepEqual(queryNotes(list).map((n) => n.id), ['pinned-solved', 'old-open', 'new-solved', 'sol']);
  assert.deepEqual(queryNotes(list, { q: 'ES 分片' }).map((n) => n.id), ['sol']);
  assert.deepEqual(queryNotes(list, { q: 'es 没有' }).map((n) => n.id), []);
  assert.deepEqual(queryNotes(list, { status: 'open' }).map((n) => n.id), ['old-open']);
  assert.deepEqual(queryNotes(list, { kind: 'solution' }).map((n) => n.id), ['sol']);
  assert.deepEqual(queryNotes(list, { tag: 'ES' }).map((n) => n.id), ['sol']);
});

test('tag counts and cleanTags limit', () => {
  assert.equal(cleanTags(Array.from({ length: 40 }, (_, i) => `t${i}`)).length, 20);
  assert.deepEqual(cleanTags('x' as any), []);
  const list = [{ tags: ['es', 'k3s'] }, { tags: ['es'] }] as Note[];
  assert.deepEqual(tagCounts(list), [{ tag: 'es', n: 2 }, { tag: 'k3s', n: 1 }]);
});

test('pruneLinks drops links to deleted project / env / connection, keeps the note', () => {
  const n = { id: '1', projectId: 'p', envId: 'e', connId: 'c' } as Note;
  const all = { projects: new Set(['p']), envs: new Set(['e']), conns: new Set(['c']) };
  assert.equal(pruneLinks([n], all).changed, false);
  const r = pruneLinks([n], { ...all, conns: new Set() });
  assert.equal(r.changed, true);
  assert.deepEqual([r.list[0].projectId, r.list[0].envId, r.list[0].connId], ['p', 'e', undefined]);
  const r2 = pruneLinks([n], { ...all, projects: new Set() });
  assert.deepEqual([r2.list[0].projectId, r2.list[0].envId, r2.list[0].connId], [undefined, undefined, undefined]);
});

test('note from a terminal selection: first line as title, code block, source and time', () => {
  const r = noteFromSelection('\n  Error: connection refused\nat x\n', { conn: 'app-01', host: '10.0.0.1' }, new Date(2026, 11, 11, 9, 5));
  assert.equal(r.title, 'Error: connection refused');
  assert.match(r.body, /来自 app-01（10\.0\.0\.1） · 2026-12-11 09:05/);
  assert.match(r.body, /```\n\n  Error: connection refused\nat x\n```/);
  assert.match(noteFromSelection('a ``` b', {}).body, /~~~/);
});

test('notes live in the encrypted vault, not data.json', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-notes-'));
  const s = new Store(dir);
  s.unlock('demo-master');
  s.setNotes(upsertNote([], { title: 'secret-host 10.9.9.9', body: 'root / Passw0rd' }).list);
  s.save();
  assert.ok(!fs.readFileSync(path.join(dir, 'data.json'), 'utf8').includes('10.9.9.9'));
  assert.ok(!fs.readFileSync(path.join(dir, 'vault.bin')).toString('latin1').includes('10.9.9.9'));
  s.lock();
  assert.throws(() => s.notes, /解锁/);
  const s2 = new Store(dir);
  s2.unlock('demo-master');
  assert.equal(s2.notes[0].title, 'secret-host 10.9.9.9');
  fs.rmSync(dir, { recursive: true, force: true });
});
