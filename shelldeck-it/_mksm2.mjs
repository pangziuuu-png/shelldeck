// Build REAL test certificates for the cert parser, with Node's OpenSSL 3.5 (it has SM2/SM3):
//   sm2-ca.pem      self-signed SM2 root (SM3withSM2)
//   sm2-leaf.pem    SM2 leaf signed by that root, SAN = DNS + IP
//   rsa-leaf.pem    ordinary RSA cert via X509 path (control case)
// The SM2 signature is made with crypto.sign(null, tbs, sm2key) - real SM2 over SM3, as GM/T 0003
// with the default user ID. Only used as test fixtures; nothing secret.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), '..', 'shelldeck');
const asn1 = require(path.join(ROOT, 'node_modules', 'asn1js'));
const pkijs = require(path.join(ROOT, 'node_modules', 'pkijs'));
const OUT = path.join(ROOT, 'src', 'main', 'tests', 'fixtures', 'certs2');
fs.mkdirSync(OUT, { recursive: true });

const OID = { SM2: '1.2.156.10197.1.301', SM3withSM2: '1.2.156.10197.1.501', ecPublicKey: '1.2.840.10045.2.1', CN: '2.5.4.3', O: '2.5.4.10', C: '2.5.4.6', SAN: '2.5.29.17', BC: '2.5.29.19', KU: '2.5.29.15' };

const name = (parts) => new pkijs.RelativeDistinguishedNames({
  typesAndValues: parts.map(([t, v]) => new pkijs.AttributeTypeAndValue({ type: t, value: t === OID.C ? new asn1.PrintableString({ value: v }) : new asn1.Utf8String({ value: v }) })),
});

function spkiOf(keyObj) {
  const der = keyObj.export({ type: 'spki', format: 'der' });
  const a = asn1.fromBER(new Uint8Array(der).buffer);
  return new pkijs.PublicKeyInfo({ schema: a.result });
}

function build({ serial, subject, issuer, pub, signKey, days, san, ca }) {
  const cert = new pkijs.Certificate();
  cert.version = 2;
  cert.serialNumber = new asn1.Integer({ value: serial });
  cert.issuer = name(issuer);
  cert.subject = name(subject);
  const now = new Date();
  cert.notBefore.value = new Date(now.getTime() - 86400000);
  cert.notAfter.value = new Date(now.getTime() + days * 86400000);
  cert.subjectPublicKeyInfo = spkiOf(pub);
  cert.extensions = [];
  cert.extensions.push(new pkijs.Extension({ extnID: OID.BC, critical: true, extnValue: new pkijs.BasicConstraints({ cA: !!ca }).toSchema().toBER(false), parsedValue: new pkijs.BasicConstraints({ cA: !!ca }) }));
  if (san) {
    const gn = new pkijs.GeneralNames({ names: san.map(([t, v]) => (t === 'dns' ? new pkijs.GeneralName({ type: 2, value: v }) : new pkijs.GeneralName({ type: 7, value: new asn1.OctetString({ valueHex: Uint8Array.from(v.split('.').map(Number)).buffer }) }))) });
    cert.extensions.push(new pkijs.Extension({ extnID: OID.SAN, critical: false, extnValue: gn.toSchema().toBER(false) }));
  }
  const algo = new pkijs.AlgorithmIdentifier({ algorithmId: OID.SM3withSM2 });
  cert.signature = algo;
  cert.signatureAlgorithm = algo;
  const tbs = cert.encodeTBS().toBER(false);
  const sig = crypto.sign(null, Buffer.from(tbs), signKey); // SM2 key -> SM2 signature over SM3
  cert.signatureValue = new asn1.BitString({ valueHex: new Uint8Array(sig).buffer });
  const der = Buffer.from(cert.toSchema(true).toBER(false));
  return `-----BEGIN CERTIFICATE-----\n${der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;
}

const ca = crypto.generateKeyPairSync('ec', { namedCurve: 'SM2' });
const leaf = crypto.generateKeyPairSync('ec', { namedCurve: 'SM2' });
const caPem = build({ serial: 1, subject: [[OID.C, 'CN'], [OID.O, 'ShellDeck Test CA'], [OID.CN, 'ShellDeck SM2 Test Root']], issuer: [[OID.C, 'CN'], [OID.O, 'ShellDeck Test CA'], [OID.CN, 'ShellDeck SM2 Test Root']], pub: ca.publicKey, signKey: ca.privateKey, days: 3650, ca: true });
const leafPem = build({ serial: 0x3af1097c, subject: [[OID.C, 'CN'], [OID.O, '某市智慧园区运营有限公司'], [OID.CN, '*.smartpark.test']], issuer: [[OID.C, 'CN'], [OID.O, 'ShellDeck Test CA'], [OID.CN, 'ShellDeck SM2 Test Root']], pub: leaf.publicKey, signKey: ca.privateKey, days: 23, san: [['dns', '*.smartpark.test'], ['dns', 'smartpark.test'], ['ip', '10.8.1.21']] });
fs.writeFileSync(path.join(OUT, 'sm2-ca.pem'), caPem);
fs.writeFileSync(path.join(OUT, 'sm2-leaf.pem'), leafPem);
fs.writeFileSync(path.join(OUT, 'sm2-chain.pem'), leafPem + caPem);
// Prove the SM2 leaf signature verifies with the CA public key (so the fixture is genuinely valid).
const leafCert = pkijs.Certificate.fromBER(Buffer.from(leafPem.replace(/-----[^-]+-----|\s/g, ''), 'base64'));
const ok = crypto.verify(null, Buffer.from(leafCert.encodeTBS().toBER(false)), ca.publicKey, Buffer.from(leafCert.signatureValue.valueBlock.valueHexView));
console.log('sm2 leaf signature verifies with CA key:', ok);
