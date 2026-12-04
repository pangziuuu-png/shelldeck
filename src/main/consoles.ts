import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { AppData, ConsoleEntry, ConsoleTemplate, Connection } from './types';

/** Shipped defaults. Users can edit or delete these; their edits replace this list (see templates()). */
export const BUILTIN_TEMPLATES: ConsoleTemplate[] = [
  { key: 'nacos', name: 'Nacos', port: 8848, path: '/nacos', abbr: 'NA' },
  { key: 'powerjob', name: 'PowerJob', port: 7700, path: '', abbr: 'PJ' },
  { key: 'seaweedfs', name: 'SeaweedFS', port: 8888, path: '', abbr: 'SW' },
  { key: 'kafka-ui', name: 'Kafka UI', port: 8080, path: '', abbr: 'KF' },
  { key: 'grafana', name: 'Grafana', port: 3000, path: '', abbr: 'GF' },
  { key: 'minio', name: 'MinIO', port: 9001, path: '', abbr: 'MO' },
  { key: 'xxl-job', name: 'XXL-Job', port: 8080, path: '/xxl-job-admin', abbr: 'XJ' },
  { key: 'kibana', name: 'Kibana', port: 5601, path: '', abbr: 'KI' },
  { key: 'skywalking', name: 'SkyWalking', port: 8080, path: '', abbr: 'SK' },
  { key: 'rabbitmq', name: 'RabbitMQ', port: 15672, path: '', abbr: 'RQ' },
  { key: 'prometheus', name: 'Prometheus', port: 9090, path: '', abbr: 'PM' },
];

const clone = (t: ConsoleTemplate[]) => t.map((x) => ({ ...x }));

/** The templates in effect: the user's list once they've changed anything, else the built-ins. */
export function templates(d: AppData): ConsoleTemplate[] {
  return clone(d.consoleTemplates ?? BUILTIN_TEMPLATES);
}

function validTemplate(t: ConsoleTemplate) {
  if (!t.name?.trim()) throw new Error('模板名称不能为空');
  if (!Number.isInteger(t.port) || t.port < 1 || t.port > 65535) throw new Error('端口要在 1–65535 之间');
  if (t.path && !t.path.startsWith('/')) throw new Error('路径要以 / 开头，比如 /nacos');
  if (t.scheme && t.scheme !== 'http' && t.scheme !== 'https') throw new Error('只支持 http 或 https');
}

/** Insert or update a template (by key). From now on the user's list is the source of truth. */
export function saveTemplate(d: AppData, t: ConsoleTemplate): ConsoleTemplate[] {
  validTemplate(t);
  const list = templates(d);
  const name = t.name.trim();
  const abbr = (t.abbr?.trim() || name.replace(/[^A-Za-z0-9]/g, '').slice(0, 2) || name.slice(0, 2)).toUpperCase();
  const clean: ConsoleTemplate = { key: t.key || `u-${randomUUID().slice(0, 8)}`, name, port: t.port, path: t.path ?? '', abbr, scheme: t.scheme };
  const i = list.findIndex((x) => x.key === clean.key);
  if (i >= 0) list[i] = clean; else list.push(clean);
  d.consoleTemplates = list;
  return clone(list);
}

export function deleteTemplate(d: AppData, key: string): ConsoleTemplate[] {
  const list = templates(d).filter((x) => x.key !== key);
  d.consoleTemplates = list;
  return clone(list);
}

/** Bring back the shipped list (the user asked for it explicitly). */
export function resetTemplates(d: AppData): ConsoleTemplate[] {
  d.consoleTemplates = undefined;
  return clone(BUILTIN_TEMPLATES);
}

/** Template URL: scheme://{ip}:port/path */
export function templateUrl(t: Pick<ConsoleTemplate, 'port' | 'path' | 'scheme'>): string {
  return `${t.scheme ?? 'http'}://{ip}:${t.port}${t.path ?? ''}`;
}

/** SSH connections of an environment, in tree order. */
export function sshOf(d: AppData, envId: string): Connection[] {
  return d.connections.filter((c) => c.envId === envId && c.type === 'ssh');
}

/** Which SSH connection supplies {ip}: the pinned one if it still exists, else the env's first SSH. */
export function ipSource(d: AppData, e: Pick<ConsoleEntry, 'envId' | 'ipFrom'>): Connection | undefined {
  const list = sshOf(d, e.envId);
  return (e.ipFrom && list.find((c) => c.id === e.ipFrom)) || list[0];
}

export interface Resolved {
  /** Final URL, or undefined when {ip} is needed but the env has no SSH. */
  url?: string;
  host?: string;
  port?: number;
  ipFromName?: string;
  problem?: string;
}

/** Fill {ip} and parse the result. Never throws. */
export function resolve(d: AppData, e: ConsoleEntry): Resolved {
  const needsIp = e.url.includes('{ip}');
  const src = needsIp ? ipSource(d, e) : undefined;
  if (needsIp && !src) return { problem: '这个环境还没有 SSH 连接，取不到 {ip}' };
  const url = needsIp ? e.url.split('{ip}').join(src!.host) : e.url;
  let u: URL;
  try { u = new URL(url); } catch { return { url, problem: '地址格式不对' }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { url, problem: '只支持 http / https 地址' };
  const port = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
  return { url, host: u.hostname.replace(/^\[|\]$/g, ''), port, ipFromName: src?.name };
}

export function validEntry(e: ConsoleEntry) {
  if (!e.name?.trim()) throw new Error('请填写名称');
  if (!e.url?.trim()) throw new Error('请填写地址');
  // Check shape with a placeholder IP so templates validate before an SSH exists.
  let u: URL;
  try { u = new URL(e.url.trim().split('{ip}').join('127.0.0.1')); } catch { throw new Error('地址格式不对，比如 http://{ip}:8848/nacos'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('只支持 http / https 地址');
}

/**
 * Add/update an entry. With `alsoEnvIds`, the same service is added to those environments too
 * (each resolves {ip} from its own SSH), skipping envs that already have one with the same name.
 */
export function saveEntry(d: AppData, e: ConsoleEntry, alsoEnvIds: string[] = []): ConsoleEntry[] {
  validEntry(e);
  if (!d.envs.some((x) => x.id === e.envId)) throw new Error('环境不存在');
  d.consoles ??= [];
  const clean = (x: ConsoleEntry): ConsoleEntry => ({ ...x, name: x.name.trim(), url: x.url.trim(), note: x.note?.trim() || undefined });
  const main = clean({ ...e, id: e.id || randomUUID() });
  if (main.ipFrom && !sshOf(d, main.envId).some((c) => c.id === main.ipFrom)) main.ipFrom = undefined;
  const i = d.consoles.findIndex((x) => x.id === main.id);
  if (i >= 0) d.consoles[i] = main; else d.consoles.push(main);
  const added: ConsoleEntry[] = [main];
  for (const envId of new Set(alsoEnvIds)) {
    if (envId === main.envId || !d.envs.some((x) => x.id === envId)) continue;
    if (d.consoles.some((x) => x.envId === envId && x.name === main.name)) continue;
    const copy = clean({ ...main, id: randomUUID(), envId, ipFrom: undefined });
    d.consoles.push(copy);
    added.push(copy);
  }
  return added;
}

/**
 * Copies of a console in the other environments of the same project: same name (that's how
 * 「同时加到本项目的其他环境」 made them). Used to apply an edit everywhere (user request 2026-12-04).
 */
export function siblingEntries(d: AppData, id: string): ConsoleEntry[] {
  const me = (d.consoles ?? []).find((x) => x.id === id);
  if (!me) return [];
  const pid = d.envs.find((e) => e.id === me.envId)?.projectId;
  const envs = new Set(d.envs.filter((e) => e.projectId === pid && e.id !== me.envId).map((e) => e.id));
  return (d.consoles ?? []).filter((x) => x.id !== me.id && envs.has(x.envId) && x.name.trim() === me.name.trim());
}

/**
 * Save an edit and copy the shared fields to the given sibling entries. Per-environment fields stay:
 * the environment, the SSH that supplies {ip}, and the tree group. A sibling whose new name would
 * clash with another console in its environment is skipped and reported.
 */
export function saveEntryEverywhere(d: AppData, e: ConsoleEntry, siblingIds: string[]): { saved: ConsoleEntry; updated: string[]; skipped: string[] } {
  const before = (d.consoles ?? []).find((x) => x.id === e.id);
  if (!before) throw new Error('控制台不存在');
  const allowed = new Set(siblingEntries(d, e.id).map((x) => x.id));
  const [saved] = saveEntry(d, e);
  const updated: string[] = [], skipped: string[] = [];
  for (const id of siblingIds) {
    if (!allowed.has(id)) continue;
    const i = d.consoles!.findIndex((x) => x.id === id);
    const sib = d.consoles![i];
    const envName = d.envs.find((x) => x.id === sib.envId)?.name ?? '';
    if (d.consoles!.some((x) => x.id !== sib.id && x.envId === sib.envId && x.name.trim() === saved.name)) { skipped.push(envName); continue; }
    d.consoles![i] = { ...sib, name: saved.name, url: saved.url, note: saved.note, viaJump: saved.viaJump, abbr: saved.abbr };
    updated.push(envName);
  }
  return { saved, updated, skipped };
}

export function deleteEntry(d: AppData, id: string) {
  d.consoles = (d.consoles ?? []).filter((x) => x.id !== id);
}

/** Drop entries whose environment is gone (project deleted). */
export function pruneEntries(d: AppData) {
  const envs = new Set(d.envs.map((e) => e.id));
  d.consoles = (d.consoles ?? []).filter((x) => envs.has(x.envId));
}

/** TCP-only reachability check: connect, then close. No HTTP request is sent. */
export function probe(host: string, port: number, timeoutMs = 2500): Promise<{ ok: boolean; ms?: number; error?: string }> {
  return new Promise((res) => {
    const t0 = Date.now();
    const s = net.connect({ host, port });
    const done = (r: { ok: boolean; ms?: number; error?: string }) => { s.destroy(); res(r); };
    s.setTimeout(timeoutMs, () => done({ ok: false, error: '超时' }));
    s.once('connect', () => done({ ok: true, ms: Date.now() - t0 }));
    s.once('error', (e: any) => done({ ok: false, error: e.code === 'ECONNREFUSED' ? '端口没开' : e.code === 'EHOSTUNREACH' || e.code === 'ENETUNREACH' ? '网络不通' : e.code ?? e.message }));
  });
}
