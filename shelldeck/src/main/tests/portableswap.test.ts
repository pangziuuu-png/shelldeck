import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backupName, planSwap, applySwap, cleanupBackup } from '../portableswap';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sd-swap-'));
const put = (p: string, s: string) => fs.writeFileSync(p, s);
const read = (p: string) => fs.readFileSync(p, 'utf8');

test('backupName: .old.exe, numbered when taken', () => {
  const taken = new Set(['C:\\x\\ShellDeck-0.25.0-portable.old.exe']);
  assert.equal(backupName('C:\\x\\ShellDeck-0.25.0-portable.exe', () => false), path.join('C:\\x', 'ShellDeck-0.25.0-portable.old.exe'));
  assert.equal(backupName('C:\\x\\ShellDeck-0.25.0-portable.exe', (p) => taken.has(p)), path.join('C:\\x', 'ShellDeck-0.25.0-portable.old2.exe'));
});

test('real swap on disk: new version ends up under the ORIGINAL name, old kept as .old.exe', () => {
  const d = tmp();
  const cur = path.join(d, 'ShellDeck-0.25.0-portable.exe');
  const dl = path.join(d, 'ShellDeck-0.26.0-portable.exe');
  put(cur, 'OLD'); put(dl, 'NEW');
  const plan = planSwap(cur, dl);
  applySwap(plan);
  assert.equal(read(cur), 'NEW', 'shortcut target now holds the new version');
  assert.equal(plan.launch, cur);
  assert.equal(read(plan.backup), 'OLD', 'old version kept for going back');
  assert.equal(fs.existsSync(dl), false, 'no stray copy left under the download name');
  assert.deepEqual(fs.readdirSync(d).sort(), ['ShellDeck-0.25.0-portable.exe', 'ShellDeck-0.25.0-portable.old.exe']);
});

test('a user who renamed the exe keeps their name', () => {
  const d = tmp();
  const cur = path.join(d, 'ShellDeck.exe');
  const dl = path.join(d, 'ShellDeck-0.26.0-portable.exe');
  put(cur, 'OLD'); put(dl, 'NEW');
  applySwap(planSwap(cur, dl));
  assert.equal(read(cur), 'NEW');
  assert.equal(read(path.join(d, 'ShellDeck.old.exe')), 'OLD');
});

test('same file name (re-download of the running version): nothing to rename', () => {
  const plan = planSwap('C:\\x\\A.exe', 'c:\\X\\a.exe', () => false);
  assert.equal(plan.backup, '');
  assert.equal(plan.launch, 'C:\\x\\A.exe');
  applySwap(plan, { rename: () => { throw new Error('must not rename'); }, exists: () => true });
});

test('refuses a download in another folder or a non-exe', () => {
  assert.throws(() => planSwap('C:\\x\\A.exe', 'C:\\y\\B.exe', () => false), /文件夹/);
  assert.throws(() => planSwap('C:\\x\\A', 'C:\\x\\B.exe', () => false), /不是 exe/);
});

test('step 1 fails (no write access): nothing changed, clear message', () => {
  const calls: string[] = [];
  const f = { exists: () => true, rename: (a: string, b: string) => { calls.push(`${path.basename(a)}>${path.basename(b)}`); const e: any = new Error('x'); e.code = 'EPERM'; throw e; } };
  const plan = planSwap('C:\\x\\Cur.exe', 'C:\\x\\New.exe', () => false);
  assert.throws(() => applySwap(plan, f), /没有写入权限.*手动/);
  assert.deepEqual(calls, ['Cur.exe>Cur.old.exe']);
});

test('step 2 fails: step 1 is undone, so the shortcut still opens the old version', () => {
  const calls: string[] = [];
  let n = 0;
  const f = { exists: () => true, rename: (a: string, b: string) => { calls.push(`${path.basename(a)}>${path.basename(b)}`); if (++n === 2) { const e: any = new Error('x'); e.code = 'EBUSY'; throw e; } } };
  const plan = planSwap('C:\\x\\Cur.exe', 'C:\\x\\New.exe', () => false);
  assert.throws(() => applySwap(plan, f), /被占用.*旧版本没动/);
  assert.deepEqual(calls, ['Cur.exe>Cur.old.exe', 'New.exe>Cur.exe', 'Cur.old.exe>Cur.exe']);
});

test('download vanished before the swap: refused before touching anything', () => {
  const plan = planSwap('C:\\x\\Cur.exe', 'C:\\x\\New.exe', () => false);
  assert.throws(() => applySwap(plan, { exists: () => false, rename: () => { throw new Error('must not rename'); } }), /不见了/);
});

test('cleanupBackup removes exactly the recorded backup, never the running exe or anything else', () => {
  const d = tmp();
  const run = path.join(d, 'ShellDeck-0.25.0-portable.exe');
  const old = path.join(d, 'ShellDeck-0.24.0-portable.old.exe');
  const other = path.join(d, 'ShellDeck-0.23.0-portable.old.exe'); // not recorded: left alone
  for (const p of [run, old, other]) put(p, 'x');
  assert.equal(cleanupBackup(old, run), 'removed');
  assert.equal(fs.existsSync(old), false);
  assert.equal(fs.existsSync(other), true);
  assert.equal(cleanupBackup(run, run), 'none', 'never the running exe');
  assert.equal(fs.existsSync(run), true);
  assert.equal(cleanupBackup(path.join(d, 'notes.txt'), run), 'none', 'only .old.exe files');
  assert.equal(cleanupBackup(undefined, run), 'none');
  assert.equal(cleanupBackup(old, run), 'none', 'already gone');
  assert.equal(cleanupBackup(other, run, { exists: () => true, rm: () => { throw new Error('locked'); } }), 'kept', 'locked file is left for next time');
});
