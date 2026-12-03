import io


def patch(p, pairs):
    s = io.open(p, encoding='utf8').read()
    for a, b in pairs:
        if b in s:
            continue
        assert a in s, (p, a)
        s = s.replace(a, b, 1)
    io.open(p, 'w', encoding='utf8').write(s)


patch('src/renderer/commandPicker.ts', [
    ("""/** Fill variables for a command; resolves with final text or undefined. */
export async function fillVars(cmd: Cmd): Promise<string | undefined> {
  const names = vars(cmd.body);
  if (!names.length) return cmd.body;
  const values: Record<string, string> = {};""",
     """/**
 * Fill variables for a command; resolves with final text or undefined.
 * `ctx` pre-fills variables known from where the user is (selected key, current
 * directory, ...). If every variable is covered, no dialog is shown.
 */
export async function fillVars(cmd: Cmd, ctx: Record<string, string> = {}): Promise<string | undefined> {
  const names = vars(cmd.body);
  if (!names.length) return cmd.body;
  const values: Record<string, string> = {};
  for (const n of names) if (ctx[n]) values[n] = ctx[n];
  if (names.every((n) => values[n])) return fill(cmd.body, values);"""),
    ("""    names.map((n) => h('div', { class: 'row' }, h('label', { class: 'mono' }, n), h('input', { class: 'in mono', oninput: (e: any) => { values[n] = e.target.value; upd(); } }))),""",
     """    names.map((n) => h('div', { class: 'row' }, h('label', { class: 'mono' }, n), h('input', { class: 'in mono', value: values[n] ?? '', oninput: (e: any) => { values[n] = e.target.value; upd(); } }))),"""),
    ("""export async function pickCommand(categories: string[]): Promise<string | undefined> {""",
     """export async function pickCommand(categories: string[], ctx: Record<string, string> = {}): Promise<string | undefined> {"""),
    ("""  return picked ? fillVars(picked) : undefined;""",
     """  return picked ? fillVars(picked, ctx) : undefined;"""),
])

# Redis: the selected key fills ${key}.
patch('src/renderer/tabs/redis.ts', [
    ("""      h('button', { class: 'icon-btn', title: '命令库', onclick: async () => { const c = await pickCommand(['redis']); if (c) { this.input.value = c; this.input.focus(); } } }, '⌘'),""",
     """      h('button', { class: 'icon-btn', title: '命令库', onclick: async () => { const c = await pickCommand(['redis'], this.selected ? { key: this.selected } : {}); if (c) { this.input.value = c; this.input.focus(); } } }, '⌘'),"""),
])
print('ok')
