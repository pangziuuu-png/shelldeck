import { randomUUID } from 'node:crypto';
import type { Note } from './types';

/**
 * 备忘录 (personal notes): 问题记录 (issue, 未解决 / 已解决) and 解决方案 (solution).
 * Pure helpers; the Store keeps the list in the encrypted vault and Api calls these.
 */

export const TITLE_MAX = 200;
export const BODY_MAX = 200_000;
export const TAG_MAX = 20;

export type NoteInput = Partial<Pick<Note, 'id' | 'kind' | 'title' | 'body' | 'tags' | 'status' | 'projectId' | 'envId' | 'connId' | 'pinned'>>;

/** Tags: trimmed, lower-cased, no '#', no duplicates, at most TAG_MAX. */
export function cleanTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  const out: string[] = [];
  for (const t of tags) {
    const s = String(t ?? '').trim().replace(/^#+/, '').toLowerCase().slice(0, 30);
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= TAG_MAX) break;
  }
  return out;
}

/**
 * Create or update. Returns the new list and the saved note. An issue keeps a status (default
 * 未解决); solvedAt is set when it turns 已解决 and cleared when it is reopened.
 */
export function upsertNote(list: Note[], input: NoteInput, now = Date.now()): { list: Note[]; note: Note } {
  const title = String(input.title ?? '').trim();
  if (!title) throw new Error('标题不能为空');
  if (title.length > TITLE_MAX) throw new Error(`标题最多 ${TITLE_MAX} 个字`);
  const body = String(input.body ?? '');
  if (body.length > BODY_MAX) throw new Error('内容太长了（最多 20 万字）');
  const old = input.id ? list.find((n) => n.id === input.id) : undefined;
  if (input.id && !old) throw new Error('这条备忘已经不存在了');
  const kind = input.kind === 'solution' ? 'solution' : input.kind === 'issue' ? 'issue' : old?.kind ?? 'issue';
  const status = kind === 'issue' ? (input.status === 'solved' ? 'solved' : input.status === 'open' ? 'open' : old?.status ?? 'open') : undefined;
  const opt = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
  const note: Note = {
    id: old?.id ?? randomUUID(),
    kind, title, body,
    tags: cleanTags(input.tags ?? old?.tags),
    status,
    projectId: 'projectId' in input ? opt(input.projectId) : old?.projectId,
    envId: 'envId' in input ? opt(input.envId) : old?.envId,
    connId: 'connId' in input ? opt(input.connId) : old?.connId,
    pinned: 'pinned' in input ? !!input.pinned : old?.pinned,
    createdAt: old?.createdAt ?? now,
    updatedAt: now,
    solvedAt: status === 'solved' ? (old?.status === 'solved' ? old.solvedAt ?? now : now) : undefined,
  };
  return { list: old ? list.map((n) => (n.id === old.id ? note : n)) : [note, ...list], note };
}

export interface NoteQuery {
  q?: string;
  kind?: 'issue' | 'solution';
  status?: 'open' | 'solved';
  tag?: string;
  projectId?: string;
}

/**
 * Filter + sort: pinned first, then open issues, then newest edit. The search matches title, body
 * and tags; every word must match (so "es 分片" finds a note with both).
 */
export function queryNotes(list: Note[], f: NoteQuery = {}): Note[] {
  const words = (f.q ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const tag = f.tag?.toLowerCase();
  return list
    .filter((n) => (!f.kind || n.kind === f.kind)
      && (!f.status || (n.kind === 'issue' && n.status === f.status))
      && (!tag || n.tags.includes(tag))
      && (!f.projectId || n.projectId === f.projectId)
      && words.every((w) => `${n.title}\n${n.body}\n${n.tags.join(' ')}`.toLowerCase().includes(w)))
    .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned)
      || Number(b.kind === 'issue' && b.status === 'open') - Number(a.kind === 'issue' && a.status === 'open')
      || b.updatedAt - a.updatedAt);
}

/** Every tag with its count, most used first. */
export function tagCounts(list: Note[]): { tag: string; n: number }[] {
  const m = new Map<string, number>();
  for (const n of list) for (const t of n.tags) m.set(t, (m.get(t) ?? 0) + 1);
  return [...m].map(([tag, n]) => ({ tag, n })).sort((a, b) => b.n - a.n || a.tag.localeCompare(b.tag));
}

/** Links to a project / env / connection that no longer exists are dropped (the note stays). */
export function pruneLinks(list: Note[], ids: { projects: Set<string>; envs: Set<string>; conns: Set<string> }): { list: Note[]; changed: boolean } {
  let changed = false;
  const out = list.map((n) => {
    const p = n.projectId && !ids.projects.has(n.projectId);
    const e = n.envId && !ids.envs.has(n.envId);
    const c = n.connId && !ids.conns.has(n.connId);
    if (!p && !e && !c) return n;
    changed = true;
    return { ...n, projectId: p ? undefined : n.projectId, envId: p || e ? undefined : n.envId, connId: p || e || c ? undefined : n.connId };
  });
  return { list: out, changed };
}

/** Text a terminal selection becomes: the selection in a code block, with where and when. */
export function noteFromSelection(sel: string, where: { conn?: string; host?: string }, now = new Date()): { title: string; body: string } {
  const first = sel.split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  const title = (first.length > 60 ? first.slice(0, 60) + '…' : first) || '终端记录';
  const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const src = where.conn ? `${where.conn}${where.host ? `（${where.host}）` : ''}` : '';
  const fence = sel.includes('```') ? '~~~' : '```';
  const body = `## 现象\n\n${src ? `来自 ${src} · ` : ''}${stamp}\n\n${fence}\n${sel.replace(/\s+$/, '')}\n${fence}\n\n## 原因\n\n\n## 处理\n\n`;
  return { title, body };
}
