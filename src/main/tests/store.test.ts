import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { encrypt, decrypt, WrongPasswordError } from '../crypto';
import { Store } from '../store';
import { commandVars, fillCommand } from '../commands';

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sd-test-'));
}

test('crypto round-trip and wrong password', () => {
  const blob = encrypt('秘密 secret', 'pw123456');
  assert.equal(decrypt(blob, 'pw123456'), '秘密 secret');
  assert.throws(() => decrypt(blob, 'nope'), WrongPasswordError);
  const tampered = Buffer.from(blob);
  tampered[tampered.length - 1] ^= 1;
  assert.throws(() => decrypt(tampered, 'pw123456'), WrongPasswordError);
});

test('vault persists secrets encrypted, never in data.json', () => {
  const dir = tmp();
  const s = new Store(dir);
  s.unlock('master-pw');
  s.setSecret('passwords', 'c1', 'p@ss-very-unique');
  s.data.projects.push({ id: 'p', name: 'P', owner: 'personal', code: 'P1', codeConfirmed: true });
  s.save();

  assert.ok(!fs.readFileSync(path.join(dir, 'data.json'), 'utf8').includes('p@ss-very-unique'));
  assert.ok(!fs.readFileSync(path.join(dir, 'vault.bin')).includes('p@ss-very-unique'));

  const s2 = new Store(dir);
  assert.equal(s2.data.projects.length, 1);
  assert.throws(() => s2.unlock('wrong'));
  assert.equal(s2.unlocked, false);
  s2.unlock('master-pw');
  assert.equal(s2.getSecret('passwords', 'c1'), 'p@ss-very-unique');
});

test('first unlock enforces minimum length', () => {
  const s = new Store(tmp());
  assert.throws(() => s.unlock('123'));
  assert.equal(s.hasVault, false);
});

test('locked store refuses secret access', () => {
  const s = new Store(tmp());
  s.unlock('master-pw');
  s.lock();
  assert.throws(() => s.getSecret('passwords', 'x'));
});

test('builtin commands seeded and merged once', () => {
  const dir = tmp();
  const s = new Store(dir);
  const n = s.data.commands.length;
  assert.ok(n > 10);
  s.save();
  assert.equal(new Store(dir).data.commands.length, n);
});

test('command variables', () => {
  assert.deepEqual(commandVars('ss -lntp | grep ${port} ${port} ${host}'), ['port', 'host']);
  assert.equal(fillCommand('tail -f ${file} ${x}', { file: '/var/log/a.log' }), 'tail -f /var/log/a.log ${x}');
});
