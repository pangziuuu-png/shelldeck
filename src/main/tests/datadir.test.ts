import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { planDataDir, migrate, hasData } from '../datadir';
import { Store } from '../store';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sd-dd-'));
const put = (dir: string, files: Record<string, string>) => { fs.mkdirSync(dir, { recursive: true }); for (const [k, v] of Object.entries(files)) fs.writeFileSync(path.join(dir, k), v); };

test('installed and portable builds use the same standard folder', () => {
  const root = tmp();
  const standard = path.join(root, 'AppData', 'ShellDeck', 'data');
  put(standard, { 'data.json': '{}', 'vault.bin': 'x' });
  const installed = planDataDir({ standard, exeDir: path.join(root, 'Allcam', 'ShellDeck'), portableBuild: false });
  const portable = planDataDir({ standard, exeDir: path.join(root, 'Desktop', 'shelldeck'), portableBuild: true });
  assert.deepEqual(installed, { dir: standard, kind: 'standard' });
  assert.deepEqual(portable, { dir: standard, kind: 'standard' });
});

test("the user's case: data only in Desktop\\shelldeck\\ShellDeckData, installed build starts → migrate", () => {
  const root = tmp();
  const standard = path.join(root, 'AppData', 'ShellDeck', 'data');
  put(standard, { 'update.json': '{"server":"x"}' }); // what the installed build had: no data
  const old = path.join(root, 'Desktop', 'shelldeck', 'ShellDeckData');
  put(old, { 'data.json': '{"projects":[1]}', 'vault.bin': 'secret' });
  const p = planDataDir({ standard, exeDir: path.join(root, 'Allcam', 'ShellDeck'), portableBuild: false, candidates: [old] });
  assert.deepEqual(p, { dir: standard, kind: 'migrate', from: old });
  migrate(old, standard);
  assert.equal(fs.readFileSync(path.join(standard, 'vault.bin'), 'utf8'), 'secret');
  assert.equal(fs.readFileSync(path.join(standard, 'data.json'), 'utf8'), '{"projects":[1]}');
  assert.equal(fs.readFileSync(path.join(standard, 'update.json'), 'utf8'), '{"server":"x"}', 'files that were already there are kept');
  // Original stays as a backup, with a note.
  assert.ok(hasData(old));
  assert.ok(fs.existsSync(path.join(old, '已迁移-MOVED.txt')));
  // Next start: standard has data → no more migration.
  assert.equal(planDataDir({ standard, exeDir: path.join(root, 'Allcam', 'ShellDeck'), portableBuild: false, candidates: [old] }).kind, 'standard');
});

test('portable exe with ShellDeckData next to it (old layout) migrates too', () => {
  const root = tmp();
  const standard = path.join(root, 'std');
  const exeDir = path.join(root, 'tools');
  put(path.join(exeDir, 'ShellDeckData'), { 'vault.bin': 'v' });
  assert.deepEqual(planDataDir({ standard, exeDir, portableBuild: true }), { dir: standard, kind: 'migrate', from: path.join(exeDir, 'ShellDeckData') });
});

test('USB-stick mode: portable.flag keeps data next to the exe', () => {
  const root = tmp();
  const standard = path.join(root, 'std');
  put(standard, { 'vault.bin': 'v' });
  const exeDir = path.join(root, 'usb');
  put(exeDir, { 'portable.flag': '' });
  assert.deepEqual(planDataDir({ standard, exeDir, portableBuild: true }), { dir: path.join(exeDir, 'ShellDeckData'), kind: 'usb' });
});

test('several old folders: the most recently used one is taken', () => {
  const root = tmp();
  const standard = path.join(root, 'std');
  const a = path.join(root, 'a'), b = path.join(root, 'b');
  put(a, { 'data.json': 'a' }); put(b, { 'data.json': 'b' });
  const mt: Record<string, number> = { [path.join(a, 'data.json')]: 100, [path.join(b, 'data.json')]: 200 };
  const p = planDataDir({ standard, exeDir: path.join(root, 'x'), portableBuild: false, candidates: [a, b], mtime: (f) => mt[f] ?? 0 });
  assert.equal(p.kind === 'migrate' && p.from, b);
});

test('nothing anywhere: fresh start in the standard folder', () => {
  const root = tmp();
  assert.deepEqual(planDataDir({ standard: path.join(root, 'std'), exeDir: path.join(root, 'x'), portableBuild: false }), { dir: path.join(root, 'std'), kind: 'standard' });
});

test('test hook wins', () => {
  assert.deepEqual(planDataDir({ standard: '/s', exeDir: '/e', portableBuild: true, testDir: '/t' }), { dir: '/t', kind: 'test' });
});

test('migrate never overwrites existing data', () => {
  const root = tmp();
  const to = path.join(root, 'to'), from = path.join(root, 'from');
  put(to, { 'vault.bin': 'keep' }); put(from, { 'vault.bin': 'other' });
  assert.throws(() => migrate(from, to), /不覆盖/);
  assert.equal(fs.readFileSync(path.join(to, 'vault.bin'), 'utf8'), 'keep');
});

test('a real store survives the move: same master password opens it, same projects', () => {
  const root = tmp();
  const old = path.join(root, 'ShellDeckData');
  const s1 = new Store(old); s1.unlock('demo-master');
  s1.data.projects.push({ id: 'p1', name: '保定交警', owner: 'personal', code: 'XM1', codeConfirmed: true } as any);
  s1.setSecret('passwords', 'c1', 'pw-123');
  s1.save(); s1.lock();
  const standard = path.join(root, 'std');
  migrate(old, standard);
  const s2 = new Store(standard); s2.unlock('demo-master');
  assert.equal(s2.data.projects.find((p) => p.id === 'p1')?.name, '保定交警');
  assert.equal(s2.getSecret('passwords', 'c1'), 'pw-123');
});
