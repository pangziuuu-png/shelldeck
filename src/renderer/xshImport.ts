import { h, clear, call, toast, modal } from './util';
import { S } from './state';

interface XshSession {
  group: string; name: string; file: string; host?: string; port: number; username?: string;
  protocol: string; auth: 'password' | 'key'; keyName?: string; hadPassword: boolean; skip?: string; missing: string[];
}

/** Two-step Xshell import: choose a Sessions folder, review, then import. */
export async function importXshell(): Promise<void> {
  const defaults = await call<string[]>('xshDefaultDirs');
  let dir = defaults[0] ?? '';
  let items: XshSession[] = [];
  const picked = new Set<number>();
  const body = h('div');
  const dirLabel = h('span', { class: 'mono', style: { flex: '1', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: '12px' } });
  let projectName = '从 Xshell 导入';

  const scan = async () => {
    if (!dir) return draw();
    try {
      items = await call<XshSession[]>('xshScan', dir);
      picked.clear();
      items.forEach((it, i) => { if (!it.skip) picked.add(i); });
    } catch (e: any) {
      items = [];
      toast(`读取失败：${e.message}`, 'err');
    }
    draw();
  };

  const draw = () => {
    dirLabel.textContent = dir || '未选择';
    dirLabel.title = dir;
    const ok = items.filter((x) => !x.skip).length;
    const withKey = items.filter((x, i) => picked.has(i) && x.auth === 'key').length;
    const withPw = items.filter((x, i) => picked.has(i) && x.hadPassword).length;
    clear(body,
      h('div', { class: 'd', style: { fontSize: '12px', lineHeight: '1.7', marginBottom: '10px' } },
        defaults.length ? `已自动找到 Xshell 会话目录。` : '没有找到 Xshell 默认目录，请手动选择（通常在 文档\\NetSarang Computer\\7\\Xshell\\Sessions）。',
        ' 每个子文件夹会变成一个项目，连接放在该项目的「测试」环境里，确认后可以再移到生产。'),
      h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '10px' } },
        h('span', { class: 'd' }, '目录'), dirLabel,
        h('button', { class: 'btn', onclick: async () => { const d = await window.sd.dlg.saveDir(); if (d) { dir = d; scan(); } } }, '选择目录…')),
      items.length > 0 && h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '8px', fontSize: '12.5px' } },
        h('span', null, `共 ${items.length} 个会话，可导入 ${ok} 个，已选 ${picked.size} 个`),
        h('span', { class: 'link', style: { marginLeft: 'auto' }, onclick: () => { items.forEach((x, i) => !x.skip && picked.add(i)); draw(); } }, '全选'),
        h('span', { class: 'link', onclick: () => { picked.clear(); draw(); } }, '全不选')),
      items.length > 0 && h('div', { class: 'card', style: { maxHeight: '44vh', overflow: 'auto' } }, h('table', null,
        h('tr', null, h('th', { style: { width: '30px' } }, ''), h('th', null, '分组'), h('th', null, '名称'), h('th', null, '地址'), h('th', null, '用户'), h('th', null, '说明')),
        items.map((it, i) => h('tr', { style: { opacity: it.skip ? '0.5' : '1' } },
          h('td', null, h('input', { type: 'checkbox', disabled: !!it.skip, checked: picked.has(i), onchange: (e: any) => { e.target.checked ? picked.add(i) : picked.delete(i); draw(); } })),
          h('td', { class: 'd' }, it.group || '（根目录）'),
          h('td', null, it.name),
          h('td', { class: 'mono' }, it.host ? `${it.host}:${it.port}` : '—'),
          h('td', { class: 'mono' }, it.username ?? '—'),
          h('td', { class: it.skip ? 'r' : 'd', style: { fontSize: '11.5px' } },
            it.skip ?? ([it.auth === 'key' ? `私钥：${it.keyName}` : '', it.missing.length ? `缺少：${it.missing.join('、')}` : ''].filter(Boolean).join('；') || '—')))))),
      items.length === 0 && dir && h('div', { class: 'd', style: { padding: '20px', textAlign: 'center' } }, '这个目录里没有找到 .xsh 会话文件'),
      items.length > 0 && h('div', { class: 'row', style: { marginTop: '12px' } }, h('label', null, '根目录会话放到'),
        h('input', { class: 'in', value: projectName, oninput: (e: any) => (projectName = e.target.value) })),
      (withPw > 0 || withKey > 0) && h('div', { class: 'card', style: { padding: '10px 12px', marginTop: '10px', fontSize: '12px', lineHeight: '1.7', borderColor: 'var(--yellow-line)', background: 'var(--yellow-bg)' } },
        withPw > 0 && h('div', null, `🔒 ${withPw} 个会话在 Xshell 里保存了密码。Xshell 用你的 Windows 账户加密密码，ShellDeck 不会读取它，导入后第一次连接时需要重新输入。`),
        withKey > 0 && h('div', null, `🔑 ${withKey} 个会话使用私钥。请先在「证书中心」导入对应私钥，再到连接设置里选上。`)));
  };

  scan();
  const result = await modal<boolean>('导入 Xshell 会话', body, [
    { label: '取消' },
    { label: '导入选中的会话', kind: 'pri', act: async () => {
      if (!picked.size) throw new Error('请至少选择一个会话');
      const chosen = items.filter((_, i) => picked.has(i));
      const r = await call<{ added: number; dup: number }>('xshImport', chosen, projectName.trim() || '从 Xshell 导入');
      await S.reload();
      toast(`已导入 ${r.added} 个连接${r.dup ? `，跳过 ${r.dup} 个重复的` : ''}`, 'ok');
      return true;
    } },
  ], 880);
  void result;
}
