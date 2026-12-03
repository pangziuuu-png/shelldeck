import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseCertificates, coversHost, splitCerts } from '../certparse';

const FIX = path.resolve(__dirname, '../../../src/main/tests/fixtures');
const read = (f: string) => fs.readFileSync(path.join(FIX, f), 'utf8');
// Fixtures were made on 2026-11-27; pin "now" so the tests don't rot.
const NOW = Date.parse('2026-11-27T12:00:00Z');

test('SM2 leaf: names, SAN, algorithms, 国密 flag', () => {
  const r = parseCertificates(read('certs2/sm2-leaf.pem'), NOW);
  assert.equal(r.certs.length, 1);
  const c = r.certs[0];
  assert.equal(c.subjectCN, '*.smartpark.test');
  assert.match(c.subject, /O=某市智慧园区运营有限公司/);
  assert.equal(c.keyAlg, 'SM2');
  assert.equal(c.sigAlg, 'SM3withSM2');
  assert.equal(c.gm, true);
  assert.equal(c.isCA, false);
  assert.deepEqual(c.san.dns, ['*.smartpark.test', 'smartpark.test']);
  assert.deepEqual(c.san.ip, ['10.8.1.21']);
  assert.ok(c.daysLeft > 15 && c.daysLeft < 30, String(c.daysLeft));
  assert.ok(r.warnings.some((w) => /天过期/.test(w)));
  assert.equal(r.chain[0].parent, null);
});

test('SM2 chain: order found, signature reported as not checked', () => {
  const r = parseCertificates(read('certs2/sm2-chain.pem'), NOW);
  assert.equal(r.certs.length, 2);
  assert.equal(r.certs[1].isCA, true);
  assert.equal(r.chain[0].parent, 1);
  assert.equal(r.chain[0].verified, null);
  assert.match(r.chain[0].note, /国密/);
  assert.match(r.chain[1].note, /根证书/);
});

test('RSA/ECC cert: algorithm and self-signature verified', () => {
  const r = parseCertificates(read('certs/ca.pem'), NOW);
  const c = r.certs[0];
  assert.equal(c.gm, false);
  assert.match(c.keyAlg, /^(RSA \d+|EC P-\d+)$/);
  assert.match(c.sigAlg, /with/);
  assert.equal(r.chain[0].verified, true);
});

test('DER and bare base64 input', () => {
  const der = splitCerts(read('certs2/sm2-ca.pem'))[0];
  assert.equal(parseCertificates(der, NOW).certs[0].isCA, true);
  const b64 = Buffer.from(der).toString('base64');
  assert.equal(parseCertificates(b64, NOW).certs.length, 1);
  assert.throws(() => parseCertificates('hello', NOW), /没找到证书/);
});

test('PKCS#7 (.p7b): DER and PEM forms yield both certificates', () => {
  const der = Uint8Array.from(fs.readFileSync(path.join(FIX, 'certs2/sm2-chain.p7b')));
  assert.deepEqual(parseCertificates(der, NOW).certs.map((c) => c.isCA).sort(), [false, true]);
  assert.equal(parseCertificates(read('certs2/sm2-chain-p7.pem'), NOW).certs.length, 2);
});

test('coversHost: wildcard is one label, IP exact', () => {
  const c = parseCertificates(read('certs2/sm2-leaf.pem'), NOW).certs[0];
  assert.equal(coversHost(c, 'api.smartpark.test'), true);
  assert.equal(coversHost(c, 'smartpark.test'), true);
  assert.equal(coversHost(c, 'a.b.smartpark.test'), false);
  assert.equal(coversHost(c, '10.8.1.21'), true);
  assert.equal(coversHost(c, '10.8.1.22'), false);
});
