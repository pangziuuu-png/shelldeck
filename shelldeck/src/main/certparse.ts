import { X509Certificate, createHash } from 'node:crypto';

/**
 * 证书解析 (design/v29-tools2.html 图 4). PEM / DER, single certificates or chains.
 *
 * Node's X509Certificate (BoringSSL inside Electron) parses SM2 certificates' subject, issuer,
 * validity, SAN, CA flag and fingerprints fine; only `publicKey` fails for SM2 (no SM2 in BoringSSL).
 * So the key / signature algorithm names come from a minimal DER walk of the certificate instead,
 * and no extra library is needed. Signatures are checked (issuer -> subject) where the runtime can
 * verify them; SM2 signatures are reported as "not checked" rather than guessed.
 */

import type { CertSummary, ChainLink, ParseResult } from './certhost';
export type { CertSummary, ChainLink, ParseResult } from './certhost';

const OIDS: Record<string, string> = {
  '1.2.840.113549.1.1.1': 'RSA', '1.2.840.10045.2.1': 'EC', '1.3.101.112': 'Ed25519', '1.3.101.110': 'X25519',
  '1.2.156.10197.1.301': 'SM2',
  '1.2.840.113549.1.1.5': 'SHA1withRSA', '1.2.840.113549.1.1.11': 'SHA256withRSA', '1.2.840.113549.1.1.12': 'SHA384withRSA', '1.2.840.113549.1.1.13': 'SHA512withRSA', '1.2.840.113549.1.1.10': 'RSASSA-PSS',
  '1.2.840.10045.4.3.2': 'SHA256withECDSA', '1.2.840.10045.4.3.3': 'SHA384withECDSA', '1.2.840.10045.4.3.4': 'SHA512withECDSA', '1.2.840.10045.4.1': 'SHA1withECDSA',
  '1.2.156.10197.1.501': 'SM3withSM2',
  '1.2.840.10045.3.1.7': 'P-256', '1.3.132.0.34': 'P-384', '1.3.132.0.35': 'P-521',
};

// ---------------------------------------------------------------- minimal DER reader
interface Tlv { tag: number; start: number; len: number; hdr: number }
function tlv(b: Uint8Array, at: number): Tlv {
  const tag = b[at];
  let len = b[at + 1];
  let hdr = 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n < 1 || n > 4) throw new Error('DER 长度字段不支持');
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + b[at + 2 + i];
    hdr = 2 + n;
  }
  if (at + hdr + len > b.length) throw new Error('DER 数据被截断');
  return { tag, start: at, len, hdr };
}
const kids = (b: Uint8Array, t: Tlv): Tlv[] => {
  const out: Tlv[] = [];
  for (let p = t.start + t.hdr, end = t.start + t.hdr + t.len; p < end;) { const c = tlv(b, p); out.push(c); p = c.start + c.hdr + c.len; }
  return out;
};
function oidOf(b: Uint8Array, t: Tlv): string {
  const v = b.subarray(t.start + t.hdr, t.start + t.hdr + t.len);
  const parts = [Math.floor(v[0] / 40), v[0] % 40];
  let n = 0;
  for (let i = 1; i < v.length; i++) { n = n * 128 + (v[i] & 0x7f); if (!(v[i] & 0x80)) { parts.push(n); n = 0; } }
  return parts.join('.');
}

/** Signature algorithm + public key algorithm (+ curve / RSA size) straight from the DER. */
function algorithms(der: Uint8Array): { sig: string; key: string; curve?: string; rsaBits?: number } {
  const cert = tlv(der, 0);
  const [tbs, sigAlg] = kids(der, cert);
  const sig = OIDS[oidOf(der, kids(der, sigAlg)[0])] ?? oidOf(der, kids(der, sigAlg)[0]);
  // TBSCertificate: [0] version (optional), serial, signature, issuer, validity, subject, spki, ...
  const t = kids(der, tbs);
  const off = t[0].tag === 0xa0 ? 1 : 0;
  const spki = t[off + 5];
  const [algo, bits] = kids(der, spki);
  const algoKids = kids(der, algo);
  const keyOid = oidOf(der, algoKids[0]);
  let key = OIDS[keyOid] ?? keyOid;
  let curve: string | undefined;
  if (algoKids[1]?.tag === 0x06) {
    const c = oidOf(der, algoKids[1]);
    curve = OIDS[c] ?? c;
    // An EC key on the SM2 curve is an SM2 key (that's how most CAs encode it).
    if (c === '1.2.156.10197.1.301') key = 'SM2';
  }
  let rsaBits: number | undefined;
  if (key === 'RSA') {
    // BIT STRING -> SEQUENCE { modulus INTEGER, exponent }
    const inner = tlv(der, bits.start + bits.hdr + 1);
    const mod = kids(der, inner)[0];
    let lead = 0;
    while (der[mod.start + mod.hdr + lead] === 0) lead++;
    rsaBits = (mod.len - lead) * 8;
  }
  return { sig, key, curve, rsaBits };
}

// ---------------------------------------------------------------- input
const PEM_RE = /-----BEGIN (?:X509 |TRUSTED )?CERTIFICATE-----([\s\S]*?)-----END (?:X509 |TRUSTED )?CERTIFICATE-----/g;

const P7_RE = /-----BEGIN PKCS7-----([\s\S]*?)-----END PKCS7-----/g;
const P7_SIGNED = '1.2.840.113549.1.7.2';

/** Certificates inside a PKCS#7 (.p7b) SignedData, or null when `der` isn't one. */
function p7Certs(der: Uint8Array): Uint8Array[] | null {
  try {
    const ci = kids(der, tlv(der, 0));
    if (ci[0]?.tag !== 0x06 || oidOf(der, ci[0]) !== P7_SIGNED || ci[1]?.tag !== 0xa0) return null;
    const sd = kids(der, kids(der, ci[1])[0]);
    const set = sd.find((x) => x.tag === 0xa0); // certificates [0] IMPLICIT SET OF Certificate
    return set ? kids(der, set).map((c) => der.slice(c.start, c.start + c.hdr + c.len)) : [];
  } catch { return null; }
}
const fromDer = (der: Uint8Array) => p7Certs(der) ?? (der[0] === 0x30 ? [der] : []);

/** Every certificate in the input: PEM blocks, PKCS#7, a bare base64 blob, or raw DER bytes. */
export function splitCerts(input: string | Uint8Array): Uint8Array[] {
  if (typeof input !== 'string') {
    const head = new TextDecoder().decode(input.subarray(0, 64));
    if (head.includes('-----BEGIN')) return splitCerts(new TextDecoder().decode(input));
    return fromDer(input);
  }
  const b64der = (s: string) => Uint8Array.from(Buffer.from(s.replace(/\s+/g, ''), 'base64'));
  const out: Uint8Array[] = [];
  for (const m of input.matchAll(PEM_RE)) out.push(b64der(m[1]));
  for (const m of input.matchAll(P7_RE)) out.push(...(p7Certs(b64der(m[1])) ?? []));
  if (out.length) return out;
  const b64 = input.replace(/\s+/g, '');
  if (/^[A-Za-z0-9+/=]{100,}$/.test(b64)) return fromDer(b64der(b64));
  return [];
}

const toPem = (der: Uint8Array) => `-----BEGIN CERTIFICATE-----\n${Buffer.from(der).toString('base64').match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----\n`;
const cnOf = (dn: string) => (/(?:^|[\n+,] *)CN=([^\n+,]+)/.exec(dn)?.[1] ?? dn.split('\n')[0]).trim();
/** Node prints multi-RDN names with "+" and newlines; normalise to "C=CN, O=…, CN=…". */
const flatDn = (dn: string) => dn.split(/\n| \+ /).map((s) => s.trim()).filter(Boolean).join(', ');

function parseSan(s: string | undefined) {
  const out = { dns: [] as string[], ip: [] as string[], other: [] as string[] };
  if (!s) return out;
  for (const part of s.split(/,\s*/)) {
    const [k, ...v] = part.split(':');
    const val = v.join(':').trim();
    if (k === 'DNS') out.dns.push(val);
    else if (k === 'IP Address') out.ip.push(val);
    else if (part.trim()) out.other.push(part.trim());
  }
  return out;
}

const KU_BITS = ['数字签名', '不可否认', '密钥加密', '数据加密', '密钥协商', '签发证书', '签发吊销列表', '仅加密', '仅解密'];

export function parseCertificates(input: string | Uint8Array, now = Date.now()): ParseResult {
  const ders = splitCerts(input);
  if (!ders.length) throw new Error('没找到证书：请粘贴 -----BEGIN CERTIFICATE----- 开头的内容，或者拖入 .crt / .cer / .pem 文件');
  const warnings: string[] = [];
  const xs: X509Certificate[] = [];
  const certs: CertSummary[] = ders.map((der, index) => {
    let x: X509Certificate;
    try { x = new X509Certificate(Buffer.from(der)); } catch (e: any) { throw new Error(`第 ${index + 1} 张证书解析失败：${e.message}`); }
    xs.push(x);
    const alg = (() => { try { return algorithms(der); } catch { return { sig: '未知', key: '未知' } as ReturnType<typeof algorithms>; } })();
    const keyAlg = alg.key === 'RSA' && alg.rsaBits ? `RSA ${alg.rsaBits}` : alg.key === 'EC' && alg.curve ? `EC ${alg.curve}` : alg.key;
    const nb = Date.parse(x.validFrom), na = Date.parse(x.validTo);
    // keyUsage / extKeyUsage aren't exposed by X509Certificate; read them from the extensions.
    const ku = (() => { try { return keyUsage(der); } catch { return undefined; } })();
    const eku = (() => { try { return extUsage(der); } catch { return undefined; } })();
    return {
      index,
      subject: flatDn(x.subject), issuer: flatDn(x.issuer),
      subjectCN: cnOf(x.subject), issuerCN: cnOf(x.issuer),
      notBefore: new Date(nb).toISOString(), notAfter: new Date(na).toISOString(),
      daysLeft: Math.floor((na - now) / 86400000), expired: na < now, notYetValid: nb > now,
      isCA: x.ca, selfSigned: x.subject === x.issuer,
      serial: x.serialNumber.toLowerCase().replace(/^(00)+(?=.)/, '').match(/.{1,2}/g)!.join(':'),
      sha256: x.fingerprint256, sha1: createHash('sha1').update(der).digest('hex').toUpperCase().match(/.{2}/g)!.join(':'),
      keyAlg, sigAlg: alg.sig, gm: alg.key === 'SM2' || alg.sig === 'SM3withSM2',
      san: parseSan(x.subjectAltName),
      ...(ku ? { keyUsage: ku } : {}),
      ...(eku ? { extUsage: eku } : {}),
      pem: toPem(der),
    };
  });

  // Chain: for each certificate find the one in the input that issued it.
  const chain: ChainLink[] = certs.map((c, i) => {
    if (c.selfSigned) {
      const v = verify(xs[i], xs[i], c.gm);
      return { child: i, parent: null, verified: v, note: v === false ? '自签名，但签名对不上' : '自签名（根证书）' };
    }
    const p = xs.findIndex((x, j) => j !== i && xs[i].checkIssued(x));
    if (p < 0) return { child: i, parent: null, verified: null, note: '链里没有它的上级证书' };
    const v = verify(xs[i], xs[p], c.gm);
    return { child: i, parent: p, verified: v, note: v === true ? `由 ${p + 1} 签发 ✓` : v === false ? `声称由 ${p + 1} 签发，但签名对不上` : `由 ${p + 1} 签发（国密签名本工具暂不校验）` };
  });
  for (const c of certs) {
    if (c.expired) warnings.push(`「${c.subjectCN}」已经过期 ${-c.daysLeft} 天`);
    else if (c.daysLeft <= 30) warnings.push(`「${c.subjectCN}」还有 ${c.daysLeft} 天过期`);
    if (c.notYetValid) warnings.push(`「${c.subjectCN}」还没到生效时间`);
    if (/SHA1with/.test(c.sigAlg) && !c.selfSigned) warnings.push(`「${c.subjectCN}」用的是 SHA-1 签名，现在的浏览器和客户端不再信任`);
    if (/^RSA (512|768|1024)$/.test(c.keyAlg)) warnings.push(`「${c.subjectCN}」的 RSA 密钥太短（${c.keyAlg}）`);
  }
  return { certs, chain, warnings };
}

/** true / false when checkable, null for SM2 (no SM2 in Electron's crypto: never guess). */
function verify(child: X509Certificate, parent: X509Certificate, gm: boolean): boolean | null {
  if (gm) return null;
  try { return child.verify(parent.publicKey); } catch { return null; }
}

/** The DER value inside the OCTET STRING of extension `oid`, if present. */
function extension(der: Uint8Array, oid: string): Tlv | undefined {
  const tbs = kids(der, tlv(der, 0))[0];
  const ext = kids(der, tbs).find((x) => x.tag === 0xa3);
  if (!ext) return undefined;
  for (const e of kids(der, kids(der, ext)[0])) {
    const parts = kids(der, e);
    if (oidOf(der, parts[0]) !== oid) continue;
    const oct = parts[parts.length - 1];
    return tlv(der, oct.start + oct.hdr);
  }
  return undefined;
}

/** Key usage bits from the 2.5.29.15 extension, if present. */
function keyUsage(der: Uint8Array): string[] | undefined {
  const bs = extension(der, '2.5.29.15');
  if (!bs) return undefined;
  const bytes = der.subarray(bs.start + bs.hdr + 1, bs.start + bs.hdr + bs.len);
  const out: string[] = [];
  for (let i = 0; i < 9; i++) if (bytes[i >> 3] & (0x80 >> (i & 7))) out.push(KU_BITS[i]);
  return out;
}

const EKU: Record<string, string> = {
  '1.3.6.1.5.5.7.3.1': '服务器认证（TLS Web Server）', '1.3.6.1.5.5.7.3.2': '客户端认证（TLS Web Client）',
  '1.3.6.1.5.5.7.3.3': '代码签名', '1.3.6.1.5.5.7.3.4': '邮件保护', '1.3.6.1.5.5.7.3.8': '时间戳', '1.3.6.1.5.5.7.3.9': 'OCSP 签名',
};
function extUsage(der: Uint8Array): string[] | undefined {
  const seq = extension(der, '2.5.29.37');
  if (!seq) return undefined;
  return kids(der, seq).map((o) => { const id = oidOf(der, o); return EKU[id] ?? id; });
}

export { coversHost } from './certhost';
