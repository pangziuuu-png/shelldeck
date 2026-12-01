import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../store';
import { hostVerifierFor, forgetHostKey, keyFingerprint, keyAlgorithm, HostKeyChanged } from '../ssh';

/** A fake SSH public key blob: string "ssh-ed25519" then 32 key bytes. */
function blob(seed: number) {
  const t = Buffer.from('ssh-ed25519');
  const len = Buffer.alloc(4); len.writeUInt32BE(t.length);
  const klen = Buffer.alloc(4); klen.writeUInt32BE(32);
  return Buffer.concat([len, t, klen, Buffer.alloc(32, seed)]);
}

const store = () => new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'hk-')));

test('first connect records the key (trust on first use)', () => {
  const s = store();
  const v = hostVerifierFor(s, '10.0.0.1', 22, () => assert.fail('should not reject'));
  assert.equal(v(blob(1)), true);
  const k = s.data.knownHosts!['10.0.0.1:22'];
  assert.equal(k.fp, keyFingerprint(blob(1)));
  assert.equal(k.alg, 'ssh-ed25519');
  // Persisted to disk.
  assert.ok(JSON.parse(fs.readFileSync(s.dataFile, 'utf8')).knownHosts['10.0.0.1:22']);
});

test('same key later is accepted; a different key is refused with both fingerprints', () => {
  const s = store();
  hostVerifierFor(s, 'App-01', 22, () => undefined)(blob(1));
  assert.equal(hostVerifierFor(s, 'app-01', 22, () => assert.fail('same key'))(blob(1)), true);
  let err: HostKeyChanged | undefined;
  assert.equal(hostVerifierFor(s, 'app-01', 22, (e) => (err = e))(blob(2)), false);
  assert.ok(err);
  assert.match(err!.message, /主机密钥和上次不一样/);
  assert.ok(err!.message.includes(keyFingerprint(blob(1))) && err!.message.includes(keyFingerprint(blob(2))));
  // The recorded key is not replaced by the rejected one.
  assert.equal(s.data.knownHosts!['app-01:22'].fp, keyFingerprint(blob(1)));
});

test('host:port are separate entries (port forwards / several sshd on one host)', () => {
  const s = store();
  hostVerifierFor(s, '10.0.0.1', 22, () => undefined)(blob(1));
  assert.equal(hostVerifierFor(s, '10.0.0.1', 2222, () => assert.fail('other port'))(blob(2)), true);
});

test('forgetting a key lets the next connect record the new one', () => {
  const s = store();
  hostVerifierFor(s, 'h', 22, () => undefined)(blob(1));
  assert.equal(forgetHostKey(s, 'h', 22), true);
  assert.equal(forgetHostKey(s, 'h', 22), false);
  assert.equal(hostVerifierFor(s, 'h', 22, () => assert.fail('after reset'))(blob(2)), true);
  assert.equal(s.data.knownHosts!['h:22'].fp, keyFingerprint(blob(2)));
});

test('fingerprint is OpenSSH SHA256 form, algorithm read from the blob', () => {
  assert.match(keyFingerprint(blob(3)), /^[A-Za-z0-9+/]{43}$/);
  assert.equal(keyAlgorithm(Buffer.alloc(2)), 'unknown');
});
