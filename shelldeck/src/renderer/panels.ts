import { h, clear, call, toast, modal, fmtTime, typeTag, confirmDelete } from './util';
import { S, Cmd, onChange } from './state';
import { renderBody } from './commandPicker';

export { certPanel } from './certCenter';

const CATS: [string, string][] = [['all', '全部'], ['fav', '★ 收藏'], ['linux', 'Linux'], ['docker', 'Docker'], ['k8s', 'K8s'], ['k3s', 'K3s'], ['tcpdump', '抓包'], ['redis', 'Redis'], ['sql', 'SQL'], ['kafka', 'Kafka'], ['es', 'ES'], ['zk', 'ZK']];

export function commandPanel(): HTMLElement {
  let cat = 'all';
  let q = '';
  const chips = h('div', { class: 'chips' });
  const body = h('div');
  const draw = () => {
    clear(chips, CATS.map(([k, l]) => h('span', { class: k === cat ? 'on' : '', onclick: () => { cat = k; draw(); } }, l)));
    const items = S.data.commands
      .filter((c) => cat === 'all' || (cat === 'fav' ? c.favorite : c.category === cat))
      .filter((c) => !q || (c.title + c.body).toLowerCase().includes(q.toLowerCase()));
    clear(body, items.map((c) => h('div', { class: 'cmd-card' },
      h('div', { class: 't' },
        h('span', { style: { cursor: 'pointer', color: c.favorite ? 'var(--yellow)' : 'var(--line-4)' }, onclick: () => save({ ...c, favorite: !c.favorite }) }, '★'),
        c.title, h('span', { class: 'chip' }, c.category), c.builtin && h('span', { class: 'chip' }, '内置'),
        h('span', { style: { marginLeft: 'auto', display: 'flex', gap: '4px' } },
          h('button', { class: 'icon-btn', onclick: () => navigator.clipboard.writeText(c.body).then(() => toast('已复制', 'ok')) }, '复制'),
          !c.builtin && h('button', { class: 'icon-btn', onclick: () => editCmd(c).then(draw) }, '编辑'),
          !c.builtin && h('button', { class: 'icon-btn', onclick: async () => {
            if (!(await confirmDelete('删除命令', `确定删除命令「${c.title}」？`, [['分类', c.category], ['命令', c.body.length > 80 ? c.body.slice(0, 80) + '…' : c.body]]))) return;
            await call('deleteCommand', c.id); await S.reload(); draw(); toast('已删除', 'ok');
          } }, '删除'))),
      renderBody(c.body))));
  };
  const save = async (c: Cmd) => { await call('saveCommand', c); await S.reload(); draw(); };
  onChange(draw);
  draw();
  return h('div', { class: 'panel' },
    h('div', { class: 'panel-h' }, h('b', null, '⌘ 命令库'),
      h('input', { class: 'in', style: { width: '260px', marginLeft: '16px' }, placeholder: '搜索…', oninput: (e: any) => { q = e.target.value; draw(); } }),
      h('button', { class: 'btn pri', style: { marginLeft: 'auto' }, onclick: () => editCmd().then(draw) }, '＋ 新建命令')),
    h('div', { class: 'panel-b' }, h('div', { class: 'd', style: { marginBottom: '10px' } }, '命令中写 ${变量名} 作为占位符，使用时会弹窗让你填写。在终端、Redis、SQL 页面点「⌘ 命令库」即可调用。'), chips, body));
}

async function editCmd(c?: Cmd) {
  const cur: Cmd = c ? { ...c } : { id: '', title: '', category: 'linux', body: '', favorite: false, builtin: false };
  const form = h('div', null,
    h('div', { class: 'row' }, h('label', null, '标题'), h('input', { class: 'in', value: cur.title, oninput: (e: any) => (cur.title = e.target.value) })),
    h('div', { class: 'row' }, h('label', null, '分类'), h('select', { class: 'in', onchange: (e: any) => (cur.category = e.target.value) },
      [['linux', 'Linux'], ['docker', 'Docker'], ['k8s', 'K8s'], ['k3s', 'K3s'], ['tcpdump', '抓包'], ['redis', 'Redis'], ['sql', 'SQL'], ['kafka', 'Kafka'], ['es', 'ES'], ['zk', 'ZK']].map(([k, l]) => h('option', { value: k, selected: k === cur.category ? true : undefined }, l)))),
    h('div', { class: 'row' }, h('label', null, '命令'), h('textarea', { class: 'in', rows: 5, value: cur.body, placeholder: '如：tail -f -n 200 ${file}', oninput: (e: any) => (cur.body = e.target.value) })));
  await modal(c ? '编辑命令' : '新建命令', form, [
    { label: '取消' },
    { label: '保存', kind: 'pri', act: async () => {
      if (!cur.title.trim() || !cur.body.trim()) throw new Error('标题和命令不能为空');
      await call('saveCommand', cur);
      await S.reload();
      return true;
    } },
  ], 600);
}

export function historyPanel(open: (connId: string) => void): HTMLElement {
  let q = '';
  const body = h('div');
  const draw = async () => {
    const items = (await call<any[]>('history')).filter((it) => !q || it.text.toLowerCase().includes(q.toLowerCase()));
    clear(body, items.length ? h('table', null,
      h('tr', null, h('th', null, '时间'), h('th', null, '连接'), h('th', null, '内容'), h('th', null, '')),
      items.map((it) => {
        const c = S.conn(it.connId);
        return h('tr', null,
          h('td', { class: 'd', style: { whiteSpace: 'nowrap' } }, fmtTime(it.at)),
          h('td', { style: { whiteSpace: 'nowrap' } }, c ? [typeTag(c.type), ' ', c.name] : h('span', { class: 'd' }, '(已删除)')),
          h('td', { class: 'mono', style: { fontSize: '12px', wordBreak: 'break-all' } }, it.blocked && h('span', { class: 'chip ro', style: { marginRight: '6px' } }, '已拦截'), it.text),
          h('td', { style: { whiteSpace: 'nowrap' } },
            h('button', { class: 'icon-btn', onclick: () => navigator.clipboard.writeText(it.text).then(() => toast('已复制', 'ok')) }, '复制'),
            c && h('button', { class: 'icon-btn', onclick: () => open(c.id) }, '打开连接')));
      })) : h('div', { class: 'empty', style: { height: '200px' } }, '暂无历史记录'));
  };
  onChange(draw);
  draw();
  return h('div', { class: 'panel' },
    h('div', { class: 'panel-h' }, h('b', null, '⏱ 历史记录'),
      h('input', { class: 'in', style: { width: '300px', marginLeft: '16px' }, placeholder: '搜索命令或 SQL…', oninput: (e: any) => { q = e.target.value; draw(); } }),
      h('button', { class: 'btn', style: { marginLeft: 'auto' }, onclick: () => draw() }, '⟳ 刷新')),
    h('div', { class: 'panel-b' }, body));
}

