import test from 'node:test';
import assert from 'node:assert/strict';
import { bucket, decide, inRollout, parseRange, safeFileName, validVersion, type ReleaseRow } from '../src/update.js';

const rel = (version: string, o: Partial<ReleaseRow> = {}): ReleaseRow => ({ id: `id-${version}-${o.channel ?? 'stable'}`, version, channel: 'stable', platform: 'win-x64', notes: '', status: 'published', rollout: 100, min_version: null, published_at: null, ...o });
const c = (version: string, deviceId: string | null = 'device-000000000001', channel = 'stable') => ({ version, channel, deviceId });

test('offers the newest published release above the client version', () => {
  const rs = [rel('0.20.0'), rel('0.21.0'), rel('0.22.0', { status: 'draft' }), rel('0.23.0', { status: 'withdrawn' }), rel('0.21.5', { status: 'paused' })];
  assert.equal(decide(rs, c('0.20.0')).release?.version, '0.21.0');
  assert.equal(decide(rs, c('0.21.0')).release, null);
  assert.equal(decide(rs, c('0.22.0')).release, null);
});

test('beta clients also get stable; stable clients never get beta', () => {
  const rs = [rel('0.21.0'), rel('0.22.0-beta.1', { channel: 'beta' })];
  assert.equal(decide(rs, c('0.20.0')).release?.version, '0.21.0');
  assert.equal(decide(rs, c('0.20.0', 'device-000000000001', 'beta')).release?.version, '0.22.0-beta.1');
  // A stable release newer than the beta wins for beta users too.
  assert.equal(decide([...rs, rel('0.22.0')], c('0.21.0', 'device-000000000001', 'beta')).release?.version, '0.22.0');
});

test('rollout buckets are stable and nested as the percentage grows', () => {
  const ids = Array.from({ length: 2000 }, (_, i) => `device-${String(i).padStart(12, '0')}`);
  const r10 = ids.filter((d) => inRollout({ id: 'R', rollout: 10 }, d));
  const r30 = ids.filter((d) => inRollout({ id: 'R', rollout: 30 }, d));
  assert.ok(r10.length > 140 && r10.length < 260, `~10%: ${r10.length}`);
  assert.ok(r30.length > 520 && r30.length < 680, `~30%: ${r30.length}`);
  assert.ok(r10.every((d) => r30.includes(d)), 'everyone in 10% stays in 30%');
  assert.equal(bucket(ids[5], 'R'), bucket(ids[5], 'R'));
  assert.equal(inRollout({ id: 'R', rollout: 0 }, ids[0]), false);
  assert.equal(inRollout({ id: 'R', rollout: 50 }, null), false, 'no device id: only full rollouts');
});

test('outside the rollout, fall back to an older release that is fully rolled out', () => {
  const rs = [rel('0.21.0'), rel('0.22.0', { rollout: 0 })];
  assert.equal(decide(rs, c('0.20.0')).release?.version, '0.21.0');
  assert.equal(decide(rs, c('0.21.0')).release, null);
});

test('forced update: below min_version is mandatory and bypasses rollout', () => {
  const rs = [rel('0.20.0'), rel('0.21.0', { rollout: 0, min_version: '0.21.0' })];
  const d = decide(rs, c('0.20.0'));
  assert.equal(d.mandatory, true);
  assert.equal(d.release?.version, '0.21.0');
  assert.equal(d.minVersion, '0.21.0');
  const ok = decide(rs, c('0.21.0'));
  assert.equal(ok.mandatory, false);
  assert.equal(ok.release, null);
  // A paused release's min_version no longer forces anyone.
  assert.equal(decide([rel('0.21.0', { status: 'paused', min_version: '0.21.0' })], c('0.20.0')).mandatory, false);
});

test('validation helpers', () => {
  assert.ok(validVersion('0.21.0') && validVersion('1.0.0-beta.2'));
  assert.ok(!validVersion('v0.21') && !validVersion('0.21') && !validVersion(' 0.21.0') && !validVersion(null));
  assert.ok(safeFileName('ShellDeck Setup 0.21.0.exe') && safeFileName('ShellDeck-0.21.0-portable.exe'));
  for (const n of ['../x.exe', 'a/b.exe', 'a\\b.exe', '.hidden', 'x\r\n.exe', 'a"b.exe', '']) assert.ok(!safeFileName(n), n);
});

test('Range parsing', () => {
  assert.equal(parseRange(undefined, 100), null);
  assert.deepEqual(parseRange('bytes=0-9', 100), [{ start: 0, end: 9 }]);
  assert.deepEqual(parseRange('bytes=90-', 100), [{ start: 90, end: 99 }]);
  assert.deepEqual(parseRange('bytes=-10', 100), [{ start: 90, end: 99 }]);
  assert.deepEqual(parseRange('bytes=0-1,5-200', 100), [{ start: 0, end: 1 }, { start: 5, end: 99 }]);
  assert.equal(parseRange('bytes=100-', 100), 'invalid');
  assert.equal(parseRange('bytes=5-1', 100), 'invalid');
  assert.equal(parseRange('bytes=abc', 100), 'invalid');
});

test('Range parsing: overlapping ranges are merged, a request never returns more than the file', () => {
  // 200 copies of the whole file used to stream 200 × size bytes.
  const amp = parseRange('bytes=' + Array(200).fill('0-').join(','), 100);
  assert.deepEqual(amp, [{ start: 0, end: 99 }]);
  assert.deepEqual(parseRange('bytes=50-60,0-9,5-20,61-70', 100), [{ start: 0, end: 20 }, { start: 50, end: 70 }]);
  // Disjoint ranges, as electron-updater's differential download sends them, stay as they are.
  assert.deepEqual(parseRange('bytes=0-9,20-29,40-49', 100), [{ start: 0, end: 9 }, { start: 20, end: 29 }, { start: 40, end: 49 }]);
  const all = parseRange('bytes=' + Array(200).fill('0-').join(','), 100) as { start: number; end: number }[];
  assert.ok(all.reduce((n, r) => n + r.end - r.start + 1, 0) <= 100);
});

test('startup refuses the placeholder database password from .env.example', async () => {
  const { checkDatabasePassword } = await import('../src/config.js');
  assert.throws(() => checkDatabasePassword('postgres://shelldeck:change-me@db:5432/shelldeck'), /示例值/);
  assert.throws(() => checkDatabasePassword('postgres://shelldeck:CHANGEME@db:5432/shelldeck'), /示例值/);
  assert.doesNotThrow(() => checkDatabasePassword('postgres://shelldeck:Xk3%2Fq9vLr2mT8bWz@db:5432/shelldeck'));
  assert.doesNotThrow(() => checkDatabasePassword('not a url'));
});
