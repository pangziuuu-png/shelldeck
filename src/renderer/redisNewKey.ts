import { h, clear, call, toast, modal, guarded } from './util';
import { Conn } from './state';

type T = 'string' | 'hash' | 'list' | 'set' | 'zset' | 'stream';
const TYPES: [T, string][] = [['string', 'String'], ['hash', 'Hash'], ['list', 'List'], ['set', 'Set'], ['zset', 'ZSet'], ['stream', 'Stream']];
const TTLS: [number, string][] = [[0, '不过期'], [3600, '1 小时'], [86400, '1 天'], [604800, '7 天']];

const q = (v: string | undefined) => {
  const s = v ?? '';
  return /^[\w:.\-@/]+$/.test(s) ? s : `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
};

/** Dialog for creating a key. Resolves to the new key name when something was written. */
export async function newRedisKey(conn: Conn, sid: string, prefix = ''): Promise<string | undefined> {
  let type: T = 'string';
  let ttl = 0;
  const key = h('input', { class: 'in mono', value: prefix, placeholder: '如 liteaiss:camera:CAM-A3-017:status' }) as HTMLInputElement;
  const ttlIn = h('input', { class: 'in mono', type: 'number', min: '0', value: '', placeholder: '秒', style: { width: '100px' } }) as HTMLInputElement;
  const typeBox = h('div', { class: 'rk-seg' });
  const ttlBox = h('div', { class: 'rk-seg' });
  const content = h('div', { class: 'rk-content' });
  const preview = h('pre', { class: 'cmd-preview mono rk-prev' });
  // Rows for multi-value types: [field, value] / [value] / [member, score].
  let rows: string[][] = [['', '']];
  let str = h('textarea', { class: 'in mono', rows: '6', placeholder: '值' }) as HTMLTextAreaElement;

  const cols = (): [string, string?] => (type === 'hash' || type === 'stream' ? ['字段', '值'] : type === 'zset' ? ['成员', '分数'] : ['值']) as [string, string?];
  const items = (): string[][] => (type === 'string' ? [[str.value]] : rows.filter((r) => r[0] !== '' || (r[1] ?? '') !== '').map((r) => (cols().length === 2 ? [r[0], r[1] ?? ''] : [r[0]])));

  const updPreview = () => {
    const k = q(key.value.trim() || '<key>');
    const it = items();
    // Only build the command for the selected type: rows have the shape of that type.
    const pairs = () => it.map(([f, v]) => `${q(f)} ${q(v)}`).join(' ');
    const singles = () => it.map(([v]) => q(v)).join(' ');
    const cmd = (): string => {
      switch (type) {
        case 'string': return `SET ${k} ${q(str.value)}`;
        case 'hash': return `HSET ${k} ${pairs()}`;
        case 'list': return `RPUSH ${k} ${singles()}`;
        case 'set': return `SADD ${k} ${singles()}`;
        case 'zset': return `ZADD ${k} ${it.map(([m, s]) => `${s || 0} ${q(m)}`).join(' ')}`;
        case 'stream': return `XADD ${k} * ${pairs()}`;
      }
    };
    const t = Number(ttlIn.value) || ttl;
    preview.textContent = cmd() + (t > 0 ? `\nEXPIRE ${k} ${t}` : '');
  };

  const drawContent = () => {
    if (type === 'string') {
      str.oninput = updPreview;
      clear(content, str);
    } else {
      const [c1, c2] = cols();
      const tbl = h('table', { class: 'rk-tbl' }, h('tr', null, h('th', null, c1), c2 ? h('th', null, c2) : null, h('th', { style: { width: '30px' } })),
        ...rows.map((r, i) => h('tr', null,
          h('td', null, h('input', { class: 'in mono', value: r[0], oninput: (e: any) => { r[0] = e.target.value; updPreview(); } })),
          c2 ? h('td', null, h('input', { class: 'in mono', value: r[1] ?? '', type: type === 'zset' ? 'number' : 'text', oninput: (e: any) => { r[1] = e.target.value; updPreview(); } })) : null,
          h('td', null, h('span', { class: 'kf-mini', onclick: () => { rows.splice(i, 1); if (!rows.length) rows.push(['', '']); drawContent(); updPreview(); } }, '✕')))));
      clear(content, tbl, h('div', { style: { display: 'flex', gap: '6px', marginTop: '6px' } },
        h('button', { class: 'btn', onclick: () => { rows.push(['', '']); drawContent(); (content.querySelectorAll('tr:last-child input')[0] as HTMLInputElement)?.focus(); } }, `＋ 添加${c1}`),
        type === 'hash' || type === 'stream' ? h('button', { class: 'btn', onclick: () => pasteJson() }, '从 JSON 粘贴') : null));
    }
    updPreview();
  };

  const pasteJson = async () => {
    const ta = h('textarea', { class: 'in mono', rows: '10', placeholder: '{"online":"1","ip":"10.20.5.17"}' }) as HTMLTextAreaElement;
    const ok = await modal('从 JSON 粘贴', ta, [{ label: '取消' }, { label: '导入', kind: 'pri', act: () => { const o = JSON.parse(ta.value); if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error('需要一个 JSON 对象'); return o; } }], 520);
    if (!ok) return;
    rows = Object.entries(ok as Record<string, unknown>).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]);
    drawContent();
  };

  const drawType = () => clear(typeBox, ...TYPES.map(([t, l]) => h('span', { class: t === type ? 'on' : '', onclick: () => {
    if (t === type) return;
    // Carry over what can be carried; switching between 1- and 2-column types resets rows.
    const was2 = type === 'hash' || type === 'stream' || type === 'zset';
    type = t;
    const is2 = type === 'hash' || type === 'stream' || type === 'zset';
    if (was2 !== is2) rows = [['', '']];
    drawType(); drawContent();
  } }, l)));
  const drawTtl = () => clear(ttlBox, ...TTLS.map(([s, l]) => h('span', { class: !ttlIn.value && s === ttl ? 'on' : '', onclick: () => { ttl = s; ttlIn.value = ''; drawTtl(); updPreview(); } }, l)));
  ttlIn.oninput = () => { drawTtl(); updPreview(); };
  key.oninput = updPreview;
  drawType(); drawTtl(); drawContent();

  const body = h('div', { class: 'rk' },
    h('div', { class: 'row' }, h('label', null, 'Key'), key),
    h('div', { class: 'row' }, h('label', null, '类型'), typeBox),
    h('div', { class: 'row' }, h('label', null, 'TTL'), h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center' } }, ttlIn, h('span', { class: 'd' }, '秒'), ttlBox)),
    h('div', { class: 'row', style: { alignItems: 'start' } }, h('label', { style: { paddingTop: '6px' } }, '内容'), content),
    h('div', { class: 'd', style: { fontSize: '12px', margin: '4px 0' } }, '将执行：'), preview);

  const submit = async (mode: 'new' | 'replace' | 'merge'): Promise<string | undefined> => {
    const k = key.value.trim();
    if (!k) throw new Error('请填写 key');
    const it = items();
    if (type !== 'string' && !it.length) throw new Error('至少填写一项内容');
    const t = Number(ttlIn.value) || ttl || undefined;
    const r = await guarded(conn.name, preview.textContent ?? '', (confirm) => call<{ exists: boolean; type?: string }>('redisCreate', sid, k, type, it, t, mode, confirm));
    if (r === undefined) return undefined;
    if (r.exists) {
      const canMerge = r.type === type && type !== 'string';
      const choice = await modal('key 已存在', h('div', null, `${k} 已经存在（类型 ${r.type}）。`, h('div', { class: 'd', style: { marginTop: '6px', fontSize: '12px' } },
        canMerge ? '合并：把这次填的内容加进去，原有内容保留。覆盖：先删掉原来的 key 再写入。' : '类型不同，只能覆盖：先删掉原来的 key 再写入。')),
      [{ label: '取消' }, ...(canMerge ? [{ label: '合并', kind: 'pri', value: 'merge' as const }] : []), { label: '覆盖', kind: 'dan', value: 'replace' as const }], 460);
      if (!choice) return undefined;
      return submit(choice);
    }
    return k;
  };

  return modal<string>(`新建 Key · ${conn.name}`, body, [
    { label: '取消' },
    { label: '创建', kind: 'pri', act: async () => { const k = await submit('new'); if (k) toast(`已创建 ${k}`, 'ok'); return k; } },
  ], 720);
}
