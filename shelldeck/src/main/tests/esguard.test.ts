import test from 'node:test';
import assert from 'node:assert/strict';
import { checkEs } from '../esguard';

test('reads are not writes, including POST _search and _count', () => {
  for (const [m, p] of [['GET', '/_cat/indices?v'], ['POST', 'park-alarm/_search'], ['POST', '/a,b/_count'], ['POST', '_sql?format=txt'], ['HEAD', '/x']]) {
    assert.equal(checkEs(m, p).write, false, `${m} ${p}`);
  }
});

test('deleting an index or using wildcards needs confirmation', () => {
  assert.equal(checkEs('DELETE', '/park-alarm-2026.10').danger, true);
  assert.equal(checkEs('DELETE', '/park-*').danger, true);
  assert.equal(checkEs('DELETE', '/_all').danger, true);
  assert.equal(checkEs('DELETE', '/park/_doc/1').danger, false);
  assert.equal(checkEs('DELETE', '/park/_doc/1').write, true);
});

test('bulk-destructive and cluster-wide calls need confirmation', () => {
  assert.equal(checkEs('POST', '/park/_delete_by_query', '{}').danger, true);
  assert.equal(checkEs('POST', '/park/_close').danger, true);
  assert.equal(checkEs('PUT', '/_cluster/settings', '{}').danger, true);
  assert.equal(checkEs('PUT', '/park/_settings', '{"index":{"number_of_replicas":0}}').danger, true);
  assert.equal(checkEs('PUT', '/park/_settings', '{"index":{"number_of_replicas":1}}').danger, false);
});

test('plain writes are writes but not danger', () => {
  const v = checkEs('POST', '/park/_doc', '{"a":1}');
  assert.equal(v.write, true);
  assert.equal(v.danger, false);
  assert.equal(checkEs('PUT', '/new-index').danger, false);
});
