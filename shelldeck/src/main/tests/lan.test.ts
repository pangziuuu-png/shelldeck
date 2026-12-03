import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { createHash, randomBytes } from 'node:crypto';
import { Receiver, Sender, safeJoin, uniquePath, Offer } from '../lan';
import { Spake } from '../spake2';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const sha = (f: string) => createHash('sha256').update(fs.readFileSync(f)).digest('hex');
let nextPort = 47400 + Math.floor(Math.random() * 200);

/** Receiver that auto-decides offers and records events. */
function mkRecv(decide: (o: Offer) => boolean | undefined = () => true) {
  const ev = { offers: [] as Offer[], done: [] as any[], errors: [] as string[], stopped: [] as string[] };
  const r: Receiver = new Receiver({
    offer: (o) => { ev.offers.push(o); const d = decide(o); if (d !== undefined) setImmediate(() => r.decide(o.id, d)); },
    progress: () => undefined,
    done: (x) => ev.done.push(x),
    error: (e) => ev.errors.push(e.message),
    stopped: (s) => ev.stopped.push(s),
  });
  return { r, ev };
}

test('SPAKE2: same code agrees on keys, wrong code is rejected, bad element refused', () => {
  const a = new Spake('A', '123456'), b = new Spake('B', '123456');
  const ka = a.finish(b.msg), kb = b.finish(a.msg);
  assert.ok(ka.a2b.equals(kb.a2b) && ka.b2a.equals(kb.b2a));
  assert.ok(kb.verifyPeer(ka.myConfirm) && ka.verifyPeer(kb.myConfirm));
  const c = new Spake('A', '654321'), b2 = new Spake('B', '123456');
  assert.equal(b2.finish(c.msg).verifyPeer(c.finish(b2.msg).myConfirm), false);
  // Identity / out-of-range / small-subgroup elements are rejected.
  const one = Buffer.alloc(256); one[255] = 1;
  assert.throws(() => new Spake('A', '1').finish(one));
  assert.throws(() => new Spake('A', '1').finish(Buffer.alloc(256, 0xff)));
});

test('path safety: traversal and drive paths are refused; duplicates get (2)', () => {
  const root = tmp('lan-root-');
  for (const bad of ['../x', 'a/../../x', 'C:/Windows/x', 'a\\..\\..\\x', '', 'a/b:c']) assert.throws(() => safeJoin(root, bad), new RegExp('非法路径'), bad);
  assert.equal(safeJoin(root, 'a/b.txt'), path.join(root, 'a', 'b.txt'));
  fs.writeFileSync(path.join(root, 'x.txt'), '1');
  assert.equal(path.basename(uniquePath(path.join(root, 'x.txt'))), 'x(2).txt');
});

test('send a folder + big file end to end; structure kept, contents identical, no overwrite', async () => {
  const src = tmp('lan-src-'), dst = tmp('lan-dst-');
  fs.mkdirSync(path.join(src, 'certs', 'kafka'), { recursive: true });
  fs.writeFileSync(path.join(src, 'certs', 'ca.pem'), 'CA');
  fs.writeFileSync(path.join(src, 'certs', 'kafka', 'client.crt'), 'CRT');
  fs.writeFileSync(path.join(src, 'certs', 'empty.txt'), '');
  const big = path.join(src, 'deploy.bin');
  fs.writeFileSync(big, randomBytes(5 * 1024 * 1024 + 123)); // spans several 1 MiB chunks
  fs.writeFileSync(path.join(dst, 'deploy.bin'), 'existing');
  const { r, ev } = mkRecv();
  const port = nextPort++;
  await r.start(port, dst);
  const code = r.status().code;
  const res = await new Sender().send({ ip: '127.0.0.1', port, code, paths: [path.join(src, 'certs'), big] });
  assert.equal(res.files, 4);
  assert.equal(ev.offers[0].files.length, 4);
  assert.equal(fs.readFileSync(path.join(dst, 'certs', 'kafka', 'client.crt'), 'utf8'), 'CRT');
  assert.equal(fs.statSync(path.join(dst, 'certs', 'empty.txt')).size, 0);
  assert.equal(sha(path.join(dst, 'deploy(2).bin')), sha(big));
  assert.equal(fs.readFileSync(path.join(dst, 'deploy.bin'), 'utf8'), 'existing');
  assert.ok(!fs.readdirSync(dst).some((f) => f.endsWith('.part')));
  // The code rotated after use: the old one no longer works.
  assert.notEqual(r.status().code, code);
  await assert.rejects(new Sender().send({ ip: '127.0.0.1', port, code, paths: [big] }), /配对码不对/);
  r.stop();
});

test('wrong codes: counted, and the receiver stops after 5', async () => {
  const src = tmp('lan-src-'), dst = tmp('lan-dst-');
  fs.writeFileSync(path.join(src, 'a.txt'), 'a');
  const { r, ev } = mkRecv();
  const port = nextPort++;
  await r.start(port, dst);
  const good = r.status().code;
  const wrong = good === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) await assert.rejects(new Sender().send({ ip: '127.0.0.1', port, code: wrong, paths: [path.join(src, 'a.txt')] }));
  await new Promise((res) => setTimeout(res, 100));
  assert.equal(r.running, false);
  assert.match(ev.stopped[0], /连续错 5 次/);
  assert.equal(fs.readdirSync(dst).length, 0);
});

test('receiver rejects -> sender gets a clear error and nothing is written', async () => {
  const src = tmp('lan-src-'), dst = tmp('lan-dst-');
  fs.writeFileSync(path.join(src, 'a.txt'), 'a');
  const { r } = mkRecv(() => false);
  const port = nextPort++;
  await r.start(port, dst);
  await assert.rejects(new Sender().send({ ip: '127.0.0.1', port, code: r.status().code, paths: [path.join(src, 'a.txt')] }), /拒绝/);
  assert.equal(fs.readdirSync(dst).length, 0);
  r.stop();
});

test('a malicious sender cannot write outside the save folder', async () => {
  const dst = tmp('lan-dst-');
  const { r, ev } = mkRecv();
  const port = nextPort++;
  await r.start(port, dst);
  // Hand-rolled client: correct pairing, then an offer with a traversal path.
  const code = r.status().code;
  const sock = net.connect({ host: '127.0.0.1', port });
  await new Promise((res) => sock.once('connect', res));
  const sp = new Spake('A', code);
  const frame = (b: Buffer) => { const h = Buffer.alloc(4); h.writeUInt32BE(b.length); sock.write(Buffer.concat([h, b])); };
  const frames: Buffer[] = [];
  let buf: Buffer = Buffer.alloc(0);
  const waiters: ((b: Buffer) => void)[] = [];
  sock.on('data', (d: Buffer) => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32BE(0)) {
      const f = buf.subarray(4, 4 + buf.readUInt32BE(0)); buf = buf.subarray(4 + f.length);
      const w = waiters.shift(); if (w) w(f); else frames.push(f);
    }
  });
  const next = () => new Promise<Buffer>((res) => { const f = frames.shift(); if (f) res(f); else waiters.push(res); });
  frame(Buffer.concat([Buffer.from([1]), sp.msg]));
  const keys = sp.finish((await next()).subarray(1));
  frame(keys.myConfirm);
  assert.ok(keys.verifyPeer(await next()));
  // Encrypt an evil offer with the real session key.
  const { createCipheriv } = await import('node:crypto');
  const head = Buffer.from(JSON.stringify({ t: 'offer', from: {}, files: [{ rel: '../../evil.txt', size: 1 }] }));
  const hl = Buffer.alloc(4); hl.writeUInt32BE(head.length);
  const iv = Buffer.alloc(12);
  const c = createCipheriv('aes-256-gcm', keys.a2b, iv);
  const body = Buffer.concat([c.update(Buffer.concat([hl, head])), c.final()]);
  frame(Buffer.concat([iv, body, c.getAuthTag()]));
  await new Promise((res) => sock.once('close', res));
  assert.equal(ev.offers.length, 0, 'evil offer must never reach the user');
  assert.ok(ev.errors.some((e) => /非法路径/.test(e)), ev.errors.join());
  assert.ok(!fs.existsSync(path.join(dst, '..', '..', 'evil.txt')));
  r.stop();
});

test('connecting to a closed port gives an actionable message', async () => {
  const port = nextPort++;
  const src = tmp('lan-src-');
  fs.writeFileSync(path.join(src, 'a.txt'), 'a');
  await assert.rejects(new Sender().send({ ip: '127.0.0.1', port, code: '123456', paths: [path.join(src, 'a.txt')] }), /没开启接收|拒绝连接/);
});
