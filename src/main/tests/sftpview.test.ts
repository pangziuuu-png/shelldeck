import { test } from 'node:test';
import assert from 'node:assert/strict';
import { viewEntries, octal, parseOctal, bitsOf, permOf, pushHistory, shq, validName, type Entry } from '../sftpview';

const E = (name: string, dir: boolean, size = 0, mtime = 0, mode = '-rw-r--r--', owner = 'root'): Entry => ({ name, dir, link: false, size, mtime, mode, owner });
const LIST = [E('b.log', false, 300, 3), E('a10.log', false, 100, 1), E('a2.log', false, 200, 2), E('zdir', true, 0, 9), E('.env', false, 5, 4), E('adir', true, 0, 8), E('.git', true, 0, 7)];
const base = { sort: 'name' as const, desc: false, hidden: false, filter: '' };

test('folders first, natural name order, hidden files off by default', () => {
  assert.deepEqual(viewEntries(LIST, base).map((e) => e.name), ['adir', 'zdir', 'a2.log', 'a10.log', 'b.log']);
});

test('show hidden files', () => {
  assert.deepEqual(viewEntries(LIST, { ...base, hidden: true }).map((e) => e.name), ['.git', 'adir', 'zdir', '.env', 'a2.log', 'a10.log', 'b.log']);
});

test('sort by size / time, ascending and descending; folders still first', () => {
  assert.deepEqual(viewEntries(LIST, { ...base, sort: 'size', desc: true }).map((e) => e.name), ['adir', 'zdir', 'b.log', 'a2.log', 'a10.log']);
  assert.deepEqual(viewEntries(LIST, { ...base, sort: 'mtime' }).map((e) => e.name), ['adir', 'zdir', 'a10.log', 'a2.log', 'b.log']);
  assert.deepEqual(viewEntries(LIST, { ...base, sort: 'mtime', desc: true }).map((e) => e.name), ['zdir', 'adir', 'b.log', 'a2.log', 'a10.log']);
});

test('filter by part of the name, case-insensitive', () => {
  assert.deepEqual(viewEntries(LIST, { ...base, filter: 'A1' }).map((e) => e.name), ['a10.log']);
  assert.deepEqual(viewEntries(LIST, { ...base, filter: 'dir' }).map((e) => e.name), ['adir', 'zdir']);
});

test('permissions: octal both ways, rwx grid both ways, setuid kept', () => {
  assert.equal(octal(0o755), '755');
  assert.equal(octal(0o4755), '4755');
  assert.equal(parseOctal('0644'), 0o644);
  assert.equal(parseOctal('755'), 0o755);
  assert.equal(parseOctal('789'), null);
  assert.equal(parseOctal('75'), null);
  assert.deepEqual(bitsOf(0o750), [[true, true, true], [true, false, true], [false, false, false]]);
  assert.equal(permOf(bitsOf(0o640)), 0o640);
  assert.equal(permOf(bitsOf(0o755), 0o4755), 0o4755);
});

test('path history: most recent first, deduplicated, trailing slash removed, capped', () => {
  let h: string[] = [];
  for (const d of ['/home', '/data/', '/home', '/', '/var/log']) h = pushHistory(h, d);
  assert.deepEqual(h, ['/var/log', '/', '/home', '/data']);
  for (let i = 0; i < 30; i++) h = pushHistory(h, `/d${i}`);
  assert.equal(h.length, 15);
});

test('shell quoting for paths typed into the terminal', () => {
  assert.equal(shq('/data/java/avs/logs'), '/data/java/avs/logs');
  assert.equal(shq('/home/a b'), `'/home/a b'`);
  assert.equal(shq(`/x/it's`), `'/x/it'\\''s'`);
  assert.equal(shq('/tmp/$(rm -rf ~)'), `'/tmp/$(rm -rf ~)'`, 'no command substitution');
});

test('names typed for new file / folder / rename', () => {
  assert.equal(validName('app.log'), null);
  assert.match(validName('') ?? '', /不能为空/);
  assert.match(validName('a/b') ?? '', /不能包含 \//);
  assert.match(validName('..') ?? '', /\.\./);
  assert.match(validName('a\nb') ?? '', /控制字符/);
});
