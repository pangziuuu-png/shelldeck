import { h, clear, call, toast, modal, confirmDelete, ENV_CLASS } from './util';
import { S, onChange } from './state';

export interface ConsoleTemplate { key: string; name: string; port: number; path: string; abbr?: string; scheme?: 'http' | 'https' }
export interface ConsoleEntry { id: string; envId: string; name: string; url: string; ipFrom?: string; note?: string; abbr?: string; viaJump?: boolean; group?: import('./state').TreeGroup }
interface Resolved { url?: string; host?: string; port?: number; ipFromName?: string; problem?: string }
type Row = ConsoleEntry & { resolved: Resolved };
interface ListResult { entries: Row[]; templates: ConsoleTemplate[]; builtinCount: number }
type Probe = { ok: boolean; ms?: number; error?: string };

/** Badge colors cycle by a hash of the name so each service keeps its color. */
const BADGE = ['c-bl', 'c-pu', 'c-gr', 'c-ye', 'c-or', 'c-cy'];
const badgeClass = (name: string) => BADGE[[...name].reduce((a, ch) => a + ch.charCodeAt(0), 0) % BADGE.length];
export const abbrOf = (name: string, abbr?: string) => (abbr || name.replace(/[^A-Za-z0-9]/g, '').slice(0, 2) || name.slice(0, 2)).toUpperCase();
const badge = (name: string, abbr?: string, small = false) => h('span', { class: `cs-ic ${badgeClass(name)} ${small ? 'sm' : ''}` }, abbrOf(name, abbr));
const tplUrl = (t: Pick<ConsoleTemplate, 'port' | 'path' | 'scheme'>) => `${t.scheme ?? 'http'}://{ip}:${t.port}${t.path ?? ''}`;

/** Cached list so the project tree can render consoles synchronously. Refreshed on every change. */
let cache: ListResult | undefined;
const listeners = new Set<() => void>();
export async function reloadConsoles() {
  cache = await call<ListResult>('consoleList');
  for (const f of listeners) f();
  return cache;
}
export function consolesOf(envId: string): Row[] {
  return (cache?.entries ?? []).filter((e) => e.envId === envId);
}
/** Redraw something whenever consoles change (and when the app data reloads, since SSH IPs feed {ip}). */
export function onConsolesChange(f: () => void) { listeners.add(f); }
onChange(() => { reloadConsoles().catch(() => undefined); });

export async function openConsole(e: Pick<ConsoleEntry, 'id' | 'name'>) {
  try {
    const r = await call<{ url: string; forward?: number }>('consoleOpen', e.id);
    toast(r.forward ? `已经跳板机转发到本机 ${r.forward}，正在打开 ${e.name}` : `正在打开 ${e.name}`, 'ok');
  } catch (err: any) { toast(`打不开 ${e.name}：${err.message}`, 'err'); }
}

const envLabel = (envId: string) => {
  const env = S.data.envs.find((x) => x.id === envId);
  const p = env && S.data.projects.find((x) => x.id === env.projectId);
  return env ? `${p?.name ?? '?'} / ${env.name}` : '?';
};

// ---------------- page ----------------

export function consolePanel(): HTMLElement {
  let sel = localStorage.getItem('sd.console.env') ?? '';
  const probes = new Map<string, Probe | 'pending'>();
  const tree = h('div', { class: 'ct-tree' });
  const right = h('div', { class: 'ct-right' });

  const pickEnv = (id: string) => { sel = id; localStorage.setItem('sd.console.env', id); draw(); };
  // Collapsed projects in the tree, remembered across restarts.
  const fold = new Set<string>((() => { try { return JSON.parse(localStorage.getItem('sd.console.fold') ?? '[]'); } catch { return []; } })());
  const toggleFold = (pid: string) => {
    if (fold.has(pid)) fold.delete(pid); else fold.add(pid);
    localStorage.setItem('sd.console.fold', JSON.stringify([...fold]));
    drawTree();
  };

  const drawTree = () => {
    const d = S.data;
    clear(tree,
      h('h4', null, '按环境'),
      !d.projects.length && h('div', { class: 'd', style: { padding: '8px', fontSize: '12px', lineHeight: '1.7' } }, '还没有项目。先在左侧项目栏新建项目。'),
      d.projects.map((p) => [
        h('div', { class: `tn grp ${fold.has(p.id) ? 'folded' : ''}`, title: fold.has(p.id) ? '展开' : '收起', onclick: () => toggleFold(p.id) },
          h('span', { class: 'ct-caret' }, fold.has(p.id) ? '▸' : '▾'), h('span', null, p.name),
          fold.has(p.id) && h('small', null, d.envs.filter((e) => e.projectId === p.id).reduce((n, e) => n + consolesOf(e.id).length, 0) || '')),
        !fold.has(p.id) && d.envs.filter((e) => e.projectId === p.id).map((e) =>
          h('div', { class: `tn l1 ${sel === e.id ? 'sel' : ''}`, onclick: () => pickEnv(e.id) },
            h('span', { class: `tag ${ENV_CLASS[e.kind]}` }, e.name), h('small', null, consolesOf(e.id).length || ''))),
      ]));
  };

  const card = (e: Row) => {
    const pr = probes.get(e.id);
    const status = pr === 'pending' ? h('span', { class: 'chip' }, '检测中…')
      : pr ? (pr.ok ? h('span', { class: 'chip ok' }, e.viaJump ? '● 经跳板机' : `● 可访问${pr.ms !== undefined ? ` ${pr.ms}ms` : ''}`) : h('span', { class: 'chip bad', title: pr.error }, `● ${pr.error ?? '连不上'}`))
      : null;
    return h('div', { class: 'cs-card', ondblclick: () => openConsole(e) },
      h('div', { class: 'cs-acts' },
        h('span', { title: '编辑', onclick: () => editConsole(sel, e) }, '✎'),
        h('span', { title: '复制一份', onclick: () => editConsole(sel, { ...e, id: '', name: `${e.name}-副本` }) }, '⧉'),
        h('span', { title: '删除', onclick: async () => {
          if (!(await confirmDelete('删除控制台', `确定删除「${e.name}」？`, [['环境', envLabel(e.envId)], ['地址', e.resolved.url ?? e.url]]))) return;
          await call('consoleDelete', e.id); await reloadConsoles();
        } }, '🗑')),
      h('div', { class: 't' }, badge(e.name, e.abbr), h('span', { class: 'nm' }, e.name)),
      h('div', { class: 'url', title: e.url }, e.resolved.url ?? e.url),
      e.resolved.problem && h('div', { class: 'r', style: { fontSize: '11.5px', marginTop: '3px' } }, e.resolved.problem),
      h('div', { class: 'meta' },
        e.viaJump && h('span', { class: 'chip tun' }, '⇄ 经跳板机'),
        status,
        e.note && h('span', { class: 'chip', title: e.note }, e.note.length > 18 ? e.note.slice(0, 18) + '…' : e.note),
        h('button', { class: 'btn pri cs-open', disabled: !e.resolved.url, onclick: () => openConsole(e) }, '打开 ↗')));
  };

  const drawRight = () => {
    const d = S.data;
    const env = d.envs.find((x) => x.id === sel);
    if (!env) {
      clear(right, h('div', { class: 'empty', style: { height: '300px' } }, h('b', null, '选一个环境'), h('div', null, '每个环境配一套中间件控制台地址，{ip} 自动取这个环境的 SSH 连接。')));
      return;
    }
    const proj = d.projects.find((x) => x.id === env.projectId);
    const list = consolesOf(env.id);
    const sshs = d.connections.filter((c) => c.envId === env.id && c.type === 'ssh');
    clear(right,
      h('div', { class: 'ct-head' },
        h('span', { class: 'crumb' }, `${proj?.name ?? ''} ›`), h('b', null, env.name),
        h('span', { class: 'd', style: { fontSize: '12px' } }, sshs.length ? `{ip} 默认取 SSH「${sshs[0].name}」(${sshs[0].host}) · ${list.length} 个控制台` : '这个环境还没有 SSH 连接，含 {ip} 的地址暂时打不开'),
        h('span', { style: { marginLeft: 'auto', display: 'flex', gap: '8px' } },
          h('button', { class: 'btn', disabled: !list.length, onclick: probeAll }, '⟳ 检测可用性'),
          h('button', { class: 'btn', onclick: () => templateManager() }, '⚙ 管理模板'),
          h('button', { class: 'btn pri', onclick: () => editConsole(env.id) }, '＋ 添加服务'))),
      h('div', { class: 'cs-grid' },
        list.map(card),
        h('div', { class: 'cs-add', onclick: () => editConsole(env.id) }, '＋ 添加服务（从模板选，或自己填地址）')));
  };

  async function probeAll() {
    const ids = consolesOf(sel).map((e) => e.id);
    for (const id of ids) probes.set(id, 'pending');
    drawRight();
    try {
      const r = await call<Record<string, Probe>>('consoleProbe', ids);
      for (const [id, p] of Object.entries(r)) probes.set(id, p);
    } catch (e: any) { toast(e.message, 'err'); for (const id of ids) probes.delete(id); }
    drawRight();
  }

  function draw() {
    if (!sel || !S.data.envs.some((e) => e.id === sel)) sel = S.data.envs[0]?.id ?? '';
    drawTree();
    drawRight();
  }
  onConsolesChange(draw);
  reloadConsoles().then(draw).catch((e) => toast(e.message, 'err'));
  return h('div', { class: 'panel cert-center console-center' },
    h('div', { class: 'panel-h' }, h('b', null, '🌐 服务控制台'), h('span', { class: 'd', style: { fontSize: '12px' } }, '中间件管理界面的地址，按环境配置；{ip} 自动取该环境的 SSH 连接，换项目只改 SSH 的 IP')),
    h('div', { class: 'ct' }, tree, right));
}

// ---------------- add / edit ----------------

export async function editConsole(envId: string, existing?: ConsoleEntry) {
  const list = cache ?? (await reloadConsoles());
  const d = S.data;
  const env = d.envs.find((x) => x.id === (existing?.envId || envId));
  if (!env) return;
  const isNew = !existing?.id;
  const siblings = d.envs.filter((x) => x.projectId === env.projectId && x.id !== env.id);
  const sshs = d.connections.filter((c) => c.envId === env.id && c.type === 'ssh');
  let tplKey = '';
  let tplBase: { port: number; path: string } | undefined;

  const name = h('input', { class: 'in', value: existing?.name ?? '', placeholder: '比如 Nacos' }) as HTMLInputElement;
  const url = h('input', { class: 'in mono', value: existing?.url ?? 'http://{ip}:', placeholder: 'http://{ip}:8848/nacos' }) as HTMLInputElement;
  const ipFrom = h('select', { class: 'in' },
    sshs.length ? sshs.map((c, i) => h('option', { value: i === 0 ? '' : c.id, selected: (existing?.ipFrom ?? '') === (i === 0 ? '' : c.id) }, `SSH ${c.name}（${c.host}）${i === 0 ? ' · 默认' : ''}`))
      : h('option', { value: '' }, '这个环境还没有 SSH 连接')) as HTMLSelectElement;
  const note = h('input', { class: 'in', value: existing?.note ?? '', placeholder: '可选，比如测试账号 nacos / nacos' }) as HTMLInputElement;
  const viaJump = h('input', { type: 'checkbox', checked: !!existing?.viaJump }) as HTMLInputElement;
  const alsoAll = h('input', { type: 'checkbox', checked: isNew && siblings.length > 0, disabled: !isNew || !siblings.length }) as HTMLInputElement;
  // Editing: the same-named copies in the project's other environments (made by 「同时加到其他环境」).
  // An edit goes to them too by default (user request 2026-12-04); IP source stays per environment.
  const copies = !isNew ? await call<{ id: string; envId: string; envName: string; url: string }[]>('consoleSiblings', existing!.id).catch(() => []) : [];
  const syncAll = h('input', { type: 'checkbox', checked: copies.length > 0 }) as HTMLInputElement;
  const preview = h('div', { class: 'cs-prev' });
  const tplGrid = h('div', { class: 'cs-tpl' });

  const fill = (ip?: string) => (ip ? url.value.split('{ip}').join(ip) : url.value);
  const sshFor = (eid: string, pin?: string) => { const l = d.connections.filter((c) => c.envId === eid && c.type === 'ssh'); return (pin && l.find((c) => c.id === pin)) || l[0]; };
  const drawPreview = () => {
    const me = sshFor(env.id, ipFrom.value || undefined);
    const needs = url.value.includes('{ip}');
    clear(preview,
      h('div', null, '这个环境会打开：', needs && !me ? h('span', { class: 'r' }, '没有 SSH 连接，取不到 {ip}') : h('b', { class: 'g mono' }, fill(me?.host))),
      !isNew && syncAll.checked && copies.map((c) => {
        const pin = list.entries.find((x) => x.id === c.id)?.ipFrom;
        const o = sshFor(c.envId, pin);
        return h('div', null, h('span', { class: 'd' }, `${c.envName}：`), needs && !o ? h('span', { class: 'd' }, '没有 SSH 连接，取不到 {ip}') : h('span', { class: 'mono', style: { color: 'var(--text-code)' } }, fill(o?.host)));
      }),
      alsoAll.checked && siblings.map((s) => {
        const o = sshFor(s.id);
        const dup = list.entries.some((x) => x.envId === s.id && x.name === name.value.trim());
        return h('div', null, h('span', { class: 'd' }, `${s.name}：`),
          dup ? h('span', { class: 'd' }, '已有同名控制台，跳过') : needs && !o ? h('span', { class: 'd' }, '还没有 SSH 连接，先加上，以后补上 SSH 就能用') : h('span', { class: 'mono', style: { color: 'var(--text-code)' } }, fill(o?.host)));
      }));
  };

  const drawTpl = () => {
    const tpls = cache!.templates;
    clear(tplGrid,
      tpls.map((t) => h('div', { class: `cs-tp ${tplKey === t.key ? 'on' : ''}`, onclick: () => {
        tplKey = t.key; tplBase = { port: t.port, path: t.path };
        name.value = t.name; url.value = tplUrl(t);
        drawTpl(); drawPreview();
      } }, badge(t.name, t.abbr, true), h('span', { class: 'n' }, t.name), h('small', null, String(t.port)))),
      h('div', { class: `cs-tp ${tplKey === '' && isNew ? '' : ''}`, onclick: () => { tplKey = ''; tplBase = undefined; name.value = ''; url.value = 'http://{ip}:'; drawTpl(); drawPreview(); name.focus(); } }, badge('··', '··', true), h('span', { class: 'n' }, '自己填')),
      h('div', { class: 'cs-tp cs-tp-manage', onclick: async () => { await templateManager(); drawTpl(); } }, '⚙ 管理模板…'));
  };
  for (const el of [name, url, note]) el.addEventListener('input', drawPreview);
  ipFrom.onchange = drawPreview;
  alsoAll.onchange = drawPreview;
  syncAll.onchange = drawPreview;
  if (isNew) drawTpl();
  drawPreview();

  /** If the user changed the port/path that came from a template, offer to remember it. */
  const portHint = h('div', { class: 'd', style: { fontSize: '11.5px', marginTop: '4px' } });
  url.addEventListener('input', () => {
    const m = /:(\d+)(\/[^?#]*)?/.exec(url.value.replace('{ip}', 'x'));
    const tpl = cache!.templates.find((t) => t.key === tplKey);
    if (tpl && tplBase && m && (Number(m[1]) !== tplBase.port || (m[2] ?? '') !== (tplBase.path ?? ''))) {
      portHint.textContent = `保存后「${tpl.name}」模板也会改成 ${m[1]}${m[2] ?? ''}，以后从模板添加就用这个`;
    } else portHint.textContent = '';
  });

  const body = h('div', { class: 'cs-form' },
    isNew && h('div', { class: 'd', style: { marginBottom: '8px' } }, '常用中间件（点一下自动填好端口和路径）'),
    isNew && tplGrid,
    h('div', { class: 'row' }, h('label', null, '名称'), name),
    h('div', { class: 'row' }, h('label', null, '地址'), h('div', null, url, portHint,
      h('div', { class: 'd', style: { fontSize: '11.5px', marginTop: '4px' } }, '{ip} 会换成下面选的 SSH 连接的地址；也可以写死地址或域名'))),
    h('div', { class: 'row' }, h('label', null, '取 IP 自'), ipFrom),
    h('div', { class: 'row' }, h('label', null, '备注'), h('div', null, note,
      h('div', { class: 'y', style: { fontSize: '11.5px', marginTop: '4px' } }, '备注是明文保存的，别放生产环境的密码'))),
    h('label', { class: 'pk-ck' }, viaJump, h('span', null, '本机访问不通，', h('b', null, '经跳板机打开'), '（自动经这个环境的 SSH 建端口转发，再打开 localhost）')),
    isNew
      ? h('label', { class: 'pk-ck' }, alsoAll, h('span', null, `同时加到本项目的其他环境${siblings.length ? `（${siblings.map((s) => s.name).join('、')}）` : ''}，IP 各自取各环境的 SSH 连接`))
      : copies.length > 0 && h('label', { class: 'pk-ck cs-sync' }, syncAll, h('span', null, `同时改其他环境的「${existing!.name}」（${copies.map((c) => c.envName).join('、')}），各环境的 IP 来源不变`)),
    preview);

  await modal(isNew ? `添加服务 · ${envLabel(env.id)}` : `编辑「${existing!.name}」`, body, [
    { label: '取消' },
    { label: isNew ? '添加' : '保存', kind: 'pri', act: async () => {
      const entry: ConsoleEntry = { id: existing?.id ?? '', envId: env.id, name: name.value, url: url.value, ipFrom: ipFrom.value || undefined, note: note.value, viaJump: viaJump.checked, abbr: existing?.abbr ?? cache!.templates.find((t) => t.key === tplKey)?.abbr };
      const m = /:(\d+)(\/[^?#]*)?/.exec(url.value.replace('{ip}', 'x'));
      const remember = tplKey && m ? { key: tplKey, port: Number(m[1]), path: m[2] && m[2] !== '/' ? m[2] : '' } : undefined;
      if (!isNew && syncAll.checked && copies.length) {
        const r = await call<{ updated: string[]; skipped: string[] }>('consoleSaveEverywhere', entry, copies.map((c) => c.id));
        await reloadConsoles();
        toast(`已保存，并同步到 ${r.updated.join('、') || '0 个环境'}${r.skipped.length ? `；${r.skipped.join('、')} 已有同名控制台，没改` : ''}`, r.skipped.length ? 'err' : 'ok');
        return true;
      }
      const added = await call<ConsoleEntry[]>('consoleSave', entry, alsoAll.checked ? siblings.map((s) => s.id) : [], remember);
      await reloadConsoles();
      toast(isNew ? `已添加到 ${added.length} 个环境` : '已保存', 'ok');
      return true;
    } },
  ], 640);
}

// ---------------- template manager ----------------

export async function templateManager() {
  if (!cache) await reloadConsoles();
  const box = h('div', { class: 'cs-tm' });
  const draw = () => {
    const tpls = cache!.templates;
    clear(box,
      h('div', { class: 'd', style: { marginBottom: '10px', lineHeight: '1.7' } }, '改端口或路径后，以后从模板添加就用你改的；用不到的直接删。已经添加的控制台不受影响。'),
      h('table', { 'data-grid-key': 'console-tpl-v2' },
        h('tr', null, h('th', { style: { width: '34px' } }, ''), h('th', null, '名称'), h('th', { style: { width: '90px' } }, '端口'), h('th', null, '路径（可选，比如 /nacos）'), h('th', { style: { width: '84px' } }, '协议'), h('th', { style: { width: '44px' } }, '')),
        tpls.map((t) => {
          const port = h('input', { class: 'in mono', value: String(t.port) }) as HTMLInputElement;
          const path = h('input', { class: 'in mono', value: t.path, placeholder: '无' }) as HTMLInputElement;
          const nm = h('input', { class: 'in', value: t.name }) as HTMLInputElement;
          const scheme = h('select', { class: 'in' }, h('option', { value: 'http', selected: (t.scheme ?? 'http') === 'http' }, 'http'), h('option', { value: 'https', selected: t.scheme === 'https' }, 'https')) as HTMLSelectElement;
          const save = async () => {
            try {
              cache!.templates = await call<ConsoleTemplate[]>('consoleTemplateSave', { ...t, name: nm.value, port: Number(port.value), path: path.value.trim(), scheme: scheme.value as any });
            } catch (e: any) { toast(e.message, 'err'); draw(); }
          };
          for (const el of [nm, port, path]) el.addEventListener('change', save);
          scheme.onchange = save;
          return h('tr', null, h('td', null, badge(t.name, t.abbr, true)), h('td', null, nm), h('td', null, port), h('td', null, path), h('td', null, scheme),
            h('td', null, h('button', { class: 'icon-btn', title: '删除这个模板', onclick: async () => {
              cache!.templates = await call<ConsoleTemplate[]>('consoleTemplateDelete', t.key);
              draw();
            } }, '🗑')));
        })),
      h('div', { style: { display: 'flex', gap: '8px', marginTop: '10px' } },
        h('button', { class: 'btn', onclick: async () => {
          cache!.templates = await call<ConsoleTemplate[]>('consoleTemplateSave', { key: '', name: '新服务', port: 8080, path: '' });
          draw();
          (box.querySelector('tr:last-child input') as HTMLInputElement | null)?.select();
        } }, '＋ 新建模板'),
        h('button', { class: 'btn', style: { marginLeft: 'auto' }, onclick: async () => {
          if (!(await confirmDelete('恢复默认模板', '把模板恢复成内置的那一套？', [['会丢掉', '你改过的端口、删掉的和自己加的模板']], '已经添加到各环境的控制台不受影响。'))) return;
          cache!.templates = await call<ConsoleTemplate[]>('consoleTemplatesReset');
          draw();
        } }, '恢复默认')));
  };
  draw();
  await modal('管理模板', box, [{ label: '完成', kind: 'pri', value: true }], 720);
  await reloadConsoles();
}
