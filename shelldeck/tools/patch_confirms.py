"""Confirm dialogs for UI delete buttons that deleted immediately."""
import io


def patch(p, pairs):
    s = io.open(p, encoding='utf8').read()
    for a, b in pairs:
        if b in s:
            continue
        assert a in s, (p, a)
        s = s.replace(a, b, 1)
    io.open(p, 'w', encoding='utf8').write(s)


# Shared helper in util.ts
patch('src/renderer/util.ts', [
    ("/**\n * Danger confirmation: user must type the connection name.",
     """/**
 * Plain delete confirmation: one click on 删除. `facts` are label/value rows shown
 * in a box so the user sees exactly what goes; `warn` is an extra consequence line.
 */
export async function confirmDelete(title: string, question: string, facts: [string, string][] = [], warn?: string): Promise<boolean> {
  const body = h('div', { class: 'del-box' },
    h('div', null, question),
    facts.length ? h('div', { class: 'del-kv' }, ...facts.flatMap(([k, v]) => [h('span', null, k), h('span', null, v)])) : null,
    warn ? h('div', { class: 'y', style: { fontSize: '12.5px' } }, warn) : null);
  return !!(await modal<boolean>(title, body, [{ label: '取消' }, { label: '删除', kind: 'dan', value: true }], 460));
}

/**
 * Danger confirmation: user must type the connection name."""),
])

# Redis: header 删除 and right-click 删除
patch('src/renderer/tabs/redis.ts', [
    ("import { contextMenu, modal } from '../util';", "import { contextMenu, modal, confirmDelete } from '../util';"),
    ("          !ro && h('button', { class: 'btn dan', title: '删除', onclick: () => this.runLine(`DEL ${quote(key)}`) }, '✕', h('span', { class: 'lbl' }, ' 删除'))),",
     "          !ro && h('button', { class: 'btn dan', title: '删除', onclick: () => this.deleteKey(key, v) }, '✕', h('span', { class: 'lbl' }, ' 删除'))),"),
    ("      { label: '删除', danger: true, disabled: ro, act: () => this.runLine(`DEL ${quote(key)}`) },",
     "      { label: '删除…', danger: true, disabled: ro, act: () => this.deleteKey(key) },"),
    ("  private async edit(key: string, op: string, a: string, b?: string, c?: string) {",
     """  /** Confirm, then DEL. Loads type/size/TTL first when called from the list. */
  private async deleteKey(key: string, known?: KeyValue) {
    if (!this.sid) return;
    let v = known;
    if (!v) { try { v = await call<KeyValue>('redisGet', this.sid, key); } catch { /* gone already */ } }
    const unit: Record<string, string> = { hash: '个字段', list: '项', set: '个成员', zset: '个成员', stream: '条消息' };
    const facts: [string, string][] = [['key', key]];
    if (v) {
      facts.push(['类型', v.type === 'string' ? `string · ${String(v.value ?? '').length} 字符` : `${v.type} · ${v.size} ${unit[v.type] ?? '项'}`]);
      facts.push(['TTL', fmtTtl(v.ttl)]);
    }
    if (!(await confirmDelete('删除 key', '确定删除这个 key？删除后不能恢复。', facts))) return;
    await this.runLine(`DEL ${quote(key)}`);
    if (this.selected === key) this.selected = undefined;
    await this.scan(true);
  }

  private async edit(key: string, op: string, a: string, b?: string, c?: string) {"""),
])

# Certificates: show which connections use it
patch('src/renderer/panels.ts', [
    ("""                h('td', null, h('button', { class: 'icon-btn', onclick: async () => {
                  try { await call('deleteCert', c.id); await S.reload(); draw(); } catch (e: any) { toast(e.message, 'err'); }
                } }, '🗑')));""",
     """                h('td', null, h('button', { class: 'icon-btn', title: '删除', onclick: async () => {
                  const ok = await confirmDelete('删除证书', `确定删除证书「${c.name}」？`,
                    [['类型', KIND_LABEL[c.kind]], ['正在使用', used.length ? `${used.map((u) => u.name).join('、')}（${used.length} 个连接）` : '没有连接在用']],
                    used.length ? `删除后这 ${used.length} 个连接会因为找不到证书而连不上，需要重新选证书。` : undefined);
                  if (!ok) return;
                  try { await call('deleteCert', c.id); await S.reload(); draw(); toast('已删除证书', 'ok'); } catch (e: any) { toast(e.message, 'err'); }
                } }, '🗑')));"""),
    # Custom commands
    ("""          !c.builtin && h('button', { class: 'icon-btn', onclick: async () => { await call('deleteCommand', c.id); await S.reload(); draw(); } }, '删除'))),""",
     """          !c.builtin && h('button', { class: 'icon-btn', onclick: async () => {
            if (!(await confirmDelete('删除命令', `确定删除命令「${c.title}」？`, [['分类', c.category], ['命令', c.body.length > 80 ? c.body.slice(0, 80) + '…' : c.body]]))) return;
            await call('deleteCommand', c.id); await S.reload(); draw(); toast('已删除', 'ok');
          } }, '删除'))),"""),
])

# Port forwards
patch('src/renderer/forwards.ts', [
    ("""                  h('button', { class: 'icon-btn', onclick: async () => { await call('fwRemove', r.id); refresh(); } }, '删除')));""",
     """                  h('button', { class: 'icon-btn', onclick: async () => {
                    const running = st?.running;
                    if (!(await confirmDelete('删除端口转发', `确定删除转发规则「${r.name}」？`,
                      [['本地端口', `127.0.0.1:${r.localPort}`], ['目标', `${r.targetHost}:${r.targetPort}`], ['状态', running ? '运行中' : '已停止']],
                      running ? '正在运行，会先停掉；通过这个端口的连接会断开。' : undefined))) return;
                    if (running) await call('fwStop', r.id).catch(() => undefined);
                    await call('fwRemove', r.id); refresh(); toast('已删除', 'ok');
                  } }, '删除')));"""),
])

css = r'''
/* delete confirmation */
.del-box{display:flex;flex-direction:column;gap:8px;line-height:1.6}
.del-kv{display:grid;grid-template-columns:80px minmax(0,1fr);gap:4px 10px;background:var(--bg-term);border-radius:6px;padding:8px 12px;font-family:Consolas,"Microsoft YaHei",monospace;font-size:12px}
.del-kv span:nth-child(odd){color:var(--text-3);font-family:"Segoe UI","Microsoft YaHei",sans-serif}
.del-kv span:nth-child(even){word-break:break-all}
'''
p = 'src/renderer/app.css'
s = io.open(p, encoding='utf8').read()
if '/* delete confirmation */' not in s:
    io.open(p, 'w', encoding='utf8').write(s + css)
print('ok')
