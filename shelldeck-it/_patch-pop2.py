# Pop-out stage 2: remaining main-window-bound spots in tab code.
import os
os.chdir(r'D:\Project\ShellDeck\shelldeck')

def sub(p, pairs):
    s = open(p, encoding='utf8').read()
    for a, b in pairs:
        assert a in s, (p, a[:70])
        s = s.replace(a, b)
    open(p, 'w', encoding='utf8').write(s)

sub('src/renderer/tabs/sql.ts', [
    ("    close = () => (document.querySelector('.mask .dlg-head .x') as HTMLElement)?.click();",
     "    close = () => (list.ownerDocument.querySelector('.mask .dlg-head .x') as HTMLElement)?.click();"),
    ("    const prodTag = document.querySelector('.tab.on .t-prod') ? '（生产）' : '';",
     "    // The tab may be popped out (its tab bar entry isn't .on then): ask the connection's env.\n    const prodTag = S.envOf(this.conn)?.kind === 'prod' ? '（生产）' : '';"),
])
sub('src/renderer/inlinePicker.ts', [
    ("    document.addEventListener('mousedown', (e) => { if (this.open && !this.el.contains(e.target as Node) && e.target !== this.input) this.close(); });",
     "    // Outside click closes it. Armed on the document the picker is in when it opens (the tab may\n    // be in a pop-out window).\n    this.outside = (e: MouseEvent) => { if (this.open && !this.el.contains(e.target as Node) && e.target !== this.input) this.close(); };"),
])
sub('src/renderer/esFieldPicker.ts', [
    ("    document.addEventListener('mousedown', (e) => { if (this.open && !this.box.contains(e.target as Node)) this.close(); });",
     "    // Outside click closes it; armed on the picker's current document when it opens (pop-outs).\n    this.outside = (e: MouseEvent) => { if (this.open && !this.box.contains(e.target as Node)) this.close(); };"),
    ("    const cs = getComputedStyle(this.ta);", "    const cs = (this.ta.ownerDocument.defaultView ?? window).getComputedStyle(this.ta);"),
])
sub('src/renderer/tableDesigner.ts', [
    ("    const close = (v: boolean) => { mask.remove(); document.removeEventListener('keydown', onKey); resolve(v); };\n    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('.mask .danger-box')) close(false); };",
     "    const d = uiDoc();\n    const close = (v: boolean) => { mask.remove(); d.removeEventListener('keydown', onKey); resolve(v); };\n    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !d.querySelector('.mask .danger-box')) close(false); };"),
    ("    mask.appendChild(dlg);\n    document.body.appendChild(mask);\n    document.addEventListener('keydown', onKey);",
     "    mask.appendChild(dlg);\n    d.body.appendChild(d.adoptNode(mask));\n    d.addEventListener('keydown', onKey);"),
])
print('ok')
