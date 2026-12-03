import { h, clear, call, toast, modal, typeTag, ENV_CLASS } from './util';
import { S } from './state';

/** Shapes returned by the main process (see main/pack.ts). */
interface ExportPlan { conns: number; jumps: { name: string; project: string }[]; certs: number; passwords: number; personal: { id: string; name: string; users: string[] }[]; commands: number }
type RowStatus = 'new' | 'same' | 'diff' | 'reuse';
interface PreviewRow { key: string; kind: 'conn' | 'jump' | 'cert'; envName: string; name: string; type?: string; addr?: string; status: RowStatus; diffs?: string[]; localId?: string }
interface Preview {
  exportedBy: string; exportedAt: number; project: string; projectCode: string; localProjectId?: string;
  match?: 'code' | 'name' | 'name-conflict'; sameName?: { id: string; code: string }; codeTaken?: { id: string; name: string };
  rows: PreviewRow[]; commands: number;
}

const CERT_LABEL: Record<string, string> = { 'ssh-key': 'SSH 私钥', ca: 'CA 证书', 'client-cert': '客户端证书', 'client-key': '客户端私钥' };

// ---------------- export ----------------

export async function exportProjectDialog(projectId: string) {
  const d = S.data;
  const proj = d.projects.find((p) => p.id === projectId);
  if (!proj) return;
  const envs = d.envs.filter((e) => e.projectId === projectId);
  const envOn = new Set(envs.map((e) => e.id));
  const opt = { certs: true, secrets: true, commands: false };
  const excluded = new Set<string>();
  const pass = h('input', { class: 'in', type: 'password', placeholder: '至少 8 位', style: { width: '260px' } }) as HTMLInputElement;
  const pass2 = h('input', { class: 'in', type: 'password', placeholder: '再输一遍', style: { width: '260px', marginTop: '6px' } }) as HTMLInputElement;
  const summary = h('div', { class: 'pk-sum' });
  const warn = h('div');
  /** Export outcome, shown in the dialog until it's closed. */
  const result = h('div');
  // Target folder: last used (or Desktop). The file name is generated, nothing to type.
  let dir = await call<string>('defaultExportDir');
  const safe = proj.name.replace(/[\\/:*?"<>|]/g, '_').trim() || 'project';
  const dirEl = h('div', { class: 'mono pk-dir', title: dir }, dir);
  const nameEl = h('div', { class: 'd', style: { fontSize: '11.5px', marginTop: '4px' } }, `文件名自动生成：${safe}-${new Date().toISOString().slice(0, 10)}.sdpack`);
  const changeDir = async () => {
    const picked = await call<string | null>('pickExportDir');
    if (picked) { dir = picked; dirEl.textContent = dir; dirEl.title = dir; }
  };
  // Optional: send straight to a colleague over the LAN after exporting.
  const lanSt = await call<{ lastTarget?: { ip: string; port: number } }>('lanStatus');
  const sIp = h('input', { class: 'in mono', placeholder: '对方 IP（可选）', value: '' }) as HTMLInputElement;
  const sPort = h('input', { class: 'in mono', value: String(lanSt.lastTarget?.port ?? 47321) }) as HTMLInputElement;
  const sCode = h('input', { class: 'in mono', placeholder: '配对码', maxlength: 6 }) as HTMLInputElement;
  sCode.oninput = () => { sCode.value = sCode.value.replace(/\D/g, '').slice(0, 6); };
  sIp.placeholder = lanSt.lastTarget ? `对方 IP（上次 ${lanSt.lastTarget.ip}）` : '对方 IP（可选）';

  const chk = (on: boolean, label: Node | string, onChange: (v: boolean) => void, disabled = false) =>
    h('label', { class: 'pk-ck' }, h('input', { type: 'checkbox', checked: on, disabled, onchange: (e: Event) => onChange((e.target as HTMLInputElement).checked) }), label);

  let plan: ExportPlan | undefined;
  const refresh = async () => {
    if (!envOn.size) { clear(summary, h('span', { class: 'r' }, '至少选一个环境')); clear(warn); return; }
    plan = await call<ExportPlan>('planProjectExport', { projectId, envIds: [...envOn], certs: opt.certs, commands: opt.commands, excludeCerts: [...excluded] });
    clear(summary,
      '将导出：', h('b', null, `${plan.conns + plan.jumps.length} 个连接 · ${plan.certs} 个证书` + (opt.secrets ? ` · ${plan.passwords} 个密码` : '') + (opt.commands ? ` · ${plan.commands} 条命令` : '')),
      plan.jumps.length > 0 && h('div', null, `跳板机 ${plan.jumps.map((j) => `「${j.name}」（${j.project}）`).join('、')} 在别的项目里，被这些连接用到 → `, h('span', { class: 'g' }, '一起打包')));
    clear(warn, opt.certs && plan.personal.length > 0 && h('div', { class: 'pk-warn' },
      '⚠ 下面这些私钥放在「通用」里，可能是你个人的。不勾选就不导出，B 导入后换成自己的私钥：',
      plan.personal.map((k) => h('div', { style: { marginTop: '4px' } }, chk(!excluded.has(k.id), `${k.name}（被 ${k.users.join('、')} 用到）`, (v) => { v ? excluded.delete(k.id) : excluded.add(k.id); refresh(); })))));
  };

  const body = h('div', { class: 'pk-exp' },
    h('div', { class: 'row' }, h('label', null, '环境'), h('div', null,
      envs.map((e) => chk(true, h('span', null, h('span', { class: `tag ${ENV_CLASS[e.kind]}` }, e.name), ` · ${d.connections.filter((c) => c.envId === e.id).length} 个连接`), (v) => { v ? envOn.add(e.id) : envOn.delete(e.id); refresh(); })))),
    h('div', { class: 'row' }, h('label', null, '包含'), h('div', null,
      chk(true, '连接配置（地址、端口、用户名、跳板、只读设置）', () => undefined, true),
      chk(true, '证书和私钥（这些环境里的 + 连接用到的「通用」证书）', (v) => { opt.certs = v; refresh(); }),
      chk(true, '密码和私钥口令', (v) => { opt.secrets = v; refresh(); }),
      chk(false, '自定义的常用命令', (v) => { opt.commands = v; refresh(); }))),
    h('div', { class: 'row' }, h('label', null, '导出口令'), h('div', null, pass, pass2,
      h('div', { class: 'd', style: { fontSize: '11.5px', marginTop: '4px' } }, 'B 导入时要输入它，丢了没法找回。文件和口令请分开发送。'))),
    h('div', { class: 'row' }, h('label', null, '导出到'), h('div', null,
      h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center' } }, dirEl, h('button', { class: 'btn', onclick: changeDir }, '更改文件夹…')),
      nameEl)),
    h('div', { class: 'row' }, h('label', null, '直接发给'), h('div', null,
      h('div', { class: 'lan-row3' }, sIp, sPort, sCode),
      h('div', { class: 'd', style: { fontSize: '11.5px', marginTop: '4px' } }, '可选。对方在「⇵ 局域网传输」里开启接收后，填他屏幕上的 IP、端口和配对码，导出完自动发过去；不填就只保存到文件夹。'))),
    summary, warn, result);
  refresh().catch((e) => showResult('err', `统计导出内容失败：${e.message}`));

  await modal(`导出项目「${proj.name}」`, body, [
    { label: '关闭' },
    { label: '导出 / 导出并发送', kind: 'pri', act: async () => {
      // Every outcome is shown inside the dialog and stays until closed; nothing disappears.
      const fail = (m: string) => { showResult('err', m); return undefined; };
      if (!envOn.size) return fail('至少选一个环境');
      if (pass.value.length < 8) return fail('导出口令至少 8 位');
      if (pass.value !== pass2.value) return fail('两次输入的口令不一致');
      const sendTo = sIp.value.trim();
      if (sendTo && !/^\d{6}$/.test(sCode.value)) return fail('直接发送要填对方的 6 位配对码；不发送就把 IP 清空');
      showResult('info', '正在导出…');
      let r: { file: string; size: number; conns: number; certs: number; skipped: { name: string; reason: string }[] };
      try {
        r = await call('exportProject', { projectId, envIds: [...envOn], ...opt, excludeCerts: [...excluded], passphrase: pass.value, dir });
      } catch (e: any) {
        return fail(`导出失败：${e.message}`);
      }
      const sent = h('div');
      clear(result, h('div', { class: 'pk-ok' },
        h('b', null, `✓ 已导出 ${r.conns} 个连接、${r.certs} 个证书（${Math.max(1, Math.round(r.size / 1024))} KB）`),
        h('div', { class: 'mono', style: { margin: '4px 0 6px', wordBreak: 'break-all', userSelect: 'text' } }, r.file),
        h('button', { class: 'btn', onclick: () => call('showPackFile', r.file).catch((e) => toast(e.message, 'err')) }, '📂 打开所在文件夹'),
        r.skipped.length > 0 && h('div', { class: 'y', style: { marginTop: '6px' } }, `⚠ 有 ${r.skipped.length} 个证书没导出（内容丢失，需要在证书中心重新导入）：${r.skipped.map((x) => x.name).join('、')}`),
        sent,
        h('div', { class: 'd', style: { marginTop: '6px' } }, sendTo ? '导出口令请另外单独发给对方。' : '把这个文件发给同事，导出口令请另外单独发。')));
      if (sendTo) {
        // The pack is already saved; a failed send leaves it on disk so it can be resent.
        clear(sent, h('div', { class: 'd', style: { marginTop: '6px' } }, `正在发给 ${sendTo}:${sPort.value}，等对方点「接收」…`));
        try {
          await call('lanSend', { ip: sendTo, port: Number(sPort.value), code: sCode.value, paths: [r.file], kind: 'pack' });
          clear(sent, h('div', { class: 'g', style: { marginTop: '6px' } }, `✓ 已发给 ${sendTo}，对方已确认收到`));
          sCode.value = '';
        } catch (e: any) {
          clear(sent, h('div', { class: 'r', style: { marginTop: '6px' } }, `✗ 发送失败：${e.message}（文件已保存，可以在「⇵ 局域网传输」里重新发）`));
        }
      }
      return undefined; // keep the dialog open so the result stays visible
    } },
  ], 640);

  function showResult(kind: 'ok' | 'err' | 'info', msg: string) {
    clear(result, h('div', { class: kind === 'err' ? 'pk-err' : kind === 'ok' ? 'pk-ok' : 'pk-info' }, msg));
  }
}

// ---------------- import ----------------

/** Ask for the passphrase, open the pack and show the preview tab. `file` comes from a drop or the open dialog. */
export async function importProjectPack(file: string | undefined, openTab: (title: string, el: HTMLElement, onClose: () => void) => void) {
  file ??= (await call<string | null>('pickProjectPack')) ?? undefined;
  if (!file) return;
  const pass = h('input', { class: 'in', type: 'password', placeholder: '导出时设置的口令' }) as HTMLInputElement;
  pass.onkeydown = (e) => { if (e.key === 'Enter') (document.querySelector('.mask .btn.pri') as HTMLElement)?.click(); };
  const name = file.split(/[\\/]/).pop()!;
  const pv = await modal<Preview>('导入项目包', h('div', null,
    h('div', { class: 'd', style: { marginBottom: '10px' } }, name),
    pass), [
    { label: '取消' },
    { label: '打开', kind: 'pri', act: () => call<Preview>('openProjectPack', file, pass.value) },
  ], 440);
  if (!pv) return;
  openTab(`⇩ 导入 ${pv.project}`, importView(name, pv), () => call('closeProjectPack'));
}

function importView(fileName: string, first: Preview): HTMLElement {
  const el = h('div', { class: 'pk-imp' });
  let pv = first;
  /** '' = new project; otherwise a local project id. */
  let target = first.localProjectId ?? '';
  let picked = new Set<string>();
  let overwrite = new Set<string>();
  let commands = false;

  const resetChoices = () => {
    // New rows are ticked. A 'diff' row's choice lives in its dropdown (default: keep mine),
    // so it is always sent as picked; applyPack only touches it when overwrite is chosen.
    picked = new Set(pv.rows.filter((r) => r.status === 'new' || r.status === 'diff').map((r) => r.key));
    overwrite = new Set();
  };
  resetChoices();

  const STATUS: Record<RowStatus, [string, string]> = { new: ['新增', 's-new'], same: ['完全相同', 's-same'], diff: ['有差异', 's-cf'], reuse: ['本机已有', 's-upd'] };
  const envTag = (n: string, kind: PreviewRow['kind']) => {
    if (kind === 'jump') return h('span', { class: 'd' }, '跳板');
    if (kind === 'cert' && !n) return h('span', { class: 'd' }, '通用');
    const env = S.data.envs.find((e) => e.name === n);
    return h('span', { class: `tag ${env ? ENV_CLASS[env.kind] : ''}` }, n);
  };

  const draw = () => {
    const conns = pv.rows.filter((r) => r.kind !== 'cert');
    const certs = pv.rows.filter((r) => r.kind === 'cert');
    const nConn = conns.filter((r) => picked.has(r.key) && (r.status === 'new' || (r.status === 'diff' && overwrite.has(r.key)))).length;
    const nCert = certs.filter((r) => picked.has(r.key) && r.status === 'new').length;
    const btn = h('button', { class: 'btn pri', disabled: !nConn && !nCert && !commands, onclick: apply },
      `导入 ${nConn} 个连接` + (nCert ? ` + ${nCert} 个证书` : '') + (commands ? ' + 命令' : ''));
    const tgtSel = h('select', { class: 'in', style: { width: 'auto' }, onchange: async (e: Event) => {
      target = (e.target as HTMLSelectElement).value;
      try { pv = await call<Preview>('previewProjectPack', target || null); resetChoices(); draw(); } catch (er: any) { toast(er.message, 'err'); }
    } },
      h('option', { value: '', selected: !target }, `新建项目「${first.project}」${first.projectCode ? ` · ${first.projectCode}` : ''}`),
      S.data.projects.map((p) => h('option', { value: p.id, selected: p.id === target }, `合并到已有项目「${p.name}」 · ${p.code}`)));
    // Why this target was (or wasn't) picked automatically.
    const why = first.match === 'name-conflict' && first.sameName
      ? h('div', { class: 'pk-warn' }, `⚠ 包里的项目「${first.project}」编号是 ${first.projectCode}，本机同名项目的编号是 ${first.sameName.code}，可能不是同一个项目，默认另建。确定是同一个的话，右上角选「合并到已有项目」。`)
      : first.match === 'code' && target === first.localProjectId ? h('div', { class: 'pk-info' }, `按项目编号 ${first.projectCode} 对应到本机项目「${S.data.projects.find((p) => p.id === target)?.name ?? ''}」`)
      : first.match === 'name' && target === first.localProjectId ? h('div', { class: 'pk-info' }, '这个包是旧版本导出的（没有项目编号），按名称对应到本机同名项目')
      : !target && pv.codeTaken ? h('div', { class: 'pk-warn' }, `⚠ 编号 ${pv.projectCode} 本机已被「${pv.codeTaken.name}」占用，新项目会先自动生成一个编号，之后可以在「项目信息」里改`)
      : null;

    const row = (r: PreviewRow) => {
      const [label, cls] = STATUS[r.status];
      const tickable = r.status === 'new';
      return h('tr', { class: tickable || r.status === 'diff' ? '' : 'muted' },
        h('td', null, tickable && h('input', { type: 'checkbox', checked: picked.has(r.key), onchange: (e: Event) => { (e.target as HTMLInputElement).checked ? picked.add(r.key) : picked.delete(r.key); draw(); } })),
        h('td', null, envTag(r.envName, r.kind)),
        h('td', null, r.name),
        h('td', null, r.kind === 'cert' ? h('span', { class: 'd' }, CERT_LABEL[r.type ?? ''] ?? '证书') : typeTag(r.type as any)),
        h('td', { class: 'd mono' }, r.addr ?? ''),
        h('td', null, h('span', { class: `st ${cls}` }, label), r.diffs && h('span', { class: 'd', style: { marginLeft: '6px' } }, r.diffs.join('，')),
          r.status === 'reuse' && h('span', { class: 'd', style: { marginLeft: '6px' } }, r.kind === 'jump' ? '地址和用户相同，直接用本机的' : '内容相同，直接用本机的')),
        h('td', null, r.status === 'diff'
          ? h('select', { class: 'in pk-sel', onchange: (e: Event) => { (e.target as HTMLSelectElement).value === 'pack' ? overwrite.add(r.key) : overwrite.delete(r.key); draw(); } },
              h('option', { value: 'mine', selected: !overwrite.has(r.key) }, '保留我的'),
              h('option', { value: 'pack', selected: overwrite.has(r.key) }, '用包里的覆盖'))
          : h('span', { class: 'd' }, r.status === 'new' ? (picked.has(r.key) ? '新建' : '不导入') : r.status === 'same' ? '跳过' : '复用本机')));
    };
    const allTickable = pv.rows.filter((r) => r.status === 'new');
    clear(el,
      h('div', { class: 'pk-head' },
        h('b', null, `导入项目包 ${fileName}`),
        h('span', { class: 'd' }, `由 ${pv.exportedBy || '未知'} 于 ${new Date(pv.exportedAt).toLocaleString()} 导出 · ${conns.length} 个连接 · ${certs.length} 个证书`),
        h('span', { style: { marginLeft: 'auto' }, class: 'd' }, '导入到：'), tgtSel),
      why,
      h('div', { class: 'pk-body' }, h('table', { 'data-grid-key': 'pack-import' },
        h('tr', null,
          h('th', { style: { width: '34px' } }, h('input', { type: 'checkbox', checked: allTickable.length > 0 && allTickable.every((r) => picked.has(r.key)), onchange: (e: Event) => {
            const on = (e.target as HTMLInputElement).checked;
            for (const r of allTickable) on ? picked.add(r.key) : picked.delete(r.key);
            draw();
          } })),
          h('th', null, '环境'), h('th', null, '名称'), h('th', null, '类型'), h('th', null, '地址'), h('th', null, '对比本机'), h('th', null, '处理方式')),
        conns.map(row), certs.map(row)),
        pv.commands > 0 && h('label', { class: 'pk-ck', style: { marginTop: '12px' } }, h('input', { type: 'checkbox', checked: commands, onchange: (e: Event) => { commands = (e.target as HTMLInputElement).checked; draw(); } }), `同时导入 ${pv.commands} 条常用命令（相同的会跳过）`)),
      h('div', { class: 'pk-foot' },
        h('span', { class: 'd' }, '"有差异"默认保留本机的；勾选的连接用到的跳板机会自动一起导入。'),
        h('span', { style: { marginLeft: 'auto' } }, btn)));
  };

  async function apply() {
    try {
      const r = await call<{ projectId: string; added: number; updated: number; kept: number; certsAdded: number; commands: number }>('applyProjectPack', {
        picked: [...picked], overwrite: [...overwrite], targetProjectId: target || undefined, commands,
      });
      await S.reload();
      const parts = [`新增 ${r.added} 个连接`, r.updated && `覆盖 ${r.updated} 个`, r.kept && `保留本机 ${r.kept} 个`, r.certsAdded && `证书 ${r.certsAdded} 个`, r.commands && `命令 ${r.commands} 条`].filter(Boolean);
      toast(`导入完成：${parts.join('，')}`, 'ok');
      clear(el, h('div', { class: 'empty' }, h('b', null, '导入完成'), h('div', null, parts.join('，')), h('div', { class: 'd' }, '可以关闭这个标签了，连接已经出现在左侧项目栏。')));
    } catch (e: any) { toast(e.message, 'err'); }
  }

  draw();
  return el;
}
