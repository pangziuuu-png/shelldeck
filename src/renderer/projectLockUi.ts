import { h, call, modal, toast, setLockPrompts } from './util';
import { S } from './state';

/**
 * Project lock and 每次连接时输入密码 (2026-12-01, for shared computers). See main/projectlock.ts
 * for what is encrypted with what. This module only holds the UI:
 *   - prompts that util.call() uses to unlock a project / get a one-time password and retry,
 *   - set / remove lock dialogs (project right-click menu),
 *   - auto-lock: an unlocked project locks again after N minutes without input in ShellDeck.
 */
type LockState = Record<string, { locked: boolean; autoMin: number }>;
let state: LockState = {};
const subs: (() => void)[] = [];
let lastInput = Date.now();

export function lockState() { return state; }
export const isLocked = (projectId: string) => !!state[projectId]?.locked;
export const hasLock = (projectId: string) => !!state[projectId];
export function onLockChange(f: () => void) { subs.push(f); }
/**
 * A locked project's connections, certs and history aren't sent to the UI (Api.data()), so any
 * change of lock state reloads the data before the tree and pages redraw.
 */
function set(s: LockState) {
  const changed = JSON.stringify(s) !== JSON.stringify(state);
  state = s;
  if (!changed) { for (const f of subs) f(); return; }
  S.reload().catch(() => undefined).finally(() => { for (const f of subs) f(); });
}
export async function refreshLocks() { set(await call<LockState>('projectLockState')); }

const projName = (id: string) => S.data.projects.find((p) => p.id === id)?.name ?? '项目';

function pwField(placeholder: string) {
  return h('input', { class: 'in', type: 'password', placeholder, autocomplete: 'off', spellcheck: false, style: { width: '100%' } }) as HTMLInputElement;
}

/** Ask for the project password; true once unlocked. */
export async function unlockDialog(projectId: string): Promise<boolean> {
  const pw = pwField('项目密码');
  const body = h('div', null,
    h('div', { class: 'd', style: { marginBottom: '10px', lineHeight: '1.7' } }, `「${projName(projectId)}」已锁定。输入项目密码后才能打开它的连接、查看或修改它的内容。`),
    pw);
  setTimeout(() => pw.focus(), 50);
  pw.addEventListener('keydown', (e) => { if (e.key === 'Enter') (pw.closest('.dlg')?.querySelector('.btn.pri') as HTMLElement | null)?.click(); });
  const ok = await modal<boolean>('🔒 解锁项目', body, [
    { label: '取消' },
    { label: '解锁', kind: 'pri', act: async () => { set(await call<LockState>('unlockProject', projectId, pw.value)); return true; } },
  ], 420);
  return !!ok;
}

/** Ask for a connection's password (每次连接时输入); undefined = cancelled. */
export async function connPasswordDialog(connId: string): Promise<string | undefined> {
  const c = S.data.connections.find((x) => x.id === connId);
  const pw = pwField('密码');
  const body = h('div', null,
    h('div', { class: 'd', style: { marginBottom: '10px', lineHeight: '1.7' } },
      `「${c?.name ?? '连接'}」设置了每次连接时输入密码，软件里不保存它。`, h('br'), `${c?.username ? c.username + '@' : ''}${c?.host ?? ''}${c?.port ? ':' + c.port : ''}`),
    pw);
  setTimeout(() => pw.focus(), 50);
  pw.addEventListener('keydown', (e) => { if (e.key === 'Enter') (pw.closest('.dlg')?.querySelector('.btn.pri') as HTMLElement | null)?.click(); });
  return modal<string>('输入密码', body, [{ label: '取消' }, { label: '连接', kind: 'pri', act: () => pw.value }], 420);
}

export async function setLockDialog(projectId: string) {
  const pw = pwField('项目密码（至少 4 位）');
  const pw2 = pwField('再次输入');
  pw2.style.marginTop = '8px';
  const mins = h('select', { class: 'in', style: { width: '90px', margin: '0 6px' } },
    [5, 10, 30, 60].map((n) => h('option', { value: n, selected: n === 10 ? true : undefined }, String(n)))) as HTMLSelectElement;
  const body = h('div', null,
    h('div', { class: 'd', style: { lineHeight: '1.7', marginBottom: '10px' } },
      '给「', h('b', null, projName(projectId)), '」单独设一个密码。锁定后，它的连接打不开，连接密码、私钥、证书都看不到也改不了；这些密码会用项目密码单独加密，只知道主密码也解不开。'),
    pw, pw2,
    h('div', { style: { marginTop: '10px', display: 'flex', alignItems: 'center' } }, '解锁后', mins, '分钟没有操作就自动锁上'),
    h('div', { class: 'd', style: { fontSize: '11.5px', marginTop: '8px', lineHeight: '1.6' } },
      '锁定 ShellDeck 或电脑锁屏时，所有项目也会一起锁上。', h('br'), h('b', null, '项目密码忘了就找不回'), '，这个项目里保存的密码和私钥只能重新录入。'));
  setTimeout(() => pw.focus(), 50);
  const done = await modal<boolean>('🔒 设置项目锁', body, [
    { label: '取消' },
    { label: '设置', kind: 'pri', act: async () => {
      if (pw.value.length < 4) throw new Error('项目密码至少 4 位');
      if (pw.value !== pw2.value) throw new Error('两次输入不一致');
      set(await call<LockState>('setProjectLock', projectId, pw.value, Number(mins.value)));
      return true;
    } },
  ], 460);
  if (done) toast('已设置项目锁。现在是解锁状态，右键项目选「立即锁定」，或空闲后自动锁上', 'ok');
}

export async function removeLockDialog(projectId: string) {
  const pw = pwField('项目密码');
  const body = h('div', null, h('div', { class: 'd', style: { marginBottom: '10px', lineHeight: '1.7' } },
    `取消「${projName(projectId)}」的项目锁。它的密码会回到主密码保护下，解锁 ShellDeck 后谁都能打开这个项目。`), pw);
  setTimeout(() => pw.focus(), 50);
  const done = await modal<boolean>('取消项目锁', body, [
    { label: '取消' },
    { label: '取消项目锁', kind: 'dan', act: async () => { set(await call<LockState>('removeProjectLock', projectId, pw.value)); return true; } },
  ], 420);
  if (done) toast('已取消项目锁', 'ok');
}

export async function lockNow(projectId: string) {
  set(await call<LockState>('lockProject', projectId));
  toast(`「${projName(projectId)}」已锁定，它打开的连接已断开`, 'ok');
}

/** Menu entries for a project's right-click menu. */
export function lockMenuItems(projectId: string) {
  if (!hasLock(projectId)) return [{ label: '🔒 设置项目锁…', act: () => setLockDialog(projectId) }];
  return isLocked(projectId)
    ? [{ label: '🔓 解锁项目…', act: () => unlockDialog(projectId) }]
    : [{ label: '🔒 立即锁定', act: () => lockNow(projectId) }, { label: '取消项目锁…', act: () => removeLockDialog(projectId) }];
}

/**
 * Wire prompts into call() and start the idle timer. `onLocked` lets main.ts close the tabs of a
 * project that just locked itself (the main process already closed their sessions).
 */
export function initProjectLock(onLocked: (projectId: string) => void) {
  setLockPrompts({ project: unlockDialog, conn: connPasswordDialog });
  for (const ev of ['keydown', 'mousedown', 'wheel']) window.addEventListener(ev, () => { lastInput = Date.now(); }, { capture: true, passive: true });
  setInterval(async () => {
    const idleMin = (Date.now() - lastInput) / 60000;
    for (const [pid, st] of Object.entries(state)) {
      if (st.locked || idleMin < st.autoMin) continue;
      try { set(await call<LockState>('lockProject', pid)); onLocked(pid); } catch { /* app locked meanwhile */ }
    }
  }, 15000);
  refreshLocks().catch(() => undefined);
}
