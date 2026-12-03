import type { AppData, Vault } from './types';

/**
 * Project lock (2026-12-01, for shared computers): a project can have its own password. While it is
 * locked its secrets (connection passwords, SSH keys, certificates and passphrases of its
 * environments, API variables) are not in memory at all: they sit in the vault as one blob
 * encrypted with the project password (crypto.ts, same AES-256-GCM + scrypt as the vault). The
 * master password alone can't read them. Unlocking decrypts the blob into memory until the
 * project is locked again (button, idle timeout, ShellDeck lock, OS lock).
 *
 * Secret ids are unchanged (connection id, cert id, apivar:<projectId>:…), so every driver keeps
 * calling store.getSecret(); a read of a locked project's secret throws ProjectSecretLocked.
 */
export class ProjectSecretLocked extends Error {
  constructor(readonly projectId: string, name: string) {
    super(`项目「${name}」已锁定，请先输入项目密码解锁`);
  }
}

/** Secret ids owned by a project: its connections, its environments' certs, its API variables. */
export function secretIdsOf(d: AppData, projectId: string): Set<string> {
  const envIds = new Set(d.envs.filter((e) => e.projectId === projectId).map((e) => e.id));
  const ids = new Set<string>();
  for (const c of d.connections) if (envIds.has(c.envId)) ids.add(c.id);
  for (const c of d.certs) if (c.envId && envIds.has(c.envId)) ids.add(c.id);
  return ids;
}

export const isApiVarOf = (id: string, projectId: string) => id.startsWith(`apivar:${projectId}:`);

/** Move a project's secrets out of the vault (they get encrypted separately). */
export function takeSecrets(v: Vault, d: AppData, projectId: string): Vault {
  const ids = secretIdsOf(d, projectId);
  const out: Vault = { passwords: {}, passphrases: {}, certs: {} };
  for (const k of ['passwords', 'passphrases', 'certs'] as const) {
    for (const id of Object.keys(v[k])) {
      if (ids.has(id) || isApiVarOf(id, projectId)) { out[k][id] = v[k][id]; delete v[k][id]; }
    }
  }
  return out;
}

export function putSecrets(v: Vault, s: Vault) {
  for (const k of ['passwords', 'passphrases', 'certs'] as const) Object.assign(v[k], s[k] ?? {});
}

/** A 每次连接时输入 connection was opened without its password: the UI asks and retries. */
export class NeedPassword extends Error {
  readonly needPassword = true;
  constructor(name: string) { super(`「${name}」设置了每次连接时输入密码`); }
}
