import { h, clear, call, toast, modal, fmtBytes, confirmDelete } from './util';
import { S } from './state';

interface Rule { id: string; name: string; via: string[]; targetHost: string; targetPort: number; localPort: number; autoStart: boolean; openBrowser: boolean }
interface Status { id: string; running: boolean; error?: string; bytesIn: number; bytesOut: number; conns: number }

/** Common internal consoles people reach for on site. */
const PRESETS: [string, number, boolean][] = [
  ['Nacos 控制台', 8848, true],
  ['Kibana', 5601, true],
  ['RabbitMQ 管理页', 15672, true],
  ['Grafana', 3000, true],
  ['Prometheus', 9090, true],
  ['MySQL（给本地工具用）', 3306, false],
  ['Redis（给本地工具用）', 6379, false],
];

/** HTTP-ish ports get an "open in browser" link; DB ports don't. */
const isWeb = (r: Rule) => ![3306, 5432, 6379, 1521, 27017, 9092, 2181].includes(r.targetPort);

export function forwardsPanel(): HTMLElement {
  const body = h('div');
  let rules: Rule[] = [];
  let status = new Map<string, Status>();
  const busy = new Set<string>();

  const refresh = async () => {
    try {
      const r = await call<{ rules: Rule[]; status: Status[] }>('fwList');
      rules = r.rules;
      status = new Map(r.status.map((s) => [s.id, s]));
      draw();
    } catch {
      /* locked */
    }
  };

  const open = (r: Rule) => window.sd.dlg.openLocal(`http://localhost:${r.localPort}/`).catch((e: any) => toast(e.message, 'err'));

  const toggle = async (r: Rule) => {
    if (busy.has(r.id)) return;
    busy.add(r.id);
    draw();
    try {
      if (status.get(r.id)?.running) await call('fwStop', r.id);
      else {
        await call('fwStart', r.id);
        if (r.openBrowser && isWeb(r)) open(r);
      }
    } catch (e: any) {
      toast(e.message, 'err');
    } finally {
      busy.delete(r.id);
      await refresh();
    }
  };

  const draw = () => {
    const running = rules.filter((r) => status.get(r.id)?.running);
    const sample = running[0] ?? rules[0];
    clear(body,
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '14px' } },
        h('b', { style: { fontSize: '17px', color: 'var(--text-hi)' } }, '⇄ 端口转发'),
        h('span', { class: 'd' }, '把内网服务映射到本机端口，用浏览器或本地工具直接访问'),
        h('button', { class: 'btn pri', style: { marginLeft: 'auto' }, onclick: () => edit().then(refresh) }, '＋ 新建转发')),
      sample && h('div', { class: 'card flow' },
        h('span', { class: 'nd' }, `🌐 ${isWeb(sample) ? '浏览器' : '本地工具'} localhost:${sample.localPort}`), h('span', { class: 'd' }, '──▶'),
        h('span', { class: 'nd' }, '💻 本机'), h('span', { class: 'd' }, '──▶'),
        sample.via.map((id) => [h('span', { class: 'nd' }, `🔑 ${S.conn(id)?.name ?? '(已删除)'}`), h('span', { class: 'd' }, '──▶')]),
        h('span', { class: 'nd hl' }, `${sample.name} ${sample.targetHost}:${sample.targetPort}`),
        h('span', { class: 'd', style: { marginLeft: 'auto', fontSize: '12px' } }, '全程经 SSH 加密隧道')),
      rules.length
        ? h('div', { class: 'card', style: { overflow: 'hidden' } }, h('table', null,
            h('tr', null, h('th', { style: { width: '64px' } }, '状态'), h('th', null, '名称'), h('th', null, '本机地址'), h('th', null, '目标（内网）'), h('th', null, '经过'), h('th', null, '流量'), h('th', { style: { width: '220px' } }, '')),
            rules.map((r) => {
              const st = status.get(r.id);
              const on = !!st?.running;
              return h('tr', null,
                h('td', null, h('span', { class: `sw ${on ? 'on' : ''} ${busy.has(r.id) ? 'busy' : ''}`, title: on ? '点击停止' : '点击启动', onclick: () => toggle(r) })),
                h('td', null, r.name, r.autoStart && h('span', { class: 'chip', style: { marginLeft: '6px' } }, '自动启动')),
                h('td', { class: 'mono' }, `localhost:${r.localPort}`),
                h('td', { class: 'mono' }, `${r.targetHost}:${r.targetPort}`),
                h('td', { class: 'd' }, r.via.map((id) => S.conn(id)?.name ?? '(已删除)').join(' → ')),
                h('td', { class: 'd' }, on ? `↓ ${fmtBytes(st!.bytesIn)} · ${st!.conns} 连接` : st?.error ? h('span', { class: 'r', title: st.error }, '✗ ' + st.error.slice(0, 26)) : '—'),
                h('td', { style: { whiteSpace: 'nowrap' } },
                  on && isWeb(r) && h('span', { class: 'link', style: { marginRight: '12px' }, onclick: () => open(r) }, '在浏览器打开 ↗'),
                  on && !isWeb(r) && h('span', { class: 'link', style: { marginRight: '12px' }, onclick: () => navigator.clipboard.writeText(`127.0.0.1:${r.localPort}`).then(() => toast('已复制地址，可粘贴到 Navicat 等工具', 'ok')) }, '复制地址'),
                  h('button', { class: 'icon-btn', onclick: () => edit(r).then(refresh) }, '编辑'),
                  h('button', { class: 'icon-btn', onclick: async () => {
                    const running = st?.running;
                    if (!(await confirmDelete('删除端口转发', `确定删除转发规则「${r.name}」？`,
                      [['本地端口', `127.0.0.1:${r.localPort}`], ['目标', `${r.targetHost}:${r.targetPort}`], ['状态', running ? '运行中' : '已停止']],
                      running ? '正在运行，会先停掉；通过这个端口的连接会断开。' : undefined))) return;
                    if (running) await call('fwStop', r.id).catch(() => undefined);
                    await call('fwRemove', r.id); refresh(); toast('已删除', 'ok');
                  } }, '删除')));
            })))
        : h('div', { class: 'empty', style: { height: '260px' } },
            h('b', null, '还没有端口转发'),
            h('div', null, '例：现场的 Nacos 控制台只能在内网访问，经跳板机映射到本机 8848 后，浏览器打开 localhost:8848 即可。'),
            h('button', { class: 'btn pri', onclick: () => edit().then(refresh) }, '＋ 新建转发')),
      h('div', { class: 'd', style: { fontSize: '12px', marginTop: '12px' } }, '💡 勾选「打开工具时自动启动」，解锁后自动建立转发，到现场开机就能访问各个控制台。本机端口只监听 127.0.0.1，局域网其他电脑无法访问。'));
  };

  const timer = setInterval(() => { if (document.body.contains(body) && rules.some((r) => status.get(r.id)?.running)) refresh(); }, 3000);
  void timer;
  refresh();
  return h('div', { class: 'pane fw-pane' }, body);
}

async function edit(existing?: Rule): Promise<boolean | undefined> {
  const sshConns = S.data.connections.filter((c) => c.type === 'ssh');
  if (!sshConns.length) {
    toast('请先新建一个 SSH 连接作为跳板', 'err');
    return undefined;
  }
  const r: Rule = existing ? { ...existing, via: [...existing.via] } : { id: '', name: '', via: [sshConns[0].id], targetHost: '', targetPort: 8848, localPort: 8848, autoStart: false, openBrowser: true };
  let preset = '';
  const portHint = h('span', { class: 'd', style: { fontSize: '12px', whiteSpace: 'nowrap' } });
  const name = h('input', { class: 'in', value: r.name, oninput: (e: any) => (r.name = e.target.value) }) as HTMLInputElement;
  const host = h('input', { class: 'in mono', value: r.targetHost, placeholder: '内网 IP 或主机名', oninput: (e: any) => (r.targetHost = e.target.value) }) as HTMLInputElement;
  const tport = h('input', { class: 'in mono', type: 'number', value: r.targetPort, oninput: (e: any) => (r.targetPort = Number(e.target.value)) }) as HTMLInputElement;
  const lport = h('input', { class: 'in mono', type: 'number', value: r.localPort, oninput: (e: any) => { r.localPort = Number(e.target.value); checkPort(); } }) as HTMLInputElement;
  const checkPort = async () => {
    const p = r.localPort;
    if (!(p >= 1024 && p < 65536)) { portHint.textContent = '需在 1024-65535'; portHint.className = 'r'; return; }
    const free = existing?.localPort === p || (await call<boolean>('fwPortFree', p));
    portHint.textContent = free ? '✓ 可用' : '✗ 已被占用';
    portHint.className = free ? 'g' : 'r';
  };
  const presets = h('div', { class: 'preset' });
  const drawPresets = () => clear(presets, PRESETS.map(([n, p, web]) =>
    h('span', { class: preset === n ? 'on' : '', onclick: async () => {
      preset = n;
      r.name = n; name.value = n;
      r.targetPort = p; tport.value = String(p);
      r.openBrowser = web; openB.checked = web;
      r.localPort = await call<number>('fwSuggestPort', p >= 1024 ? p : p + 10000);
      lport.value = String(r.localPort);
      checkPort();
      drawPresets();
    } }, `${n.replace(/（.*/, '')} ${p}`)));
  drawPresets();
  const via = h('select', { class: 'in', onchange: (e: any) => (r.via = [e.target.value]) },
    sshConns.map((c) => h('option', { value: c.id, selected: c.id === r.via[0] ? true : undefined }, `${c.name}（${c.host}）`))) as HTMLSelectElement;
  const autoS = h('input', { type: 'checkbox', checked: r.autoStart, onchange: (e: any) => (r.autoStart = e.target.checked) }) as HTMLInputElement;
  const openB = h('input', { type: 'checkbox', checked: r.openBrowser, onchange: (e: any) => (r.openBrowser = e.target.checked) }) as HTMLInputElement;
  const row = (l: string, ...el: (Node | string)[]) => h('div', { class: 'row' }, h('label', null, l), h('div', null, ...el));
  const form = h('div', null,
    !existing && row('常用', presets),
    row('名称', name),
    row('目标地址', h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 100px', gap: '8px' } }, host, tport)),
    row('经过跳板', via),
    row('本机端口', h('div', { style: { display: 'flex', gap: '10px', alignItems: 'center' } }, lport, portHint)),
    h('div', { class: 'd', style: { fontSize: '11.5px', marginLeft: '110px', marginBottom: '10px' } }, '目标地址是「跳板机能访问到的」内网地址。选常用服务时会自动推荐空闲端口。'),
    row('', h('div', { style: { display: 'flex', gap: '18px' } },
      h('label', { class: 'chk' }, openB, '启动后自动打开浏览器'),
      h('label', { class: 'chk' }, autoS, '打开工具时自动启动'))));
  checkPort();
  return modal<boolean>(existing ? '编辑端口转发' : '新建端口转发', form, [
    { label: '取消' },
    { label: existing ? '保存' : '创建并启动', kind: 'pri', act: async () => {
      const saved = await call<Rule>('fwSave', r);
      if (!existing) {
        try {
          await call('fwStart', saved.id);
          toast(`已启动：localhost:${saved.localPort} → ${saved.targetHost}:${saved.targetPort}`, 'ok');
          if (saved.openBrowser && isWeb(saved)) window.sd.dlg.openLocal(`http://localhost:${saved.localPort}/`).catch(() => undefined);
        } catch (e: any) {
          toast(`已保存，但启动失败：${e.message}`, 'err');
        }
      }
      return true;
    } },
  ], 580);
}
