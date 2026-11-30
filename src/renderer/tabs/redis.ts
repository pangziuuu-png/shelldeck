import { h, clear, call, toast, fmtTtl, fmtBytes, guarded, ApiError } from '../util';
import { split } from '../splitter';
import { Conn } from '../state';
import { InlinePicker, placeCommand, selectNextToken, fillSelectedToken, hasToken } from '../inlinePicker';
import { newRedisKey } from '../redisNewKey';
import { contextMenu, modal, confirmDelete } from '../util';
import { icon } from '../icons';
import { connBar, barBtn, barIcon, roBar } from '../connBar';

interface KeyInfo { key: string; type: string; ttl: number }
interface KeyValue { key: string; type: string; ttl: number; value: any; truncated: boolean; size: number; bytes?: number }

/** Pretty-print if the string is JSON; otherwise return as-is. */
function pretty(s: string): string {
  const t = s.trim();
  if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) {
    try {
      return JSON.stringify(JSON.parse(t), null, 2);
    } catch {
      /* not JSON */
    }
  }
  return s;
}

function formatReply(v: unknown, indent = ''): string {
  if (v === null || v === undefined) return `${indent}(nil)`;
  if (typeof v === 'number') return `${indent}(integer) ${v}`;
  if (Array.isArray(v)) {
    if (!v.length) return `${indent}(empty array)`;
    return v.map((x, i) => `${indent}${i + 1}) ${Array.isArray(x) ? '\n' + formatReply(x, indent + '   ') : formatReply(x).trimStart()}`).join('\n');
  }
  if (typeof v === 'object') return JSON.stringify(v);
  return `${indent}${JSON.stringify(String(v))}`;
}

export class RedisTab {
  el: HTMLElement;
  private sid?: string;
  private cursor = '0';
  private pattern = '*';
  private keys: KeyInfo[] = [];
  private selected?: string;
  private klist = h('div', { class: 'kl' });
  private kmeta = h('div', { class: 'kmeta' });
  private more = h('div', { class: 'kf' });
  private detail = h('div', { class: 'det' });
  private out = h('div', { class: 'out mono' });
  private outCmd = h('span', { class: 'mono g', style: { marginLeft: '8px' } });
  private input: HTMLInputElement;
  private inputBox!: HTMLElement;
  private picker!: InlinePicker;
  private hist: string[] = [];
  private hi = -1;
  onTitle?: (s: 'ok' | 'off' | 'warn') => void;

  constructor(readonly conn: Conn) {
    const pat = h('input', { class: 'in mono', value: '*', placeholder: '匹配模式，如 user:*', onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') { this.pattern = (e.target as HTMLInputElement).value || '*'; this.scan(true); } } }) as HTMLInputElement;
    this.input = h('input', { placeholder: '输入 Redis 命令，回车执行，↑↓ 历史，/ 打开命令库', onkeydown: (e: KeyboardEvent) => this.onKey(e),
      oninput: () => { const v = this.input.value; if (v.startsWith('/')) { if (this.picker.open) this.picker.filter(v.slice(1)); else this.picker.show(v.slice(1)); } else if (this.picker.open) this.picker.close(); } }) as HTMLInputElement;
    this.inputBox = h('div', { class: 'cons-ibox' }, this.input);
    this.picker = new InlinePicker(this.inputBox, this.input, {
      categories: ['redis'],
      ctx: (): Record<string, string> => (this.selected ? { key: this.selected } : {}),
      ctxLabel: () => (this.selected ? `当前 key · ${this.selected}` : undefined),
      onPick: (text) => placeCommand(this.input, text),
    });
    // Layout: two columns share the same bands (toolbar 44px, sub bar 28px), so
    // the left and right edges line up. Output and input span the full width below.
    const keys = h('div', { class: 'keys rp-col' },
      // Design (2026-11-30): pattern box (Enter scans), type chips under it, no SCAN button.
      h('div', { class: 'rp-top' }, h('span', { class: 'rp-search', title: '回车按这个模式重新 SCAN' }, icon('search'), pat)),
      this.kmeta, this.klist, this.more);
    this.kmeta.classList.add('rp-sub');
    this.toggleBtn = h('button', { class: 'icon-btn', title: '展开 / 收起命令输出', onclick: () => this.setOutput(!this.outOpen) }) as HTMLButtonElement;
    const outBox = h('div', { class: 'cons-out' },
      h('div', { class: 'cons-oh' }, icon('terminal'), h('span', null, '命令'), this.outCmd,
        h('span', { style: { marginLeft: 'auto' } }),
        barBtn('trash', '清空', () => { clear(this.out); this.outCmd.textContent = ''; }, 'ghost'),
        barBtn('chev-d', '收起', () => this.setOutput(false), 'ghost')),
      this.out);
    // 命令库 lives in the header strip now (2026-11-30 redesign); `/` in the empty input still opens it.
    const inrow = h('div', { class: 'inrow cons-in' }, h('span', { class: 'g mono cons-prompt', title: conn.name }, `${conn.name}>`), this.inputBox,
      this.toggleBtn);
    this.toggleBtn.classList.add('btn');
    this.toggleBtn.classList.remove('icon-btn');
    const dhd = h('div', { class: 'dhd rp-top' }, h('span', { class: 'd' }, '选择左侧 key 查看'));
    this.detail.classList.add('rp-col');
    this.detail.append(dhd, h('div', { class: 'dbody' }));
    const cols = h('div', { class: 'rp-cols' });
    split(cols, keys, this.detail, { axis: 'x', key: 'redis.keys', sized: 'a', def: 380, min: 200, max: () => Math.max(240, cols.clientWidth - 360) });
    this.mid = h('div', { class: 'rp-mid' });
    this.consSplit = split(this.mid, cols, outBox, { axis: 'y', key: 'redis.cons2', sized: 'b', def: 210, min: 60, max: () => Math.max(100, this.mid.clientHeight - 160) });
    const body = h('div', { class: 'rp-body' }, this.mid, inrow);
    const bar = connBar(conn, [this.srv,
      !conn.readOnly && barBtn('plus', '新建 Key', () => this.newKey(), 'pri'),
      h('button', { type: 'button', class: 'btn sm', title: '命令库（也可以在空输入框里按 /）', onclick: () => this.openPicker() }, icon('cmdlist'), '命令库')]);
    this.el = h('div', { class: 'pane redis-pane rp conn' }, bar, roBar(conn), body);
    // The design keeps the command panel open; it can still be collapsed (remembered).
    this.setOutput(localStorage.getItem('sd.redis.outOpen') !== '0');
    this.connect();
  }

  focus() {
    this.input.focus();
  }

  private async connect() {
    clear(this.klist, h('div', { class: 'd', style: { padding: '12px' } }, `正在连接 ${this.conn.host}:${this.conn.port} …`));
    try {
      const r = await call<{ sid: string; info: string; hops: string[] }>('openSession', this.conn.id);
      this.sid = r.sid;
      this.connInfo = r.info;
      this.srv.textContent = r.info;
      this.srv.title = [r.info, r.hops.length ? `经 ${r.hops.join(' → ')}` : ''].filter(Boolean).join(' · ');
      this.print(`已连接 ${this.conn.host}:${this.conn.port} · ${r.info}${r.hops.length ? ` · 经 ${r.hops.join(' → ')}` : ''}`, 'd');
      this.onTitle?.('ok');
      this.scan(true);
    } catch (e: any) {
      clear(this.klist, h('div', { class: 'r', style: { padding: '12px' } }, icon('x'), ` ${e.message}`));
      this.srv.textContent = '未连接';
      this.onTitle?.('warn');
      clear(this.more, h('button', { class: 'btn', onclick: () => this.connect() }, '重新连接'));
    }
  }

  private outOpen = false;
  private connInfo = '';
  private srv = h('span', { class: 'cb-srv' }, '连接中…');
  private toggleBtn!: HTMLButtonElement;
  private mid!: HTMLElement;
  private consSplit!: HTMLElement;

  private setOutput(open: boolean) {
    this.outOpen = open;
    localStorage.setItem('sd.redis.outOpen', open ? '1' : '0');
    this.mid.classList.toggle('out-closed', !open);
    clear(this.toggleBtn, icon(open ? 'chev-d' : 'up'), open ? '' : '输出');
    this.toggleBtn.title = open ? '收起命令输出' : '展开命令输出';
  }

  /** INFO-style text as key/value grid; other multi-line strings with real line breaks. */
  private printReply(r: unknown) {
    if (typeof r === 'string' && r.includes('\n')) {
      const lines = r.split(/\r?\n/).filter((l) => l.length);
      const kv = lines.filter((l) => !l.startsWith('#'));
      if (kv.length && kv.every((l) => /^[\w.\-]+:/.test(l))) {
        const box = h('div', { class: 'cons-info' });
        for (const l of lines) {
          if (l.startsWith('#')) { box.appendChild(h('div', { class: 'ci-sec' }, l.replace(/^#\s*/, ''))); continue; }
          const i = l.indexOf(':');
          box.appendChild(h('div', { class: 'ci-row' }, h('span', { class: 'ci-k' }, l.slice(0, i)), h('span', { class: 'ci-v' }, l.slice(i + 1))));
        }
        this.out.appendChild(box);
        this.out.scrollTop = this.out.scrollHeight;
        return;
      }
      this.print(r.replace(/\r\n/g, '\n'));
      return;
    }
    this.print(formatReply(r));
  }

  private print(text: string, cls = '') {
    this.out.appendChild(h('div', { class: cls }, text));
    this.out.scrollTop = this.out.scrollHeight;
  }

  private async scan(reset: boolean) {
    if (!this.sid) return;
    if (reset) {
      this.cursor = '0';
      this.keys = [];
    }
    clear(this.more, '扫描中…');
    try {
      const r = await call<{ cursor: string; keys: KeyInfo[]; total?: number }>('redisScan', this.sid, this.pattern, this.cursor);
      this.cursor = r.cursor;
      this.total = r.total;
      const seen = new Set(this.keys.map((k) => k.key));
      this.keys.push(...r.keys.filter((k) => !seen.has(k.key)));
      this.renderKeys();
    } catch (e: any) {
      clear(this.more, h('span', { class: 'r' }, e.message));
    }
  }

  private renderKeys() {
    // Type chips (design): 全部 / string / hash / list / set / zset, filter the scanned keys.
    const types = ['all', 'string', 'hash', 'list', 'set', 'zset'];
    clear(this.kmeta, ...types.map((t) => h('button', { type: 'button', class: 'chip', 'aria-pressed': String(this.typeFilter === t), onclick: () => { this.typeFilter = t; this.renderKeys(); } }, t === 'all' ? '全部' : t)));
    const sorted = [...this.keys].filter((k) => this.typeFilter === 'all' || k.type === this.typeFilter).sort((a, b) => a.key.localeCompare(b.key));
    clear(this.klist, sorted.length ? sorted.map((k) =>
      h('div', { class: `k ${k.key === this.selected ? 'sel' : ''}`, onclick: () => this.open(k.key), title: k.key, oncontextmenu: (e: MouseEvent) => this.keyMenu(e, k.key) },
        h('span', { class: `kt kt-${k.type}` }, k.type),
        h('span', { class: 'nm' }, k.key),
        k.ttl >= 0 && h('small', { class: 'd', style: { marginLeft: 'auto', fontSize: '11px' } }, fmtTtl(k.ttl))))
      : h('div', { class: 'rk-empty' }, h('b', null, '没有匹配的 Key'), h('span', { class: 'd' }, this.typeFilter !== 'all' ? `已扫描的里面没有 ${this.typeFilter} 类型` : '换个模式试试，比如 *dict*')));
    // Footer (design): 已扫描 N / 总数 · 继续扫描.
    const total = this.total !== undefined ? ` / ${this.total.toLocaleString()}` : '';
    clear(this.more, h('span', null, '已扫描 ', h('b', { class: 'mono' }, String(this.keys.length)), total),
      this.cursor === '0' ? h('span', { class: 'd', style: { marginLeft: 'auto' }, title: '使用 SCAN 分批扫描，不会阻塞线上 Redis' }, '已扫完')
        : h('button', { class: 'btn sm', style: { marginLeft: 'auto' }, onclick: () => this.scan(false) }, '继续扫描'));
  }
  private typeFilter = 'all';
  private total?: number;

  private async open(key: string) {
    if (!this.sid) return;
    // A command is waiting for a key: fill the selected token instead of only opening the key.
    if (document.activeElement === this.input || hasToken(this.input.value)) fillSelectedToken(this.input, quote(key));
    this.selected = key;
    this.renderKeys();
    const [hd, body] = [this.detail.querySelector('.dhd') as HTMLElement, this.detail.querySelector('.dbody') as HTMLElement];
    try {
      const v = await call<KeyValue>('redisGet', this.sid, key);
      const ro = this.conn.readOnly;
      // Design (2026-11-30): type · key · TTL / 大小 / 元素, then 设置 TTL / 复制 / 删除.
      // 刷新 and 重命名 are in the 更多 menu and the key's right-click menu.
      const more = barIcon('more', '更多', () => {
        const r = more.getBoundingClientRect();
        contextMenu(r.right - 160, r.bottom + 4, [
          { label: '刷新', act: () => this.open(key) },
          { label: '重命名…', disabled: ro, act: () => this.renameKey(key) },
        ]);
      });
      const n = v.truncated && Array.isArray(v.value) ? `${v.size}（显示前 ${v.value.length}）` : String(v.size);
      clear(hd,
        h('span', { class: `kt kt-${v.type}` }, v.type),
        h('span', { class: 'k mono', title: v.key }, v.key),
        h('span', { class: 'meta' },
          h('span', null, 'TTL ', h('b', null, v.ttl < 0 ? '永久' : fmtTtl(v.ttl))),
          v.bytes !== undefined ? h('span', null, '大小 ', h('b', null, fmtBytes(v.bytes))) : null,
          v.type !== 'string' ? h('span', null, '元素 ', h('b', null, n)) : h('span', null, '长度 ', h('b', null, String((v.value ?? '').length)))),
        h('span', { class: 'r' },
          !ro && barBtn('clock', '设置 TTL', () => this.setTtl(key, v.ttl)),
          barBtn('copy', '复制', () => navigator.clipboard.writeText(key).then(() => toast('已复制 key', 'ok'))),
          !ro && barBtn('trash', '删除', () => this.deleteKey(key, v), 'dan'),
          more),
      );
      clear(body, this.renderValue(v));
      if (!ro && v.type !== 'string' && v.type !== 'none') body.appendChild(h('div', { class: 'rk-addrow' }, h('button', { class: 'btn sm', onclick: () => this.addItem(v) }, icon('plus'), `添加${v.type === 'hash' ? '字段' : v.type === 'zset' ? '成员' : v.type === 'stream' ? '消息' : '一项'}`),
        v.type === 'list' ? h('button', { class: 'btn sm', onclick: () => this.addItem(v, true) }, icon('plus'), '加到开头') : null));
    } catch (e: any) {
      clear(body, h('div', { class: 'r', style: { padding: '16px' } }, e.message));
    }
  }

  private renderValue(v: KeyValue): Node {
    const ro = this.conn.readOnly;
    const acts = (i: number, r: string[]) => ro ? null : h('td', { class: 'rk-acts' },
      v.type !== 'stream' ? h('button', { type: 'button', class: 'ibtn', title: '编辑', 'aria-label': '编辑', onclick: () => this.editItem(v, i, r) }, icon('edit')) : null,
      h('button', { type: 'button', class: 'ibtn dan', title: '删除', 'aria-label': '删除', onclick: () => this.delItem(v, i, r) }, icon('trash')));
    // Design (2026-11-30): plain field / value table (no row numbers, no grid lines); list keeps
    // its index because it is the element's position.
    const idx = v.type === 'list';
    const tbl = (cols: string[], rows: string[][]) =>
      h('table', { class: 'rk-tbl dg-off' }, h('tr', null, idx ? h('th', { class: 'rn' }, '#') : null, cols.map((c) => h('th', null, c)), ro ? null : h('th', { class: 'acts' })),
        rows.map((r, i) => h('tr', null, idx ? h('td', { class: 'rn' }, i) : null, r.map((c) => h('td', { class: 'mono' }, pretty(c))), acts(i, r))));
    switch (v.type) {
      case 'string': return ro ? h('pre', { class: 'mono' }, pretty(v.value ?? '')) : this.stringEditor(v);
      case 'hash': return tbl(['字段', '值'], v.value);
      case 'list': return tbl(['值'], (v.value as string[]).map((x) => [x]));
      case 'set': return tbl(['成员'], (v.value as string[]).map((x) => [x]));
      case 'zset': return tbl(['成员', '分数'], v.value);
      case 'stream': return tbl(['ID', '字段'], (v.value as [string, string[]][]).map(([id, f]) => [id, JSON.stringify(Object.fromEntries(chunk(f)), null, 2)]));
      default: return h('pre', null, JSON.stringify(v.value, null, 2));
    }
  }

  // ---------- structured writes ----------
  private async newKey() {
    if (!this.sid) return;
    const prefix = this.pattern && this.pattern !== '*' ? this.pattern.replace(/\*+$/, '') : '';
    const k = await newRedisKey(this.conn, this.sid, prefix);
    if (k) { await this.scan(true); this.open(k); }
  }

  private keyMenu(e: MouseEvent, key: string) {
    e.preventDefault();
    const ro = this.conn.readOnly;
    contextMenu(e.clientX, e.clientY, [
      { label: '查看', act: () => this.open(key) },
      { label: '复制 key', act: () => navigator.clipboard.writeText(key) },
      '-',
      { label: '＋ 新建 Key…', disabled: ro, act: () => this.newKey() },
      { label: '＋ 用这个前缀新建…', disabled: ro, act: async () => { const p = key.includes(':') ? key.slice(0, key.lastIndexOf(':') + 1) : ''; const k = await newRedisKey(this.conn, this.sid!, p); if (k) { await this.scan(true); this.open(k); } } },
      { label: '重命名…', disabled: ro, act: () => this.renameKey(key) },
      { label: '设置 TTL…', disabled: ro, act: () => this.setTtl(key) },
      '-',
      { label: '删除…', danger: true, disabled: ro, act: () => this.deleteKey(key) },
    ]);
  }

  /** Confirm, then DEL. Loads type/size/TTL first when called from the list. */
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

  private async edit(key: string, op: string, a: string, b?: string, c?: string) {
    try {
      const r = await guarded(this.conn.name, `${op} ${key} ${a}`, (confirm) => call('redisEdit', this.sid, key, op, a, b, c, confirm));
      if (r === undefined) return false;
      return true;
    } catch (e: any) {
      toast(e.message, 'err');
      return false;
    }
  }

  private stringEditor(v: KeyValue) {
    const ta = h('textarea', { class: 'in mono rk-str', spellcheck: 'false' }) as HTMLTextAreaElement;
    ta.value = v.value ?? '';
    const save = h('button', { class: 'btn pri', disabled: true, onclick: async () => { if (await this.edit(v.key, 'set', ta.value)) { toast('已保存（TTL 不变）', 'ok'); this.open(v.key); } } }, '保存') as HTMLButtonElement;
    const fmt = h('button', { class: 'btn', onclick: () => { ta.value = pretty(ta.value); ta.dispatchEvent(new Event('input')); } }, '格式化 JSON');
    ta.oninput = () => (save.disabled = ta.value === (v.value ?? ''));
    return h('div', { class: 'rk-strbox' }, ta, h('div', { class: 'rk-addrow' }, save, fmt, h('span', { class: 'd', style: { fontSize: '12px' } }, `${(v.value ?? '').length} 字符`)));
  }

  private async editItem(v: KeyValue, i: number, r: string[]) {
    const two = v.type === 'hash' || v.type === 'zset';
    const a = h('input', { class: 'in mono', value: r[0] }) as HTMLInputElement;
    const b = h(v.type === 'hash' ? 'textarea' : 'input', { class: 'in mono', rows: '6', value: r[1] ?? '' }) as HTMLInputElement;
    if (v.type === 'hash') (b as any).value = pretty(r[1] ?? '');
    const labels: Record<string, [string, string?]> = { hash: ['字段', '值'], zset: ['成员', '分数'], list: ['值'], set: ['成员'] };
    const [l1, l2] = labels[v.type] ?? ['值'];
    const ok = await modal(`编辑 · ${v.key}`, h('div', null, h('div', { class: 'row' }, h('label', null, l1), a), two ? h('div', { class: 'row', style: { alignItems: 'start' } }, h('label', null, l2!), b) : null,
      v.type === 'list' ? h('div', { class: 'd', style: { fontSize: '12px' } }, `第 ${i + 1} 项（下标 ${i}）`) : null), [{ label: '取消' }, { label: '保存', kind: 'pri', value: true }], 600);
    if (!ok) return;
    let done = false;
    if (v.type === 'hash') done = a.value === r[0] ? await this.edit(v.key, 'hset', r[0], (b as any).value) : await this.edit(v.key, 'hrename', r[0], (b as any).value, a.value);
    else if (v.type === 'list') done = await this.edit(v.key, 'lset', String(i), a.value);
    else if (v.type === 'set') done = a.value === r[0] || await this.edit(v.key, 'sreplace', r[0], a.value);
    else if (v.type === 'zset') done = a.value === r[0] ? await this.edit(v.key, 'zadd', r[0], b.value) : await this.edit(v.key, 'zreplace', r[0], a.value, b.value);
    if (done) this.open(v.key);
  }

  private async delItem(v: KeyValue, i: number, r: string[]) {
    const what = v.type === 'list' ? `第 ${i + 1} 项` : r[0];
    const ok = await modal('删除', h('div', null, `从 ${v.key} 删除 ${what}？`, v.size <= 1 ? h('div', { class: 'y', style: { marginTop: '6px', fontSize: '12px' } }, '这是最后一项，删除后整个 key 会消失') : null), [{ label: '取消' }, { label: '删除', kind: 'dan', value: true }], 420);
    if (!ok) return;
    const op = { hash: 'hdel', list: 'lremAt', set: 'srem', zset: 'zrem', stream: 'xdel' }[v.type as 'hash'];
    if (await this.edit(v.key, op, v.type === 'list' ? String(i) : r[0])) { if (v.size <= 1) { this.scan(true); } else this.open(v.key); }
  }

  private async addItem(v: KeyValue, head = false) {
    const a = h('input', { class: 'in mono' }) as HTMLInputElement;
    const b = h(v.type === 'hash' ? 'textarea' : 'input', { class: 'in mono', rows: '4', type: v.type === 'zset' ? 'number' : 'text' }) as HTMLInputElement;
    const two = v.type === 'hash' || v.type === 'zset';
    const isStream = v.type === 'stream';
    const json = h('textarea', { class: 'in mono', rows: '6', placeholder: '{"event":"online","ip":"10.20.5.17"}' }) as HTMLTextAreaElement;
    const body = isStream ? h('div', null, h('div', { class: 'd', style: { fontSize: '12px', marginBottom: '6px' } }, '消息字段，JSON 对象；ID 自动生成'), json)
      : h('div', null, h('div', { class: 'row' }, h('label', null, v.type === 'hash' ? '字段' : v.type === 'zset' ? '成员' : '值'), a), two ? h('div', { class: 'row', style: { alignItems: 'start' } }, h('label', null, v.type === 'hash' ? '值' : '分数'), b) : null,
        v.type === 'hash' ? h('div', { class: 'd', style: { fontSize: '12px' } }, '字段已存在时会覆盖它的值') : null);
    const ok = await modal(`添加 · ${v.key}`, body, [{ label: '取消' }, { label: '添加', kind: 'pri', value: true }], 560);
    if (!ok) return;
    let done = false;
    if (isStream) {
      let o: Record<string, unknown>;
      try { o = JSON.parse(json.value); } catch { return toast('不是合法的 JSON', 'err'); }
      done = await this.edit(v.key, 'xadd', JSON.stringify(Object.entries(o).flatMap(([k, x]) => [k, typeof x === 'string' ? x : JSON.stringify(x)])));
    } else if (v.type === 'hash') done = await this.edit(v.key, 'hset', a.value, (b as any).value);
    else if (v.type === 'list') done = await this.edit(v.key, head ? 'lpush' : 'rpush', a.value);
    else if (v.type === 'set') done = await this.edit(v.key, 'sadd', a.value);
    else if (v.type === 'zset') done = await this.edit(v.key, 'zadd', a.value, b.value || '0');
    if (done) this.open(v.key);
  }

  private async setTtl(key: string, cur?: number) {
    const inp = h('input', { class: 'in mono', type: 'number', min: '0', value: cur && cur > 0 ? String(cur) : '' , placeholder: '秒，留空或 0 表示不过期' }) as HTMLInputElement;
    const ok = await modal(`设置 TTL · ${key}`, h('div', null, h('div', { class: 'row' }, h('label', null, 'TTL（秒）'), inp),
      h('div', { class: 'rk-seg' }, ...[[3600, '1 小时'], [86400, '1 天'], [604800, '7 天'], [0, '不过期']].map(([s, l]) => h('span', { onclick: () => (inp.value = s ? String(s) : '') }, String(l))))), [{ label: '取消' }, { label: '保存', kind: 'pri', value: true }], 440);
    if (!ok) return;
    if (await this.edit(key, 'expire', inp.value || '0')) { toast(Number(inp.value) > 0 ? `${inp.value} 秒后过期` : '已设为不过期', 'ok'); this.open(key); }
  }

  private async renameKey(key: string) {
    const inp = h('input', { class: 'in mono', value: key }) as HTMLInputElement;
    const ok = await modal('重命名 key', h('div', null, h('div', { class: 'row' }, h('label', null, '新名称'), inp), h('div', { class: 'd', style: { fontSize: '12px' } }, '新名称已存在时不会覆盖')), [{ label: '取消' }, { label: '重命名', kind: 'pri', value: true }], 520);
    if (!ok || !inp.value.trim() || inp.value === key) return;
    if (await this.edit(key, 'rename', inp.value.trim())) { toast('已重命名', 'ok'); await this.scan(true); this.open(inp.value.trim()); }
  }

  private prefill(text: string) {
    this.input.value = text;
    this.input.focus();
  }

  private openPicker() {
    if (this.picker.open) return this.picker.close();
    this.input.focus();
    this.picker.show(this.input.value.startsWith('/') ? this.input.value.slice(1) : '');
  }

  private onKey(e: KeyboardEvent) {
    if (this.picker.onKey(e)) return;
    if (e.key === 'Tab' && hasToken(this.input.value)) { e.preventDefault(); selectNextToken(this.input); return; }
    // "/" in an empty input stays in the input; the oninput handler opens the list and
    // filters by what follows it. Picking replaces the whole "/filter" text.
    if (e.key === 'Enter') {
      const line = this.input.value.trim();
      if (!line) return;
      if (hasToken(line)) { toast('命令里还有没填的参数（高亮部分），按 Tab 跳过去填；也可以在左边点一个 key 填进去', 'err'); selectNextToken(this.input, 0); return; }
      this.input.value = '';
      this.hist.unshift(line);
      this.hi = -1;
      this.runLine(line);
    } else if (e.key === 'ArrowUp' && this.hi < this.hist.length - 1) {
      this.input.value = this.hist[++this.hi];
      e.preventDefault();
    } else if (e.key === 'ArrowDown') {
      this.hi = Math.max(-1, this.hi - 1);
      this.input.value = this.hi < 0 ? '' : this.hist[this.hi];
      e.preventDefault();
    }
  }

  private async runLine(line: string) {
    if (!this.sid) return toast('未连接', 'err');
    if (!this.outOpen) this.setOutput(true);
    this.print(`${this.conn.name}> ${line}`, 'g');
    try {
      const r = await guarded(this.conn.name, line, (confirm) => call('redisExec', this.sid, line, confirm));
      if (r === undefined) return this.print('已取消', 'd');
      this.outCmd.textContent = line.length > 60 ? line.slice(0, 60) + '…' : line;
      this.printReply(r);
      if (/^(DEL|UNLINK|EXPIRE|PERSIST|SET|HSET|HDEL|RENAME)\b/i.test(line) && this.selected) this.open(this.selected);
    } catch (e: any) {
      this.print(e instanceof ApiError && e.guard?.readOnly ? `(blocked) ${e.message}` : `(error) ${e.message}`, 'r');
    }
  }

  dispose() {
    if (this.sid) call('closeSession', this.sid);
  }
}

function quote(s: string) {
  return /[\s"']/.test(s) ? `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"` : s;
}

function chunk(a: string[]): [string, string][] {
  const out: [string, string][] = [];
  for (let i = 0; i < a.length; i += 2) out.push([a[i], a[i + 1]]);
  return out;
}
