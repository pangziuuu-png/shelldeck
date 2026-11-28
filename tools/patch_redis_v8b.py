"""Redis tab v8 part 2: inline picker, token filling, INFO formatting."""
import io


def patch(p, pairs):
    s = io.open(p, encoding='utf8').read()
    for a, b in pairs:
        if b in s:
            continue
        assert a in s, (p, a)
        s = s.replace(a, b, 1)
    io.open(p, 'w', encoding='utf8').write(s)


patch('src/renderer/tabs/redis.ts', [
    ("import { pickCommand } from '../commandPicker';",
     "import { InlinePicker, placeCommand, selectNextToken, fillSelectedToken, hasToken } from '../inlinePicker';"),
    # input box wrapper that hosts the dropdown
    ("    this.input = h('input', { placeholder: 'Redis 命令，回车执行，↑↓ 历史', onkeydown: (e: KeyboardEvent) => this.onKey(e) }) as HTMLInputElement;",
     "    this.input = h('input', { placeholder: '输入 Redis 命令，回车执行，↑↓ 历史，/ 打开命令库', onkeydown: (e: KeyboardEvent) => this.onKey(e),\n"
     "      oninput: () => { const v = this.input.value; if (v.startsWith('/')) { if (this.picker.open) this.picker.filter(v.slice(1)); else this.picker.show(v.slice(1)); } else if (this.picker.open) this.picker.close(); } }) as HTMLInputElement;\n"
     "    this.inputBox = h('div', { class: 'cons-ibox' }, this.input);\n"
     "    this.picker = new InlinePicker(this.inputBox, this.input, {\n"
     "      categories: ['redis'],\n"
     "      ctx: () => (this.selected ? { key: this.selected } : {}),\n"
     "      ctxLabel: () => (this.selected ? `当前 key · ${this.selected}` : undefined),\n"
     "      onPick: (text) => placeCommand(this.input, text),\n"
     "    });"),
    ("  private input: HTMLInputElement;",
     "  private input: HTMLInputElement;\n  private inputBox!: HTMLElement;\n  private picker!: InlinePicker;"),
    # key click fills a selected ${key} token in the input
    ("  private async open(key: string) {\n    if (!this.sid) return;\n    this.selected = key;",
     "  private async open(key: string) {\n    if (!this.sid) return;\n"
     "    // A command is waiting for a key: fill the selected token instead of only opening the key.\n"
     "    if (document.activeElement === this.input || hasToken(this.input.value)) fillSelectedToken(this.input, quote(key));\n"
     "    this.selected = key;"),
    # keyboard: picker first, Tab between tokens, refuse unfilled tokens
    ("  private onKey(e: KeyboardEvent) {\n    if (e.key === 'Enter') {\n      const line = this.input.value.trim();\n      if (!line) return;",
     "  private openPicker() {\n"
     "    if (this.picker.open) return this.picker.close();\n"
     "    this.input.focus();\n"
     "    this.picker.show(this.input.value.startsWith('/') ? this.input.value.slice(1) : '');\n"
     "  }\n\n"
     "  private onKey(e: KeyboardEvent) {\n"
     "    if (this.picker.onKey(e)) return;\n"
     "    if (e.key === 'Tab' && hasToken(this.input.value)) { e.preventDefault(); selectNextToken(this.input); return; }\n"
     "    if (e.key === '/' && !this.input.value) { e.preventDefault(); this.picker.show(''); return; }\n"
     "    if (e.key === 'Enter') {\n"
     "      const line = this.input.value.trim();\n"
     "      if (!line) return;\n"
     "      if (hasToken(line)) { toast('命令里还有没填的参数（高亮部分），按 Tab 跳过去填；也可以在左边点一个 key 填进去', 'err'); selectNextToken(this.input, 0); return; }"),
    # nicer output: INFO as two columns; multi-line text with real newlines
    ("      this.print(formatReply(r));",
     "      this.outCmd.textContent = line.length > 60 ? line.slice(0, 60) + '…' : line;\n"
     "      this.printReply(r);"),
    ("  private print(text: string, cls = '') {",
     "  /** INFO-style text as key/value grid; other multi-line strings with real line breaks. */\n"
     "  private printReply(r: unknown) {\n"
     "    if (typeof r === 'string' && r.includes('\\n')) {\n"
     "      const lines = r.split(/\\r?\\n/).filter((l) => l.length);\n"
     "      const kv = lines.filter((l) => !l.startsWith('#'));\n"
     "      if (kv.length && kv.every((l) => /^[\\w.\\-]+:/.test(l))) {\n"
     "        const box = h('div', { class: 'cons-info' });\n"
     "        for (const l of lines) {\n"
     "          if (l.startsWith('#')) { box.appendChild(h('div', { class: 'ci-sec' }, l.replace(/^#\\s*/, ''))); continue; }\n"
     "          const i = l.indexOf(':');\n"
     "          box.appendChild(h('div', { class: 'ci-row' }, h('span', { class: 'ci-k' }, l.slice(0, i)), h('span', { class: 'ci-v' }, l.slice(i + 1))));\n"
     "        }\n"
     "        this.out.appendChild(box);\n"
     "        this.out.scrollTop = this.out.scrollHeight;\n"
     "        return;\n"
     "      }\n"
     "      this.print(r.replace(/\\r\\n/g, '\\n'));\n"
     "      return;\n"
     "    }\n"
     "    this.print(formatReply(r));\n"
     "  }\n\n"
     "  private print(text: string, cls = '') {"),
])

css = r'''
/* redis v8: aligned bands, full-width console, inline picker */
.redis-pane.rp{display:flex!important;flex-direction:column;min-height:0}
.rp>.rp-mid{flex:1;min-height:0}
.rp-cols{min-height:0}
.rp-col{display:flex!important;flex-direction:column;min-height:0;min-width:0}
.rp-col>.rp-top{flex:0 0 44px;height:44px;box-sizing:border-box;display:flex;align-items:center;gap:8px;padding:0 12px;border-bottom:1px solid var(--line);background:var(--bg-2);flex-wrap:nowrap;overflow:hidden}
.rp-col>.rp-sub{flex:0 0 28px;height:28px;box-sizing:border-box;display:flex;align-items:center;gap:8px;padding:0 12px;border-bottom:1px solid var(--line-2);font-size:11.5px;color:var(--text-3);background:var(--bg-1);white-space:nowrap;overflow:hidden}
.rp-col>.rp-top .in{flex:1;min-width:0;padding:4px 9px}
.rp-col>.rp-top .btn{white-space:nowrap;padding:4px 10px}
.rp-col>.rp-top .k{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.keys.rp-col{display:flex!important;background:var(--bg-1);border-right:none}
.keys.rp-col>.kl{flex:1;min-height:0}
.keys.rp-col>.kf{flex:0 0 28px}
.det.rp-col>.dbody{flex:1;min-height:0;overflow:auto}
.rp-mid>.cons-out{border-top:none}
.rp>.cons-in{flex:0 0 36px;height:36px;border-top:1px solid var(--line)}
.cons-prompt{max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cons-ibox{flex:1;min-width:0;position:relative;display:flex;align-items:center;height:100%}
.cons-ibox>input{flex:1;width:100%;background:transparent;border:none;color:var(--text);font-family:Consolas,"Microsoft YaHei",monospace;outline:none;font-size:13px}
.cons-ibox>input::selection{background:var(--accent-strong);color:#fff}
.cons-in .btn{padding:3px 10px;white-space:nowrap;flex:none}
.ip{position:absolute;left:-8px;bottom:calc(100% + 4px);width:min(640px,80vw);max-height:340px;display:flex;flex-direction:column;background:var(--bg-4);border:1px solid var(--line-3);border-radius:8px;box-shadow:0 12px 40px var(--shadow);z-index:40;overflow:hidden}
.ip-head{display:flex;padding:6px 12px;font-size:11.5px;color:var(--text-2);border-bottom:1px solid var(--line)}
.ip-list{overflow:auto;min-height:0}
.ip-grp{padding:4px 12px;font-size:11px;color:var(--text-3);background:var(--bg-2);position:sticky;top:0}
.ip-it{display:grid;grid-template-columns:160px minmax(0,1fr);gap:10px;align-items:center;padding:6px 12px;cursor:pointer;font-size:12.5px}
.ip-it.on{background:var(--sel)}
.ip-t{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ip-c{color:var(--text-code);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:12px}
.ip-tok{border:1px dashed var(--line-4);color:var(--text-2);border-radius:3px;padding:0 4px}
.cons-info{display:grid;grid-template-columns:repeat(auto-fill,minmax(340px,1fr));gap:0 24px;margin:2px 0 8px}
.ci-sec{grid-column:1 / -1;color:var(--text-2);font-family:"Segoe UI","Microsoft YaHei",sans-serif;font-size:11.5px;margin-top:6px;border-bottom:1px solid var(--line-2)}
.ci-row{display:flex;gap:10px;min-width:0}
.ci-k{color:var(--tag-blue);white-space:nowrap}
.ci-v{color:var(--text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
'''
p = 'src/renderer/app.css'
s = io.open(p, encoding='utf8').read()
if '/* redis v8: aligned bands' not in s:
    io.open(p, 'w', encoding='utf8').write(s + css)
print('ok')
