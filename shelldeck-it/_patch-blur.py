# Window 'blur' listeners also fire for element blur events (focus moving between elements bubbles
# a blur to window in capture order... and Electron dispatches element blur to window listeners).
# Only the window losing focus should cancel a drag or close a menu.
import os
os.chdir(r'D:\Project\ShellDeck\shelldeck')

def sub(p, pairs):
    s = open(p, encoding='utf8').read()
    for a, b in pairs:
        assert a in s, (p, a[:80])
        s = s.replace(a, b)
    open(p, 'w', encoding='utf8').write(s)

sub('src/renderer/gridTable.ts', [
    ("        win.removeEventListener('blur', up);", "        win.removeEventListener('blur', onBlur);"),
    ("      win.addEventListener('blur', up);", "      win.addEventListener('blur', onBlur);"),
    ("      win.addEventListener('pointermove', move, true);",
     "      // Only the window losing focus ends the drag (element blur events reach window listeners too).\n      const onBlur = (ev: FocusEvent) => { if (ev.target === win) up(); };\n      win.addEventListener('pointermove', move, true);"),
])
sub('src/renderer/util.ts', [
    ("    w.removeEventListener('blur', close);", "    w.removeEventListener('blur', onBlur);"),
    ("    w.addEventListener('blur', close);", "    w.addEventListener('blur', onBlur);"),
    ("  const onDown = (e: MouseEvent) => { if (!menu.contains(e.target as Node)) close(); };",
     "  const onDown = (e: MouseEvent) => { if (!menu.contains(e.target as Node)) close(); };\n  // Only the window losing focus closes the menu, not a focused element blurring.\n  const onBlur = (e: FocusEvent) => { if (e.target === w) close(); };"),
])
print('ok')
