import { randomUUID } from 'node:crypto';
import type { AppData, CertMeta, Connection, ConsoleEntry, Environment, Project, Vault } from './types';

/**
 * Local project <-> team sync items (pure; unit-tested).
 *
 * Keys are stable across machines: every synced object carries a `syncKey` (uuid) the first time it is
 * shared/downloaded, and the same key is used on every member's machine. Local ids stay local.
 *
 *   meta                  project name / note (the code is the team project's identity, not an item)
 *   env:<k>               { name, kind }
 *   conn:<k>              non-secret connection fields; envKey instead of envId; jump hosts by key
 *   console:<k>           console entry; envKey; ipFrom by key
 *   cert:<k>              cert metadata; envKey
 *   secret conn:<k>:password | cert:<k>:pem | cert:<k>:passphrase   (plaintext; the server encrypts it)
 *
 * Things that never leave the machine: lastUsedAt, tree layout, history, the user's own vault outside
 * the project, connections marked localOnly.
 */
export type Kind = 'meta' | 'env' | 'conn' | 'console' | 'cert' | 'secret';
export interface Item { kind: Kind; key: string; data: unknown; dirty?: boolean; deleted?: boolean }

/** Per-project sync bookkeeping stored on the local Project. */
export interface TeamLink {
  teamId: string;
  teamProjectId: string;
  /** Revision last synced from / to the server. */
  base: number;
  /** Fingerprint (JSON) of each item at the last sync, to tell what changed locally since. */
  synced: Record<string, string>;
  readOnly?: boolean;
  lastSyncAt?: number;
}

type Secrets = { get(kind: keyof Vault, id: string): string | undefined; set(kind: keyof Vault, id: string, v: string | undefined): void };

const id = (i: { kind: Kind; key: string }) => `${i.kind}:${i.key}`;
/** Stable JSON (sorted keys) so the same object always hashes the same. */
export function stable(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  return `{${Object.keys(v as object).sort().filter((k) => (v as any)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stable((v as any)[k])}`).join(',')}}`;
}

/** Ensure every env / conn / console / cert of the project has a syncKey (mutates; returns true if any added). */
export function assignKeys(d: AppData, projectId: string): boolean {
  let changed = false;
  const envIds = new Set(d.envs.filter((e) => e.projectId === projectId).map((e) => e.id));
  const give = (o: { syncKey?: string }) => { if (!o.syncKey) { o.syncKey = randomUUID(); changed = true; } };
  for (const e of d.envs) if (envIds.has(e.id)) give(e as any);
  for (const c of d.connections) if (envIds.has(c.envId)) give(c as any);
  for (const c of d.consoles ?? []) if (envIds.has(c.envId)) give(c as any);
  for (const c of d.certs) if (c.envId && envIds.has(c.envId)) give(c as any);
  return changed;
}

/**
 * Build the full item list for a project. Secret values are plaintext: they travel only over the
 * pinned-certificate TLS connection, and the server encrypts them with its master key (v28 design).
 */
export function toItems(d: AppData, projectId: string, s: Secrets): Item[] {
  const p = d.projects.find((x) => x.id === projectId);
  if (!p) throw new Error('项目不存在');
  const envs = d.envs.filter((e) => e.projectId === projectId);
  const envKey = new Map(envs.map((e) => [e.id, (e as any).syncKey as string]));
  const envKind = new Map(envs.map((e) => [e.id, e.kind]));
  const conns = d.connections.filter((c) => envKey.has(c.envId) && !(c as any).localOnly);
  const connKey = new Map(d.connections.map((c) => [c.id, (c as any).syncKey as string | undefined]));
  const certs = d.certs.filter((c) => c.envId && envKey.has(c.envId));
  const certKey = new Map(d.certs.map((c) => [c.id, (c as any).syncKey as string | undefined]));
  const items: Item[] = [{ kind: 'meta', key: 'project', data: { name: p.name, note: p.note ?? '' } }];
  for (const e of envs) items.push({ kind: 'env', key: envKey.get(e.id)!, data: { name: e.name, kind: e.kind } });
  for (const c of conns) {
    const { id: _i, envId, keyId, jumpChain, lastUsedAt: _l, createdAt: _c, syncKey: _k, localOnly: _lo, tls, ...rest } = c as any;
    const data = {
      ...rest,
      envKey: envKey.get(envId),
      envKind: envKind.get(envId),
      keyRef: keyId ? certKey.get(keyId) ?? null : undefined,
      // Jump hosts outside this project are not shared; only ones inside it, by key.
      jumpKeys: (jumpChain as string[]).map((j) => connKey.get(j)).filter((k) => k && conns.some((x) => (x as any).syncKey === k)),
      tls: tls ? { ...tls, caId: undefined, certId: undefined, keyId: undefined, caRef: tls.caId ? certKey.get(tls.caId) : undefined, certRef: tls.certId ? certKey.get(tls.certId) : undefined, keyRef: tls.keyId ? certKey.get(tls.keyId) : undefined } : undefined,
    };
    const k = (c as any).syncKey as string;
    items.push({ kind: 'conn', key: k, data });
    const pw = s.get('passwords', c.id);
    if (pw) items.push({ kind: 'secret', key: `conn:${k}:password`, data: pw });
  }
  for (const c of d.consoles ?? []) {
    if (!envKey.has(c.envId)) continue;
    const { id: _i, envId, ipFrom, syncKey: _k, ...rest } = c as any;
    items.push({ kind: 'console', key: (c as any).syncKey, data: { ...rest, envKey: envKey.get(envId), ipFromKey: ipFrom ? connKey.get(ipFrom) : undefined } });
  }
  for (const c of certs) {
    const { id: _i, envId, createdAt: _c, syncKey: _k, owner: _o, ...rest } = c as any;
    const k = (c as any).syncKey as string;
    items.push({ kind: 'cert', key: k, data: { ...rest, envKey: envKey.get(envId) } });
    const pem = s.get('certs', c.id);
    if (pem) items.push({ kind: 'secret', key: `cert:${k}:pem`, data: pem });
    const pp = s.get('passphrases', c.id);
    if (pp) items.push({ kind: 'secret', key: `cert:${k}:passphrase`, data: pp });
  }
  return items;
}

/**
 * Fingerprint used for "changed since last sync". Secrets are compared by plaintext (ciphertext changes
 * every time because of the random IV), so they are fingerprinted before encryption by the caller.
 */
export function fingerprints(items: Item[], plainSecrets: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const i of items) out[id(i)] = i.kind === 'secret' ? stable({ s: plainSecrets[i.key] ?? '' }) : stable(i.data);
  return out;
}

/** Mark items changed since the last sync as dirty; add tombstones for items deleted locally. */
export function markDirty(items: Item[], plainSecrets: Record<string, string>, link: TeamLink): Item[] {
  const now = fingerprints(items, plainSecrets);
  const out = items.map((i) => (link.synced[id(i)] !== now[id(i)] ? { ...i, dirty: true } : i));
  for (const k of Object.keys(link.synced)) {
    if (now[k] !== undefined) continue;
    const [kind, ...rest] = k.split(':');
    out.push({ kind: kind as Kind, key: rest.join(':'), data: null, dirty: true, deleted: true });
  }
  return out;
}

/** Plaintext of the project's secrets keyed like the items (for fingerprints). */
export function plainSecrets(d: AppData, projectId: string, s: Secrets): Record<string, string> {
  const envIds = new Set(d.envs.filter((e) => e.projectId === projectId).map((e) => e.id));
  const out: Record<string, string> = {};
  for (const c of d.connections) {
    if (!envIds.has(c.envId) || (c as any).localOnly || !(c as any).syncKey) continue;
    const pw = s.get('passwords', c.id);
    if (pw) out[`conn:${(c as any).syncKey}:password`] = pw;
  }
  for (const c of d.certs) {
    if (!c.envId || !envIds.has(c.envId) || !(c as any).syncKey) continue;
    const pem = s.get('certs', c.id); if (pem) out[`cert:${(c as any).syncKey}:pem`] = pem;
    const pp = s.get('passphrases', c.id); if (pp) out[`cert:${(c as any).syncKey}:passphrase`] = pp;
  }
  return out;
}

export interface Pulled { kind: Kind; key: string; data?: unknown; deleted?: boolean }

/**
 * Apply server changes into the local project. Order matters: envs, then certs, then connections (which
 * refer to certs and other connections), then consoles, then secrets.
 */
export function applyItems(d: AppData, projectId: string, pulled: Pulled[], s: Secrets) {
  const order: Kind[] = ['meta', 'env', 'cert', 'conn', 'console', 'secret'];
  const sorted = [...pulled].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  const byKey = <T>(list: T[]) => new Map(list.filter((x: any) => x.syncKey).map((x: any) => [x.syncKey as string, x as T]));
  const project = d.projects.find((p) => p.id === projectId) as Project;
  const envsOf = () => d.envs.filter((e) => e.projectId === projectId);
  const envByKey = () => byKey(envsOf());
  const connByKey = () => byKey(d.connections.filter((c) => envsOf().some((e) => e.id === c.envId)));
  const certByKey = () => byKey(d.certs);
  d.consoles ??= [];
  const counts = { added: 0, updated: 0, removed: 0, secrets: 0 };
  // Connections are written in two passes so jump chains can point at connections created in this pull.
  const pendingJumps: { conn: Connection; keys: string[] }[] = [];
  for (const it of sorted) {
    const x = it.data as any;
    if (it.kind === 'meta') { if (x && !it.deleted) { project.name = x.name ?? project.name; project.note = x.note || undefined; counts.updated++; } continue; }
    if (it.kind === 'env') {
      const cur = envByKey().get(it.key);
      if (it.deleted) { if (cur) { removeEnv(d, cur.id, s); counts.removed++; } continue; }
      if (cur) { cur.name = x.name; cur.kind = x.kind; counts.updated++; }
      else { d.envs.push({ id: randomUUID(), projectId, name: x.name, kind: x.kind, syncKey: it.key } as Environment); counts.added++; }
      continue;
    }
    if (it.kind === 'cert') {
      const cur = certByKey().get(it.key);
      if (it.deleted) { if (cur) { d.certs = d.certs.filter((c) => c !== cur); s.set('certs', cur.id, undefined); s.set('passphrases', cur.id, undefined); counts.removed++; } continue; }
      const envId = envByKey().get(x.envKey)?.id;
      const { envKey: _e, ...meta } = x;
      if (cur) { Object.assign(cur, meta, { envId }); counts.updated++; }
      else { d.certs.push({ ...meta, id: randomUUID(), envId, owner: 'shared', createdAt: Date.now(), syncKey: it.key } as CertMeta); counts.added++; }
      continue;
    }
    if (it.kind === 'conn') {
      const cur = connByKey().get(it.key);
      if (it.deleted) { if (cur) { removeConn(d, cur.id, s); counts.removed++; } continue; }
      const env = envByKey().get(x.envKey);
      if (!env) continue; // its environment wasn't shared / was deleted: skip rather than misplace
      const certs = certByKey();
      const { envKey: _e, envKind: _k, keyRef, jumpKeys, tls, ...rest } = x;
      const fields = {
        ...rest,
        envId: env.id,
        keyId: keyRef ? certs.get(keyRef)?.id : undefined,
        tls: tls ? { ...tls, caRef: undefined, certRef: undefined, keyRef: undefined, caId: tls.caRef ? certs.get(tls.caRef)?.id : undefined, certId: tls.certRef ? certs.get(tls.certRef)?.id : undefined, keyId: tls.keyRef ? certs.get(tls.keyRef)?.id : undefined } : undefined,
      };
      let conn: Connection;
      if (cur) { Object.assign(cur, fields); conn = cur; counts.updated++; }
      else { conn = { ...fields, id: randomUUID(), jumpChain: [], owner: 'shared', createdAt: Date.now(), syncKey: it.key } as Connection; d.connections.push(conn); counts.added++; }
      pendingJumps.push({ conn, keys: jumpKeys ?? [] });
      continue;
    }
    if (it.kind === 'console') {
      const cur = byKey(d.consoles.filter((c) => envsOf().some((e) => e.id === c.envId))).get(it.key);
      if (it.deleted) { if (cur) { d.consoles = d.consoles.filter((c) => c !== cur); counts.removed++; } continue; }
      const env = envByKey().get(x.envKey);
      if (!env) continue;
      const { envKey: _e, ipFromKey, ...rest } = x;
      const fields = { ...rest, envId: env.id, ipFrom: ipFromKey ? connByKey().get(ipFromKey)?.id : undefined };
      if (cur) { Object.assign(cur, fields); counts.updated++; }
      else { d.consoles.push({ ...fields, id: randomUUID(), syncKey: it.key } as ConsoleEntry); counts.added++; }
      continue;
    }
    if (it.kind === 'secret') {
      const [what, k, field] = it.key.split(':');
      const target = what === 'conn' ? connByKey().get(k) : certByKey().get(k);
      if (!target) continue;
      const slot: keyof Vault = what === 'conn' ? 'passwords' : field === 'pem' ? 'certs' : 'passphrases';
      s.set(slot, target.id, it.deleted ? undefined : String(it.data ?? ''));
      counts.secrets++;
    }
  }
  const conns = connByKey();
  for (const { conn, keys } of pendingJumps) conn.jumpChain = keys.map((k) => conns.get(k)?.id).filter((v): v is string => !!v);
  return counts;
}

function removeConn(d: AppData, connId: string, s: Secrets) {
  d.connections = d.connections.filter((c) => c.id !== connId);
  for (const c of d.connections) c.jumpChain = c.jumpChain.filter((j) => j !== connId);
  s.set('passwords', connId, undefined);
}
function removeEnv(d: AppData, envId: string, s: Secrets) {
  for (const c of d.connections.filter((c) => c.envId === envId)) removeConn(d, c.id, s);
  d.consoles = (d.consoles ?? []).filter((c) => c.envId !== envId);
  for (const c of d.certs) if (c.envId === envId) c.envId = undefined;
  d.envs = d.envs.filter((e) => e.id !== envId);
}
