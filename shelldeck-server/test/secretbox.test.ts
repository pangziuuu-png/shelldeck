import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { SecretBox, SecretCorrupt, SecretKeyMissing, newKey, parseKey } from '../src/secretbox.js';

const key = crypto.randomBytes(32);

test('round trip, and every encryption uses a fresh IV', () => {
  const b = new SecretBox(key);
  const a1 = b.encrypt('conn:1:password', 'P@ssw0rd-中文');
  const a2 = b.encrypt('conn:1:password', 'P@ssw0rd-中文');
  assert.notEqual(a1, a2);
  assert.equal(b.decrypt('conn:1:password', a1), 'P@ssw0rd-中文');
  assert.match(a1, /^S1\.1\./);
  assert.ok(!a1.includes('P@ssw0rd'));
});

test('ciphertext is bound to its item key: moving it to another connection fails', () => {
  const b = new SecretBox(key);
  const c = b.encrypt('conn:1:password', 'secret-for-1');
  assert.throws(() => b.decrypt('conn:2:password', c), SecretCorrupt);
});

test('wrong master key, tampering and junk are all rejected', () => {
  const c = new SecretBox(key).encrypt('k', 'v');
  assert.throws(() => new SecretBox(crypto.randomBytes(32)).decrypt('k', c), SecretCorrupt);
  const parts = c.split('.');
  const flipped = Buffer.from(parts[4], 'base64url'); flipped[0] ^= 1;
  assert.throws(() => new SecretBox(key).decrypt('k', [...parts.slice(0, 4), flipped.toString('base64url')].join('.')), SecretCorrupt);
  assert.throws(() => new SecretBox(key).decrypt('k', 'not-a-secret'), SecretCorrupt);
  assert.throws(() => new SecretBox(key).decrypt('k', 'T1.a.b.c'), SecretCorrupt, 'old client-side format is not accepted');
});

test('key version is part of the ciphertext and checked', () => {
  const c = new SecretBox(key, 1).encrypt('k', 'v');
  assert.equal(new SecretBox(key, 1).versionOf(c), 1);
  assert.throws(() => new SecretBox(key, 2).decrypt('k', c), /第 1 版/);
});

test('no key configured: a clear error, never silent plaintext', () => {
  const b = new SecretBox(null);
  assert.equal(b.configured, false);
  assert.throws(() => b.encrypt('k', 'v'), SecretKeyMissing);
  assert.throws(() => b.decrypt('k', 'S1.1.a.b.c'), SecretKeyMissing);
});

test('parseKey accepts generated keys in the usual encodings, and rejects short passphrases', () => {
  const k = newKey();
  assert.equal(parseKey(k)!.length, 32);
  assert.deepEqual(parseKey(k), parseKey(Buffer.from(k, 'base64').toString('base64url')));
  assert.equal(parseKey(crypto.randomBytes(32).toString('hex'))!.length, 32);
  assert.equal(parseKey(''), null);
  assert.equal(parseKey(undefined), null);
  assert.throws(() => parseKey('short'), /太短/);
  // a long passphrase still works (hashed), so a hand-typed .env doesn't fail in a confusing way
  assert.equal(parseKey('this is a long enough passphrase')!.length, 32);
});
