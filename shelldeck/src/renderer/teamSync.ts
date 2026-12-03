import { h, clear, toast, modal } from './util';
import { S } from './state';
import { team, TeamCallError, type SyncPreview } from './teamApi';

/**
 * Sync dialog (design/v24-team.html 图 3). Preview first (nothing changes), pick per conflict, confirm
 * production changes, then commit. Secret values are never shown, only "改了密码".
 */
const KIND: Record<string, string> = { meta: '项目信息', env: '环境', conn: '连接', console: '控制台', cert: '证书', secret: '密码 / 证书内容' };

function label(item: { kind: string; key: string; data?: any; deleted?: boolean }, side?: any): string {
  const d = side ?? item.data;
  if (item.kind === 'secret') {
    const [what, k, field] = item.key.split(':');
    const owner = what === 'conn' ? S.data.connections.find((c) => c.syncKey === k)?.name : S.data.certs.find((c) => c.syncKey === k)?.name;
    return `${owner ?? '（已删除的项）'} 的${field === 'password' ? '密码' : field === 'pem' ? '证书内容' : '私钥口令'}`;
  }
  if (item.kind === 'meta') return '项目名称 / 备注';
  return d?.name ?? S.data.connections.find((c) => c.syncKey === item.key)?.name ?? S.data.envs.find((e) => e.syncKey === item.key)?.name ?? item.key.slice(0, 8);
}
function change(item: { kind: string; deleted?: boolean }) {
  if (item.deleted) return h('span', { class: 'bad' }, '删除');
  return h('span', { class: 'b' }, item.kind === 'secret' ? '改了' : '新增 / 修改');
}
/** Short readable diff of two connection-ish objects. */
function diffText(a: any, b: any): string {
  if (a == null || b == null) return '';
  const keys = ['host', 'port', 'username', 'type', 'name', 'database', 'url', 'kind'];
  return keys.filter((k) => a[k] !== b[k]).map((k) => `${k} ${a[k] ?? '—'} → ${b[k] ?? '—'}`).join('，');
}

export async function syncDialog(projectId: string, done?: () => void) {
  const p = S.data.projects.find((x) => x.id === projectId);
  if (!p?.team) return toast('这个项目不是团队项目', 'err');
  if (p.team.revoked) return toast('你已经没有这个团队项目的权限了，它已被锁定。可以在团队页「从本机移除」', 'err');
  const body = h('div', { class: 'ts' }, h('div', { class: 'd' }, '正在对比本机和团队的内容…'));
  const res: Record<string, 'mine' | 'theirs'> = {};
  let pv: SyncPreview | undefined;
  const goBtn = h('button', { class: 'btn pri', disabled: true }, '开始同步') as HTMLButtonElement;

  const paint = () => {
    if (!pv) return;
    const unresolved = pv.conflicts.filter((c) => !res[`${c.kind}:${c.key}`]).length;
    const prodPush = pv.push.filter((c) => c.kind === 'conn' && c.data?.envKind === 'prod').length
      + pv.conflicts.filter((c) => c.kind === 'conn' && res[`${c.kind}:${c.key}`] === 'mine' && c.mine?.envKind === 'prod').length;
    goBtn.disabled = unresolved > 0;
    goBtn.textContent = unresolved ? `还有 ${unresolved} 处冲突没选` : pv.push.length || pv.pull.length || pv.conflicts.length ? '开始同步' : '已经是最新';
    goBtn.dataset.prod = String(prodPush);
    const row = (c: any, who?: string) => h('div', { class: 'ts-tr' }, h('div', null, h('span', { class: 'd' }, `${KIND[c.kind] ?? c.kind} · `), label(c)), h('div', null, change(c)), h('div', { class: 'd' }, who ?? ''));
    clear(body,
      !pv.canWrite && h('div', { class: 'tm-warn' }, '你对这个项目是只读权限：这里只会把团队里的最新内容下载到本机。'),
      pv.conflicts.length > 0 && [
        h('div', { class: 'ts-sec y' }, `⚠ ${pv.conflicts.length} 处冲突：同一项两边都改了，请逐项选择`),
        h('div', { class: 'ts-diff' },
          h('div', { class: 'ts-dh' }, h('div', null, '内容'), h('div', null, '团队里的'), h('div', null, '我的')),
          pv.conflicts.map((c) => {
            const k = `${c.kind}:${c.key}`;
            const pick = (v: 'mine' | 'theirs') => h('span', { class: `ts-pk ${res[k] === v ? 'on' : ''}`, onclick: () => { res[k] = v; paint(); } }, v === 'mine' ? '用我的' : '用团队的');
            const show = (x: any, del: boolean) => (del ? h('span', { class: 'bad' }, '已删除') : c.kind === 'secret' ? h('span', { class: 'd' }, '（已修改，不显示内容）') : h('span', { class: 'mono' }, x?.host ? `${x.host}:${x.port ?? ''}` : x?.name ?? '已修改'));
            return h('div', { class: 'ts-dr' },
              h('div', null, label(c, c.theirs ?? c.mine), h('div', { class: 'd', style: { fontSize: '11px' } }, c.kind !== 'secret' ? diffText(c.theirs, c.mine) : '')),
              h('div', null, show(c.theirs, c.theirsDeleted), h('div', { class: 'd', style: { fontSize: '11px' } }, c.theirsBy ? `${c.theirsBy}` : ''), pick('theirs')),
              h('div', null, show(c.mine, c.mineDeleted), pick('mine')));
          })),
        h('div', { class: 'row', style: { justifyContent: 'flex-end', marginTop: '6px' } },
          h('span', { class: 'lk', onclick: () => { for (const c of pv!.conflicts) res[`${c.kind}:${c.key}`] = 'theirs'; paint(); } }, '全部用团队的'),
          h('span', { class: 'lk', onclick: () => { for (const c of pv!.conflicts) res[`${c.kind}:${c.key}`] = 'mine'; paint(); } }, '全部用我的'))],
      h('div', { class: 'ts-sec' }, `要上传（我的改动 ${pv.push.length} 项）`),
      pv.push.length ? h('div', { class: 'ts-tbl' }, pv.push.map((c) => row(c))) : h('div', { class: 'd ts-none' }, pv.blocked.length ? `本机有 ${pv.blocked.length} 处改动，但你是只读成员，不会上传` : '没有'),
      h('div', { class: 'ts-sec' }, `要下载（团队里的改动 ${pv.pull.length} 项）`),
      pv.pull.length ? h('div', { class: 'ts-tbl' }, pv.pull.map((c) => row(c, c.updatedBy))) : h('div', { class: 'd ts-none' }, '没有'),
      prodPush > 0 && h('div', { class: 'tm-warn', style: { marginTop: '10px' } }, `⚠ 其中有 ${prodPush} 处是生产环境的连接，提交时会再确认一次，并记到团队日志。`));
  };

  goBtn.onclick = async () => {
    if (!pv) return;
    const prod = Number(goBtn.dataset.prod ?? 0);
    if (prod) {
      const ok = await modal<boolean>('确认提交生产环境的改动', h('div', null, `这次同步会改团队里 ${prod} 个生产环境的连接，所有成员下次同步都会拿到。`, h('br'), '确认无误再提交。'),
        [{ label: '取消' }, { label: '确认提交', kind: 'dan', value: true }], 420);
      if (!ok) return;
    }
    goBtn.disabled = true; goBtn.textContent = '同步中…';
    try {
      const r = await team.sync(projectId, res, prod > 0);
      await S.reload();
      const parts = [r.pushed && `上传 ${r.pushed} 项`, r.pulled.added + r.pulled.updated && `下载 ${r.pulled.added + r.pulled.updated} 项`, r.pulled.removed && `删除 ${r.pulled.removed} 项`, r.pulled.secrets && `密码 / 证书 ${r.pulled.secrets} 个`].filter(Boolean);
      toast(parts.length ? `同步完成：${parts.join('，')}` : '已经是最新', 'ok');
      (document.querySelector('.mask:last-of-type .dlg-head .x') as HTMLElement | null)?.click();
      done?.();
    } catch (e: any) {
      if (e instanceof TeamCallError && (e.code === 'stale' || e.code === 'conflicts')) { toast('团队里刚有新改动，已重新对比，请再看一下', 'err'); await load(); }
      else toast(e.message, 'err');
      goBtn.disabled = false; paint();
    }
  };

  const load = async () => {
    try { pv = await team.preview(projectId); paint(); } catch (e: any) { clear(body, h('div', { class: 'bad' }, e.message)); }
  };
  const shown = modal(`同步「${p.name}」`, h('div', null, h('div', { class: 'd', style: { fontSize: '12px', marginBottom: '8px' } }, `${p.code} · 上次同步 ${p.team.lastSyncAt ? new Date(p.team.lastSyncAt).toLocaleString() : '—'}`), body), [{ label: '关闭' }], 640);
  // Put the action button in the footer (it needs live enable/disable).
  setTimeout(() => document.querySelector('.mask:last-of-type .dlg-foot')?.append(goBtn), 0);
  await load();
  await shown;
}
