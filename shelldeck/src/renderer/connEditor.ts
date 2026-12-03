import { connPasswordDialog, isLocked } from './projectLockUi';
import { h, clear, modal, call, toast } from './util';
import { S, Conn, ConnType, DEFAULT_PORT } from './state';
import { certPlace } from './certCenter';
import { icon } from './icons';

function radio<T extends string>(opts: [T, string][], value: T, onPick: (v: T) => void) {
  const box = h('div', { class: 'rad' });
  const draw = (cur: T) =>
    clear(
      box,
      opts.map(([v, l]) =>
        h('span', { class: v === cur ? 'on' : '', onclick: () => { onPick(v); draw(v); } }, l),
      ),
    );
  draw(value);
  return box;
}

function row(label: string, ...el: (Node | string)[]) {
  return field(label, ...el);
}

/** Design field: small bold label above the control, optional hint below. */
function field(label: string, ...el: (Node | string | null | false | undefined)[]) {
  return h('div', { class: 'cf-field' }, h('label', { class: 'cf-fl' }, label), ...el);
}
const req = (label: string) => h('span', null, label, ' ', h('span', { class: 'cf-req' }, '*'));
function grid(cols: string, ...el: (Node | null | false | undefined)[]) {
  return h('div', { class: 'cf-grid', style: { gridTemplateColumns: cols } }, ...el);
}

/** Cert dropdown grouped by place: this connection's environment, then 通用, then other environments. */
function certSelect(envId: string, kinds: string[], value: string | undefined, onPick: (id: string | undefined) => void) {
  const all = S.data.certs.filter((c) => kinds.includes(c.kind));
  const opt = (c: (typeof all)[number]) => h('option', { value: c.id, selected: c.id === value ? true : undefined }, `${c.name}${c.subject ? ' · ' + c.subject.slice(0, 40) : ''}`);
  const group = (label: string, list: typeof all) => list.length ? h('optgroup', { label }, list.map(opt)) : null;
  const others = S.data.envs.filter((e) => e.id !== envId).map((e) => group(certPlace(e.id), all.filter((c) => c.envId === e.id)));
  const sel = h('select', { class: 'in', onchange: (e: any) => onPick(e.target.value || undefined) },
    h('option', { value: '' }, '— 不使用 —'),
    group(`本环境 · ${certPlace(envId)}`, all.filter((c) => c.envId === envId)),
    group('通用', all.filter((c) => !c.envId || !S.data.envs.some((e) => e.id === c.envId))),
    others,
  ) as HTMLSelectElement;
  return sel;
}

/** Create or edit a connection. Resolves with the saved connection or undefined. */
export async function editConnection(envId: string, existing?: Conn): Promise<Conn | undefined> {
  const env = S.data.envs.find((e) => e.id === envId)!;
  const c: Conn = existing
    ? JSON.parse(JSON.stringify(existing))
    : {
        id: '', envId, name: '', type: 'ssh', host: '', port: 22, username: 'root', authMethod: 'password',
        jumpChain: [], readOnly: env.kind === 'prod', confirmDanger: true, owner: 'personal', createdAt: 0,
      };
  c.tls ??= { enabled: false, verify: 'verify-full' };
  c.redis ??= { mode: 'standalone', db: 0 };
  let password: string | undefined;
  const hadPassword = existing ? await call<boolean>('hasPassword', existing.id) : false;

  const form = h('div');
  const result = h('div');
  // SSH host key recorded on first connect (trust on first use). Shown so it can be checked against
  // the server (ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub), and reset after a reinstall.
  const hostKeyBox = h('div', { class: 'hk-box' });
  const paintHostKey = async () => {
    if (c.type !== 'ssh' || !c.host.trim()) return clear(hostKeyBox, h('span', { class: 'd' }, '填好地址后，第一次连接时记录'));
    const k = await call<{ fp: string; alg: string; at: number } | null>('sshHostKey', c.host, c.port).catch(() => null);
    if (!k) return clear(hostKeyBox, h('span', { class: 'd' }, '还没连接过，第一次连接时记录；之后服务器密钥变了会拒绝连接'));
    clear(hostKeyBox, h('span', { class: 'mono', title: `${k.alg} · 记录于 ${new Date(k.at).toLocaleString()}` }, k.fp),
      h('button', { type: 'button', class: 'btn sm', style: { marginLeft: '8px' }, title: '服务器重装、换了密钥后使用：清掉记录，下次连接重新记录',
        onclick: async () => {
          const ok = await modal('重置主机指纹？', h('div', null, `会清掉 ${c.host}:${c.port} 的指纹记录，下次连接时信任服务器给出的新密钥。`, h('br'),
            '请先向服务器管理员核对新指纹，确认是服务器重装或换了密钥，而不是被人冒充。'), [{ label: '取消' }, { label: '重置', kind: 'dan', value: true }], 460);
          if (!ok) return;
          await call('sshForgetHostKey', c.host, c.port);
          toast('已重置，下次连接时重新记录', 'ok');
          paintHostKey();
        } }, '重置主机指纹'));
  };

  const pickType = (v: ConnType) => {
    if (c.port === DEFAULT_PORT[c.type]) c.port = DEFAULT_PORT[v];
    if (v === 'pg' && (!c.username || c.username === 'root')) c.username = 'postgres';
    if (v === 'mysql' && (!c.username || c.username === 'postgres')) c.username = 'root';
    if (v === 'redis' || v === 'kafka') c.username = '';
    if (v === 'kafka' && !c.kafka) c.kafka = { sasl: 'none' };
    if (v === 'nacos' && !c.nacos) c.nacos = { contextPath: '/nacos' };
    if (v === 'es' && !c.es) c.es = { auth: 'basic' };
    if (v === 'es' && (!c.username || c.username === 'root' || c.username === 'postgres' || c.username === 'nacos')) c.username = 'elastic';
    if (v === 'zk') { if (!c.zk) c.zk = {}; c.username = ''; }
    if (v === 'nacos' && (!c.username || c.username === 'root' || c.username === 'postgres')) c.username = 'nacos';
    // Redis / Kafka / ZK clear the user; coming back to SSH must refill it (SSH needs one).
    if (v === 'ssh' && (!c.username || ['postgres', 'nacos', 'elastic'].includes(c.username))) c.username = 'root';
    c.type = v;
    draw();
  };
  // ---- 项目 + 环境 (方案 A, 2026-12-02) ----
  const origEnvId = existing?.id ? existing.envId : undefined;
  let prodNote = !existing && env.kind === 'prod';
  const pickEnv = (envId: string) => {
    const kind = S.data.envs.find((x) => x.id === envId)?.kind;
    const changed = envId !== c.envId;
    c.envId = envId;
    // Same rule as creating in / dragging into 生产: read-only turns on, never off silently.
    if (kind === 'prod' && changed && envId !== origEnvId && !c.readOnly) { c.readOnly = true; prodNote = true; }
    if (kind !== 'prod') prodNote = false;
    draw();
  };
  const pickProject = (pid: string) => {
    const envs = envsOf(pid);
    const kind = S.data.envs.find((x) => x.id === c.envId)?.kind;
    const e = envs.find((x) => x.kind === kind) ?? envs.find((x) => x.kind === 'test') ?? envs[0];
    if (e) pickEnv(e.id);
  };
  let closePop: (() => void) | undefined;
  const projectField = () => {
    const cur = S.data.projects.find((p) => p.id === S.data.envs.find((e) => e.id === c.envId)?.projectId);
    const list = pickableProjects(cur?.id);
    const one = list.length <= 1;
    const btn = h('button', { type: 'button', class: `in cf-proj${one ? ' one' : ''}`, title: one ? '只有这一个项目' : undefined,
      onclick: () => { if (one) return; if (closePop) closePop(); else openPop(); } },
      h('span', { class: 'cf-pn' }, cur?.name ?? '选择项目'),
      cur?.code ? h('span', { class: 'cf-code' }, cur.code) : null,
      cur?.team ? h('span', { class: 'cf-flag', title: '团队项目' }, '⚑') : null,
      !one && h('span', { class: 'cf-ch' }, '▾'));
    const box = h('div', { class: 'cf-field cf-pf' }, h('label', { class: 'cf-fl' }, '项目'), btn);
    const openPop = () => {
      const q = h('input', { class: 'in cf-srch', placeholder: '搜索名称或编号', spellcheck: false }) as HTMLInputElement;
      const items = h('div', { class: 'cf-items' });
      const paint = () => {
        const k = q.value.trim().toLowerCase();
        const hit = list.filter((p) => !k || p.name.toLowerCase().includes(k) || (p.code ?? '').toLowerCase().includes(k));
        const it = (p: (typeof list)[number]) => h('div', { class: `cf-it${p.id === cur?.id ? ' on' : ''}`, onclick: () => { closePop?.(); pickProject(p.id); } },
          h('span', { class: 'cf-pn' }, p.name), p.code ? h('span', { class: 'cf-code' }, p.code) : null, p.team ? h('span', { class: 'cf-flag' }, '⚑') : null);
        const team = hit.filter((p) => p.team), mine = hit.filter((p) => !p.team);
        clear(items,
          team.length ? [h('div', { class: 'cf-sec' }, '团队项目'), team.map(it)] : null,
          mine.length ? [h('div', { class: 'cf-sec' }, '我的项目'), mine.map(it)] : null,
          !hit.length && h('div', { class: 'cf-empty' }, '没有匹配的项目'));
      };
      q.addEventListener('input', paint);
      q.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.stopPropagation(); closePop?.(); }
        if (e.key === 'Enter') { e.preventDefault(); (items.querySelector('.cf-it') as HTMLElement | null)?.click(); }
      });
      paint();
      const pop = h('div', { class: 'cf-pop' }, q, items,
        createProjectHook && h('div', { class: 'cf-new' }, h('div', { class: 'cf-it', onclick: async () => {
          closePop?.();
          const before = new Set(S.data.projects.map((p) => p.id));
          await createProjectHook!();
          const made = S.data.projects.find((p) => !before.has(p.id));
          if (made) pickProject(made.id); else draw();
        } }, '＋ 新建项目…')));
      box.appendChild(pop);
      const doc = box.ownerDocument;
      const away = (e: MouseEvent) => { if (!box.contains(e.target as Node)) closePop?.(); };
      setTimeout(() => doc.addEventListener('mousedown', away), 0);
      closePop = () => { pop.remove(); doc.removeEventListener('mousedown', away); closePop = undefined; };
      q.focus();
    };
    return box;
  };
  const envField = () => {
    const pid = S.data.envs.find((e) => e.id === c.envId)?.projectId ?? '';
    const kind = S.data.envs.find((e) => e.id === c.envId)?.kind;
    return field('环境',
      h('div', { class: 'cf-envs' }, envsOf(pid).map((e) => {
        const n = S.data.connections.filter((x) => x.envId === e.id && x.id !== c.id).length;
        return h('button', { type: 'button', class: `cf-env ${e.kind}${e.id === c.envId ? ' on' : ''}`, onclick: () => pickEnv(e.id) },
          h('i'), h('span', null, e.name), h('small', null, String(n)));
      })),
      kind === 'prod' && prodNote && h('div', { class: 'cf-note' }, '⚠ 生产环境：已自动开启「只读」，拦截写入命令和删除文件。确实需要写操作时可以在下面取消勾选。'),
      origEnvId && c.envId !== origEnvId && h('div', { class: 'cf-note ok' }, `保存后移动到「${placeName(c.envId)}」，等同于在项目树里拖过去。`));
  };

  const draw = () => {
    closePop?.();
    const t = c.type;
    const hasUser = (t !== 'kafka' || c.kafka?.sasl !== 'none') && !(t === 'es' && c.es?.auth !== 'basic');
    const userLabel = t === 'redis' ? 'ACL 用户' : t === 'kafka' ? 'SASL 用户' : t === 'zk' ? 'digest 用户' : '用户名';
    const userPh = t === 'redis' ? '可选，Redis 6+' : t === 'nacos' ? '未开启鉴权可留空' : t === 'zk' ? '可选，未设置 ACL 可留空' : '';
    const inp = (key: keyof Conn, ph = '', type = 'text') =>
      h('input', { class: 'in', type, value: (c as any)[key] ?? '', placeholder: ph, oninput: (e: any) => ((c as any)[key] = type === 'number' ? Number(e.target.value) : e.target.value) });

    const pw = h('input', { class: 'in', type: 'password', placeholder: hadPassword ? '已保存，留空则不修改' : '', oninput: (e: any) => (password = e.target.value) });

    const sshCandidates = S.data.connections.filter((x) => x.type === 'ssh' && x.id !== c.id);
    const chainBox = h('div', { class: 'chain' });
    const drawChain = () => {
      clear(
        chainBox,
        h('span', { class: 'node' }, '💻 本机'),
        c.jumpChain.map((id, i) => {
          const j = S.conn(id);
          return [h('span', { class: 'd' }, '→'), h('span', { class: 'node' }, `🔑 ${j?.name ?? '(已删除)'}`, h('span', { class: 'd', style: { cursor: 'pointer', marginLeft: '6px' }, onclick: () => { c.jumpChain.splice(i, 1); drawChain(); } }, '✕'))];
        }),
        h('span', { class: 'd' }, '→'),
        h('span', { class: 'node' }, c.name || '目标'),
        h('select', {
          class: 'in', style: { width: '160px', marginLeft: '8px' },
          onchange: (e: any) => { if (e.target.value) { c.jumpChain.push(e.target.value); drawChain(); } },
        }, h('option', { value: '' }, '＋ 添加跳板'), sshCandidates.filter((x) => !c.jumpChain.includes(x.id)).map((x) => h('option', { value: x.id }, x.name))),
      );
    };
    drawChain();

    const tlsBox = h('div');
    const drawTls = () => {
      const tl = c.tls!;
      clear(
        tlsBox,
        row('启用 TLS', h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: tl.enabled, onchange: (e: any) => { tl.enabled = e.target.checked; drawTls(); } }), tl.enabled ? '已启用' : '未启用')),
        tl.enabled && [
          row('校验方式', radio([['verify-full', '校验证书与主机名'], ['verify-ca', '仅校验 CA'], ['none', '不校验（仅测试）']], tl.verify, (v) => (tl.verify = v))),
          row('CA 证书', certSelect(c.envId, ['ca'], tl.caId, (v) => (tl.caId = v))),
          row('客户端证书', certSelect(c.envId, ['client-cert'], tl.certId, (v) => (tl.certId = v))),
          row('客户端私钥', certSelect(c.envId, ['client-key', 'ssh-key'], tl.keyId, (v) => (tl.keyId = v))),
          h('div', { class: 'd', style: { fontSize: '11.5px', marginLeft: '110px' } }, '证书在左侧「🔑 证书中心」导入，导入一次可多个连接共用'),
        ],
      );
    };
    drawTls();

    clear(
      form,
      grid('minmax(0,1fr) minmax(0,1fr)',
        field('类型', h('select', { class: 'in', onchange: (e: any) => pickType(e.target.value as ConnType) },
          TYPES.map(([v, l]) => h('option', { value: v, selected: v === t ? true : undefined }, l)))),
        projectField()),
      envField(),
      h('div', { class: 'cf-field' }, h('label', { class: 'cf-fl' }, req('名称')), inp('name', t === 'ssh' ? '如 172.16.28.131-ssh' : `如 172.16.28.58-${t}`)),
      grid(hasUser ? 'minmax(0,2fr) minmax(0,1fr) minmax(0,1.2fr)' : 'minmax(0,2fr) minmax(0,1fr)',
        h('div', { class: 'cf-field' }, h('label', { class: 'cf-fl' }, req('主机')), inp('host', 'IP 或域名')),
        field('端口', inp('port', '', 'number')),
        hasUser && field(userLabel, inp('username', userPh))),
      t === 'redis' && row('模式', radio([['standalone', '单机'], ['cluster', '集群']], c.redis!.mode, (v) => { c.redis!.mode = v; draw(); })),
      t === 'redis' && c.redis!.mode === 'cluster' &&
        row('集群节点', h('textarea', { class: 'in', rows: 3, placeholder: '每行一个 host:port，可只填部分节点', value: (c.redis!.nodes ?? []).join('\n'), oninput: (e: any) => (c.redis!.nodes = e.target.value.split(/\s+/).filter(Boolean)) })),
      t === 'redis' && c.redis!.mode === 'standalone' && row('DB', h('input', { class: 'in', type: 'number', value: c.redis!.db ?? 0, oninput: (e: any) => (c.redis!.db = Number(e.target.value)) })),
      t === 'kafka' && row('其他 Broker', h('textarea', { class: 'in', rows: 2, placeholder: '可选，每行一个 host:port。只填上面一个也能自动发现全部 Broker', value: (c.kafka?.brokers ?? []).filter((b) => b !== `${c.host}:${c.port}`).join('\n'), oninput: (e: any) => { const extra = e.target.value.split(/\s+/).filter(Boolean); c.kafka!.brokers = extra.length ? [`${c.host}:${c.port}`, ...extra] : undefined; } })),
      t === 'kafka' && row('SASL', radio([['none', '无'], ['plain', 'PLAIN'], ['scram-sha-256', 'SCRAM-SHA-256'], ['scram-sha-512', 'SCRAM-SHA-512']], c.kafka?.sasl ?? 'none', (v) => { c.kafka!.sasl = v as any; draw(); })),
      t === 'es' && row('认证', radio([['basic', '用户名密码'], ['apikey', 'API Key'], ['none', '无']], c.es?.auth ?? 'basic', (v) => { c.es = { auth: v as any }; draw(); })),
      t === 'zk' && row('其他节点', h('textarea', { class: 'in', rows: 2, placeholder: '可选，每行一个 host:port，如 10.20.1.22:2181', value: (c.zk?.servers ?? []).filter((s) => s !== `${c.host}:${c.port}`).join('\n'), oninput: (e: any) => { const extra = e.target.value.split(/\s+/).filter(Boolean); c.zk = { ...c.zk, servers: extra.length ? [`${c.host}:${c.port}`, ...extra] : undefined }; } })),
      t === 'zk' && row('Chroot', h('input', { class: 'in mono', placeholder: '可选，如 /kafka', value: c.zk?.chroot ?? '', oninput: (e: any) => (c.zk = { ...c.zk, chroot: e.target.value.trim() || undefined }) })),
      t === 'nacos' && row('上下文路径', h('input', { class: 'in mono', value: c.nacos?.contextPath ?? '/nacos', oninput: (e: any) => (c.nacos = { ...c.nacos, contextPath: e.target.value }) })),
      (t === 'mysql' || t === 'pg') && row('数据库', inp('database', t === 'pg' ? 'postgres' : '可选')),

      t === 'ssh' && row('认证方式', radio([['password', '密码'], ['key', '私钥']], c.authMethod ?? 'password', (v) => { c.authMethod = v; draw(); })),
      t === 'ssh' && c.authMethod === 'key'
        ? row('私钥', certSelect(c.envId, ['ssh-key', 'client-key'], c.keyId, (v) => (c.keyId = v)))
        : t === 'kafka' && c.kafka?.sasl === 'none' ? null : t === 'es' && c.es?.auth === 'none' ? null : row(t === 'es' && c.es?.auth === 'apikey' ? 'API Key' : '密码',
          h('div', null,
            c.askPassword ? h('div', { class: 'd', style: { fontSize: '12px', padding: '6px 0' } }, '不保存，每次连接时弹窗输入') : pw,
            // Shared computers (2026-12-01): nothing stored, so an unlocked ShellDeck can't open this server.
            h('label', { class: 'chk', style: { marginTop: '6px' } }, h('input', { type: 'checkbox', checked: !!c.askPassword, onchange: (e: any) => { c.askPassword = e.target.checked || undefined; if (c.askPassword) password = undefined; draw(); } }),
              '不保存密码，每次连接时输入（公用电脑上用）'))),
      t === 'ssh' && row('主机指纹', hostKeyBox),
      field('跳板机', chainBox, h('span', { class: 'cf-fh' }, '内网连不通时，先经这台 SSH 再连目标；可以继续添加多级')),
      t !== 'ssh' && field('TLS 证书', tlsBox),
      grid('minmax(0,1fr) minmax(0,1fr)',
        h('label', { class: 'cf-card' }, h('span', { class: 'cf-ct' }, h('input', { type: 'checkbox', checked: c.readOnly, onchange: (e: any) => (c.readOnly = e.target.checked) }), h('b', null, '只读')),
          h('span', { class: 'cf-cd' }, t === 'ssh' ? '拦截写入命令，禁止删除、重命名文件；生产环境建议开启' : '拦截写入命令和写 SQL；生产环境建议开启')),
        h('label', { class: 'cf-card' }, h('span', { class: 'cf-ct' }, h('input', { type: 'checkbox', checked: c.confirmDanger, onchange: (e: any) => (c.confirmDanger = e.target.checked) }), h('b', null, '危险命令要确认')),
          h('span', { class: 'cf-cd' }, 'rm -rf、FLUSHALL、DROP 等需输入连接名才能执行'))),
      h('div', { class: 'cf-hint' }, icon('shield'), c.askPassword
        ? ' 这个连接不保存密码，每次连接时输入，关闭连接后就忘掉。'
        : ' 密码和私钥加密保存在本机保险库，不会写进项目包，除非导出时你选了带上。'),
      result,
    );
  };
  draw();
  paintHostKey();

  const validate = () => {
    if (!c.name.trim()) throw new Error('请填写名称');
    if (!c.host.trim()) throw new Error('请填写地址');
    if (!(c.port > 0 && c.port < 65536)) throw new Error('端口无效');
    if (c.type === 'ssh' && !c.username) throw new Error('SSH 需要用户名');
    if (c.type === 'ssh' && c.authMethod === 'key' && !c.keyId) throw new Error('请选择私钥');
    c.name = c.name.trim();
    c.host = c.host.trim();
  };

  return modal<Conn>(
    existing ? '编辑连接' : '新建连接',
    form,
    [
      { label: '取消' },
      {
        label: '测试连接',
        act: async () => {
          validate();
          // 不保存密码: test with a password asked for just this once (never saved).
          let testPw = password;
          if (c.askPassword && c.authMethod !== 'key') {
            testPw = await connPasswordDialog(c.id || '');
            if (testPw === undefined) return undefined;
          }
          clear(result, h('div', { class: 'res' }, '⏳ 正在连接…'));
          const r = await call<any>('testConnection', c, testPw);
          clear(
            result,
            r.ok
              ? h('div', { class: 'res ok' }, h('span', { class: 'g' }, `✓ 连接成功 · ${r.ms}ms`), h('br'), r.hops?.length ? `经跳板：${r.hops.join(' → ')}　` : '', r.version)
              : h('div', { class: 'res bad' }, h('span', { class: 'r' }, `✗ 连接失败 · ${r.ms}ms`), h('br'), r.error),
          );
          return undefined;
        },
      },
      {
        label: existing ? '保存' : '保存并打开',
        kind: 'pri',
        act: async () => {
          validate();
          // Editing and picking another project/env: save in place, then move (same path as dragging in the tree).
          const target = c.envId;
          const moving = !!origEnvId && target !== origEnvId;
          const saved = await call<Conn>('saveConnection', moving ? { ...c, envId: origEnvId } : c, password);
          if (moving) { await call('moveItem', { kind: 'conn', id: saved.id, envId: target }); saved.envId = target; }
          rememberEnv(saved.envId);
          await S.reload();
          toast(`已保存 ${saved.name}`, 'ok');
          return saved;
        },
      },
    ],
    600,
  );
}

const ENV_ORDER = { prod: 0, test: 1, dev: 2 } as Record<string, number>;
const envsOf = (pid: string) => S.data.envs.filter((e) => e.projectId === pid).sort((a, b) => (ENV_ORDER[a.kind] ?? 9) - (ENV_ORDER[b.kind] ?? 9));
/** Projects a connection can be put in: not locked, not a read-only / revoked team copy. The current one always shows. */
function pickableProjects(currentId?: string) {
  return S.data.projects.filter((p) => p.id === currentId || (!isLocked(p.id) && !p.team?.readOnly && !p.team?.revoked && envsOf(p.id).length > 0));
}
function placeName(envId: string) {
  const e = S.data.envs.find((x) => x.id === envId);
  return `${S.data.projects.find((p) => p.id === e?.projectId)?.name ?? ''} · ${e?.name ?? ''}`;
}

/** Set by main.ts: opens 新建项目 and resolves after it closes (S reloaded). */
let createProjectHook: (() => Promise<void>) | undefined;
export function setCreateProjectHook(f: () => Promise<void>) { createProjectHook = f; }

const LAST_ENV = 'sd.conn.lastEnv';
function rememberEnv(envId: string) { try { localStorage.setItem(LAST_ENV, envId); } catch { /* ignore */ } }
/** The env used last time, if it's still there and usable; else the first usable env. For the home 「新建连接」. */
export function defaultEnvId(): string | undefined {
  const ok = new Set(pickableProjects().map((p) => p.id));
  const usable = (id: string | null) => S.data.envs.find((e) => e.id === id && ok.has(e.projectId));
  let last: string | null = null;
  try { last = localStorage.getItem(LAST_ENV); } catch { /* ignore */ }
  const e = usable(last) ?? S.data.envs.find((x) => ok.has(x.projectId) && x.kind === 'test') ?? S.data.envs.find((x) => ok.has(x.projectId));
  return e?.id;
}

const TYPES: [ConnType, string][] = [['ssh', 'SSH 服务器'], ['redis', 'Redis'], ['mysql', 'MySQL'], ['pg', 'PostgreSQL'], ['kafka', 'Kafka'], ['nacos', 'Nacos'], ['es', 'Elasticsearch'], ['zk', 'ZooKeeper']];
