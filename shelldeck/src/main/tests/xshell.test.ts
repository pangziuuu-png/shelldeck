import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decodeText, parseXsh, scanXshell } from '../xshell';

const SAMPLE = [
  '[SessionInfo]',
  'Version=7.0',
  '[CONNECTION]',
  'Host=10.20.1.11',
  'Port=2222',
  'Protocol=SSH',
  '[CONNECTION:AUTHENTICATION]',
  'UserName=deploy',
  'Password=c2VjcmV0LWVuY3J5cHRlZA==',
  'UserKey=id_rsa_prod',
].join('\r\n');

const utf16 = (s: string) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(s, 'utf16le')]);

test('decodeText handles UTF-16LE BOM, UTF-8 BOM, no BOM', () => {
  assert.equal(decodeText(utf16('Host=a')), 'Host=a');
  assert.equal(decodeText(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('Host=中')])), 'Host=中');
  assert.equal(decodeText(Buffer.from('Host=b', 'utf16le')), 'Host=b');
  assert.equal(decodeText(Buffer.from('Host=c')), 'Host=c');
});

test('parseXsh reads host/port/user and never returns the password', () => {
  const s = parseXsh(SAMPLE, 'web-01', '', 'x.xsh');
  assert.equal(s.host, '10.20.1.11');
  assert.equal(s.port, 2222);
  assert.equal(s.username, 'deploy');
  assert.equal(s.auth, 'key');
  assert.equal(s.keyName, 'id_rsa_prod');
  assert.equal(s.hadPassword, true);
  assert.equal(s.skip, undefined);
  assert.ok(!JSON.stringify(s).includes('c2VjcmV0'), 'encrypted password must not leak into the result');
});

test('parseXsh is case-insensitive and defaults port to 22', () => {
  const s = parseXsh('[connection]\nhost=h\n[connection:authentication]\nusername=u\n', 'n', '', 'f');
  assert.equal(s.host, 'h');
  assert.equal(s.port, 22);
  assert.ok(s.missing.some((m) => m.startsWith('端口')));
});

test('parseXsh skips non-SSH protocols and sessions without a host', () => {
  assert.match(parseXsh('[CONNECTION]\nHost=h\nProtocol=TELNET\n', 'n', '', 'f').skip!, /TELNET/);
  assert.ok(parseXsh('[CONNECTION]\nPort=22\n', 'n', '', 'f').skip);
});

test('scanXshell maps subfolders to groups', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xsh-'));
  fs.mkdirSync(path.join(root, '智慧园区', '生产'), { recursive: true });
  fs.writeFileSync(path.join(root, 'local.xsh'), utf16(SAMPLE));
  fs.writeFileSync(path.join(root, '智慧园区', '生产', 'app-01.xsh'), utf16(SAMPLE));
  fs.writeFileSync(path.join(root, 'notes.txt'), 'ignore me');
  const r = scanXshell(root).sort((a, b) => a.name.localeCompare(b.name));
  assert.equal(r.length, 2);
  assert.deepEqual(r.map((x) => [x.group, x.name]), [['智慧园区/生产', 'app-01'], ['', 'local']]);
});
