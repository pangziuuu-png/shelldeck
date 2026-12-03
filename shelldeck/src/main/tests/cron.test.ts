import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCron, nextRuns, describe, cronNotes, toDialects, generate, CronError } from '../cron';

// Fixed "now": Friday 2026-11-27 12:00 local time (tests run in the machine's zone, China = UTC+8).
const NOW = new Date(2026, 10, 27, 12, 0, 0);
const fmt = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
const next = (e: string, n = 3, d: any = 'auto') => nextRuns(parseCron(e, d), NOW, n).map(fmt);

test('crontab line: 5 fields + command split, workdays 02:30', () => {
  const c = parseCron('30 2 * * 1-5 /opt/liteaiss/bin/backup.sh >> /var/log/backup.log 2>&1');
  assert.equal(c.dialect, 'linux');
  assert.equal(c.command, '/opt/liteaiss/bin/backup.sh >> /var/log/backup.log 2>&1');
  assert.equal(describe(c), '周一到周五，02:30');
  assert.deepEqual(next('30 2 * * 1-5'), ['2026-11-30 02:30:00', '2026-12-01 02:30:00', '2026-12-02 02:30:00']);
});

test('linux: dom + dow both set = OR, with a warning', () => {
  const c = parseCron('0 0 1 * 1');
  assert.ok(cronNotes(c).some((n) => n.level === 'warn' && /任意一个/.test(n.text)));
  // Mondays 11-30, 12-07 and the 1st (Tue 12-01) all appear.
  assert.deepEqual(next('0 0 1 * 1', 3), ['2026-11-30 00:00:00', '2026-12-01 00:00:00', '2026-12-07 00:00:00']);
  assert.match(describe(c), /或者/);
});

test('quartz: 6 fields need one ?, dow 1 = Sunday', () => {
  const bad = parseCron('0 0 2 * * 1');
  assert.equal(bad.dialect, 'quartz');
  assert.ok(cronNotes(bad).some((n) => n.level === 'err'));
  assert.deepEqual(next('0 0 2 ? * 1', 2), ['2026-11-29 02:00:00', '2026-12-06 02:00:00']); // Sundays
  assert.deepEqual(next('0 30 2 ? * MON-FRI', 1), ['2026-11-30 02:30:00']);
});

test('spring: dow 1 = Monday, dom and dow both required', () => {
  assert.deepEqual(next('0 0 2 * * 1', 1, 'spring'), ['2026-11-30 02:00:00']);
  assert.deepEqual(cronNotes(parseCron('0 0 2 * * 1', 'spring')), []);
});

test('steps, ranges, lists, names', () => {
  assert.deepEqual(next('*/15 * * * *', 3), ['2026-11-27 12:15:00', '2026-11-27 12:30:00', '2026-11-27 12:45:00']);
  assert.deepEqual(next('0 9-11/2 * * *', 2), ['2026-11-28 09:00:00', '2026-11-28 11:00:00']);
  assert.deepEqual(next('0 8 * JAN,JUL SUN', 1), ['2027-01-03 08:00:00']);
  assert.deepEqual(next('0/20 * * * * ?', 2), ['2026-11-27 12:00:20', '2026-11-27 12:00:40']);
  assert.equal(describe(parseCron('*/5 * * * *')), '每 5 分钟');
});

test('quartz specials: L, LW, 15W, 6#3, 5L, year', () => {
  assert.deepEqual(next('0 0 0 L * ?', 2), ['2026-11-30 00:00:00', '2026-12-31 00:00:00']);
  assert.deepEqual(next('0 0 0 LW * ?', 1), ['2026-11-30 00:00:00']);       // Mon 11-30
  assert.deepEqual(next('0 0 0 15W * ?', 1), ['2026-12-15 00:00:00']);      // Tue
  assert.deepEqual(next('0 0 10 ? * 6#3', 1), ['2026-12-18 10:00:00']);     // 3rd Friday of Dec
  assert.deepEqual(next('0 0 10 ? * 6L', 1), ['2026-12-25 10:00:00']);      // last Friday of Dec
  assert.deepEqual(next('0 0 0 1 1 ? 2028', 1), ['2028-01-01 00:00:00']);
  assert.match(describe(parseCron('0 0 0 L * ?')), /最后一天/);
});

test('macros and @reboot', () => {
  assert.deepEqual(next('@daily', 1), ['2026-11-28 00:00:00']);
  const c = parseCron('@hourly /usr/bin/check');
  assert.equal(c.command, '/usr/bin/check');
  assert.throws(() => parseCron('@reboot /x'), /开机/);
});

test('never runs: Feb 30 gives no times', () => {
  assert.deepEqual(next('0 0 30 2 *', 1), []);
});

test('errors are in Chinese and name the field', () => {
  assert.throws(() => parseCron('60 * * * *'), (e: any) => e instanceof CronError && e.field === 'min' && /超出范围 0-59/.test(e.message));
  assert.throws(() => parseCron('* * *'), /5 段/);
  assert.throws(() => parseCron('5-1 * * * *'), /写反/);
  assert.throws(() => parseCron('0 0 ? * *'), /Linux crontab 不支持 \?/);
});

test('convert between dialects', () => {
  const d = toDialects(parseCron('30 2 * * 1-5'));
  assert.equal(d.quartz, '0 30 2 ? * MON-FRI');
  assert.equal(d.spring, '0 30 2 * * MON-FRI');
  assert.equal(d.linux, '30 2 * * 1-5');
  const q = toDialects(parseCron('0 30 2 ? * MON-FRI'));
  assert.equal(q.linux, '30 2 * * 1-5');
  assert.equal(toDialects(parseCron('0 0 0 L * ?')).linux, undefined);
});

test('generate', () => {
  assert.equal(generate({ freq: 'daily', hour: 2, minute: 30, days: 'workday' }), '30 2 * * 1-5');
  assert.equal(generate({ freq: 'minutes', every: 10 }), '*/10 * * * *');
  assert.equal(generate({ freq: 'weekly', hour: 9, minute: 0, weekdays: [1, 5] }), '0 9 * * 1,5');
  assert.equal(generate({ freq: 'monthly', hour: 3, minute: 0, dom: 1 }), '0 3 1 * *');
  assert.equal(describe(parseCron('30 2 * * *')), '每天 02:30');
});
