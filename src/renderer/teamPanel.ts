import { h, clear, toast, modal, fmtTime, call } from './util';
import { S } from './state';
import { team, ROLE_LABEL, type Overview, type Perms, type TeamProject } from './teamApi';
import { syncDialog } from './teamSync';

/**
 * 团队 page (design/v28-team3.html 图 4). Only two things happen here: signing in, and downloading /
 * updating team projects. Teams, members and permissions are managed in the admin web UI.
 * Not signed in = offline mode, which keeps every local feature (export / import packs included).
 */
/** upload: opens the main window's upload dialog for a project (passed in to avoid a circular import). */
export function teamPanel(onChanged: () => unknown = () => undefined, upload: (projectId: string) => unknown = () => undefined): HTMLElement & { refresh: () => void } {
  const el = Object.assign(h('div', { class: 'tm' }), { refresh: () => undefined as void });
  let busy: Promise<void> | null = null;
  // Keep what's on screen while reloading (no flash of 加载中 on every click); only the very first
  // load shows a placeholder. Concurrent refreshes collapse into one.
  const draw = () => (busy ??= paint().finally(() => { busy = null; }));
  el.refresh = () => { void draw(); };
  const paint = async () => {
    if (!el.firstChild) clear(el, h('div', { class: 'd', style: { padding: '20px' } }, '加载中…'));
    let st;
    try { st = await team.status(); } catch (e: any) { return clear(el, errorBox(e.message, draw)); }
    if (!st.server) return clear(el, h('div', { class: 'tm-wrap' }, head(), h('div', { class: 'tm-card' },
      h('b', null, '还没有配置服务器'), h('div', { class: 'd' }, '先到「设置 → 升级与服务器」填写公司服务器地址。团队功能和检查更新用同一台服务器。')),
      offlineNote()));
    if (!st.loggedIn) return clear(el, loginView(st.server, draw));
    if (st.offline) {
      return clear(el, h('div', { class: 'tm-wrap' }, head(),
        accountBar(st.displayName || st.username || '', null, draw),
        h('div', { class: 'tm-card' }, h('b', { class: 'y' }, '连不上服务器'), h('div', { class: 'd' }, st.error ?? ''),
          h('div', { class: 'd' }, '本机已下载的团队项目可以照常连接使用；能联网后点「刷新」再更新。'),
          h('div', null, h('button', { class: 'btn', onclick: draw }, '⟳ 重试')))));
    }
    let ov: Overview;
    try { ov = await team.overview(); } catch (e: any) { return clear(el, errorBox(e.message, draw)); }
    // Permissions may have changed (removed from a team, project taken down): tell the user once.
    if (ov.revoked.length) toast(`已失去权限，已锁定：${ov.revoked.join('、')}`, 'err');
    if (ov.deleted.length) toast(`团队里已删除：${ov.deleted.join('、')}。本机副本还能用，可以重新上传或转为我的项目`, 'info');
    if (ov.restored.length) toast(`已恢复：${ov.restored.join('、')}`, 'ok');
    // The main process just updated lock state; the locked list below reads S.data, so wait for the
    // renderer's copy to reload before painting, or it shows the previous state.
    if (ov.revoked.length || ov.deleted.length || ov.restored.length) await onChanged();
    const first = ov.teams[0];
    clear(el, h('div', { class: 'tm-wrap' },
      head(),
      accountBar(st.displayName || st.username || '', ov.teams.length === 1 ? { team: first.name, perms: first.permissions } : null, draw),
      ov.teams.length ? ov.teams.map((t) => teamBlock(t, ov.teams.length > 1, () => { onChanged(); draw(); }))
        : h('div', { class: 'tm-card' }, h('b', null, '你还不在任何团队里'), h('div', { class: 'd' }, '请找管理员在管理后台把你的账号加进团队。加好后点「刷新」。'),
          h('div', null, h('button', { class: 'btn', onclick: draw }, '⟳ 刷新'))),
      deletedLocal(() => { onChanged(); draw(); }, (id) => Promise.resolve(upload(id)).then(() => { onChanged(); draw(); })),
      lockedLocal(ov, () => { onChanged(); draw(); })));
  };
  draw();
  return el;
}

const head = () => h('div', { class: 'tm-head' }, h('b', null, '团队'), h('span', { class: 'd' }, '登录公司账号后，可以下载和同步团队项目。'));
const offlineNote = () => h('div', { class: 'tm-note' }, h('b', null, '不登录也能用全部功能。'), '在客户电脑上连不到公司内网时，用「导出项目包 / 导入项目包」把项目带过去就行。');
const errorBox = (msg: string, retry: () => void) => h('div', { class: 'tm-wrap' }, head(),
  h('div', { class: 'tm-card' }, h('b', { class: 'bad' }, msg), h('div', null, h('button', { class: 'btn', onclick: retry }, '重试'))), offlineNote());

function loginView(server: string, done: () => void) {
  const u = h('input', { class: 'in', autocomplete: 'username', spellcheck: false }) as HTMLInputElement;
  const p = h('input', { class: 'in', type: 'password', autocomplete: 'current-password' }) as HTMLInputElement;
  const err = h('div', { class: 'bad tm-err' });
  const btn = h('button', { class: 'btn pri' }, '登录') as HTMLButtonElement;
  const rem = h('input', { type: 'checkbox', class: 'tm-rem' }) as HTMLInputElement;
  const auto = h('input', { type: 'checkbox', class: 'tm-auto' }) as HTMLInputElement;
  // A remembered password is never sent to the renderer: the field shows a placeholder and an empty
  // password tells the main process to use the saved one.
  let savedFor = '';
  rem.onchange = () => { if (!rem.checked) auto.checked = false; };
  auto.onchange = () => { if (auto.checked) rem.checked = true; };
  u.addEventListener('input', () => { if (savedFor && u.value.trim() !== savedFor) { savedFor = ''; p.placeholder = ''; } });
  p.addEventListener('input', () => { if (p.value) { savedFor = ''; p.placeholder = ''; } });
  team.saved().then((s) => {
    if (!s.username) return;
    u.value = s.username; rem.checked = s.remember; auto.checked = s.auto;
    if (s.hasPassword) { savedFor = s.username; p.placeholder = '已记住密码，直接点登录'; btn.focus(); } else p.focus();
  }).catch(() => undefined);
  const go = async () => {
    const usePw = !p.value && savedFor === u.value.trim();
    if (!u.value.trim() || (!p.value && !usePw)) { err.textContent = '请输入用户名和密码'; return; }
    btn.disabled = true; err.textContent = '';
    try { await team.login(u.value.trim(), p.value, { remember: rem.checked, auto: auto.checked }); toast('已登录'); done(); }
    catch (e: any) { err.textContent = e.message; p.value = ''; savedFor = ''; p.placeholder = ''; p.focus(); } finally { btn.disabled = false; }
  };
  btn.onclick = go;
  for (const i of [u, p]) i.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  setTimeout(() => { if (!u.value) u.focus(); }, 0);
  return h('div', { class: 'tm-wrap' }, head(),
    h('div', { class: 'tm-card tm-login' },
      h('div', { class: 'tm-l' }, '服务器'), h('div', { class: 'tm-srv mono' }, server),
      h('div', { class: 'tm-l' }, '用户名'), u, h('div', { class: 'tm-l' }, '密码'), p,
      h('div', { class: 'tm-opts' },
        h('label', { title: '用户名和密码加密存在本机密码库里（和连接密码一样）' }, rem, '记住密码'),
        h('label', { title: '登录过期后自动重新登录；启动时也自动登录。手动「退出登录」会关掉它' }, auto, '自动登录')),
      err,
      h('div', { class: 'tm-row' }, btn, h('span', { class: 'd' }, '账号找管理员开'))),
    offlineNote());
}

function permPills(p: Perms) {
  const pill = (on: boolean, yes: string, no: string) => h('span', { class: `tm-pill ${on ? 'ok' : 'off'}` }, on ? yes : no);
  return h('span', { class: 'tm-perms' },
    h('span', { class: 'tm-pill' }, ROLE_LABEL[p.role]),
    pill(true, '可下载', ''),
    pill(p.write, '可编辑', '不能编辑'),
    pill(p.upload, '可上传', '不能上传'),
    pill(p.export, '可导出离线包', '不能导出离线包'));
}

function accountBar(name: string, one: { team: string; perms: Perms } | null, redraw: () => void) {
  return h('div', { class: 'tm-acct' },
    h('span', { class: 'tm-av' }, (name || '?').slice(0, 1).toUpperCase()),
    h('div', { class: 'tm-who' },
      h('div', null, h('b', null, name), one && h('span', { class: 'd' }, ` · ${one.team}`)),
      one && permPills(one.perms)),
    h('span', { class: 'grow' }),
    h('button', { class: 'btn sm', onclick: redraw }, '⟳ 刷新'),
    h('button', { class: 'btn sm', onclick: async () => {
      const ok = await modal<boolean>('退出登录？', h('div', null, '退出后回到离线模式。已经下载的团队项目留在本机，可以继续连接使用；能不能导出、改，按退出前的权限。'),
        [{ label: '取消' }, { label: '退出登录', kind: 'pri', value: true }], 420);
      if (!ok) return;
      await team.logout(); toast('已退出，进入离线模式'); redraw();
    } }, '退出登录'));
}

function teamBlock(t: Overview['teams'][number], showName: boolean, changed: () => void) {
  const perms = t.permissions;
  const row = (p: TeamProject) => {
    const st = p.local ? (p.local.behind ? h('span', { class: 'tm-pill warn' }, '有新改动') : h('span', { class: 'tm-pill ok' }, '已下载')) : h('span', { class: 'tm-pill off' }, '未下载');
    const act = p.local
      ? h('button', { class: `btn sm ${p.local.behind ? 'pri' : ''}`, onclick: () => syncDialog(p.local!.projectId, changed) }, p.permissions.write ? '⟳ 同步' : '⟳ 更新')
      : p.codeTaken
        ? h('button', { class: 'btn sm', disabled: true, title: `本机项目「${p.codeTaken}」用了同一个编号 ${p.code}` }, '编号冲突')
        : h('button', { class: 'btn sm', onclick: async (e: Event) => {
          const b = e.currentTarget as HTMLButtonElement;
          b.disabled = true; b.textContent = '下载中…';
          try { const r = await team.download(t.id, p.id); toast(`已下载「${p.name}」：${r.added} 项，${r.secrets} 个密码`); changed(); }
          catch (er: any) { toast(er.message, 'err'); b.disabled = false; b.textContent = '⬇ 下载'; }
        } }, '⬇ 下载');
    return h('div', { class: 'tm-pr' },
      h('div', { class: 'tm-pn' }, h('b', null, p.name), h('small', null, `${p.code} · ${p.conns} 个连接`)),
      h('div', null, st),
      h('div', { class: 'd' }, p.updatedAt ? `${fmtTime(new Date(p.updatedAt).getTime())}${p.updatedBy ? ` · ${p.updatedBy}` : ''}` : '—'),
      h('div', { class: 'tm-pa' }, act));
  };
  return h('div', { class: 'tm-team' },
    h('div', { class: 'tm-th2' }, h('b', null, showName ? t.name : '团队项目'), h('span', { class: 'd' }, ` ${t.projects.length} 个 · 权限由管理员在后台设置`),
      showName && permPills(perms)),
    t.projects.length ? h('div', { class: 'tm-tbl' }, t.projects.map(row))
      : h('div', { class: 'tm-card d' }, '这个团队还没有项目。', perms.upload ? '你可以在自己的项目上右键「上传到团队」。' : ''),
    h('div', { class: 'tm-hint' },
      !perms.write ? '只读：下载和更新会覆盖本机的这些项目，本机不能改。需要修改或上传，找管理员开权限。'
        : perms.upload ? '可编辑：本机改了点「同步」传回团队。自己的项目可以右键「上传到团队」。'
          : '可编辑：本机改了点「同步」传回团队。要上传新项目，找管理员开「上传」权限。'));
}

/** Team projects on this machine that the server no longer shows me: locked, removable. */
function lockedLocal(ov: Overview, changed: () => void) {
  const seen = new Set(ov.teams.flatMap((t) => t.projects.map((p) => p.id)));
  // Deleted ones are not locked (they're still usable), so list them separately with their choices.
  const gone = S.data.projects.filter((p) => p.team && p.team.revoked?.reason !== 'deleted' && (p.team.revoked || !seen.has(p.team.teamProjectId)));
  if (!gone.length) return null;
  return h('div', { class: 'tm-team' },
    h('div', { class: 'tm-th2' }, h('b', { class: 'bad' }, '已失去权限'), h('span', { class: 'd' }, ' 本机还留着，但已锁定：不能连接、不能导出')),
    h('div', { class: 'tm-tbl' }, gone.map((p) => h('div', { class: 'tm-pr' },
      h('div', { class: 'tm-pn' }, h('b', null, p.name), h('small', null, p.code)),
      h('div', null, h('span', { class: 'tm-pill bad' }, '🔒 已锁定')),
      h('div', { class: 'd' }, p.team?.revoked?.reason === 'archived' ? '项目被下架' : '已被移出团队'),
      h('div', { class: 'tm-pa' }, h('button', { class: 'btn sm dan', onclick: async () => {
        const ok = await modal<boolean>(`从本机移除「${p.name}」？`, h('div', null, '只删除这台电脑上的副本（包括保存的密码）。服务器上的不受影响。'),
          [{ label: '取消' }, { label: '移除', kind: 'dan', value: true }], 420);
        if (!ok) return;
        try { await call('deleteProject', p.id); await S.reload(); toast('已移除'); changed(); }
        catch (e: any) { toast(e.message, 'err'); }
      } }, '从本机移除'))))));
}

/** Team projects deleted on the server whose local copy is still here: the user decides. */
function deletedLocal(changed: () => void, upload: (projectId: string) => unknown) {
  const list = S.data.projects.filter((p) => p.team?.revoked?.reason === 'deleted');
  if (!list.length) return null;
  return h('div', { class: 'tm-team' },
    h('div', { class: 'tm-th2' }, h('b', { class: 'y' }, '团队里已删除'), h('span', { class: 'd' }, ' 本机副本还能正常用。管理员可以从回收站恢复；你也可以自己选：')),
    h('div', { class: 'tm-tbl' }, list.map((p) => h('div', { class: 'tm-pr' },
      h('div', { class: 'tm-pn' }, h('b', null, p.name), h('small', null, p.code)),
      h('div', null, h('span', { class: 'tm-pill warn' }, '已删除')),
      h('div', { class: 'd' }, '等恢复，或者：'),
      h('div', { class: 'tm-pa tm-pa2' },
        h('button', { class: 'btn sm', onclick: async () => {
          const ok = await modal<boolean>(`把「${p.name}」转为我的项目？`, h('div', null, '转过来以后它就是你自己的项目：可以随便改、离线导出，以后也可以再上传到团队。连接、密码、证书都留在本机。'),
            [{ label: '取消' }, { label: '转为我的项目', kind: 'pri', value: true }], 440);
          if (!ok) return;
          try { await team.detach(p.id); await S.reload(); toast('已转为你自己的项目'); changed(); } catch (e: any) { toast(e.message, 'err'); }
        } }, '转为我的项目'),
        h('button', { class: 'btn sm pri', onclick: () => upload(p.id) }, '重新上传…'))))));
}
