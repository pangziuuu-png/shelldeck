"""Rewrite hardcoded colours in the renderer CSS into CSS variables.

Each dark-palette hex maps to a semantic variable; theme.css defines the value of
every variable for both the dark and light themes. Run once; idempotent.
"""
import re
import sys
from pathlib import Path

# dark hex -> variable name. Grouped by role so the light theme can be designed per role.
MAP = {
    # surfaces, darkest -> lightest
    '#090b0e': '--bg-deep', '#0b0d11': '--bg-term', '#0f1115': '--bg', '#12151b': '--bg-1',
    '#13171d': '--bg-1', '#14181e': '--bg-2', '#161a21': '--bg-3', '#1a1f27': '--bg-4',
    '#1a2029': '--hover', '#171d25': '--hover', '#171b22': '--line-2', '#1e2530': '--sel-soft',
    '#202631': '--hover-btn', '#1b2a3a': '--sel', '#16202a': '--sel', '#1b2028': '--line-2',
    # lines
    '#232a34': '--line', '#1d232c': '--line-2', '#2a323d': '--line-3', '#2c3540': '--line-3',
    '#2f3844': '--line-3', '#3b4553': '--line-4', '#3a434f': '--line-4', '#3d4752': '--line-4', '#4b5563': '--line-4',
    # text
    '#fff': '--text-hi', '#ffffff': '--text-hi', '#c9d1d9': '--text', '#8b95a3': '--text-2',
    '#6b7684': '--text-3', '#5b6572': '--text-3', '#9fb6cc': '--text-code',
    # accent green
    '#4cc38a': '--accent', '#2e8b5f': '--accent-strong', '#34a06c': '--accent-hover',
    '#1f2a24': '--accent-soft', '#1a2a22': '--accent-soft', '#13201a': '--accent-bg',
    '#2e4a3c': '--accent-line', '#7fd3a6': '--accent-text', '#6fb892': '--accent-text', '#2a4a3a': '--accent-soft',
    # status colours
    '#ef6b6b': '--red', '#e0a84a': '--yellow', '#5aa9ff': '--blue', '#c678dd': '--purple',
    '#f19a9a': '--red-text', '#ef9a9a': '--red-text', '#ff7b72': '--red',
    '#5a2a2c': '--red-line', '#4a2a2c': '--red-line', '#6b2a2e': '--red-line',
    '#241517': '--red-bg', '#2e1a1c': '--red-bg', '#201314': '--red-bg', '#1e1416': '--red-bg',
    '#3a1a1c': '--red-soft', '#3a1d1d': '--red-soft', '#3a1d1f': '--red-soft',
    '#4a3a20': '--yellow-line', '#1c1810': '--yellow-bg', '#33281a': '--yellow-soft',
    '#22405a': '--blue-line', '#22303f': '--blue-soft', '#1a2a3a': '--blue-soft',
    # type tags
    '#1c2c38': '--tag-blue-bg', '#58a6ff': '--tag-blue', '#1e2a3d': '--tag-blue-bg', '#79b8ff': '--tag-blue',
    '#2a2438': '--tag-purple-bg', '#b392f0': '--tag-purple', '#33301c': '--tag-yellow-bg', '#e3c55a': '--tag-yellow',
    '#1f2f27': '--tag-green-bg', '#56d364': '--tag-green', '#2f2320': '--tag-orange-bg', '#f0a070': '--tag-orange',
    '#1d2f36': '--tag-cyan-bg', '#5fd0e6': '--tag-cyan', '#121a16': '--status-bg',
}

HEX = re.compile(r'#[0-9a-fA-F]{3,8}\b')


def convert(text: str) -> tuple[str, set[str]]:
    unknown: set[str] = set()

    def sub(m: re.Match) -> str:
        h = m.group(0).lower()
        if h in MAP:
            return f'var({MAP[h]})'
        # Alpha-suffixed overlays (#000a, #05070acc) stay literal: they are shadows/masks.
        unknown.add(h)
        return m.group(0)

    return HEX.sub(sub, text), unknown


def main(files: list[str]) -> None:
    for f in files:
        p = Path(f)
        out, unknown = convert(p.read_text(encoding='utf-8'))
        p.write_text(out, encoding='utf-8')
        print(f'{p.name}: unmapped {sorted(unknown)}')


if __name__ == '__main__':
    main(sys.argv[1:])
