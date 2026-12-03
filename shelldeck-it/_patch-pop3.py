# Pop-out stage 2: every connection tab kind (SQL, Redis, Kafka, Nacos, ES, ZK) and split views.
import os
os.chdir(r'D:\Project\ShellDeck\shelldeck')

def sub(p, pairs):
    s = open(p, encoding='utf8').read()
    for a, b in pairs:
        assert a in s, (p, a[:80])
        s = s.replace(a, b)
    open(p, 'w', encoding='utf8').write(s)

sub('src/renderer/main.ts', [
    ("    popKind: tab instanceof ShellTab ? 'shell' : undefined,\n    rehost: tab instanceof ShellTab ? () => tab.rehost() : undefined,",
     "    // Every connection tab can be popped out; only the terminal needs rebuilding after a move.\n    popKind: tab instanceof ShellTab ? 'shell' : 'conn',\n    rehost: tab instanceof ShellTab ? () => tab.rehost() : undefined,"),
    ("  popKind?: 'shell' | 'api';", "  popKind?: 'shell' | 'api' | 'conn' | 'split';"),
    ("/** First stage: terminal (SSH) and API tabs. Other kinds follow once each is checked in a window. */",
     "/** Connection tabs (terminal, databases, Redis, Kafka, ES, Nacos, ZK), split views and API tabs. */"),
])
# Split views: each cell is a terminal, so they rebuild after a move too.
sub('src/renderer/tabs/split.ts', [
    ("export class SplitView {\n  el: HTMLElement;",
     "export class SplitView {\n  el: HTMLElement;\n  /** The view moved to another window (tab pop-out): rebuild each terminal there. */\n  rehost() { for (const c of this.cells) c.tab.rehost(); }"),
])
print('ok')
