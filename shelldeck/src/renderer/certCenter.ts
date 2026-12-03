import { h, clear, call, toast, modal, confirmDelete, ENV_CLASS } from './util';
import { S, Cert, CertKind, ScanItem, onChange } from './state';

export const KIND_LABEL: Record<CertKind, string> = { 'ssh-key': 'SSH 私钥', ca: 'CA 证书', 'client-cert': '客户端证书', 'client-key': '客户端私钥' };
const KIND_CLASS: Record<CertKind, string> = { 'ssh-key': 'k-ssh', ca: 'k-ca', 'client-cert': 'k-crt', 'client-key': 'k-key' };
/** Tree key for 「通用」 (certs with no envId). */
const COMMON = '';
/** Drag payload type for moving a cert between environments. */
const DRAG_TYPE = 'application/x-sd-cert';

function daysLeft(na?: string) {
  return na ? Math.floor((new Date(na).getTime() - Date.now()) / 86400000) : undefined;
}
const certsIn = (envId: string) => S.data.certs.filter((c) => (c.envId ?? COMMON) === envId);
const usersOf = (c: Cert) => S.data.connections.filter((x) => x.keyId === c.id || x.tls?.caId === c.id || x.tls?.certId === c.id || x.tls?.keyId === c.id);
const expiringSoon = (c: Cert) => { const d = daysLeft(c.notAfter); return d !== undefined && d < 30; };

/** "liteaiss / 测试" or "通用". */
export function certPlace(envId?: string) {
  const env = envId ? S.data.envs.find((e) => e.id === envId) : undefined;
  if (!env) return '通用';
  return `${S.data.projects.find((p) => p.id === env.projectId)?.name ?? '?'} / ${env.name}`;
}

const kindTag = (k?: CertKind) => (k ? h('span', { class: `k ${KIND_CLASS[k]}` }, KIND_LABEL[k]) : h('span', { class: 'd' }, '—'));

export function certPanel(): HTMLElement {
  let sel = localStorage.getItem('sd.cert.sel') ?? COMMON;
  /** Pending import preview (shown in place of the list), or undefined. */
  let preview: { items: ScanItem[]; source: string; picks: Map<string, { on: boolean; name: string; pass: string }> } | undefined;
  const collapsedP = new Set<string>(JSON.parse(localStorage.getItem('sd.cert.collapsed') ?? '[]'));

  const tree = h('div', { class: 'ct-tree' });
  const right = h('div', { class: 'ct-right' });
  const select = (envId: string) => { sel = envId; localStorage.setItem('sd.cert.sel', sel); draw(); };

  /** Accept file drops (import) and cert drags (move) on an element targeting envId. */
  const dropTarget = (el: HTMLElement, envId: string) => {
    el.addEventListener('dragover', (e) => {
      const t = e.dataTransfer?.types ?? [];
      if (!t.includes('Files') && !t.includes(DRAG_TYPE)) return;
      e.preventDefault();
      el.classList.add('drop');
    });
    el.addEventListener('dragleave', (e) => { if (!el.contains(e.relatedTarget as Node)) el.classList.remove('drop'); });
    el.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      el.classList.remove('drop');
      const certId = e.dataTransfer?.getData(DRAG_TYPE);
      if (certId) return moveCert(certId, envId);
      const paths = [...(e.dataTransfer?.files ?? [])].map((f) => window.sd.pathOf(f)).filter(Boolean);
      if (paths.length) { sel = envId; localStorage.setItem('sd.cert.sel', sel); scan(paths); }
    });
  };

  async function moveCert(id: string, envId: string) {
    const c = S.data.certs.find((x) => x.id === id);
    if (!c || (c.envId ?? COMMON) === envId) return;
    try {
      await call('updateCert', id, { envId: envId || null });
      await S.reload();
      toast(`已把 ${c.name} 移到「${certPlace(envId || undefined)}」`, 'ok');
    } catch (e: any) { toast(e.message, 'err'); }
  }

  async function scan(paths: string[]) {
    try {
      const items = await call<ScanItem[]>('scanCerts', paths);
      if (!items.length) return toast('没有找到文件', 'err');
      const picks = new Map(items.map((i) => [i.path, { on: i.status !== 'skip' && !i.duplicateOf, name: i.name, pass: '' }]));
      const src = paths.length === 1 ? (paths[0].split(/[\\/]/).pop() ?? paths[0]) + (items.length > 1 || paths[0] !== items[0].path ? '\\' : '') : `${paths.length} 个文件`;
      preview = { items, source: src, picks };
      draw();
    } catch (e: any) { toast(e.message, 'err'); }
  }

  async function doImport() {
    if (!preview) return;
    const picks = preview.items
      .filter((i) => i.status !== 'skip' && preview!.picks.get(i.path)!.on)
      .map((i) => { const p = preview!.picks.get(i.path)!; return { path: i.path, name: p.name, kind: i.kind!, passphrase: p.pass || undefined }; });
    const missing = preview.items.filter((i) => i.status === 'needPass' && preview!.picks.get(i.path)!.on && !preview!.picks.get(i.path)!.pass);
    if (missing.length) return toast(`请先填口令：${missing.map((m) => m.name).join('、')}`, 'err');
    if (!picks.length) return toast('没有勾选要导入的文件', 'err');
    try {
      const r = await call<{ ok: number; failed: { name: string; error: string }[] }>('importScanned', sel || undefined, picks);
      await S.reload();
      if (r.failed.length) {
        toast(`导入 ${r.ok} 个，失败 ${r.failed.length} 个：${r.failed.map((f) => `${f.name}（${f.error}）`).join('；')}`, 'err');
        // Keep only the failed rows in the preview so the user can fix them (e.g. wrong passphrase).
        const failedNames = new Set(r.failed.map((f) => f.name));
        preview.items = preview.items.filter((i) => failedNames.has(preview!.picks.get(i.path)!.name));
      } else {
        toast(`已导入 ${r.ok} 个证书到「${certPlace(sel || undefined)}」`, 'ok');
        preview = undefined;
      }
      draw();
    } catch (e: any) { toast(e.message, 'err'); }
  }

  const treeNode = (envId: string, label: Node[], cls: string) => {
    const list = certsIn(envId);
    const warn = list.filter(expiringSoon).length;
    const el = h('div', { class: `tn ${cls} ${sel === envId ? 'sel' : ''}`, onclick: () => { preview = undefined; select(envId); } },
      ...label,
      warn ? h('span', { class: 'warn', title: `${warn} 个证书 30 天内到期或已过期` }, `⚠ ${warn}`) : h('small', null, list.length || ''));
    dropTarget(el, envId);
    return el;
  };

  function drawTree() {
    const d = S.data;
    clear(tree,
      h('h4', null, '证书归属'),
      treeNode(COMMON, [h('span', null, '🌐 通用')], ''),
      d.projects.map((p) => {
        const open = !collapsedP.has(p.id);
        const envs = d.envs.filter((e) => e.projectId === p.id);
        const n = envs.reduce((a, e) => a + certsIn(e.id).length, 0);
        return [
          h('div', { class: 'tn grp', onclick: () => {
            open ? collapsedP.add(p.id) : collapsedP.delete(p.id);
            localStorage.setItem('sd.cert.collapsed', JSON.stringify([...collapsedP]));
            drawTree();
          } }, open ? '▾' : '▸', h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, p.name), !open && h('small', null, n || '')),
          open && envs.map((e) => treeNode(e.id, [h('span', { class: `tag ${ENV_CLASS[e.kind]}` }, e.name)], 'l1')),
        ];
      }),
      !d.projects.length && h('div', { class: 'd', style: { padding: '8px', fontSize: '12px', lineHeight: '1.7' } }, '还没有项目。在左侧项目栏新建项目后，这里会出现它的各个环境。'));
  }

  const head = (extra?: Node) => {
    const env = sel ? S.data.envs.find((e) => e.id === sel) : undefined;
    const proj = env && S.data.projects.find((p) => p.id === env.projectId);
    return h('div', { class: 'ct-head' },
      proj && h('span', { class: 'crumb' }, `${proj.name} ›`),
      h('b', null, env ? env.name : '通用'),
      extra);
  };

  function drawList() {
    const list = certsIn(sel);
    const refs = new Set(list.flatMap((c) => usersOf(c).map((u) => u.id))).size;
    const dz = h('div', { class: 'ct-dz', onclick: pickFolder },
      '把服务器上拿下来的证书', h('b', null, '文件夹'), '或', h('b', null, '文件'), '拖到这里（或点这里选择文件夹），自动识别类型，证书名默认用文件名');
    dropTarget(dz, sel);
    clear(right,
      head(h('span', { class: 'd', style: { fontSize: '12px' } }, `${list.length} 个证书` + (refs ? ` · 被 ${refs} 个连接引用` : ''))),
      h('div', { class: 'ct-acts' },
        h('button', { class: 'btn', onclick: pickFolder }, '📁 选择文件夹'),
        h('button', { class: 'btn', onclick: () => pastePem(sel) }, '＋ 粘贴 PEM')),
      dz,
      list.length
        ? h('div', { class: 'ct-body' }, h('table', { 'data-grid-key': 'certs' },
            h('tr', null, h('th', null, '名称'), h('th', null, '类型'), h('th', null, '主题 / 说明'), h('th', null, '有效期'), h('th', null, '被引用'), h('th', { style: { width: '70px' } }, '')),
            list.map((c) => {
              const dl = daysLeft(c.notAfter);
              const used = usersOf(c);
              const row = h('tr', { draggable: 'true', title: '拖到左边的环境上可以移动' },
                h('td', null, c.name),
                h('td', null, kindTag(c.kind)),
                h('td', { class: 'd', style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: c.subject ?? '' }, c.subject ?? '—'),
                h('td', { class: dl === undefined ? 'd' : dl < 0 ? 'r' : dl < 30 ? 'y' : 'g' }, dl === undefined ? '—' : dl < 0 ? `已过期 ${-dl} 天` : `${c.notAfter!.slice(0, 10)}（剩 ${dl} 天）`),
                h('td', { class: 'd', style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, used.map((u) => u.name).join('、') || '—'),
                h('td', null,
                  h('button', { class: 'icon-btn', title: '重命名', onclick: () => renameCert(c) }, '✎'),
                  h('button', { class: 'icon-btn', title: '删除', onclick: () => deleteCert(c) }, '🗑')));
              row.addEventListener('dragstart', (e) => { e.dataTransfer!.setData(DRAG_TYPE, c.id); e.dataTransfer!.effectAllowed = 'move'; document.body.classList.add('sd-dragging'); });
              row.addEventListener('dragend', () => document.body.classList.remove('sd-dragging'));
              return row;
            })))
        : h('div', { class: 'empty', style: { height: '180px' } }, '这里还没有证书'));
  }

  function drawPreview() {
    const p = preview!;
    const ok = p.items.filter((i) => i.status !== 'skip').length;
    const chosen = p.items.filter((i) => i.status !== 'skip' && p.picks.get(i.path)!.on).length;
    const allOn = ok > 0 && chosen === ok;
    const importBtn = h('button', { class: 'btn pri', onclick: doImport, disabled: !chosen }, `导入 ${chosen} 个到「${certPlace(sel || undefined)}」`);
    const recount = () => {
      const n = p.items.filter((i) => i.status !== 'skip' && p.picks.get(i.path)!.on).length;
      importBtn.textContent = `导入 ${n} 个到「${certPlace(sel || undefined)}」`;
      (importBtn as HTMLButtonElement).disabled = !n;
    };
    clear(right,
      head(h('span', { class: 'd', style: { fontSize: '12px' } }, `来自 ${p.source} · 识别出 ${ok} 个` + (p.items.length - ok ? `，跳过 ${p.items.length - ok} 个` : ''))),
      h('div', { class: 'ct-body' }, h('table', { class: 'ct-prev', 'data-grid-key': 'cert-scan' },
        h('tr', null,
          h('th', { style: { width: '34px' } }, h('input', { type: 'checkbox', checked: allOn, disabled: !ok, onchange: (e: Event) => {
            const on = (e.target as HTMLInputElement).checked;
            for (const i of p.items) if (i.status !== 'skip') p.picks.get(i.path)!.on = on;
            drawPreview();
          } })),
          h('th', null, '名称（可改）'), h('th', null, '类型'), h('th', null, '识别结果'), h('th', null, '有效期')),
        p.items.map((i) => {
          const pk = p.picks.get(i.path)!;
          const skip = i.status === 'skip';
          const info: (Node | string | false)[] = skip ? [i.note ?? '跳过']
            : i.duplicateOf ? [h('span', { class: 'y' }, `与「${i.duplicateOf}」内容相同，已存在`)]
            : i.status === 'needPass' ? [h('span', { class: 'y' }, '有口令 '), h('input', { class: 'in pass', type: 'password', placeholder: '输入口令…', value: pk.pass, oninput: (e: Event) => (pk.pass = (e.target as HTMLInputElement).value) })]
            : i.pairsWith ? [`与 ${i.pairsWith} 配对 ✓`]
            : [i.subject ?? (i.kind === 'ssh-key' ? 'SSH 私钥' : '—')];
          return h('tr', { class: skip ? 'skip' : '' },
            h('td', null, h('input', { type: 'checkbox', checked: pk.on, disabled: skip, onchange: (e: Event) => { pk.on = (e.target as HTMLInputElement).checked; recount(); } })),
            h('td', null, skip ? i.name : h('input', { class: 'in nm', value: pk.name, oninput: (e: Event) => (pk.name = (e.target as HTMLInputElement).value) })),
            h('td', null, skip ? h('span', { class: 'd' }, '—') : kindTag(i.kind)),
            h('td', { class: skip ? '' : 'd' }, ...info),
            h('td', { class: 'g' }, i.notAfter ? i.notAfter.slice(0, 10) : h('span', { class: 'd' }, '—')));
        }))),
      h('div', { class: 'ct-foot' },
        h('span', { class: 'd' }, '名称默认用文件名，子文件夹里的带相对路径，避免重名。内容已存在的默认不勾选。'),
        h('span', { style: { marginLeft: 'auto', display: 'flex', gap: '8px' } },
          h('button', { class: 'btn', onclick: () => { preview = undefined; draw(); } }, '取消'),
          importBtn)));
  }

  async function pickFolder() {
    const dir = await window.sd.dlg.saveDir();
    if (dir) scan([dir]);
  }

  async function renameCert(c: Cert) {
    const input = h('input', { class: 'in', value: c.name }) as HTMLInputElement;
    input.onkeydown = (e) => { if (e.key === 'Enter') (document.querySelector('.mask .btn.pri') as HTMLElement)?.click(); };
    const name = await modal<string>('重命名证书', input, [{ label: '取消' }, { label: '确定', kind: 'pri', act: () => input.value.trim() || undefined }], 420);
    if (!name || name === c.name) return;
    try { await call('updateCert', c.id, { name }); await S.reload(); } catch (e: any) { toast(e.message, 'err'); }
  }

  async function deleteCert(c: Cert) {
    const used = usersOf(c);
    const ok = await confirmDelete('删除证书', `确定删除证书「${c.name}」？`,
      [['归属', certPlace(c.envId)], ['类型', KIND_LABEL[c.kind]], ['正在使用', used.length ? `${used.map((u) => u.name).join('、')}（${used.length} 个连接）` : '没有连接在用']],
      used.length ? `这 ${used.length} 个连接还在用它，需要先在连接里换掉证书才能删除。` : undefined);
    if (!ok) return;
    try { await call('deleteCert', c.id); await S.reload(); toast('已删除证书', 'ok'); } catch (e: any) { toast(e.message, 'err'); }
  }

  function draw() {
    // The selected environment may have been deleted.
    if (sel && !S.data.envs.some((e) => e.id === sel)) sel = COMMON;
    drawTree();
    if (preview) drawPreview(); else drawList();
  }
  onChange(draw);
  draw();
  return h('div', { class: 'panel cert-center' },
    h('div', { class: 'panel-h' }, h('b', null, '🔑 证书中心'), h('span', { class: 'd', style: { fontSize: '12px' } }, '证书和私钥加密保存在本机，按 项目 → 环境 归类；拖到左边的环境上可以移动')),
    h('div', { class: 'ct' }, tree, right));
}

async function pastePem(envId: string) {
  const name = h('input', { class: 'in', placeholder: '如 prod-ca.pem' }) as HTMLInputElement;
  const pem = h('textarea', { class: 'in', rows: 10, placeholder: '粘贴 PEM 内容，或点「选择文件」' }) as HTMLTextAreaElement;
  const pass = h('input', { class: 'in', type: 'password', placeholder: '私钥有口令时填写' }) as HTMLInputElement;
  let kind = '';
  const kindSel = h('select', { class: 'in', onchange: (e: any) => (kind = e.target.value) },
    h('option', { value: '' }, '自动识别'),
    Object.entries(KIND_LABEL).map(([k, l]) => h('option', { value: k }, l))) as HTMLSelectElement;
  const form = h('div', null,
    h('div', { class: 'row' }, h('label', null, '归属'), h('div', { style: { paddingTop: '6px' } }, certPlace(envId || undefined))),
    h('div', { class: 'row' }, h('label', null, '名称'), name),
    h('div', { class: 'row' }, h('label', null, '内容'), h('div', null, pem, h('button', { class: 'btn', style: { marginTop: '6px' }, onclick: async () => {
      try {
        const f = await window.sd.dlg.openText();
        if (f) { pem.value = f.text; if (!name.value) name.value = f.name; }
      } catch (e: any) { toast(e.message, 'err'); }
    } }, '选择文件'))),
    h('div', { class: 'row' }, h('label', null, '口令'), pass),
    h('div', { class: 'row' }, h('label', null, '类型'), kindSel),
    h('div', { class: 'd', style: { fontSize: '11.5px', marginLeft: '110px' } }, 'PEM 格式的私钥既可做 SSH 私钥也可做 TLS 客户端私钥。JKS / PKCS12 请先用 openssl 或 keytool 转成 PEM。'));
  await modal('粘贴证书 / 私钥', form, [
    { label: '取消' },
    { label: '导入', kind: 'pri', act: async () => {
      if (!pem.value.trim()) throw new Error('请粘贴内容或选择文件');
      await call('importCert', name.value.trim() || '未命名', pem.value, pass.value || undefined, kind || undefined, envId || undefined);
      await S.reload();
      toast('已导入', 'ok');
      return true;
    } },
  ], 620);
}
