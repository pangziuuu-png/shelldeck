import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Appearance, sniff } from '../appearance';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32, 2)]);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sd-bg-'));

test('sniff uses magic bytes, not the extension', () => {
  assert.equal(sniff(PNG), 'png');
  assert.equal(sniff(JPG), 'jpg');
  assert.equal(sniff(Buffer.from('RIFF0000WEBPxxxx')), 'webp');
  assert.equal(sniff(Buffer.from('<svg onload=alert(1)>')), null);
  assert.equal(sniff(Buffer.from('MZ\x90\x00')), null);
});

test('import copies the image, survives deleting the original, replaces the old one', () => {
  const d = tmp(), src = path.join(d, 'my pic.png');
  fs.writeFileSync(src, PNG);
  const a = new Appearance(path.join(d, 'data'));
  const n1 = a.importImage(src);
  assert.match(n1, /^bg-[0-9a-f]{12}\.png$/);
  fs.rmSync(src);
  const r = a.read(n1)!;
  assert.equal(r.mime, 'image/png');
  assert.ok(r.data.equals(PNG));
  // A renamed exe pretending to be a jpg is refused.
  const fake = path.join(d, 'x.jpg');
  fs.writeFileSync(fake, 'MZ\x90\x00not an image');
  assert.throws(() => a.importImage(fake), /不是支持的图片格式/);
  // Picking another image removes the previous copy.
  const src2 = path.join(d, 'b.jpg');
  fs.writeFileSync(src2, JPG);
  const n2 = a.importImage(src2);
  assert.equal(a.read(n1), null);
  assert.ok(a.read(n2));
  a.cleanup();
  assert.equal(a.read(n2), null);
});

test('read only accepts stored names (no path traversal)', () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'secret.png'), PNG);
  const a = new Appearance(path.join(d, 'data'));
  for (const bad of ['../secret.png', '..\\secret.png', 'C:\\Windows\\win.ini', 'bg-../../x.png', 'bg-0123456789ab.svg']) assert.equal(a.read(bad), null);
});

test('lock screen picture has its own slot: replacing or clearing one never touches the other', () => {
  const d = tmp(), p1 = path.join(d, 'a.png'), p2 = path.join(d, 'b.jpg');
  fs.writeFileSync(p1, PNG);
  fs.writeFileSync(p2, JPG);
  const a = new Appearance(path.join(d, 'data'));
  const bg = a.importImage(p1);
  const lk = a.importImage(p2, 'lk');
  assert.match(lk, /^lk-[0-9a-f]{12}\.jpg$/);
  assert.ok(a.read(bg) && a.read(lk));
  const lk2 = a.importImage(p1, 'lk');
  assert.equal(a.read(lk), null, 'old lock picture replaced');
  assert.ok(a.read(bg), 'workbench background kept');
  a.cleanup('', 'lk');
  assert.equal(a.read(lk2), null);
  assert.ok(a.read(bg));
  a.cleanup();
  assert.equal(a.read(bg), null);
});
