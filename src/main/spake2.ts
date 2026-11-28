import { createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual, getDiffieHellman } from 'node:crypto';

/**
 * SPAKE2 over the RFC 3526 2048-bit MODP group (prime-order subgroup of quadratic residues).
 *
 * Why: the pairing code is only 6 digits. Using it as a key (or HMAC-ing with it) would let a
 * network eavesdropper brute-force all 10^6 codes offline. With SPAKE2 an attacker gets one guess
 * per live connection attempt, and the receiver stops after 5 failures.
 *
 * Roles: A = sender (connects), B = receiver (listens).
 *   X = g^x * M^w  (A),  Y = g^y * N^w  (B),  K = (Y / N^w)^x = (X / M^w)^y
 * M and N are fixed group elements with unknown discrete logs (hashed into the group).
 */

const P = BigInt('0x' + getDiffieHellman('modp14').getPrime('hex'));
const Q = (P - 1n) / 2n;
const G = 2n;
const LEN = 256; // bytes per group element
const CTX = 'ShellDeck LAN pairing v1';

function modPow(b: bigint, e: bigint): bigint {
  let r = 1n;
  b %= P;
  while (e > 0n) {
    if (e & 1n) r = (r * b) % P;
    b = (b * b) % P;
    e >>= 1n;
  }
  return r;
}

function toBuf(n: bigint): Buffer {
  const hex = n.toString(16).padStart(LEN * 2, '0');
  return Buffer.from(hex, 'hex');
}
function fromBuf(b: Buffer): bigint {
  return BigInt('0x' + (b.toString('hex') || '0'));
}

/** Hash arbitrary input to a big integer with enough extra bits that reducing mod n is unbiased. */
function hashInt(label: string, data: Buffer, mod: bigint): bigint {
  const parts: Buffer[] = [];
  for (let i = 0; i < 5; i++) parts.push(createHash('sha512').update(`${CTX}|${label}|${i}|`).update(data).digest());
  return fromBuf(Buffer.concat(parts)) % mod; // 2560 bits -> mod a 2048-bit number
}

/** A group element with unknown discrete log: square of a hashed value (lands in the QR subgroup). */
function hashToGroup(label: string): bigint {
  const h = hashInt(label, Buffer.alloc(0), P);
  const e = (h * h) % P;
  if (e <= 1n) throw new Error('bad group element');
  return e;
}

const M = hashToGroup('M');
const N = hashToGroup('N');

/** Valid peer message: in range and in the prime-order subgroup (blocks small-subgroup attacks). */
function checkElement(e: bigint) {
  if (e <= 1n || e >= P - 1n || modPow(e, Q) !== 1n) throw new Error('配对数据无效');
}

function scalarOf(code: string): bigint {
  return hashInt('w', Buffer.from(code.normalize('NFC'), 'utf8'), Q);
}
function randomScalar(): bigint {
  // 2560 random bits reduced mod q: uniform enough, never 0 in practice; guard anyway.
  for (;;) {
    const s = fromBuf(randomBytes(320)) % Q;
    if (s > 0n) return s;
  }
}

function lp(...parts: Buffer[]): Buffer {
  // Length-prefixed concatenation so field boundaries can't be shifted.
  return Buffer.concat(parts.flatMap((p) => { const l = Buffer.alloc(8); l.writeBigUInt64BE(BigInt(p.length)); return [l, p]; }));
}

export interface SessionKeys {
  /** AES-256 key for A→B and B→A traffic. */
  a2b: Buffer;
  b2a: Buffer;
  /** Key-confirmation MAC this side sends. */
  myConfirm: Buffer;
  /** Check the peer's key-confirmation MAC (constant time). */
  verifyPeer(mac: Buffer): boolean;
}

export class Spake {
  private readonly w: bigint;
  private readonly s = randomScalar();
  /** Message to send to the peer. */
  readonly msg: Buffer;

  constructor(readonly role: 'A' | 'B', code: string) {
    this.w = scalarOf(code);
    const T = role === 'A' ? M : N;
    this.msg = toBuf((modPow(G, this.s) * modPow(T, this.w)) % P);
  }

  /** Combine with the peer's message. Throws on a malformed peer message. */
  finish(peerMsg: Buffer): SessionKeys {
    if (peerMsg.length !== LEN) throw new Error('配对数据长度不对');
    const peer = fromBuf(peerMsg);
    checkElement(peer);
    const other = this.role === 'A' ? N : M;
    // peer / other^w  ==  peer * other^(q - w)  (other has order q)
    const unmasked = (peer * modPow(other, Q - this.w)) % P;
    const K = modPow(unmasked, this.s);
    if (K <= 1n) throw new Error('配对失败');
    const [X, Y] = this.role === 'A' ? [this.msg, peerMsg] : [peerMsg, this.msg];
    const tt = lp(Buffer.from(CTX), Buffer.from('A'), Buffer.from('B'), X, Y, toBuf(K), toBuf(this.w));
    const okm = Buffer.from(hkdfSync('sha256', tt, Buffer.alloc(0), CTX, 128));
    const a2b = okm.subarray(0, 32), b2a = okm.subarray(32, 64);
    const kcA = okm.subarray(64, 96), kcB = okm.subarray(96, 128);
    const th = createHash('sha256').update(tt).digest();
    const macA = createHmac('sha256', kcA).update(th).digest();
    const macB = createHmac('sha256', kcB).update(th).digest();
    const mine = this.role === 'A' ? macA : macB;
    const theirs = this.role === 'A' ? macB : macA;
    return {
      a2b, b2a,
      myConfirm: mine,
      verifyPeer: (mac) => mac.length === theirs.length && timingSafeEqual(mac, theirs),
    };
  }
}
