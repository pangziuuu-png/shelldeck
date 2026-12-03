import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { scanCertFiles, fingerprintPem, classifyFile } from '../certs';

// Fixtures are throwaway keys generated with openssl / ssh-keygen; they stay in src/.
const DIR = path.resolve(__dirname, '../../../src/main/tests/fixtures/certs');
const byName = (items: ReturnType<typeof scanCertFiles>) => new Map(items.map((i) => [i.name, i]));

test('folder scan: names are relative paths, types detected, junk skipped with a reason', () => {
  const m = byName(scanCertFiles([DIR], new Map()));
  assert.equal(m.get('ca.pem')?.kind, 'ca');
  assert.match(m.get('ca.pem')!.subject!, /test-root/);
  assert.ok(m.get('ca.pem')!.notAfter);
  assert.equal(m.get('kafka/client.crt')?.kind, 'client-cert');
  assert.equal(m.get('id_ed25519')?.kind, 'ssh-key');
  assert.equal(m.get('id_ed25519.pub')?.status, 'skip');
  assert.match(m.get('id_ed25519.pub')!.note!, /公钥/);
  assert.equal(m.get('README.txt')?.status, 'skip');
  assert.equal(m.get('keystore.jks')?.status, 'skip');
  assert.match(m.get('keystore.jks')!.note!, /JKS/);
});

test('private key pairs with its certificate and becomes a TLS client key', () => {
  const m = byName(scanCertFiles([DIR], new Map()));
  const k = m.get('kafka/client.key')!;
  assert.equal(k.status, 'ok');
  assert.equal(k.kind, 'client-key');
  // es/es-http.crt holds the same cert, but the one in the key's own folder wins.
  assert.equal(k.pairsWith, 'kafka/client.crt');
});

test('encrypted key asks for a passphrase instead of failing', () => {
  const m = byName(scanCertFiles([DIR], new Map()));
  assert.equal(m.get('enc.key')?.status, 'needPass');
  assert.equal(m.get('enc.key')?.kind, 'client-key');
});

test('identical content to a stored cert is flagged as duplicate', () => {
  const pem = fs.readFileSync(path.join(DIR, 'ca.pem'), 'utf8');
  const m = byName(scanCertFiles([DIR], new Map([[fingerprintPem(pem), '生产 / root.pem']])));
  assert.equal(m.get('ca.pem')?.duplicateOf, '生产 / root.pem');
  assert.equal(m.get('kafka/client.crt')?.duplicateOf, undefined);
});

test('fingerprint ignores CRLF and surrounding whitespace', () => {
  assert.equal(fingerprintPem('a\r\nb\r\n'), fingerprintPem('\na\nb'));
});

test('dropping single files keeps the plain file name', () => {
  const items = scanCertFiles([path.join(DIR, 'ca.pem')], new Map());
  assert.equal(items.length, 1);
  assert.equal(items[0].name, 'ca.pem');
});

test('classifyFile: oversized and binary files are skipped', () => {
  assert.equal(classifyFile('big.pem', 'x', 2 * 1024 * 1024).status, 'skip');
  assert.equal(classifyFile('x.pem', 'ab\u0000cd', 5).status, 'skip');
  assert.match(classifyFile('a.p12', '', 10).note!, /PKCS#12/);
});
