/** Pure (no Node APIs), shared with the renderer: does a certificate cover a host name or IP? */
export interface CertSummary {
  index: number;
  subject: string;
  issuer: string;
  subjectCN: string;
  issuerCN: string;
  notBefore: string;
  notAfter: string;
  daysLeft: number;
  expired: boolean;
  notYetValid: boolean;
  isCA: boolean;
  selfSigned: boolean;
  serial: string;
  sha256: string;
  sha1: string;
  keyAlg: string;      // 'RSA 2048' / 'EC P-256' / 'SM2' / OID
  sigAlg: string;      // 'SHA256withRSA' / 'SM3withSM2' / ...
  gm: boolean;         // 国密 (SM2 key or SM2 signature)
  san: { dns: string[]; ip: string[]; other: string[] };
  keyUsage?: string[];
  extUsage?: string[];
  pem: string;
}

export interface ChainLink { child: number; parent: number | null; verified: boolean | null; note: string }
export interface ParseResult { certs: CertSummary[]; chain: ChainLink[]; warnings: string[] }
export interface HostNames { subjectCN: string; san: { dns: string[]; ip: string[] } }

/** Wildcards match exactly one label, as in TLS; the CN is only used when there's no SAN. */
export function coversHost(c: HostNames, host: string): boolean {
  const h = host.trim().toLowerCase().replace(/\.$/, '');
  if (!h) return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(':')) return c.san.ip.some((x) => x.toLowerCase() === h);
  const names = c.san.dns.length ? c.san.dns : [c.subjectCN];
  return names.some((n) => {
    const p = n.toLowerCase();
    if (p === h) return true;
    if (p.startsWith('*.')) { const rest = p.slice(2); const i = h.indexOf('.'); return i > 0 && h.slice(i + 1) === rest; }
    return false;
  });
}
