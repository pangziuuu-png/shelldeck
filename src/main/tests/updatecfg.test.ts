import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { UpdateSettings, chromiumFingerprint, normalizeServer, pemFingerprint, verifyDecision } from '../updatecfg';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sd-upd-'));
// A real self-signed cert (fixtures from the cert tests) for fingerprint checks.
const FIX = path.join(__dirname, '..', '..', '..', 'src', 'main', 'tests', 'fixtures', 'certs');
const anyPem = () => {
  for (const f of fs.readdirSync(FIX)) {
    const t = fs.readFileSync(path.join(FIX, f), 'utf8');
    if (t.includes('BEGIN CERTIFICATE')) { try { new crypto.X509Certificate(t); return t; } catch { /* next */ } }
  }
  throw new Error('no cert fixture');
};

test('server address normalization', () => {
  assert.equal(normalizeServer(' https://172.16.28.99:8443/ '), 'https://172.16.28.99:8443');
  assert.equal(normalizeServer('https://upd.example.com'), 'https://upd.example.com');
  assert.equal(normalizeServer(''), '');
  assert.throws(() => normalizeServer('http://172.16.28.99:8480'), /https/);
  assert.throws(() => normalizeServer('https://u:p@host'), /用户名/);
  assert.throws(() => normalizeServer('https://host/path'), /只填/);
  assert.throws(() => normalizeServer('not a url'), /格式/);
});

test('fingerprint formats: PEM and Chromium agree', () => {
  const pem = anyPem();
  const hex = pemFingerprint(pem);
  assert.match(hex, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  const raw = Buffer.from(hex.replace(/:/g, ''), 'hex').toString('base64');
  assert.equal(chromiumFingerprint(`sha256/${raw}`), hex);
  assert.equal(chromiumFingerprint('sha1/xxx'), '');
});

test('pinning only touches the configured host', () => {
  const pin = 'AB:'.repeat(31) + 'AB';
  const chromium = `sha256/${Buffer.from(pin.replace(/:/g, ''), 'hex').toString('base64')}`;
  assert.equal(verifyDecision('https://172.16.28.99:8443', [pin], '172.16.28.99', chromium), 0, 'pinned -> accept');
  assert.equal(verifyDecision('https://172.16.28.99:8443', [pin], '172.16.28.99', 'sha256/AAAA'), -3, 'other cert -> normal verification (self-signed fails)');
  assert.equal(verifyDecision('https://172.16.28.99:8443', [pin], 'evil.example.com', chromium), -3, 'other host -> untouched');
  assert.equal(verifyDecision('', [pin], '172.16.28.99', chromium), -3);
});

test('config sources: user > deploy file > builtin; device id stable; prefs', () => {
  const data = tmp(), res = tmp(), exe = tmp();
  fs.mkdirSync(path.join(res, 'update'));
  const pem = anyPem();
  fs.writeFileSync(path.join(res, 'update', 'server.pem'), pem);
  fs.writeFileSync(path.join(res, 'update', 'update.json'), JSON.stringify({ server: 'https://172.16.28.99:8443/', certFile: 'server.pem' }));
  const u = new UpdateSettings(data, res, exe);
  let c = u.load();
  assert.equal(c.source, 'builtin');
  assert.equal(c.server, 'https://172.16.28.99:8443');
  assert.deepEqual(c.pins, [pemFingerprint(pem)]);
  assert.match(c.deviceId, /^sd-[A-Za-z0-9_-]{20,}$/);
  const id = c.deviceId;
  assert.equal(new UpdateSettings(data, res, exe).load().deviceId, id, 'device id persists');
  // Deploy file next to the exe overrides the built-in default.
  fs.writeFileSync(path.join(exe, 'shelldeck.config.json'), JSON.stringify({ server: 'https://10.20.1.8:8443', fingerprint: 'aa:bb' }));
  c = u.load();
  assert.deepEqual([c.source, c.server, c.pins], ['deploy', 'https://10.20.1.8:8443', ['AA:BB']]);
  // User choice overrides both; '' turns updates off; reset goes back.
  u.setServer('https://upd.example.com', []);
  c = u.load();
  assert.deepEqual([c.source, c.server, c.pins], ['user', 'https://upd.example.com', []]);
  u.setServer('', []);
  assert.deepEqual([u.load().source, u.load().server], ['none', '']);
  u.resetServer();
  assert.equal(u.load().source, 'deploy');
  assert.throws(() => u.setServer('http://x', []), /https/);
  // Prefs.
  assert.equal(c.channel, 'stable');
  assert.equal(c.autoCheck, true);
  u.setPrefs({ channel: 'beta', autoCheck: false, skipped: '0.23.0' });
  c = u.load();
  assert.deepEqual([c.channel, c.autoCheck, c.skipped], ['beta', false, '0.23.0']);
  u.setPrefs({ skipped: null });
  assert.equal(u.load().skipped, undefined);
  assert.equal(u.load().deviceId, id);
});

test('broken or missing builtin config means updates are simply off', () => {
  const data = tmp(), res = tmp(), exe = tmp();
  assert.deepEqual([new UpdateSettings(data, res, exe).load().source, new UpdateSettings(data, res, exe).load().server], ['none', '']);
  fs.mkdirSync(path.join(res, 'update'));
  fs.writeFileSync(path.join(res, 'update', 'update.json'), '{not json');
  assert.equal(new UpdateSettings(data, res, exe).load().server, '');
  fs.writeFileSync(path.join(res, 'update', 'update.json'), JSON.stringify({ server: 'http://insecure' }));
  assert.equal(new UpdateSettings(data, res, exe).load().server, '');
});
