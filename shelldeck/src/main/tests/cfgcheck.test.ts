import test from 'node:test';
import assert from 'node:assert/strict';
import { checkFormat, lineDiff, diffStats } from '../cfgcheck';

test('yaml: valid passes, bad indentation reports a line', () => {
  assert.equal(checkFormat('yaml', 'server:\n  port: 8080\n').ok, true);
  const r = checkFormat('yaml', 'server:\n  port: 8080\n bad: x\n');
  assert.equal(r.ok, false);
  assert.ok(r.line && r.line >= 2, `line ${r.line}`);
});

test('json: trailing comma fails', () => {
  assert.equal(checkFormat('json', '{"a":1}').ok, true);
  assert.equal(checkFormat('json', '{"a":1,}').ok, false);
});

test('properties: duplicate key and junk line fail', () => {
  assert.equal(checkFormat('properties', '# c\na=1\nb: 2\nc 3\n').ok, true);
  const d = checkFormat('properties', 'a=1\nb=2\na=3\n');
  assert.equal(d.ok, false);
  assert.equal(d.line, 3);
});

test('lineDiff marks changed lines and counts hunks', () => {
  const a = 'a\nb\nc\nd\ne';
  const b = 'a\nB\nc\nd\ne\nf';
  const ops = lineDiff(a, b);
  assert.deepEqual(ops.filter((o) => o.t !== 'same').map((o) => `${o.t}:${o.text}`), ['del:b', 'add:B', 'add:f']);
  assert.deepEqual(diffStats(ops), { hunks: 2, lines: 3 });
  assert.deepEqual(diffStats(lineDiff(a, a)), { hunks: 0, lines: 0 });
});
