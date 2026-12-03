import crypto from 'node:crypto';
import semver from 'semver';

/**
 * Update decisions, kept free of HTTP and SQL so they can be unit-tested.
 *
 * Rollout: each device falls into a stable bucket 0..99 per release (sha256 of device id + release id),
 * so raising 10% -> 30% keeps the first 10% included and the same device always gets the same answer.
 * Forced update: a client below a published release's min_version must update, and that bypasses
 * the rollout percentage (otherwise a forced update could be withheld from the device that needs it).
 */
export interface ReleaseRow {
  id: string; version: string; channel: 'stable' | 'beta'; platform: string; notes: string;
  status: 'draft' | 'published' | 'paused' | 'withdrawn'; rollout: number; min_version: string | null;
  published_at: Date | string | null;
}
export interface FileRow { id: string; release_id: string; kind: 'nsis' | 'blockmap' | 'portable'; file_name: string; storage_key: string; size: number | string; sha512: string }

export const DEVICE_ID = /^[A-Za-z0-9_-]{16,64}$/;
export const PLATFORMS = ['win-x64'] as const;

export function bucket(deviceId: string, releaseId: string): number {
  const h = crypto.createHash('sha256').update(`${deviceId}:${releaseId}`).digest();
  return h.readUInt32BE(0) % 100;
}

export function inRollout(r: Pick<ReleaseRow, 'id' | 'rollout'>, deviceId: string | null): boolean {
  if (r.rollout >= 100) return true;
  if (r.rollout <= 0 || !deviceId) return false;
  return bucket(deviceId, r.id) < r.rollout;
}

/** Channels a client on `channel` may receive: beta testers also get stable releases. */
export const channelsFor = (channel: string) => (channel === 'beta' ? ['stable', 'beta'] : ['stable']);

export interface Decision {
  /** Release to offer, or null when the client is up to date (or nothing is published). */
  release: ReleaseRow | null;
  mandatory: boolean;
  /** Lowest version a client must have (max over published releases), for display. */
  minVersion: string | null;
}

/**
 * Pick what to offer a client. `releases` are all rows for the platform (any status/channel).
 */
export function decide(releases: ReleaseRow[], client: { version: string; channel: string; deviceId: string | null }): Decision {
  const cur = semver.valid(client.version);
  const chans = channelsFor(client.channel);
  const live = releases.filter((r) => r.status === 'published' && chans.includes(r.channel) && semver.valid(r.version))
    .sort((a, b) => semver.rcompare(a.version, b.version));
  const minVersion = live.reduce<string | null>((m, r) => (r.min_version && semver.valid(r.min_version) && (!m || semver.gt(r.min_version, m)) ? r.min_version : m), null);
  const mustUpdate = !!(cur && minVersion && semver.lt(cur, minVersion));
  for (const r of live) {
    if (cur && !semver.gt(r.version, cur)) break; // sorted: nothing newer below this
    // A forced update must reach the device even outside the rollout, but only a release that satisfies it.
    const satisfies = mustUpdate && minVersion && semver.gte(r.version, minVersion);
    if (inRollout(r, client.deviceId) || satisfies) return { release: r, mandatory: mustUpdate, minVersion };
  }
  return { release: null, mandatory: mustUpdate, minVersion };
}

/** electron-updater's latest.yml / beta.yml for one release (YAML written by hand: flat, quoted). */
export function updateYml(r: ReleaseRow, files: FileRow[], fileUrl: (f: FileRow) => string, mandatory: boolean): string {
  const nsis = files.find((f) => f.kind === 'nsis');
  if (!nsis) throw new Error('release has no installer');
  const q = (s: string) => JSON.stringify(s); // JSON strings are valid YAML double-quoted scalars
  const at = r.published_at ? new Date(r.published_at).toISOString() : new Date().toISOString();
  return [
    `version: ${q(r.version)}`,
    'files:',
    `  - url: ${q(fileUrl(nsis))}`,
    `    sha512: ${q(nsis.sha512)}`,
    `    size: ${Number(nsis.size)}`,
    `path: ${q(fileUrl(nsis))}`,
    `sha512: ${q(nsis.sha512)}`,
    `releaseDate: ${q(at)}`,
    `releaseNotes: ${q(r.notes)}`,
    // Extra fields ShellDeck reads from updateInfo; electron-updater ignores them.
    `mandatory: ${mandatory}`,
    '',
  ].join('\n');
}

export function validVersion(v: unknown): v is string {
  return typeof v === 'string' && v.length <= 40 && semver.valid(v) === v;
}

/** File names as they appear in download URLs: what electron-builder produces, nothing exotic. */
export function safeFileName(n: unknown): n is string {
  return typeof n === 'string' && n.length <= 120 && /^[A-Za-z0-9][A-Za-z0-9 ._()-]*$/.test(n) && !n.includes('..');
}

/** Parse a Range header into byte ranges (inclusive). null = ignore header (serve whole file). */
export function parseRange(h: string | undefined, size: number): { start: number; end: number }[] | 'invalid' | null {
  if (!h) return null;
  const m = /^bytes=(.+)$/.exec(h.trim());
  if (!m) return null;
  const out: { start: number; end: number }[] = [];
  for (const part of m[1].split(',')) {
    const p = /^\s*(\d*)-(\d*)\s*$/.exec(part);
    if (!p) return 'invalid';
    let start: number, end: number;
    if (p[1] === '') { if (p[2] === '') return 'invalid'; const n = Number(p[2]); start = Math.max(0, size - n); end = size - 1; }
    else { start = Number(p[1]); end = p[2] === '' ? size - 1 : Math.min(Number(p[2]), size - 1); }
    if (start > end || start >= size) return 'invalid';
    out.push({ start, end });
  }
  if (!out.length || out.length > 200) return 'invalid';
  // Overlapping or touching ranges are merged (RFC 9110 lets a server coalesce), so one request can
  // never return more bytes than the file has. Without this, "0-,0-,0-…" × 200 sends the whole
  // installer 200 times: cheap for the client, expensive for the server's bandwidth.
  // electron-updater's differential download asks for many disjoint ranges, which stay untouched.
  const sorted = [...out].sort((a, b) => a.start - b.start);
  const merged: { start: number; end: number }[] = [];
  for (const r of sorted) {
    const last = merged[merged.length - 1];
    if (last && r.start <= last.end + 1) last.end = Math.max(last.end, r.end);
    else merged.push({ ...r });
  }
  return merged;
}
