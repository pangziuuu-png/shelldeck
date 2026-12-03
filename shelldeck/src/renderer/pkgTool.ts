import { h, clear, toast, modal } from './util';
import { S } from './state';
import { icon } from './icons';
import { connPasswordDialog } from './projectLockUi';

/**
 * 工具箱 → 软件下载 (design/v40-pkgs.html 图 1-3). The main process (main/pkgs.ts) does the
 * downloading and verifying; this page lists, shows progress and sends packages to a server.
 */
type Cat = 'pc' | 'server' | 'link';
interface Ver { id: string; version: string; fileName: string; size: number; sha256: string; url: string }
interface Pkg { id: string; name: string; category: Cat; description: string; archs: string[]; url?: string; postCmd?: string; version?: Ver }
interface Local { name: string; version: string; file: string; size: number; sha256: string; at: number }
type Dl = { phase: 'downloading'; got: number; total: number; bps: number } | { phase: 'paused'; got: number; total: number; error?: string }
  | { phase: 'verifying'; got: number; total: number } | { phase: 'done'; file: string } | { phase: 'failed'; error: string };
interface ListR { packages: Pkg[]; local: Record<string, Local>; fetchedAt?: number; server?: string; offline?: string; downloads: Record<string, Dl>; dir: string; usedBytes: number }

const pk = () => (window as any).sd.pkg as Record<string, (...a: unknown[]) => Promise<{ ok: boolean; value?: any; error?: string; code?: string }>>;
const call = async <T = any>(m: string, ...a: unknown[]): Promise<T> => {
  const r = await pk()[m](...a);
  if (!r.ok) throw Object.assign(new Error(r.error ?? '失败'), { code: r.code });
  return r.value as T;
};
const CAT: Record<Cat, string> = { pc: '电脑上用', server: '服务器上用', link: '外部链接' };
const ARCH: Record<string, string> = { win: 'Windows', x86_64: 'x86_64', aarch64: 'aarch64' };
const sz = (n: number) => (n >= 1073741824 ? `${(n / 1073741824).toFixed(1)} GB` : n >= 1048576 ? `${(n / 1048576).toFixed(n >= 104857600 ? 0 : 1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`);
const ago = (t?: number) => { if (!t) return ''; const m = Math.round((Date.now() - t) / 60000); return m < 1 ? '刚刚刷新' : m < 60 ? `${m} 分钟前刷新` : `${Math.round(m / 60)} 小时前刷新`; };
/** Icon text: known tools get their usual short name; otherwise initials (Wireshark -> WS). */
const KNOWN: [RegExp, string][] = [[/wireshark/i, 'WS'], [/notepad/i, 'N++'], [/7-?zip/i, '7z'], [/jdk|java/i, 'JDK'], [/rpm/i, 'RPM'], [/k3s/i, 'K3s'], [/k8s|kube/i, 'K8s'], [/docker/i, 'DK'], [/aiss/i, 'AI'], [/redis/i, 'RD'], [/nginx/i, 'NG'], [/python/i, 'PY'], [/node/i, 'JS'], [/winscp/i, 'WS'], [/putty/i, 'PT'], [/mysql/i, 'MY'], [/postgre/i, 'PG']];
const badge = (name: string) => {
  const k = KNOWN.find(([r]) => r.test(name));
  if (k) return k[1];
  const words = name.match(/[A-Za-z][a-z]*|[0-9]+/g) ?? [];
  return (words.length > 1 ? words.slice(0, 2).map((w) => w[0]).join('') : (words[0] ?? name).slice(0, 2)).toUpperCase();
};

export function pkgTool(): HTMLElement {
  let data: ListR | undefined;
  let err: { msg: string; code?: string } | undefined;
  let filter: 'all' | Cat = 'all';
  let q = '';
  const root = h('div', { class: 'tl-tool pkg-tool' });
  const body = h('div', { class: 'pkg-body' });

  const load = async () => {
    try { data = await call<ListR>('list'); err = undefined; } catch (e: any) { err = { msg: e.message, code: e.code }; }
    draw();
  };
  // Progress events from the main process.
  (window as any).sd.on('pkg:event', (id: string, st: Dl) => {
    if (!data) return;
    data.downloads[id] = st;
    if (st.phase === 'done') { toast(`已下载 ${data.packages.find((p) => p.id === id)?.name ?? ''}，SHA-256 校验通过`, 'ok'); load(); return; }
    if (st.phase === 'failed') toast(st.error, 'err');
    const row = root.querySelector(`[data-pkg="${id}"]`);
    if (row && root.isConnected) row.replaceWith(rowOf(data.packages.find((p) => p.id === id)!));
  });

  const stateOf = (p: Pkg): 'have' | 'update' | 'none' => {
    const l = data?.local[p.id];
    if (!l) return 'none';
    return p.version && l.version !== p.version.version ? 'update' : 'have';
  };
  const act = (label: string, f: () => unknown, kind = '') => h('button', { type: 'button', class: `btn sm ${kind}`, onclick: async () => { try { await f(); } catch (e: any) { toast(e.message, 'err'); } } }, label);

  const rowOf = (p: Pkg): HTMLElement => {
    const dl = data?.downloads[p.id];
    const st = stateOf(p);
    const l = data?.local[p.id];
    const busy = dl && (dl.phase === 'downloading' || dl.phase === 'verifying');
    const paused = dl && dl.phase === 'paused';
    const pct = dl && 'got' in dl && dl.total ? Math.floor((dl.got / dl.total) * 100) : 0;
    const status = p.category === 'link' ? null
      : busy ? h('div', { class: 'pkg-prog' },
        h('div', { class: 'pkg-pl' }, h('span', null, dl.phase === 'verifying' ? '正在校验 SHA-256…' : `${sz(dl.got)} / ${sz(dl.total)} · ${pct}%`),
          dl.phase === 'downloading' && dl.bps > 0 && h('span', { class: 'd' }, `${sz(dl.bps)}/s · 还剩 ${Math.max(1, Math.round((dl.total - dl.got) / dl.bps))} 秒`)),
        h('div', { class: 'pkg-bar' }, h('i', { style: { width: `${pct}%` } })))
      : paused ? h('div', { class: 'pkg-prog' },
        h('div', { class: 'pkg-pl warn' }, h('span', null, dl.error ? `已暂停 · ${dl.error}` : '已暂停'), h('span', { class: 'd' }, `已下 ${sz(dl.got)}`)),
        h('div', { class: 'pkg-bar warn' }, h('i', { style: { width: `${pct}%` } })))
      : dl?.phase === 'failed' ? h('span', { class: 'pkg-st bad' }, `✗ ${dl.error}`)
      : st === 'have' ? h('span', { class: 'pkg-st ok' }, h('i'), '已下载')
      : st === 'update' ? h('span', { class: 'pkg-st up' }, h('i'), '有新版本', h('small', null, `本机 ${l!.version}`))
      : h('span', { class: 'pkg-st no' }, h('i'), '未下载');
    const acts = p.category === 'link'
      ? [act('↗ 浏览器打开', () => window.open(p.url!, '_blank'))]
      : busy ? [act('⏸ 暂停', () => call('pause', p.id)), act('✕', () => call('cancel', p.id).then(load), 'ghost')]
      : paused ? [act('▶ 继续', () => call('download', p.id), 'pri'), act('✕', () => call('cancel', p.id).then(load), 'ghost')]
      : st === 'none' || dl?.phase === 'failed' ? [act(dl?.phase === 'failed' ? '⟳ 重新下载' : '⇩ 下载', () => call('download', p.id))]
      : [
        st === 'update' && act('⇩ 更新', () => call('download', p.id), 'pri'),
        act('📁 打开位置', () => call('show', p.id)),
        p.category === 'pc' && act('▶ 安装', () => install(p)),
        p.category === 'server' && act('⇪ 传到服务器', () => toServer(p), st === 'update' ? '' : 'pri'),
      ];
    return h('div', { class: 'pkg', 'data-pkg': p.id },
      h('div', { class: 'pkg-ic' }, p.category === 'link' ? '↗' : badge(p.name)),
      h('div', { class: 'pkg-nm' }, h('b', null, p.name), h('div', null,
        p.category === 'link' ? h('span', { class: 'pkg-tag t-link' }, '外部链接') : p.archs.map((a) => h('span', { class: `pkg-tag t-${a}` }, ARCH[a] ?? a)))),
      h('div', { class: 'pkg-v mono' }, p.version?.version ?? '—'),
      h('div', { class: 'pkg-sz' }, p.version ? sz(p.version.size) : '—'),
      h('div', { class: 'pkg-ds' }, p.description),
      h('div', { class: 'pkg-s' }, status),
      h('div', { class: 'pkg-acts' }, acts));
  };

  const install = async (p: Pkg) => {
    const ok = await modal<boolean>(`安装 ${p.name}？`, h('div', null, '会用 Windows 打开这个安装包（和双击一样，系统会弹出权限确认）。', h('br'),
      h('span', { class: 'd' }, `文件已通过 SHA-256 校验：${data?.local[p.id]?.sha256.slice(0, 16)}…`)), [{ label: '取消' }, { label: '打开安装包', kind: 'pri', value: true }], 460);
    if (ok) await call('open', p.id);
  };

  const toServer = async (p: Pkg) => {
    const l = data!.local[p.id];
    const ssh = S.data.connections.filter((c) => c.type === 'ssh');
    if (!ssh.length) return toast('还没有 SSH 连接，先在项目里建一个', 'err');
    const label = (c: (typeof ssh)[number]) => {
      const env = S.data.envs.find((e) => e.id === c.envId);
      const proj = env && S.data.projects.find((x) => x.id === env.projectId);
      const via = c.jumpChain.length ? `（经 ${c.jumpChain.map((id) => S.conn(id)?.name ?? '?').join(' → ')}）` : '';
      return `${proj?.name ?? ''} · ${env?.name ?? ''} · ${c.name} ${c.host}${via}`;
    };
    const last = localStorage.getItem('sd.pkg.lastConn');
    const sel = h('select', { class: 'in' }, ssh.map((c) => h('option', { value: c.id, selected: c.id === last ? true : undefined }, label(c)))) as HTMLSelectElement;
    const dir = h('input', { class: 'in mono', value: localStorage.getItem('sd.pkg.lastDir') || '/home/packages/' }) as HTMLInputElement;
    const fileName = l.file.split(/[\\/]/).pop()!;
    const cmdOf = () => (p.postCmd ?? '').replace(/\{dir\}/g, dir.value.replace(/\/+$/, '') || '/').replace(/\{file\}/g, fileName);
    const runCb = h('input', { type: 'checkbox' }) as HTMLInputElement;
    const cmdBox = h('pre', { class: 'pkg-cmd mono' });
    const upd = () => (cmdBox.textContent = cmdOf());
    dir.addEventListener('input', upd); upd();
    const prog = h('div', { class: 'pkg-prog', style: { display: 'none' } }, h('div', { class: 'pkg-pl' }, h('span', { class: 'l' }), h('span', { class: 'd r' })), h('div', { class: 'pkg-bar' }, h('i')));
    const off = (window as any).sd.on('transfer:progress', (job: string, done: number, total: number) => {
      if (job !== `pkg:${sel.value}`) return;
      prog.style.display = '';
      (prog.querySelector('.l') as HTMLElement).textContent = `${sz(done)} / ${sz(total)} · ${Math.floor((done / total) * 100)}%`;
      (prog.querySelector('i') as HTMLElement).style.width = `${(done / total) * 100}%`;
      if (done >= total) (prog.querySelector('.r') as HTMLElement).textContent = '在服务器上核对 SHA-256…';
    });
    const r = await modal<any>('⇪ 传到服务器', h('div', { class: 'pkg-dlg' },
      h('div', { class: 'pkg-note' }, `${p.name} · ${l.version} · ${sz(l.size)} · `, h('span', { class: 'mono' }, fileName)),
      h('label', { class: 'cf-fl' }, 'SSH 连接 *'), sel, h('div', { class: 'cf-fh' }, '项目树里的 SSH 连接都能选；经跳板的会自动走隧道'),
      h('label', { class: 'cf-fl' }, '目标目录 *'), dir, h('div', { class: 'cf-fh' }, '目录不存在会自动创建；同名文件会被覆盖'),
      p.postCmd && [h('label', { class: 'chk' }, runCb, ' 上传后执行'), cmdBox],
      h('div', { class: 'cf-fh' }, '传完会在服务器上执行 sha256sum 核对，一致才算成功。'), prog),
    [{ label: '取消' }, { label: '⇪ 开始上传', kind: 'pri', act: async () => {
      const c = S.conn(sel.value)!;
      localStorage.setItem('sd.pkg.lastConn', c.id); localStorage.setItem('sd.pkg.lastDir', dir.value);
      // 每次连接时输入密码: ask here and pass it along once (memory only, like openSession).
      const pw = c.askPassword && c.authMethod !== 'key' ? await connPasswordDialog(c.id) : undefined;
      if (c.askPassword && c.authMethod !== 'key' && pw === undefined) throw new Error('已取消');
      return call('toServer', p.id, c.id, dir.value, runCb.checked && p.postCmd ? cmdOf() : null, pw);
    } }], 600);
    off?.();
    if (r) toast(`已上传到 ${r.remote}，SHA-256 一致${r.output !== undefined ? '，命令已执行' : ''}`, 'ok');
  };

  const draw = () => {
    const src = root.querySelector('.pkg-src');
    if (src) src.textContent = data?.server ? `来自 ${data.server} · ${ago(data.fetchedAt)}` : '';
    if (err && !data) {
      clear(body, h('div', { class: 'pkg-empty' }, h('b', null, err.code === 'not_logged_in' ? '登录后才能下载工具包' : '连不上服务器'), h('div', { class: 'd' }, err.msg),
        h('button', { class: 'btn', onclick: load }, '⟳ 重试')));
      return;
    }
    if (!data) { clear(body, h('div', { class: 'd' }, '加载中…')); return; }
    const all = data.packages.filter((p) => !q || `${p.name} ${p.description}`.toLowerCase().includes(q.toLowerCase()));
    const shown = all.filter((p) => filter === 'all' || p.category === filter);
    const n = (c: Cat) => all.filter((p) => p.category === c).length;
    const missing = data.packages.filter((p) => p.category !== 'link' && stateOf(p) !== 'have' && !(data!.downloads[p.id]?.phase === 'downloading'));
    const missingBytes = missing.reduce((a, p) => a + (p.version?.size ?? 0), 0);
    const sec = (c: Cat, title: string) => {
      const items = shown.filter((p) => p.category === c);
      return items.length ? [h('div', { class: 'pkg-sec' }, title), items.map(rowOf)] : null;
    };
    clear(body,
      data.offline && h('div', { class: 'pkg-off' }, `连不上服务器，显示的是上次的列表（${ago(data.fetchedAt).replace('刷新', '')}）。已下载的包照常能用。`, h('span', { class: 'd' }, data.offline)),
      h('div', { class: 'pkg-bar0' },
        h('span', { class: 'seg' }, ([['all', '全部', all.length], ['pc', '电脑上用', n('pc')], ['server', '服务器上用', n('server')], ['link', '外部链接', n('link')]] as [typeof filter, string, number][])
          .map(([k, l, c]) => h('span', { class: filter === k ? 'on' : '', onclick: () => { filter = k; draw(); } }, l, h('small', null, String(c))))),
        h('input', { class: 'in pkg-q', placeholder: '⌕ 搜名称、说明', value: q, oninput: (e: any) => { q = e.target.value; draw(); (body.querySelector('.pkg-q') as HTMLInputElement)?.focus(); } }),
        h('span', { class: 'grow' }),
        act('📁 打开下载目录', () => call('openDir')),
        missing.length > 0 && act(`⇩ 全部下载（未下载 ${missing.length} 个 · ${sz(missingBytes)}）`, async () => {
          const ok = await modal<boolean>('全部下载', h('div', null, `下载 ${missing.length} 个工具包，共 ${sz(missingBytes)}：`, h('ul', { class: 'pkg-ul' }, missing.map((p) => h('li', null, `${p.name} ${p.version?.version ?? ''} · ${sz(p.version?.size ?? 0)}`)))), [{ label: '取消' }, { label: '开始下载', kind: 'pri', value: true }], 460);
          if (!ok) return;
          // One after another, so a slow link isn't split across many files.
          for (const p of missing) {
            await call('download', p.id);
            await new Promise<void>((res) => { const t = setInterval(() => { const s = data?.downloads[p.id]?.phase; if (s !== 'downloading' && s !== 'verifying') { clearInterval(t); res(); } }, 500); });
          }
        }, 'pri')),
      !shown.length && h('div', { class: 'pkg-empty' }, h('b', null, data.packages.length ? '没有匹配的工具包' : '服务器上还没有工具包'), h('div', { class: 'd' }, data.packages.length ? '' : '管理员在后台「工具包」里上传后，这里就能下载')),
      sec('pc', '电脑上用 · WINDOWS'), sec('server', '服务器上用 · LINUX'), sec('link', '外部链接'),
      h('div', { class: 'pkg-foot' }, '下载目录 ', h('span', { class: 'mono' }, data.dir), ` · 已用 ${sz(data.usedBytes)}`, h('span', { class: 'grow' }),
        act('清理旧版本', async () => { const n2 = await call<number>('cleanOld'); toast(n2 ? `已清理 ${sz(n2)}` : '没有旧版本', 'ok'); load(); }, 'ghost')));
  };

  clear(root,
    h('div', { class: 'tl-head' }, h('b', null, '⇩ 软件下载'), h('span', { class: 'd pkg-src' }), h('span', { class: 'grow' }),
      h('button', { class: 'btn sm ghost', onclick: async (e: Event) => {
        const b = e.currentTarget as HTMLButtonElement;
        b.disabled = true;
        await load();
        b.disabled = false;
        toast(err ? `刷新失败：${err.msg}` : '已刷新', err ? 'err' : 'ok');
      } }, icon('refresh'), ' 刷新')),
    body);
  load();
  return root;
}
