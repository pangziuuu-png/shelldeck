"""One-off patch: add an Xshell import entry to the sidebar header and empty state."""
import sys
from pathlib import Path

p = Path(sys.argv[1])
s = p.read_text(encoding='utf-8')


def rep(old: str, new: str) -> None:
    global s
    if old not in s:
        raise SystemExit(f'pattern not found: {old[:80]!r}')
    s = s.replace(old, new, 1)


rep("import { SplitView } from './tabs/split';",
    "import { SplitView } from './tabs/split';\nimport { importXshell } from './xshImport';")

rep("""    h('h4', null, '项目', h('span', { style: { cursor: 'pointer' }, title: '新建项目', onclick: newProject }, '＋ 新建')),""",
    """    h('h4', null, '项目', h('span', { style: { display: 'flex', gap: '10px' } },
      h('span', { style: { cursor: 'pointer' }, title: '从 Xshell 导入会话', onclick: () => importXshell() }, '⇩ 导入'),
      h('span', { style: { cursor: 'pointer' }, title: '新建项目', onclick: newProject }, '＋ 新建'))),""")

rep("""            h('button', { class: 'btn pri', onclick: newProject }, '＋ 新建项目'))""",
    """            h('div', { style: { display: 'flex', gap: '8px' } },
              h('button', { class: 'btn pri', onclick: newProject }, '＋ 新建项目'),
              h('button', { class: 'btn', onclick: () => importXshell() }, '⇩ 从 Xshell 导入')))""")

p.write_text(s, encoding='utf-8')
print('patched')
