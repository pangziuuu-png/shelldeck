import io


def patch(p, pairs, imp="import { split } from '../splitter';"):
    s = io.open(p, encoding='utf8').read()
    if imp not in s:
        first_nl = s.index('\n')
        s = s[:first_nl + 1] + imp + '\n' + s[first_nl + 1:]
    for a, b in pairs:
        if b in s:
            continue
        assert a in s, (p, a)
        s = s.replace(a, b, 1)
    io.open(p, 'w', encoding='utf8').write(s)


patch('src/renderer/tabs/redis.ts', [
    ("    this.el = h('div', { class: 'pane redis-pane' }, keys, this.detail);",
     "    this.el = h('div', { class: 'pane redis-pane' });\n"
     "    split(this.el, keys, this.detail, { axis: 'x', key: 'redis.keys', sized: 'a', def: 380, min: 200, max: () => Math.max(240, this.el.clientWidth - 360) });\n"
     "    const cons = this.detail.querySelector('.cons') as HTMLElement;\n"
     "    const top = h('div', { class: 'det-top' }, ...[...this.detail.children].filter((c) => c !== cons));\n"
     "    split(this.detail, top, cons, { axis: 'y', key: 'redis.cons', sized: 'b', def: 230, min: 80, max: () => Math.max(120, this.detail.clientHeight - 120) });"),
])

patch('src/renderer/tabs/kafka.ts', [
    ("    this.el = h('div', { class: 'pane kafka-pane' }, this.side, h('div', { class: 'kf-right' }, this.main, this.status));",
     "    this.el = h('div', { class: 'pane kafka-pane' });\n"
     "    split(this.el, this.side, h('div', { class: 'kf-right' }, this.main, this.status), { axis: 'x', key: 'kafka.side', sized: 'a', def: 250, min: 160, max: () => Math.max(200, this.el.clientWidth - 420) });"),
])

patch('src/renderer/tabs/es.ts', [
    ("    this.el = h('div', { class: 'pane es-pane' }, this.side, h('div', { class: 'kf-right' }, h('div', { class: 'es-work' }, this.main, this.q), this.status));",
     "    const work = h('div', { class: 'es-work' });\n"
     "    split(work, this.main, this.q, { axis: 'x', key: 'es.console', sized: 'b', def: 520, min: 300, max: () => Math.max(340, work.clientWidth - 320) });\n"
     "    this.el = h('div', { class: 'pane es-pane' });\n"
     "    split(this.el, this.side, h('div', { class: 'kf-right' }, work, this.status), { axis: 'x', key: 'es.side', sized: 'a', def: 240, min: 150, max: () => Math.max(200, this.el.clientWidth - 640) });"),
    # editor/results inside the console
    ("      h('div', { class: 'es-edw' }, this.editor, h('div', { class: 'es-edt' }, fmt, this.fieldHint)),",
     "      h('div', { class: 'es-edw', style: { height: `${Number(localStorage.getItem('sd.split.es.editor')) || 220}px` } }, this.editor, h('div', { class: 'es-edt' }, fmt, this.fieldHint)),\n"
     "      h('div', { class: 'es-hdrag', title: '拖动调整编辑区高度，双击恢复', onpointerdown: (e: PointerEvent) => this.dragEditor(e), ondblclick: () => { localStorage.removeItem('sd.split.es.editor'); (this.q.querySelector('.es-edw') as HTMLElement).style.height = '220px'; } }),"),
    ("  private renderFieldHint() {",
     "  private dragEditor(e: PointerEvent) {\n"
     "    const box = this.q.querySelector('.es-edw') as HTMLElement;\n"
     "    const h0 = box.getBoundingClientRect().height, y0 = e.clientY, el = e.target as HTMLElement;\n"
     "    el.setPointerCapture(e.pointerId);\n"
     "    document.body.classList.add('sd-dragging-y');\n"
     "    const move = (ev: PointerEvent) => { box.style.height = `${Math.max(70, Math.min(h0 + ev.clientY - y0, this.q.clientHeight - 160))}px`; };\n"
     "    const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); document.body.classList.remove('sd-dragging-y'); localStorage.setItem('sd.split.es.editor', String(Math.round(box.getBoundingClientRect().height))); };\n"
     "    el.addEventListener('pointermove', move);\n"
     "    el.addEventListener('pointerup', up);\n"
     "  }\n\n"
     "  private renderFieldHint() {"),
])

patch('src/renderer/tabs/zk.ts', [
    ("    this.el = h('div', { class: 'pane zk-pane' }, this.tree, h('div', { class: 'kf-right' }, h('div', { class: 'zk-work' }, this.main, this.right), this.status));",
     "    const work = h('div', { class: 'zk-work' });\n"
     "    split(work, this.main, this.right, { axis: 'x', key: 'zk.right', sized: 'b', def: 300, min: 200, max: () => Math.max(240, work.clientWidth - 360) });\n"
     "    this.el = h('div', { class: 'pane zk-pane' });\n"
     "    split(this.el, this.tree, h('div', { class: 'kf-right' }, work, this.status), { axis: 'x', key: 'zk.tree', sized: 'a', def: 270, min: 160, max: () => Math.max(200, this.el.clientWidth - 560) });"),
])

patch('src/renderer/tabs/nacos.ts', [
    ("    this.el = h('div', { class: 'pane nacos-pane' }, h('div', { class: 'nc-left' }, this.side, this.list), h('div', { class: 'kf-right' }, this.main, this.status));",
     "    this.el = h('div', { class: 'pane nacos-pane' });\n"
     "    split(this.el, h('div', { class: 'nc-left' }, this.side, this.list), h('div', { class: 'kf-right' }, this.main, this.status), { axis: 'x', key: 'nacos.left', sized: 'a', def: 300, min: 200, max: () => Math.max(240, this.el.clientWidth - 420) });"),
])
print('ok')
