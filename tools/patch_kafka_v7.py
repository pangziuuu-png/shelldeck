import io


def patch(p, pairs):
    s = io.open(p, encoding='utf8').read()
    for a, b in pairs:
        if b in s:
            continue
        assert a in s, (p, a)
        s = s.replace(a, b, 1)
    io.open(p, 'w', encoding='utf8').write(s)


OLD_CREATE = '''  private async createTopic() {
    if (!this.sid) return;
    const name = h('input', { class: 'in mono', placeholder: 'park.device.event' }) as HTMLInputElement;
    const p = h('input', { class: 'in', type: 'number', min: '1', value: '3' }) as HTMLInputElement;
    const r = h('input', { class: 'in', type: 'number', min: '1', value: String(Math.min(3, this.brokers.length || 1)) }) as HTMLInputElement;
    await modal('新建 Topic', h('div', null,
      h('div', { class: 'row' }, h('label', null, '名称'), name), h('div', { class: 'row' }, h('label', null, '分区数'), p),
      h('div', { class: 'row' }, h('label', null, '副本数'), r), h('div', { class: 'd', style: { fontSize: '12px' } }, `副本数不能超过 Broker 数（${this.brokers.length}）`)), [
      { label: '取消' },
      {
        label: '创建', kind: 'pri', act: async () => {
          await call('kfCreateTopic', this.sid, name.value.trim(), Number(p.value), Number(r.value));
          toast('已创建', 'ok');
          await this.loadAll();
          this.select({ kind: 'topic', id: name.value.trim() });
          return true;
        },
      },
    ], 460);
  }'''

NEW_CREATE = '''  /** Retention presets plus free-form key/value rows; shared by create and alter. */
  private configEditor(init: Record<string, string>) {
    const RET: [string, string][] = [['86400000', '1 天'], ['604800000', '7 天'], ['2592000000', '30 天'], ['-1', '永久']];
    let rows: [string, string][] = Object.entries(init).filter(([k]) => k !== 'retention.ms');
    let ret = init['retention.ms'] ?? '';
    const retIn = h('input', { class: 'in mono', placeholder: '毫秒，留空用 Broker 默认', style: { width: '200px' }, value: ret }) as HTMLInputElement;
    const seg = h('div', { class: 'rk-seg' });
    const drawSeg = () => clear(seg, ...RET.map(([v, l]) => h('span', { class: ret === v ? 'on' : '', onclick: () => { ret = v; retIn.value = v; drawSeg(); } }, l)));
    retIn.oninput = () => { ret = retIn.value.trim(); drawSeg(); };
    drawSeg();
    const list = h('div');
    const COMMON = ['cleanup.policy', 'max.message.bytes', 'min.insync.replicas', 'retention.bytes', 'segment.ms', 'compression.type'];
    const drawRows = () => clear(list, h('table', { class: 'rk-tbl' },
      ...rows.map((r, i) => h('tr', null,
        h('td', null, h('input', { class: 'in mono', value: r[0], placeholder: '配置项，如 cleanup.policy', list: 'kf-cfg-names', oninput: (e: any) => (r[0] = e.target.value.trim()) })),
        h('td', null, h('input', { class: 'in mono', value: r[1], placeholder: '值', oninput: (e: any) => (r[1] = e.target.value) })),
        h('td', { style: { width: '30px' } }, h('span', { class: 'kf-mini', onclick: () => { rows.splice(i, 1); drawRows(); } }, '✕'))))),
      h('datalist', { id: 'kf-cfg-names' }, ...COMMON.map((c) => h('option', { value: c }))),
      h('button', { class: 'btn', style: { marginTop: '6px' }, onclick: () => { rows.push(['', '']); drawRows(); } }, '＋ 添加配置项'));
    drawRows();
    const el = h('div', null,
      h('div', { class: 'row' }, h('label', null, '保留时间'), h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } }, seg, retIn)),
      h('div', { class: 'row', style: { alignItems: 'start' } }, h('label', { style: { paddingTop: '6px' } }, '其他配置'), list));
    const value = () => {
      const out: Record<string, string> = {};
      if (ret) { if (!/^-?\\d+$/.test(ret)) throw new Error('保留时间必须是毫秒数'); out['retention.ms'] = ret; }
      for (const [k, v] of rows) if (k) out[k] = v;
      return out;
    };
    return { el, value };
  }

  private async createTopic() {
    if (!this.sid) return;
    const name = h('input', { class: 'in mono', placeholder: 'liteaiss.event.alarm' }) as HTMLInputElement;
    const p = h('input', { class: 'in', type: 'number', min: '1', value: '3', style: { width: '90px' } }) as HTMLInputElement;
    const r = h('input', { class: 'in', type: 'number', min: '1', value: String(Math.min(3, this.brokers.length || 1)), style: { width: '90px' } }) as HTMLInputElement;
    const cfg = this.configEditor({});
    await modal(`新建 Topic · ${this.conn.name}`, h('div', null,
      h('div', { class: 'row' }, h('label', null, '名称'), name),
      h('div', { class: 'row' }, h('label', null, '分区数'), h('div', { style: { display: 'flex', gap: '10px', alignItems: 'center' } }, p, h('span', { class: 'd' }, '副本数'), r,
        h('span', { class: 'd', style: { fontSize: '12px' } }, `（${this.brokers.length} 个 Broker，副本数最多 ${this.brokers.length}）`))),
      cfg.el), [
      { label: '取消' },
      {
        label: '创建', kind: 'pri', act: async () => {
          const n = name.value.trim();
          if (Number(r.value) > this.brokers.length) throw new Error(`副本数不能超过 Broker 数 ${this.brokers.length}`);
          await call('kfCreateTopic', this.sid, n, Number(p.value), Number(r.value), cfg.value());
          toast('已创建', 'ok');
          await this.loadAll();
          this.select({ kind: 'topic', id: n });
          return true;
        },
      },
    ], 640);
  }

  private topicMenu(e: MouseEvent, topic: string) {
    e.preventDefault();
    const ro = this.conn.readOnly;
    const internal = topic.startsWith('__');
    contextMenu(e.clientX, e.clientY, [
      { label: '查看消息', act: () => { this.sel = { kind: 'topic', id: topic }; this.subTab = 'msgs'; this.renderSide(); this.renderMain(); } },
      { label: '发送消息…', disabled: ro, act: () => this.produceDialog(topic) },
      '-',
      { label: '修改配置…', disabled: ro || internal, act: () => this.alterConfig(topic) },
      { label: '扩分区…', disabled: ro || internal, act: () => this.addPartitions(topic) },
      { label: '＋ 新建 Topic…', disabled: ro, act: () => this.createTopic() },
      { label: '＋ 用这个 Topic 新建消费组…', disabled: ro, act: () => this.createGroup(topic) },
      '-',
      { label: '复制名称', act: () => navigator.clipboard.writeText(topic) },
      '-',
      { label: '清空消息…', danger: true, disabled: ro || internal, act: () => this.purgeTopic(topic) },
      { label: '删除 Topic…', danger: true, disabled: ro || internal, act: () => this.deleteTopic(topic) },
    ]);
  }

  private groupMenu(e: MouseEvent, g: KGroup) {
    e.preventDefault();
    const ro = this.conn.readOnly;
    const idle = g.state === 'Empty' || g.state === 'Dead';
    contextMenu(e.clientX, e.clientY, [
      { label: '查看积压', act: () => this.select({ kind: 'group', id: g.groupId }) },
      { label: '重置 Offset…', disabled: ro, act: async () => { this.select({ kind: 'group', id: g.groupId }); const d = await call<KGroupDetail>('kfGroup', this.sid, g.groupId); this.resetDialog(g.groupId, d); } },
      { label: '＋ 新建消费组…', disabled: ro, act: () => this.createGroup() },
      '-',
      { label: '复制名称', act: () => navigator.clipboard.writeText(g.groupId) },
      '-',
      { label: '删除消费组…', danger: true, disabled: ro || !idle, hint: idle ? undefined : '有在线成员', act: () => this.deleteGroup(g.groupId) },
    ]);
  }

  private async alterConfig(topic: string) {
    if (!this.sid) return;
    const cur = await call<{ name: string; value: string; isDefault: boolean; sensitive: boolean }[]>('kfTopicConfig', this.sid, topic);
    const init = Object.fromEntries(cur.filter((c) => !c.isDefault && !c.sensitive).map((c) => [c.name, c.value ?? '']));
    const cfg = this.configEditor(init);
    const defaults = h('details', { class: 'd', style: { fontSize: '12px', marginTop: '6px' } }, h('summary', null, `其余 ${cur.filter((c) => c.isDefault).length} 项使用 Broker 默认值`),
      h('div', { class: 'mono', style: { maxHeight: '160px', overflow: 'auto', marginTop: '4px' } }, ...cur.filter((c) => c.isDefault).map((c) => h('div', null, `${c.name} = ${c.sensitive ? '******' : c.value}`))));
    const want = await modal(`修改配置 · ${topic}`, h('div', null, cfg.el, defaults,
      h('div', { class: 'y', style: { fontSize: '12px', marginTop: '6px' } }, '缩短保留时间后，超过时间的消息会在下次清理时被删除')), [
      { label: '取消' }, { label: '保存', kind: 'pri', act: () => cfg.value() }], 680);
    if (!want) return;
    const reset = Object.keys(init).filter((k) => !(k in want));
    const set = Object.fromEntries(Object.entries(want).filter(([k, v]) => init[k] !== v));
    if (!Object.keys(set).length && !reset.length) return toast('没有改动', 'info');
    try {
      const r = await guarded(this.conn.name, `kafka-configs --alter --topic ${topic} ${Object.entries(set).map(([k, v]) => `${k}=${v}`).join(',')}`,
        (c) => call('kfAlterTopicConfig', this.sid, topic, set, reset, c));
      if (r === undefined) return;
      toast('配置已更新', 'ok');
      if (this.sel?.kind === 'topic' && this.sel.id === topic) { this.subTab = 'config'; this.renderMain(); }
    } catch (e: any) {
      toast(e.message, 'err');
    }
  }

  private async purgeTopic(topic: string) {
    if (!this.sid) return;
    try {
      const n = await guarded(this.conn.name, `清空 Topic ${topic} 的全部消息`, (c) => call<number>('kfPurgeTopic', this.sid, topic, c));
      if (n === undefined) return;
      toast(`已清空，删除了约 ${num(n)} 条消息`, 'ok');
      this.renderMain();
    } catch (e: any) {
      toast(e.message, 'err');
    }
  }

  private async createGroup(topic?: string) {
    if (!this.sid) return;
    const name = h('input', { class: 'in mono', placeholder: 'alarm-service' }) as HTMLInputElement;
    const tSel = h('select', { class: 'in' }, ...this.topics.filter((t) => !t.internal).map((t) => h('option', { value: t.name, selected: t.name === topic || undefined }, t.name))) as HTMLSelectElement;
    const from = h('select', { class: 'in' }, h('option', { value: 'latest' }, '从最新开始（只消费以后的消息）'), h('option', { value: 'earliest' }, '从最早开始（消费全部历史消息）')) as HTMLSelectElement;
    await modal('新建消费组', h('div', null,
      h('div', { class: 'row' }, h('label', null, '消费组'), name), h('div', { class: 'row' }, h('label', null, 'Topic'), tSel), h('div', { class: 'row' }, h('label', null, '起始位置'), from),
      h('div', { class: 'd', style: { fontSize: '12px' } }, '先把消费组的起始 Offset 设好，消费者启动后就从这里开始，不会因为 auto.offset.reset 配置不同而跳过或重复消费')), [
      { label: '取消' },
      { label: '创建', kind: 'pri', act: async () => {
        const g = name.value.trim();
        await call('kfCreateGroup', this.sid, g, tSel.value, from.value);
        toast('已创建消费组', 'ok');
        await this.loadAll();
        this.select({ kind: 'group', id: g });
        return true;
      } },
    ], 560);
  }

  private async deleteGroup(groupId: string) {
    if (!this.sid) return;
    try {
      const r = await guarded(this.conn.name, `kafka-consumer-groups --delete --group ${groupId}`, (c) => call('kfDeleteGroup', this.sid, groupId, c));
      if (r === undefined) return;
      toast('已删除消费组', 'ok');
      if (this.sel?.kind === 'group' && this.sel.id === groupId) this.sel = null;
      await this.loadAll();
      this.renderMain();
    } catch (e: any) {
      toast(e.message, 'err');
    }
  }'''

patch('src/renderer/tabs/kafka.ts', [
    ("import { h, clear, call, toast, guarded, modal } from '../util';", "import { h, clear, call, toast, guarded, modal, contextMenu } from '../util';"),
    (OLD_CREATE, NEW_CREATE),
    ("    const item = (on: boolean, onclick: () => void, ...kids: any[]) => h('div', { class: `h i1 ${on ? 'sel' : ''}`, onclick }, ...kids);",
     "    const item = (on: boolean, onclick: () => void, ...kids: any[]) => h('div', { class: `h i1 ${on ? 'sel' : ''}`, onclick }, ...kids);\n"
     "    const withMenu = (el: HTMLElement, fn: (e: MouseEvent) => void) => { el.oncontextmenu = fn; return el; };"),
    ("      ...topics.map((t) => item(this.sel?.kind === 'topic' && this.sel.id === t.name, () => this.select({ kind: 'topic', id: t.name }),",
     "      ...topics.map((t) => withMenu(item(this.sel?.kind === 'topic' && this.sel.id === t.name, () => this.select({ kind: 'topic', id: t.name }),"),
    ("        h('span', { class: 'nm' }, t.name), h('small', null, `${t.partitions}P·${t.replicas}R`))),",
     "        h('span', { class: 'nm' }, t.name), h('small', null, `${t.partitions}P·${t.replicas}R`)), (e) => this.topicMenu(e, t.name))),"),
    ("      ...groups.map((g) => item(this.sel?.kind === 'group' && this.sel.id === g.groupId, () => this.select({ kind: 'group', id: g.groupId }),",
     "      ...groups.map((g) => withMenu(item(this.sel?.kind === 'group' && this.sel.id === g.groupId, () => this.select({ kind: 'group', id: g.groupId }),"),
    ("        h('span', { class: 'nm' }, g.groupId), h('small', null, g.state === 'Stable' ? `${g.members} 成员` : STATE_CN[g.state] ?? g.state))),",
     "        h('span', { class: 'nm' }, g.groupId), h('small', null, g.state === 'Stable' ? `${g.members} 成员` : STATE_CN[g.state] ?? g.state)), (e) => this.groupMenu(e, g))),"),
    ("      h('div', { class: 'grp' }, '▾ 消费组', h('small', { class: 'd', style: { marginLeft: 'auto' } }, String(groups.length))),",
     "      h('div', { class: 'grp' }, '▾ 消费组', h('small', { class: 'd', style: { marginLeft: 'auto' } }, String(groups.length)),\n"
     "        !this.conn.readOnly ? h('span', { class: 'kf-mini', title: '新建消费组', onclick: (e: Event) => { e.stopPropagation(); this.createGroup(); } }, '＋') : null),"),
])
print('ok')
