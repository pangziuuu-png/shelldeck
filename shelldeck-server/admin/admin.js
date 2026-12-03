'use strict';
/*
 * ShellDeck admin UI. No framework; every node is built with h() and text goes through
 * textContent, never innerHTML, so server data (release notes, names) can't inject markup.
 * The session token lives in sessionStorage (gone when the tab closes) and is sent as a Bearer header.
 */
(() => {
  // ------------------------------------------------------------ helpers
  const h = (tag, attrs, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style') Object.assign(el.style, v);
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked' || k === 'disabled') el[k] = !!v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    const add = (c) => {
      if (c === null || c === undefined || c === false) return;
      if (Array.isArray(c)) c.forEach(add);
      else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    };
    kids.forEach(add);
    return el;
  };
  const clear = (el, ...kids) => { el.replaceChildren(); kids.flat(Infinity).forEach((k) => k !== null && k !== undefined && k !== false && el.append(k instanceof Node ? k : String(k))); return el; };
  const $app = document.getElementById('app');
  const pad = (n) => String(n).padStart(2, '0');
  const when = (t) => {
    if (!t) return '—';
    const d = new Date(t), now = new Date();
    const day = (x) => x.toDateString();
    const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    if (day(d) === day(now)) return `今天 ${hm}`;
    if (day(d) === day(new Date(now - 86400000))) return `昨天 ${hm}`;
    return d.getFullYear() === now.getFullYear() ? `${d.getMonth() + 1}月${d.getDate()}日 ${hm}` : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };
  const size = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`);
  const cmpVer = (a, b) => {
    const p = (v) => { const [main, pre] = v.split('-'); return { n: main.split('.').map(Number), pre: pre ?? null }; };
    const x = p(a), y = p(b);
    for (let i = 0; i < 3; i++) if (x.n[i] !== y.n[i]) return x.n[i] - y.n[i];
    if (x.pre === y.pre) return 0;
    if (x.pre === null) return 1;
    if (y.pre === null) return -1;
    return x.pre < y.pre ? -1 : 1;
  };
  const VER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
  const STATUS = { published: '已发布', paused: '已暂停', withdrawn: '已撤回', draft: '草稿' };
  const CHANNEL = { stable: '正式', beta: '测试' };
  const ACTION = {
    'login': '登录', 'login.fail': '登录失败', 'password.change': '改了密码',
    'release.create': '新建版本', 'release.upload': '上传文件', 'release.publish': '发布', 'release.update': '修改版本', 'release.delete': '删除草稿',
    'user.create': '新建账号', 'user.update': '修改账号', 'token.create': '新建令牌', 'token.revoke': '吊销令牌',
    'team.create': '新建团队', 'team.archive': '停用团队', 'team.restore': '恢复团队', 'team.delete': '删除团队', 'team.project.delete': '团队项目移到回收站', 'team.project.undelete': '恢复团队项目', 'team.project.purge': '彻底删除团队项目',
    'package.create': '新建工具包', 'package.update': '修改工具包', 'package.delete': '删除工具包', 'package.version': '上传工具包版本', 'package.ready': '工具包上传完成', 'package.withdraw': '下架工具包版本', 'package.restore': '恢复工具包版本', 'package.version.delete': '删除工具包版本',
  };

  // ------------------------------------------------------------ API
  let token = sessionStorage.getItem('sd.admin.token') || '';
  let me = null;
  class ApiError extends Error { constructor(status, code, msg) { super(msg); this.status = status; this.code = code; } }
  async function api(method, path, body, opts = {}) {
    const headers = {};
    if (token) headers.authorization = `Bearer ${token}`;
    let payload;
    if (body instanceof Blob) { headers['content-type'] = 'application/octet-stream'; payload = body; }
    else if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const r = await fetch(path, { method, headers, body: payload, signal: opts.signal, credentials: 'omit', cache: 'no-store' });
    let data = null;
    const text = await r.text();
    try { data = text ? JSON.parse(text) : null; } catch { /* not json */ }
    if (r.status === 401 && path !== '/api/v1/auth/login') { logoutLocal('登录已过期，请重新登录'); throw new ApiError(401, 'unauthorized', '请先登录'); }
    if (!r.ok) throw new ApiError(r.status, data?.error?.code ?? 'http', data?.error?.message ?? `请求失败（${r.status}）`);
    return data;
  }
  /** Upload with progress (fetch has no upload progress). */
  function upload(path, file, onProgress) {
    return new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open('PUT', path);
      x.setRequestHeader('authorization', `Bearer ${token}`);
      x.setRequestHeader('content-type', 'application/octet-stream');
      x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
      x.onload = () => {
        let d = null; try { d = JSON.parse(x.responseText); } catch { /* */ }
        if (x.status >= 200 && x.status < 300) resolve(d);
        else reject(new ApiError(x.status, d?.error?.code ?? 'http', d?.error?.message ?? `上传失败（${x.status}）`));
      };
      x.onerror = () => reject(new ApiError(0, 'network', '网络错误，上传中断'));
      x.send(file);
    });
  }

  // ------------------------------------------------------------ toast / modal
  let toastBox;
  function toast(msg, kind = 'ok') {
    if (!toastBox) { toastBox = h('div', { class: 'toasts' }); document.body.append(toastBox); }
    const t = h('div', { class: `toast ${kind}` }, msg);
    toastBox.append(t);
    setTimeout(() => t.remove(), kind === 'err' ? 6000 : 3000);
  }
  /** Modal. buttons: [{label, kind, value, act}] - act may return a value or throw (shown inline). */
  function modal(title, body, buttons) {
    return new Promise((resolve) => {
      const err = h('div', { class: 'err-line' });
      const close = (v) => { mask.remove(); document.removeEventListener('keydown', onKey); resolve(v); };
      const onKey = (e) => { if (e.key === 'Escape') close(undefined); };
      const foot = h('div', { class: 'f' }, buttons.map((b) => {
        const btn = h('button', { class: `btn ${b.kind ?? ''}`, onclick: async () => {
          if (!b.act) return close(b.value);
          btn.disabled = true; err.textContent = '';
          try { const v = await b.act(); if (v !== undefined) close(v); } catch (e) { err.textContent = e.message; } finally { btn.disabled = false; }
        } }, b.label);
        return btn;
      }));
      const mask = h('div', { class: 'mask', onmousedown: (e) => { if (e.target === mask) close(undefined); } },
        h('div', { class: 'dlg', role: 'dialog' }, h('div', { class: 'h' }, title), h('div', { class: 'b' }, body, err), foot));
      document.addEventListener('keydown', onKey);
      document.body.append(mask);
      mask.querySelector('input,textarea')?.focus();
    });
  }
  const errToast = (e) => toast(e.message || String(e), 'err');

  // ------------------------------------------------------------ routing
  const ROUTES = {
    overview: ['◷', '概览'], releases: ['⇪', '版本发布'], devices: ['◎', '设备'],
    '-1': null, users: ['☺', '账号'], teams: ['⚑', '团队'], packages: ['⇩', '工具包'],
    '-2': null, tokens: ['⚿', '发布令牌'], audit: ['≣', '操作日志'],
  };
  /** Pages a team admin (not a system admin) may open: only their own teams. */
  const TEAM_ADMIN_PAGES = ['teams'];
  const route = () => (location.hash.replace(/^#\/?/, '').split('/')[0] || 'overview');
  const sysAdmin = () => me?.role === 'admin';
  window.addEventListener('hashchange', () => render());

  function logoutLocal(msg) {
    token = ''; me = null;
    sessionStorage.removeItem('sd.admin.token');
    renderLogin(msg);
  }
  async function logout() {
    try { await api('POST', '/api/v1/auth/logout'); } catch { /* ignore */ }
    logoutLocal('已退出登录');
  }
  // ------------------------------------------------------------ login
  function renderLogin(msg) {
    const user = h('input', { class: 'inp', autocomplete: 'username', spellcheck: 'false' });
    const pass = h('input', { class: 'inp', type: 'password', autocomplete: 'current-password' });
    const err = h('div', { class: 'err', style: { display: msg ? '' : 'none' } }, msg || '');
    const btn = h('button', { class: 'btn pri', type: 'submit' }, '登录');
    const form = h('form', { class: 'lbox', onsubmit: async (e) => {
      e.preventDefault();
      if (!user.value || !pass.value) { err.style.display = ''; err.textContent = '请输入用户名和密码'; return; }
      btn.disabled = true; btn.textContent = '登录中…';
      try {
        const r = await api('POST', '/api/v1/auth/login', { username: user.value.trim(), password: pass.value });
        token = r.token;
        if (r.user.role !== 'admin') {
          // Team admins may come in for their own teams; anyone else is turned away and signed out.
          const ok = await api('GET', '/api/v1/admin/teams').then(() => true, () => false);
          if (!ok) { await api('POST', '/api/v1/auth/logout').catch(() => {}); token = ''; throw new Error('这个账号不是系统管理员，也不是任何团队的管理员，不能进入后台'); }
          r.user.teamAdmin = true;
        }
        sessionStorage.setItem('sd.admin.token', token);
        me = r.user;
        render();
      } catch (ex) {
        err.style.display = ''; err.textContent = ex.message;
        pass.value = ''; pass.focus();
      } finally { btn.disabled = false; btn.textContent = '登录'; }
    } },
      h('h1', null, '◆ Shell', h('b', null, 'Deck')),
      h('p', null, `管理后台 · ${location.host}`),
      h('label', null, '用户名'), user,
      h('label', null, '密码'), pass,
      err, btn);
    // A message about logout/expiry is informational, not red.
    if (msg && /已退出/.test(msg)) { err.style.background = 'var(--bg-3)'; err.style.borderColor = 'var(--line-3)'; err.style.color = 'var(--text-2)'; }
    clear($app, h('div', { class: 'login' }, form));
    user.focus();
  }

  // ------------------------------------------------------------ shell
  let mainEl;
  function shell(active) {
    // A team admin only sees 团队; a system admin sees everything.
    const routes = Object.entries(ROUTES).filter(([k, v]) => sysAdmin() || (v && TEAM_ADMIN_PAGES.includes(k)));
    const nav = h('div', { class: 'nav' },
      routes.map(([k, v]) => (v ? h('a', { class: k === active ? 'on' : '', href: `#/${k}` }, h('span', { class: 'ic' }, v[0]), v[1]) : h('div', { class: 'sep' }))));
    let menu = null;
    const meBtn = h('button', { onclick: (e) => {
      e.stopPropagation();
      if (menu) { menu.remove(); menu = null; return; }
      menu = h('div', { class: 'menu' },
        h('div', { onclick: () => { menu.remove(); menu = null; changePassword(); } }, '修改密码'),
        h('div', { onclick: () => logout() }, '退出登录'));
      meWrap.append(menu);
      document.addEventListener('click', () => { menu?.remove(); menu = null; }, { once: true });
    } }, h('span', { class: 'av' }, (me.username || '?').slice(0, 2).toUpperCase()), `${me.username} · 管理员 ▾`);
    const meWrap = h('div', { class: 'me' }, meBtn);
    mainEl = h('div', { class: 'main' });
    clear($app, h('div', { class: 'shell' },
      h('div', { class: 'top' }, h('span', { class: 'logo' }, '◆ Shell', h('b', null, 'Deck'), h('small', null, '管理后台')),
        h('span', { class: 'srv mono' }, h('i'), location.host), meWrap),
      h('div', { class: 'body' }, nav, mainEl)));
    return mainEl;
  }

  async function render() {
    if (!token) return renderLogin();
    if (!me) {
      try { me = await api('GET', '/api/v1/auth/me'); } catch { return; }
      if (me.role !== 'admin') {
        // Not a system admin: allowed in only if they administer at least one team.
        try { await api('GET', '/api/v1/admin/teams'); me.teamAdmin = true; }
        catch { return logoutLocal('这个账号不是管理员，也不是任何团队的管理员，不能进入后台'); }
      }
    }
    const r = route();
    const page = PAGES[r] && (sysAdmin() || TEAM_ADMIN_PAGES.includes(r)) ? r : sysAdmin() ? 'overview' : 'teams';
    untip();
    const main = shell(page);
    main.append(h('div', { class: 'd' }, '加载中…'));
    try { await PAGES[page](main); } catch (e) { if (e.status !== 401) clear(main, h('div', { class: 'empty' }, `加载失败：${e.message}`)); }
  }

  async function changePassword() {
    const o = h('input', { class: 'inp', type: 'password', autocomplete: 'current-password' });
    const n = h('input', { class: 'inp', type: 'password', autocomplete: 'new-password' });
    const n2 = h('input', { class: 'inp', type: 'password', autocomplete: 'new-password' });
    await modal('修改密码', h('div', null,
      h('div', { class: 'sec', style: { marginTop: 0 } }, '原密码'), o,
      h('div', { class: 'sec' }, '新密码'), n,
      h('div', { class: 'sec' }, '再输一次'), n2,
      h('div', { class: 'hint' }, '至少 10 位，包含字母、数字、符号中的两种。改完后其他地方登录的会话会退出。')),
      [{ label: '取消' }, { label: '修改', kind: 'pri', act: async () => {
        if (n.value !== n2.value) throw new Error('两次输入的新密码不一致');
        await api('POST', '/api/v1/auth/password', { oldPassword: o.value, newPassword: n.value });
        toast('密码已修改');
        return true;
      } }]);
  }
  // ------------------------------------------------------------ overview
  let overviewDays = 30;
  let tipEl = null;
  const tip = (e, lines) => {
    if (!tipEl) { tipEl = h('div', { class: 'tip' }); document.body.append(tipEl); }
    clear(tipEl, lines);
    const x = Math.min(e.clientX + 14, innerWidth - tipEl.offsetWidth - 10);
    tipEl.style.left = `${x}px`; tipEl.style.top = `${e.clientY + 14}px`; tipEl.style.display = '';
  };
  const untip = () => { if (tipEl) tipEl.style.display = 'none'; };

  async function overview(main) {
    const [s, rels, aud] = await Promise.all([
      api('GET', `/api/v1/admin/stats?days=${overviewDays}`),
      api('GET', '/api/v1/admin/releases'),
      api('GET', '/api/v1/admin/audit?limit=8'),
    ]);
    const relOf = (v, ch) => rels.find((r) => r.version === v && r.channel === ch);
    const latest = s.latestStable;
    const pct = (n) => (s.total ? Math.round((n / s.total) * 100) : 0);
    const dl = Object.fromEntries((s.dlByKind || []).map((x) => [x.kind, x.n]));
    const dlTotal = (dl.nsis || 0) + (dl.portable || 0);
    const seg = h('span', { class: 'seg' }, [7, 30, 90].map((d) => h('button', { class: d === overviewDays ? 'on' : '', onclick: () => { overviewDays = d; render(); } }, `${d} 天`)));

    // Bar chart: one hue for "latest stable or newer", gray for older. Bars start at the axis.
    const rows = s.byVersion;
    const max = Math.max(1, ...rows.map((r) => r.n));
    // Round tick step (1/2/5 x 10^n) giving 3-5 intervals; the axis top is a whole number of steps.
    const step = (() => { for (const e of [1, 10, 100, 1000, 10000]) for (const m of [1, 2, 5]) if (max / (m * e) <= 4) return m * e; return 10 ** Math.ceil(Math.log10(max)); })();
    const top = Math.max(step, Math.ceil(max / step) * step);
    const ticks = Array.from({ length: top / step + 1 }, (_, i) => i * step);
    const isNew = (v) => latest && cmpVer(v, latest.version) >= 0;
    const chart = rows.length ? h('div', null,
      h('div', { class: 'vb' }, rows.map((r) => {
        const rel = relOf(r.version, r.channel);
        const sub = r.channel === 'beta' ? '测试' : latest && r.version === latest.version ? '最新正式' : rel?.status === 'withdrawn' ? '已撤回' : rel?.status === 'paused' ? '已暂停' : !rel ? '未在后台发布' : '';
        const lines = [h('b', null, r.version), ` · ${CHANNEL[r.channel] ?? r.channel}渠道`, h('br'), `在用 ${r.n} 台（${pct(r.n)}%）`, r.portable ? ` · 其中便携版 ${r.portable} 台` : '', rel ? [h('br'), `状态：${STATUS[rel.status]}${rel.status === 'published' && rel.rollout < 100 ? `，灰度 ${rel.rollout}%` : ''}`] : ''];
        return h('div', { class: 'r', onmousemove: (e) => tip(e, lines), onmouseleave: untip },
          h('div', { class: 'lab', title: r.version }, r.version, sub && h('small', null, sub)),
          h('div', { class: 'tk' }, h('b', { class: isNew(r.version) ? '' : 'old', style: { width: `${(r.n / top) * 100}%` } })),
          h('div', { class: 'n' }, String(r.n), h('small', null, `${pct(r.n)}%`)));
      })),
      h('div', { class: 'axis' }, ticks.map((t, i) => h('span', null, i === ticks.length - 1 ? `${t} 台` : String(t)))),
      h('div', { class: 'leg' },
        h('span', null, h('i', { style: { background: 'var(--bar-new)' } }), latest ? `最新正式版 ${latest.version} 及更新` : '最新版本'),
        h('span', null, h('i', { style: { background: 'var(--bar-old)' } }), '旧版本')))
      : h('div', { class: 'empty' }, '还没有设备检查过更新。', h('br'), h('span', { class: 'd' }, '客户端接入升级功能后，这里会显示各版本的在用设备。'));

    const feed = aud.length ? aud.map((a) => h('div', { class: 'e' }, h('span', { class: 't' }, when(a.at)),
      h('span', { class: 'w' }, h('b', null, a.actor || '未登录'), ` ${ACTION[a.action] ?? a.action}${a.target ? ` ${a.target}` : ''}`, h('small', null, auditDetail(a))))) : h('div', { class: 'empty' }, '暂无记录');

    clear(main,
      h('h2', null, '概览', h('span', { class: 'sub' }, `最近 ${overviewDays} 天`), h('span', { class: 'grow' }), seg),
      h('div', { class: 'kpis' },
        h('div', { class: 'kpi' }, h('div', { class: 'l' }, '在用设备'), h('div', { class: 'v' }, String(s.total), h('small', null, '台')),
          h('div', { class: 'dd' }, '最近 7 天活跃 ', h('b', null, String(s.active7)), ' 台 · 便携版 ', h('b', null, String(s.portable)))),
        h('div', { class: 'kpi' }, h('div', { class: 'l' }, latest ? `已用上最新正式版 ${latest.version}` : '最新正式版'),
          h('div', { class: 'v' }, latest ? String(pct(s.onLatest)) : '—', latest && h('small', null, '%')),
          h('div', { class: 'dd' }, latest ? [`灰度 ${latest.rollout}%，`, h('b', null, String(s.onLatest)), ` / ${s.total} 台在这个版本或更新（含测试版）`] : '还没有发布正式版')),
        h('div', { class: 'kpi' }, h('div', { class: 'l' }, '下载次数'), h('div', { class: 'v' }, String(dlTotal)),
          h('div', { class: 'dd' }, '安装包 ', h('b', null, String(dl.nsis || 0)), ' · 便携版 ', h('b', null, String(dl.portable || 0)))),
        h('div', { class: 'kpi' }, h('div', { class: 'l' }, '需要强制升级'), h('div', { class: `v ${s.mustUpdate ? 'warn' : ''}` }, String(s.mustUpdate), h('small', null, '台')),
          h('div', { class: 'dd' }, s.minVersion ? `低于 ${s.minVersion} 的必须升级` : '没有设置强制升级版本'))),
      h('div', { class: 'two' },
        h('div', { class: 'card' }, h('h4', null, '各版本在用设备', h('small', null, '按版本从新到旧')), chart),
        h('div', { class: 'card feed' }, h('h4', null, '最近动态', h('small', null, h('a', { href: '#/audit' }, '操作日志 ›'))), h('div', { style: { marginTop: '8px' } }, feed))));
  }

  function auditDetail(a, withIp = true) {
    const d = a.detail || {};
    if (a.action === 'release.publish') return `灰度 ${d.rollout ?? 100}%`;
    if (a.action === 'release.upload') return `${d.name ?? ''}${d.size ? ` · ${size(d.size)}` : ''}`;
    if (a.action === 'release.update') {
      const parts = [];
      if (d.status) parts.push(`状态改为${STATUS[d.status] ?? d.status}`);
      if (d.rollout !== undefined) parts.push(`灰度 ${d.rollout}%`);
      if ('minVersion' in d) parts.push(d.minVersion ? `低于 ${d.minVersion} 强制升级` : '取消强制升级');
      if (d.notes !== undefined) parts.push('改了更新说明');
      return parts.join('，');
    }
    if (a.action === 'login.fail') return d.reason === 'locked' ? '账号已锁定' : d.reason === 'disabled' ? '账号已停用' : '密码错误';
    if (a.action === 'user.update') return [d.disabled === true ? '停用' : d.disabled === false ? '启用' : '', d.role ? `角色改为${d.role === 'admin' ? '管理员' : '成员'}` : '', d.password ? '重置密码' : ''].filter(Boolean).join('，');
    return withIp && a.ip ? `来自 ${a.ip}` : '';
  }
  // ------------------------------------------------------------ releases
  let relFilter = 'all';
  let relSel = null;

  async function releases(main) {
    const [rels, stats] = await Promise.all([api('GET', '/api/v1/admin/releases'), api('GET', '/api/v1/admin/stats?days=30')]);
    const shown = rels.filter((r) => relFilter === 'all' || r.channel === relFilter);
    const latestStable = rels.filter((r) => r.channel === 'stable' && r.status === 'published').sort((a, b) => cmpVer(b.version, a.version))[0];
    if (relSel && !rels.some((r) => r.id === relSel)) relSel = null;
    const seg = h('span', { class: 'seg' }, [['all', '全部'], ['stable', '正式'], ['beta', '测试']].map(([k, l]) =>
      h('button', { class: k === relFilter ? 'on' : '', onclick: () => { relFilter = k; render(); } }, l)));
    const drawer = h('div');
    const list = h('div', { class: 'tbl' },
      h('div', { class: 'tr rel th' }, h('div', null, '版本'), h('div', null, '渠道'), h('div', null, '状态'), h('div', null, '灰度'), h('div', null, '强制升级'), h('div', null, '在用设备'), h('div')),
      shown.length ? shown.map((r) => {
        const fileKinds = new Set(r.files.map((f) => f.kind));
        const roCell = r.status === 'draft'
          ? h('div', { class: 'ro' }, h('span', { class: 'd', style: { width: 'auto', fontFamily: 'inherit' } }, fileKinds.has('nsis') ? '待发布' : '缺安装包'))
          : r.status === 'withdrawn' ? h('div', { class: 'ro' }, h('div', { class: 'tk' }), h('span', null, '—'))
            : h('div', { class: 'ro' }, h('div', { class: 'tk' }, h('b', { class: r.rollout < 100 ? 'part' : '', style: { width: `${r.rollout}%` } })), h('span', null, `${r.rollout}%`));
        return h('div', { class: `tr rel click ${relSel === r.id ? 'sel' : ''}`, onclick: () => { relSel = r.id; render(); } },
          h('div', { class: 'ver', title: r.version }, r.version, h('small', null, r.status === 'draft' ? `草稿 · ${when(r.createdAt)}` : `${when(r.publishedAt)} 发布`)),
          h('div', null, h('span', { class: `ch ${r.channel}` }, CHANNEL[r.channel])),
          h('div', null, h('span', { class: `st ${r.status}` }, h('i'), STATUS[r.status])),
          roCell,
          h('div', null, r.minVersion ? h('span', { class: 'force', title: `低于 ${r.minVersion} 必须升级` }, `< ${r.minVersion}`) : '—'),
          h('div', { class: 'dv' }, r.status === 'draft' ? '—' : [String(r.devices), h('small', null, '台')]),
          h('div', { style: { textAlign: 'right' } }, h('a', null, r.status === 'draft' ? '继续 ›' : '详情 ›')));
      }) : h('div', { class: 'empty' }, relFilter === 'all' ? '还没有版本。' : '这个渠道还没有版本。', h('br'), h('span', { class: 'd' }, '点右上角「新建版本」，或在打包的电脑上运行 node tools/publish.js')));
    const total = stats.total;
    clear(main,
      h('h2', null, '版本发布', h('span', { class: 'sub' }, `共 ${rels.length} 个版本${latestStable ? ` · 正式渠道最新 ${latestStable.version}` : ''}`)),
      h('div', { class: 'bar' }, seg, h('span', { class: 'grow' }),
        h('button', { class: 'btn', onclick: publishHelp }, '⇪ 用发布脚本上传…'),
        h('button', { class: 'btn pri', onclick: () => newRelease(rels) }, '＋ 新建版本')),
      relSel ? h('div', { class: 'split' }, list, drawer) : list);
    if (relSel) releaseDrawer(drawer, rels.find((r) => r.id === relSel), total);
  }

  function publishHelp() {
    modal('用发布脚本上传', h('div', null,
      h('div', null, '在打包的电脑上（ShellDeck 源码目录）：'),
      h('pre', { class: 'secret', style: { color: 'var(--text)', whiteSpace: 'pre-wrap', marginTop: '8px' } },
        `npm run dist\nset SHELLDECK_SERVER=${location.origin}\nset SHELLDECK_TOKEN=<发布令牌>\nset SHELLDECK_CA=<server.pem 路径>\nnode tools/publish.js --notes-file notes.md`),
      h('div', { class: 'hint' }, '可选：--rollout 20 先推 20%，--min-version 0.21.0 强制升级，--channel beta 测试渠道，--draft 只上传不发布。发布令牌在「发布令牌」页面创建。')),
    [{ label: '知道了', kind: 'pri' }]);
  }

  /** Right-hand detail panel for one release. */
  async function releaseDrawer(box, r, totalDevices) {
    const KIND = { nsis: '安装包', blockmap: '增量', portable: '便携版' };
    const fileRow = (k) => {
      const f = r.files.find((x) => x.kind === k);
      return h('div', { class: 'f' }, h('span', { class: 'k' }, KIND[k]),
        f ? [h('span', { class: 'n', title: `${f.name}\nsha512: ${f.sha512}` }, f.name), h('span', { class: 's' }, size(f.size)), h('span', { class: 'ok', title: `sha512: ${f.sha512}` }, '✓ 已校验')]
          : [h('span', { class: 'n d' }, k === 'nsis' ? '未上传（必需）' : '未上传（可选）')]);
    };
    const editable = r.status !== 'withdrawn';
    const state = { rollout: r.rollout, force: !!r.minVersion, minVersion: r.minVersion || r.version, notes: r.notes };
    let reach = null;
    const reachLbl = h('span', { style: { fontWeight: 400, color: 'var(--blue)', marginLeft: '6px' } });
    const paintReach = () => {
      const est = reach ? (state.rollout >= 100 ? reach.eligible : Object.entries(reach.reach).find(([k]) => Number(k) === state.rollout)?.[1]) : undefined;
      reachLbl.textContent = `${state.rollout}%${reach ? `（${est !== undefined ? `${est}` : `约 ${Math.round((reach.eligible * state.rollout) / 100)}`} / ${reach.eligible} 台可升级的设备）` : ''}`;
    };
    if (r.status !== 'draft' && r.status !== 'withdrawn') api('GET', `/api/v1/admin/releases/${r.id}/reach`).then((x) => { reach = x; paintReach(); }).catch(() => {});
    const range = h('input', { type: 'range', min: 0, max: 100, step: 5, value: state.rollout, disabled: !editable || r.status === 'draft' });
    const chips = h('div', { class: 'chips' });
    const paintChips = () => clear(chips, [10, 30, 50, 100].map((p) => h('button', { class: state.rollout === p ? 'on' : '', disabled: !editable || r.status === 'draft', onclick: () => { state.rollout = p; range.value = p; paintChips(); paintReach(); } }, p === 100 ? '全量' : `${p}%`)));
    range.addEventListener('input', () => { state.rollout = Number(range.value); paintChips(); paintReach(); });
    paintChips(); paintReach();
    const forceCk = h('input', { type: 'checkbox', checked: state.force, disabled: !editable, onchange: () => { state.force = forceCk.checked; forceIn.disabled = !state.force || !editable; } });
    const forceIn = h('input', { class: 'inp mono', style: { width: '120px' }, value: state.minVersion, disabled: !state.force || !editable, oninput: () => (state.minVersion = forceIn.value.trim()) });
    const notes = h('textarea', { class: 'inp', disabled: !editable, placeholder: '这个版本改了什么，客户端升级提示里会显示', oninput: () => (state.notes = notes.value) });
    notes.value = state.notes;

    const save = async () => {
      const body = {};
      if (state.notes !== r.notes) body.notes = state.notes;
      if (r.status !== 'draft' && state.rollout !== r.rollout) body.rollout = state.rollout;
      const newMin = state.force ? state.minVersion : null;
      if (newMin && !VER.test(newMin)) return toast('强制升级版本号格式不对，例如 0.21.0', 'err');
      if (newMin !== (r.minVersion || null)) body.minVersion = newMin;
      if (!Object.keys(body).length) return toast('没有改动');
      // Turning on / raising a forced update affects everyone below it: confirm with the count.
      if (body.minVersion) {
        const stats = await api('GET', '/api/v1/admin/stats?days=30');
        const below = stats.byVersion.filter((x) => VER.test(x.version) && cmpVer(x.version, body.minVersion) < 0).reduce((s, x) => s + x.n, 0);
        const ok = await confirmTyped(`开启强制升级：低于 ${body.minVersion}`, [
          `目前有 ${below} 台设备低于 ${body.minVersion}。`,
          '开启后它们打开 ShellDeck 时必须先升级才能继续用，而且不受灰度比例限制。',
        ], r.version, '确认开启');
        if (!ok) return;
      }
      try { await api('PATCH', `/api/v1/admin/releases/${r.id}`, body); toast('已保存'); render(); } catch (e) { errToast(e); }
    };
    const setStatus = async (status) => {
      if (status === 'withdrawn') {
        const ok = await confirmTyped(`撤回 ${r.version}？`, [
          `目前有 ${r.devices} 台设备在用这个版本。`,
          '撤回后：不再推送给任何设备，也不再提供下载。',
          '已经装好的继续能用，不会被降级；以后照常收到更新的版本。',
          '撤回不能恢复，要重新推送请发新版本号。',
        ], r.version, '确认撤回');
        if (!ok) return;
      }
      try { await api('PATCH', `/api/v1/admin/releases/${r.id}`, { status }); toast(status === 'paused' ? '已暂停推送' : status === 'published' ? '已恢复推送' : '已撤回'); render(); } catch (e) { errToast(e); }
    };
    const publish = async () => {
      const ok = await modal(`发布 ${r.version}`, h('div', null,
        `发布到${CHANNEL[r.channel]}渠道，灰度 ${state.rollout}%。`, h('br'),
        state.rollout < 100 ? '灰度外的设备继续用上一个全量版本，之后可以随时调大。' : '所有低于这个版本的设备都会收到升级提示。'),
      [{ label: '取消' }, { label: '发布', kind: 'pri', value: true }]);
      if (!ok) return;
      try {
        if (state.notes !== r.notes) await api('PATCH', `/api/v1/admin/releases/${r.id}`, { notes: state.notes });
        await api('POST', `/api/v1/admin/releases/${r.id}/publish`, { rollout: state.rollout });
        toast(`${r.version} 已发布`); render();
      } catch (e) { errToast(e); }
    };
    const delDraft = async () => {
      const ok = await modal(`删除草稿 ${r.version}？`, '草稿和已上传的文件都会删除。', [{ label: '取消' }, { label: '删除', kind: 'dan solid', value: true }]);
      if (!ok) return;
      try { await api('DELETE', `/api/v1/admin/releases/${r.id}`); relSel = null; toast('草稿已删除'); render(); } catch (e) { errToast(e); }
    };

    const uploader = r.status === 'draft' ? dropZone(r, () => render()) : null;
    // A draft's rollout is chosen here and applied at publish time.
    if (r.status === 'draft') { range.disabled = false; for (const b of chips.querySelectorAll('button')) b.disabled = false; }
    clear(box, h('div', { class: 'dr' },
      h('h3', null, h('span', { class: 'ver', style: { fontSize: '16px' } }, r.version), h('span', { class: `ch ${r.channel}` }, CHANNEL[r.channel]), h('span', { class: `st ${r.status}` }, h('i'), STATUS[r.status]),
        h('button', { class: 'x', title: '关闭', onclick: () => { relSel = null; render(); } }, '✕')),
      h('div', { class: 'meta' }, r.status === 'draft' ? `草稿 · ${when(r.createdAt)} 创建` : `${when(r.publishedAt)} 发布 · ${r.platform}`, r.status !== 'draft' ? ` · 在用 ${r.devices} / ${totalDevices} 台` : ''),
      h('div', { class: 'sec' }, '文件'),
      h('div', { class: 'files' }, ['nsis', 'blockmap', 'portable'].map(fileRow)),
      uploader,
      r.status !== 'withdrawn' && [
        h('div', { class: 'sec' }, r.status === 'draft' ? '发布时的灰度比例' : '灰度比例', reachLbl),
        range, h('div', { class: 'ticks' }, ['0', '25', '50', '75', '100'].map((t) => h('span', null, t))), chips,
        h('div', { class: 'hint' }, '调大时原来已推送的设备不变，只增加新设备；灰度外的设备继续用上一个全量版本。')],
      h('div', { class: 'sec' }, '强制升级'),
      h('div', { class: 'row' }, h('label', { class: 'ck' }, forceCk, '低于'), forceIn, h('span', { class: 'd', style: { fontSize: '12.5px' } }, '的客户端必须升级才能用')),
      h('div', { class: 'sec' }, '更新说明'), notes,
      h('div', { class: 'drf' },
        r.status === 'draft' ? [
          h('button', { class: 'btn pri', disabled: !r.files.some((f) => f.kind === 'nsis'), title: r.files.some((f) => f.kind === 'nsis') ? '' : '先上传安装包', onclick: publish }, '发布'),
          h('button', { class: 'btn', onclick: save }, '保存草稿'),
          h('span', { class: 'grow' }), h('button', { class: 'btn dan', onclick: delDraft }, '删除草稿')]
          : r.status === 'withdrawn' ? [h('span', { class: 'd', style: { fontSize: '12px' } }, '已撤回的版本不能再修改。')]
            : [h('button', { class: 'btn pri', onclick: save }, '保存修改'), h('span', { class: 'grow' }),
              r.status === 'published' ? h('button', { class: 'btn', onclick: () => setStatus('paused') }, '⏸ 暂停推送') : h('button', { class: 'btn', onclick: () => setStatus('published') }, '▶ 恢复推送'),
              h('button', { class: 'btn dan', onclick: () => setStatus('withdrawn') }, '撤回')])));
  }

  /** Confirmation that requires typing the version number. */
  function confirmTyped(title, lines, version, okLabel) {
    const inp = h('input', { class: 'inp mono', placeholder: version, autocomplete: 'off' });
    return modal(title, h('div', null,
      h('div', { class: 'warnbox' }, '⚠ ', lines[0]),
      lines.slice(1).map((l) => h('div', null, `· ${l}`)),
      h('div', { class: 'sec' }, `输入版本号 ${version} 确认`), inp),
    [{ label: '取消' }, { label: okLabel, kind: 'dan solid', act: () => { if (inp.value.trim() !== version) throw new Error('版本号不对'); return true; } }]);
  }

  /** Drag the release/ files here; each goes to the right slot by name. */
  function dropZone(r, done) {
    const status = h('div', { class: 'files', style: { marginTop: '8px' } });
    const input = h('input', { type: 'file', multiple: true, accept: '.exe,.blockmap', style: { display: 'none' } });
    const kindOf = (name) => (/\.blockmap$/i.test(name) ? 'blockmap' : /portable\.exe$/i.test(name) ? 'portable' : /\.exe$/i.test(name) ? 'nsis' : null);
    const go = async (files) => {
      const list = [...files];
      const bad = list.filter((f) => !kindOf(f.name));
      if (bad.length) toast(`跳过不认识的文件：${bad.map((f) => f.name).join('、')}`, 'err');
      const wrongVer = list.filter((f) => kindOf(f.name) && !f.name.includes(r.version));
      if (wrongVer.length && !(await modal('版本号对不上', h('div', null, `这些文件名里没有 ${r.version}：`, h('br'), wrongVer.map((f) => f.name).join('、'), h('br'), '确定要上传到这个版本吗？'), [{ label: '取消' }, { label: '继续上传', kind: 'pri', value: true }]))) return;
      for (const f of list) {
        const kind = kindOf(f.name);
        if (!kind) continue;
        const bar = h('b', { style: { width: '0%' } });
        const pctEl = h('span', { class: 's', style: { color: 'var(--blue)' } }, '0%');
        const row = h('div', { class: 'f', style: { display: 'block' } }, h('div', { class: 'row' }, h('span', { class: 'k' }, kind), h('span', { class: 'n' }, f.name), pctEl), h('div', { class: 'prog' }, bar));
        status.append(row);
        try {
          await upload(`/api/v1/admin/releases/${r.id}/files?kind=${kind}&name=${encodeURIComponent(f.name)}`, f, (p) => { bar.style.width = `${Math.round(p * 100)}%`; pctEl.textContent = `${Math.round(p * 100)}%`; });
          pctEl.textContent = '✓ 已校验'; pctEl.style.color = 'var(--accent)';
        } catch (e) { pctEl.textContent = '失败'; pctEl.style.color = 'var(--red)'; errToast(e); return; }
      }
      toast('上传完成');
      done();
    };
    input.addEventListener('change', () => go(input.files));
    const zone = h('div', { class: 'drop', onclick: () => input.click(),
      ondragover: (e) => { e.preventDefault(); zone.classList.add('over'); },
      ondragleave: () => zone.classList.remove('over'),
      ondrop: (e) => { e.preventDefault(); zone.classList.remove('over'); go(e.dataTransfer.files); } },
    '把 release 目录里的文件拖到这里，或点击选择', h('br'), h('span', { class: 'd', style: { fontSize: '11.5px' } }, `ShellDeck Setup ${r.version}.exe · .blockmap · portable.exe`));
    return h('div', { style: { marginTop: '8px' } }, zone, input, status);
  }

  async function newRelease(rels) {
    const ver = h('input', { class: 'inp mono', placeholder: '例如 0.21.0', autocomplete: 'off' });
    let channel = 'stable';
    const chSeg = h('span', { class: 'seg' });
    const paint = () => clear(chSeg, [['stable', '正式'], ['beta', '测试']].map(([k, l]) => h('button', { class: k === channel ? 'on' : '', onclick: () => { channel = k; paint(); } }, l)));
    paint();
    const notes = h('textarea', { class: 'inp', placeholder: '这个版本改了什么（可以之后再填）' });
    const latest = rels.filter((r) => r.channel === 'stable').sort((a, b) => cmpVer(b.version, a.version))[0];
    const created = await modal('新建版本', h('div', null,
      h('div', { class: 'sec', style: { marginTop: 0 } }, '版本号'), ver,
      latest && h('div', { class: 'hint' }, `正式渠道目前最高 ${latest.version}，和客户端 package.json 里的 version 保持一致`),
      h('div', { class: 'sec' }, '渠道'), chSeg,
      h('div', { class: 'sec' }, '更新说明'), notes,
      h('div', { class: 'hint' }, '建好后是草稿，在右侧上传文件、确认无误再发布。')),
    [{ label: '取消' }, { label: '创建草稿', kind: 'pri', act: async () => {
      const v = ver.value.trim();
      if (!VER.test(v)) throw new Error('版本号格式不对，例如 0.21.0 或 0.22.0-beta.1');
      if (channel === 'stable' && v.includes('-')) throw new Error('正式渠道的版本号不能带 -beta 这类后缀');
      return api('POST', '/api/v1/admin/releases', { version: v, channel, notes: notes.value });
    } }]);
    if (created) { relSel = created.id; relFilter = 'all'; toast(`已创建草稿 ${created.version}`); if (route() !== 'releases') location.hash = '#/releases'; else render(); }
  }
  // ------------------------------------------------------------ devices
  let devVer = '';
  async function devices(main) {
    const [d, s] = await Promise.all([api('GET', `/api/v1/admin/devices${devVer ? `?version=${encodeURIComponent(devVer)}` : ''}`), api('GET', '/api/v1/admin/stats?days=365')]);
    const versions = [...new Set(s.byVersion.map((x) => x.version))];
    const sel = h('select', { class: 'inp', style: { width: '180px' }, onchange: () => { devVer = sel.value; render(); } },
      h('option', { value: '' }, '全部版本'), versions.map((v) => h('option', { value: v, selected: v === devVer }, v)));
    const ago = (t) => { const m = (Date.now() - new Date(t)) / 60000; return m < 60 ? `${Math.max(1, Math.round(m))} 分钟前` : m < 1440 ? `${Math.round(m / 60)} 小时前` : `${Math.round(m / 1440)} 天前`; };
    clear(main,
      h('h2', null, '设备', h('span', { class: 'sub' }, `共 ${d.total} 台 · 只记录客户端生成的匿名 ID，不含电脑名、IP、用户名`)),
      h('div', { class: 'bar' }, sel, h('span', { class: 'grow' }), h('span', { class: 'd', style: { fontSize: '12px' } }, d.devices.length >= 200 ? '只显示最近活跃的 200 台' : '')),
      h('div', { class: 'tbl' },
        h('div', { class: 'tr dev th' }, h('div', null, '设备 ID'), h('div', null, '版本'), h('div', null, '渠道'), h('div', null, '类型'), h('div', null, '首次出现'), h('div', null, '最后检查更新')),
        d.devices.length ? d.devices.map((x) => h('div', { class: 'tr dev' },
          h('div', { class: 'mono', style: { fontSize: '12px', overflow: 'hidden', textOverflow: 'ellipsis' }, title: x.id }, x.id),
          h('div', { class: 'mono' }, x.version), h('div', null, h('span', { class: `ch ${x.channel}` }, CHANNEL[x.channel] ?? x.channel)),
          h('div', null, x.portable ? '便携版' : '安装版'), h('div', { class: 'd' }, when(x.firstSeen)), h('div', null, ago(x.lastSeen))))
          : h('div', { class: 'empty' }, '还没有设备检查过更新。')));
  }

  // ------------------------------------------------------------ users
  async function users(main) {
    const list = await api('GET', '/api/v1/admin/users');
    const add = async () => {
      const u = h('input', { class: 'inp mono', placeholder: '字母、数字、_ . -，3～32 位', autocomplete: 'off' });
      const dn = h('input', { class: 'inp', placeholder: '可选' });
      const p = h('input', { class: 'inp', type: 'password', autocomplete: 'new-password' });
      let role = 'member';
      const rs = h('span', { class: 'seg' });
      const paint = () => clear(rs, [['member', '成员'], ['admin', '管理员']].map(([k, l]) => h('button', { class: k === role ? 'on' : '', onclick: () => { role = k; paint(); } }, l)));
      paint();
      const ok = await modal('新建账号', h('div', null,
        h('div', { class: 'sec', style: { marginTop: 0 } }, '用户名'), u, h('div', { class: 'sec' }, '显示名'), dn,
        h('div', { class: 'sec' }, '初始密码'), p, h('div', { class: 'hint' }, '至少 10 位，包含字母、数字、符号中的两种'),
        h('div', { class: 'sec' }, '角色'), rs, h('div', { class: 'hint' }, '管理员：能进整个后台。成员：用来登录 PC 端；到「团队」页把他加进团队，按团队分配权限。')),
      [{ label: '取消' }, { label: '创建', kind: 'pri', act: () => api('POST', '/api/v1/admin/users', { username: u.value.trim(), displayName: dn.value.trim(), password: p.value, role }) }]);
      if (ok) { toast(`已创建 ${ok.username}`); render(); }
    };
    const act = async (u, body, msg) => { try { await api('PATCH', `/api/v1/admin/users/${u.id}`, body); toast(msg); render(); } catch (e) { errToast(e); } };
    const resetPw = async (u) => {
      const p = h('input', { class: 'inp', type: 'password', autocomplete: 'new-password' });
      const ok = await modal(`重置 ${u.username} 的密码`, h('div', null, p, h('div', { class: 'hint' }, '重置后该账号所有登录都会失效')),
        [{ label: '取消' }, { label: '重置', kind: 'pri', act: async () => { await api('PATCH', `/api/v1/admin/users/${u.id}`, { password: p.value }); return true; } }]);
      if (ok) { toast('密码已重置'); render(); }
    };
    clear(main,
      h('h2', null, '账号', h('span', { class: 'sub' }, `${list.length} 个账号`)),
      h('div', { class: 'bar' }, h('span', { class: 'grow' }), h('button', { class: 'btn pri', onclick: add }, '＋ 新建账号')),
      h('div', { class: 'tbl' },
        h('div', { class: 'tr usr th' }, h('div', null, '用户名'), h('div', null, '角色'), h('div', null, '状态'), h('div', null, '创建'), h('div', null, '最后登录'), h('div')),
        list.map((u) => h('div', { class: 'tr usr' },
          h('div', null, h('b', { style: { color: 'var(--hi)' } }, u.username), u.id === me.id && h('span', { class: 'd' }, '（我）'), u.displayName && h('div', { class: 'd', style: { fontSize: '11px' } }, u.displayName)),
          h('div', null, h('span', { class: `tag ${u.role === 'admin' ? 'admin' : ''}` }, u.role === 'admin' ? '管理员' : '成员')),
          h('div', null, u.disabled ? h('span', { class: 'tag off' }, '已停用') : '正常'),
          h('div', { class: 'd' }, when(u.createdAt)), h('div', null, when(u.lastLoginAt)),
          h('div', { class: 'row', style: { justifyContent: 'flex-end', gap: '6px' } },
            u.id !== me.id && h('button', { class: 'btn sm', onclick: () => resetPw(u) }, '重置密码'),
            u.id !== me.id && (u.disabled ? h('button', { class: 'btn sm', onclick: () => act(u, { disabled: false }, '已启用') }, '启用')
              : h('button', { class: 'btn sm dan', onclick: () => act(u, { disabled: true }, '已停用，登录会话已失效') }, '停用')))))));
  }

  // ------------------------------------------------------------ tokens
  async function tokens(main) {
    const list = await api('GET', '/api/v1/admin/tokens');
    const add = async () => {
      const n = h('input', { class: 'inp', placeholder: '比如 打包机、CI', autocomplete: 'off' });
      const t = await modal('新建发布令牌', h('div', null, h('div', { class: 'sec', style: { marginTop: 0 } }, '名称'), n,
        h('div', { class: 'hint' }, '发布令牌只能新建版本、上传文件和发布，不能管理账号、看统计。')),
      [{ label: '取消' }, { label: '创建', kind: 'pri', act: () => api('POST', '/api/v1/admin/tokens', { name: n.value.trim() }) }]);
      if (!t) return;
      await modal('令牌已创建', h('div', null,
        h('div', { class: 'warnbox' }, '⚠ 只显示这一次，关掉就看不到了，请现在复制保存'),
        h('div', { class: 'secret' }, t.token),
        h('div', { class: 'hint' }, '在打包的电脑上设为环境变量 SHELLDECK_TOKEN，再运行 node tools/publish.js')),
      [{ label: '复制', act: async () => { await navigator.clipboard.writeText(t.token); toast('已复制'); } }, { label: '我已保存', kind: 'pri', value: true }]);
      render();
    };
    const revoke = async (x) => {
      const ok = await modal(`吊销令牌「${x.name}」？`, '吊销后用这个令牌的发布脚本会立即失效，不能恢复。', [{ label: '取消' }, { label: '吊销', kind: 'dan solid', value: true }]);
      if (!ok) return;
      try { await api('DELETE', `/api/v1/admin/tokens/${x.id}`); toast('已吊销'); render(); } catch (e) { errToast(e); }
    };
    clear(main,
      h('h2', null, '发布令牌', h('span', { class: 'sub' }, '给发布脚本 / CI 用，服务器只保存令牌的哈希')),
      h('div', { class: 'bar' }, h('span', { class: 'grow' }), h('button', { class: 'btn pri', onclick: add }, '＋ 新建令牌')),
      h('div', { class: 'tbl' },
        h('div', { class: 'tr tok th' }, h('div', null, '名称'), h('div', null, '权限'), h('div', null, '创建'), h('div', null, '最后使用'), h('div', null, '状态'), h('div')),
        list.length ? list.map((x) => h('div', { class: 'tr tok' },
          h('div', null, h('b', { style: { color: 'var(--hi)' } }, x.name)), h('div', { class: 'd' }, (x.scopes || []).map((s) => (s === 'release:publish' ? '发布版本' : s)).join('、')),
          h('div', { class: 'd' }, when(x.createdAt)), h('div', null, x.lastUsed ? when(x.lastUsed) : h('span', { class: 'd' }, '没用过')),
          h('div', null, x.revokedAt ? h('span', { class: 'tag off' }, '已吊销') : '有效'),
          h('div', { style: { textAlign: 'right' } }, !x.revokedAt && h('button', { class: 'btn sm dan', onclick: () => revoke(x) }, '吊销'))))
          : h('div', { class: 'empty' }, '还没有发布令牌')));
  }

  // ------------------------------------------------------------ packages (工具包)
  // design/v40-pkgs.html 图 4 / 图 5. Files go up in chunks (server tells the chunk size) so a
  // multi-GB package survives a dropped connection: re-adding the same version resumes.
  const PKG_CAT = { pc: '电脑上用', server: '服务器上用', link: '外部链接' };
  const PKG_ARCH = { win: 'Windows', x86_64: 'x86_64', aarch64: 'aarch64' };
  const gsize = (n) => (n >= 1073741824 ? `${(n / 1073741824).toFixed(1)} GB` : size(n));
  let pkgFilter = 'all';
  async function packages(main) {
    const data = await api('GET', '/api/v1/admin/packages');
    const teamName = (id) => data.teams.find((t) => t.id === id)?.name ?? '（已删除的团队）';
    const latest = (p) => p.versions.find((v) => v.status === 'ready');
    const list = data.packages.filter((p) => pkgFilter === 'all' ? !p.withdrawn : pkgFilter === 'off' ? p.withdrawn : p.category === pkgFilter && !p.withdrawn);

    /** Edit fields (name, category, description, archs, visibility, post command). */
    const fieldsForm = (p) => {
      const st = { name: p?.name ?? '', category: p?.category ?? 'pc', description: p?.description ?? '', archs: new Set(p?.archs ?? ['win']), url: p?.url ?? '', postCmd: p?.postCmd ?? '', teamIds: new Set(p?.teamIds ?? []), scoped: !!(p?.teamIds && p.teamIds.length) };
      const box = h('div');
      const draw = () => {
        const seg = (opts, cur, set) => h('div', { class: 'seg' }, opts.map(([k, l]) => h('button', { type: 'button', class: cur === k ? 'on' : '', onclick: () => { set(k); draw(); } }, l)));
        const chip = (on, label, toggle) => h('button', { type: 'button', class: on ? 'on' : '', onclick: () => { toggle(); draw(); } }, label);
        clear(box,
          h('div', { class: 'sec', style: { marginTop: 0 } }, '名称 *'), h('input', { class: 'inp', value: st.name, maxlength: 80, placeholder: '如 Wireshark、AISS 2.3.0 安装包', oninput: (e) => (st.name = e.target.value) }),
          h('div', { class: 'sec' }, '分类'), seg([['pc', '电脑上用'], ['server', '服务器上用'], ['link', '外部链接']], st.category, (v) => (st.category = v)),
          h('div', { class: 'sec' }, '说明'), h('input', { class: 'inp', value: st.description, maxlength: 500, placeholder: '一句话说明用途，客户端列表里显示', oninput: (e) => (st.description = e.target.value) }),
          st.category === 'link'
            ? [h('div', { class: 'sec' }, '链接地址 *'), h('input', { class: 'inp mono', value: st.url, placeholder: 'https://…', oninput: (e) => (st.url = e.target.value) })]
            : [h('div', { class: 'sec' }, '适用系统'), h('div', { class: 'chips' }, Object.entries(PKG_ARCH).map(([k, l]) => chip(st.archs.has(k), l, () => (st.archs.has(k) ? st.archs.delete(k) : st.archs.add(k)))))],
          st.category === 'server' && [h('div', { class: 'sec' }, '传到服务器后建议的命令（可选）'),
            h('input', { class: 'inp mono', value: st.postCmd, placeholder: '如 cd {dir} && tar -xzf {file}', oninput: (e) => (st.postCmd = e.target.value) }),
            h('div', { class: 'hint' }, '{dir} = 上传到的目录，{file} = 文件名。客户端「传到服务器」时作为可勾选项，默认不执行，执行前会显示完整命令。')],
          h('div', { class: 'sec' }, '可见范围'), seg([['all', '所有登录用户'], ['team', '指定团队']], st.scoped ? 'team' : 'all', (v) => (st.scoped = v === 'team')),
          st.scoped && (data.teams.length
            ? h('div', { class: 'chips' }, data.teams.map((t) => chip(st.teamIds.has(t.id), t.name, () => (st.teamIds.has(t.id) ? st.teamIds.delete(t.id) : st.teamIds.add(t.id)))))
            : h('div', { class: 'hint' }, '还没有团队，先在「团队」里建一个')),
          h('div', { class: 'warnbox', style: { marginTop: '14px' } }, '⚠ 只放开源、免费或公司自有的软件。Xshell、Navicat、Windows 镜像这类商业软件不要放。'));
      };
      draw();
      const read = () => {
        if (!st.name.trim()) throw new Error('请填写名称');
        if (st.scoped && !st.teamIds.size) throw new Error('选了「指定团队」就要至少选一个团队');
        return { name: st.name.trim(), category: st.category, description: st.description.trim(), archs: st.category === 'link' ? [] : [...st.archs], url: st.category === 'link' ? st.url.trim() : null, postCmd: st.category === 'server' ? st.postCmd.trim() || null : null, teamIds: st.scoped ? [...st.teamIds] : null };
      };
      return { box, read };
    };

    const create = async () => {
      const f = fieldsForm(null);
      const p = await modal('新建工具包', f.box, [{ label: '取消' }, { label: '创建', kind: 'pri', act: () => api('POST', '/api/v1/admin/packages', f.read()) }]);
      if (!p) return;
      toast(`已创建「${p.name}」`);
      if (p.category !== 'link') await uploadVersion(p); else render();
    };
    const edit = async (p) => {
      const f = fieldsForm(p);
      const r = await modal(`编辑「${p.name}」`, f.box, [{ label: '取消' }, { label: '保存', kind: 'pri', act: () => api('PATCH', `/api/v1/admin/packages/${p.id}`, f.read()) }]);
      if (r) { toast('已保存'); render(); }
    };
    const setOff = async (p, off) => {
      try { await api('PATCH', `/api/v1/admin/packages/${p.id}`, { withdrawn: off }); toast(off ? '已下架，客户端看不到了' : '已重新上架'); render(); } catch (e) { errToast(e); }
    };
    const del = async (p) => {
      const ok = await modal(`删除「${p.name}」？`, `会删除它的全部 ${p.versions.length} 个版本和文件，不能恢复。只是暂时不想让人下载的话，用「下架」。`, [{ label: '取消' }, { label: '删除', kind: 'dan solid', value: true }]);
      if (!ok) return;
      try { await api('DELETE', `/api/v1/admin/packages/${p.id}`); toast('已删除'); render(); } catch (e) { errToast(e); }
    };

    /** Pick a file, create (or resume) the version, send chunks, finish. */
    const uploadVersion = async (p) => {
      let file = null;
      const prev = latest(p);
      const ver = h('input', { class: 'inp mono', placeholder: prev ? `上一个是 ${prev.version}` : '如 4.4.2', maxlength: 40 });
      const fileLine = h('div', { class: 'd' }, '还没选文件');
      const pick = h('input', { type: 'file', style: { display: 'none' }, onchange: (e) => setFile(e.target.files[0]) });
      const bar = h('b', { style: { width: '0%' } });
      const prog = h('div', { style: { display: 'none', marginTop: '10px' } }, h('div', { class: 'd', style: { display: 'flex' } }, h('span', { class: 'pl' }), h('span', { class: 'pr', style: { marginLeft: 'auto' } })), h('div', { class: 'prog' }, bar));
      const setFile = (f) => {
        if (!f) return;
        if (f.size > data.maxBytes) { toast(`文件太大（${gsize(f.size)}），最大 ${gsize(data.maxBytes)}`, 'err'); return; }
        file = f;
        fileLine.textContent = `${f.name} · ${gsize(f.size)}`;
        if (!ver.value) { const m = /(\d+(?:\.\d+)+)/.exec(f.name); if (m) ver.value = m[1]; }
      };
      const drop = h('div', { class: 'drop', onclick: () => pick.click(),
        ondragover: (e) => { e.preventDefault(); drop.classList.add('over'); }, ondragleave: () => drop.classList.remove('over'),
        ondrop: (e) => { e.preventDefault(); drop.classList.remove('over'); setFile(e.dataTransfer.files[0]); } },
        h('b', null, '把文件拖到这里'), '，或点击选择', h('br'), h('span', { class: 'd' }, `最大 ${gsize(data.maxBytes)} · 分片上传，断了可以接着传`), fileLine, pick);
      let cancelled = false;
      const done = await modal(`上传「${p.name}」的新版本`, h('div', null,
        drop, h('div', { class: 'sec' }, '版本号 *'), ver,
        h('div', { class: 'hint' }, '旧版本保留，客户端会提示「有新版本」。同一个版本号传到一半断了，重新选同一个文件、填同一个版本号就会接着传。'), prog),
      [{ label: '取消', act: () => { cancelled = true; return false; } }, { label: '开始上传', kind: 'pri', act: async () => {
        if (!file) throw new Error('请先选择文件');
        if (!ver.value.trim()) throw new Error('请填写版本号');
        const v = await api('POST', `/api/v1/admin/packages/${p.id}/versions`, { version: ver.value.trim(), fileName: file.name, size: file.size });
        const chunk = (v.chunkMb || data.chunkMb) * 1048576;
        prog.style.display = '';
        let off = v.received;
        const t0 = Date.now(), start = off;
        while (off < file.size) {
          if (cancelled) throw new Error('已取消，下次选同一个文件和版本号会接着传');
          const end = Math.min(off + chunk, file.size);
          let tries = 0;
          for (;;) {
            try {
              const r = await upload(`/api/v1/admin/package-versions/${v.id}/chunk?offset=${off}`, file.slice(off, end), (fr) => {
                const now = off + fr * (end - off), sec = (Date.now() - t0) / 1000 || 1;
                bar.style.width = `${(now / file.size) * 100}%`;
                prog.querySelector('.pl').textContent = `${gsize(now)} / ${gsize(file.size)} · ${Math.floor((now / file.size) * 100)}%`;
                prog.querySelector('.pr').textContent = `${((now - start) / 1048576 / sec).toFixed(1)} MB/s`;
              });
              off = r.received;
              break;
            } catch (e) {
              // Server says it already has a different amount: continue from there.
              const m = /已有 (\d+) 字节/.exec(e.message);
              if (e.code === 'offset' && m) { off = Number(m[1]); break; }
              if (++tries >= 3) throw new Error(`${e.message}（已传 ${gsize(off)}，重新上传同一个文件会接着传）`);
              await new Promise((r) => setTimeout(r, 1500 * tries));
            }
          }
        }
        prog.querySelector('.pl').textContent = '服务器正在计算校验值…';
        return api('POST', `/api/v1/admin/package-versions/${v.id}/finish`, {});
      } }]);
      if (done?.status === 'ready') toast(`已上传 ${p.name}，SHA-256 ${done.sha256.slice(0, 12)}…`);
      render();
    };
    const verAct = async (p, v, act) => {
      try {
        if (act === 'del') {
          const ok = await modal(`删除 ${p.name} ${v.version}？`, '文件会从服务器删除，不能恢复。', [{ label: '取消' }, { label: '删除', kind: 'dan solid', value: true }]);
          if (!ok) return;
          await api('DELETE', `/api/v1/admin/package-versions/${v.id}`);
        } else await api('PATCH', `/api/v1/admin/package-versions/${v.id}`, { status: act });
        render();
      } catch (e) { errToast(e); }
    };
    const versions = async (p) => {
      await modal(`${p.name} · 全部版本`, h('div', { class: 'tbl' },
        h('div', { class: 'tr pkv th' }, h('div', null, '版本'), h('div', null, '文件'), h('div', null, '大小'), h('div', null, '状态'), h('div', null, '上传时间'), h('div')),
        p.versions.length ? p.versions.map((v) => h('div', { class: 'tr pkv' },
          h('div', { class: 'mono' }, v.version), h('div', { class: 'd mono', title: v.sha256 ? `SHA-256 ${v.sha256}` : '' }, v.fileName),
          h('div', null, v.status === 'uploading' ? `${gsize(v.received)} / ${gsize(v.size)}` : gsize(v.size)),
          h('div', null, v.status === 'ready' ? '可下载' : v.status === 'withdrawn' ? h('span', { class: 'tag off' }, '已下架') : h('span', { class: 'tag' }, '未传完')),
          h('div', { class: 'd' }, when(v.createdAt)),
          h('div', { style: { textAlign: 'right', display: 'flex', gap: '6px', justifyContent: 'flex-end' } },
            v.status === 'ready' && h('button', { class: 'btn sm', onclick: () => verAct(p, v, 'withdrawn') }, '下架'),
            v.status === 'withdrawn' && h('button', { class: 'btn sm', onclick: () => verAct(p, v, 'ready') }, '恢复'),
            h('button', { class: 'btn sm dan', onclick: () => verAct(p, v, 'del') }, '删除'))))
          : h('div', { class: 'empty' }, '还没有版本')), [{ label: '关闭', value: true }]);
    };

    const n = (k) => data.packages.filter((p) => (k === 'off' ? p.withdrawn : !p.withdrawn && p.category === k)).length;
    clear(main,
      h('h2', null, '工具包', h('span', { class: 'sub' }, '客户端「工具箱 → 软件下载」里看到的内容 · 登录后才能下载')),
      h('div', { class: 'kpis' },
        h('div', { class: 'kpi' }, h('div', { class: 'l' }, '工具包'), h('div', { class: 'v' }, data.stats.packages), h('div', { class: 'dd' }, `${data.stats.files} 个文件 · ${data.stats.links} 个链接`)),
        h('div', { class: 'kpi' }, h('div', { class: 'l' }, '占用空间'), h('div', { class: 'v' }, gsize(data.stats.bytes))),
        h('div', { class: 'kpi' }, h('div', { class: 'l' }, '近 30 天下载'), h('div', { class: 'v' }, data.stats.monthDownloads, h('small', null, '次'))),
        h('div', { class: 'kpi' }, h('div', { class: 'l' }, '近 30 天下载的设备'), h('div', { class: 'v' }, data.stats.monthDevices, h('small', null, '台')))),
      h('div', { class: 'bar' },
        h('div', { class: 'seg' }, [['all', `全部 ${data.packages.filter((p) => !p.withdrawn).length}`], ['pc', `电脑上用 ${n('pc')}`], ['server', `服务器上用 ${n('server')}`], ['link', `外部链接 ${n('link')}`], ['off', `已下架 ${n('off')}`]]
          .map(([k, l]) => h('button', { class: pkgFilter === k ? 'on' : '', onclick: () => { pkgFilter = k; render(); } }, l))),
        h('span', { class: 'grow' }),
        h('button', { class: 'btn pri', onclick: create }, '＋ 新建工具包')),
      h('div', { class: 'tbl' },
        h('div', { class: 'tr pkg th' }, h('div', null, '名称'), h('div', null, '分类'), h('div', null, '最新版本'), h('div', null, '大小'), h('div', null, '适用系统'), h('div', null, '可见范围'), h('div', null, '下载'), h('div', null, '更新'), h('div')),
        list.length ? list.map((p) => {
          const v = latest(p), pend = p.versions.find((x) => x.status === 'uploading');
          return h('div', { class: 'tr pkg' },
            h('div', null, h('b', { style: { color: 'var(--hi)' } }, p.name), h('div', { class: 'd', style: { fontSize: '11px' } }, p.description || (p.url ?? ''))),
            h('div', null, PKG_CAT[p.category]),
            h('div', { class: 'mono' }, p.category === 'link' ? '—' : v ? v.version : h('span', { class: 'tag' }, pend ? '未传完' : '没有版本')),
            h('div', null, v ? gsize(v.size) : '—'),
            h('div', null, p.category === 'link' ? h('span', { class: 'tag' }, '链接') : p.archs.map((a) => h('span', { class: 'tag', style: { marginRight: '4px' } }, PKG_ARCH[a]))),
            h('div', null, p.teamIds ? h('span', { class: 'tag admin' }, p.teamIds.map(teamName).join('、')) : h('span', { class: 'd' }, '所有登录用户')),
            h('div', null, p.downloads),
            h('div', { class: 'd' }, when(p.updatedAt)),
            h('div', { style: { display: 'flex', gap: '6px', justifyContent: 'flex-end' } },
              h('button', { class: 'btn sm', onclick: () => edit(p) }, '编辑'),
              p.category !== 'link' && h('button', { class: 'btn sm', onclick: () => uploadVersion(p) }, pend ? '续传' : '新版本'),
              p.category !== 'link' && h('button', { class: 'btn sm', onclick: () => versions(p) }, `版本 ${p.versions.length}`),
              p.withdrawn ? h('button', { class: 'btn sm', onclick: () => setOff(p, false) }, '上架') : h('button', { class: 'btn sm', onclick: () => setOff(p, true) }, '下架'),
              h('button', { class: 'btn sm dan', onclick: () => del(p) }, '删除')));
        }) : h('div', { class: 'empty' }, pkgFilter === 'off' ? '没有下架的工具包' : '还没有工具包。点「＋ 新建工具包」，或用命令行 node tools/pkg-upload.js 上传')));
  }

  // ------------------------------------------------------------ audit
  async function audit(main) {
    const list = await api('GET', '/api/v1/admin/audit?limit=300');
    clear(main,
      h('h2', null, '操作日志', h('span', { class: 'sub' }, '最近 300 条 · 登录、发布、改版本、改账号都会记录，不记录密码')),
      h('div', { class: 'tbl', style: { marginTop: '14px' } },
        h('div', { class: 'tr aud th' }, h('div', null, '时间'), h('div', null, '谁'), h('div', null, '操作'), h('div', null, '对象 / 详情'), h('div', null, 'IP')),
        list.length ? list.map((a) => h('div', { class: 'tr aud' },
          h('div', { class: 'mono d' }, new Date(a.at).toLocaleString('zh-CN', { hour12: false })),
          h('div', null, a.actor || h('span', { class: 'd' }, '未登录')),
          h('div', { style: { color: a.action === 'login.fail' ? 'var(--red)' : '' } }, ACTION[a.action] ?? a.action),
          h('div', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: JSON.stringify(a.detail) }, a.target, auditDetail(a, false) && h('span', { class: 'd' }, ` · ${auditDetail(a, false)}`)),
          h('div', { class: 'mono d' }, a.ip)))
          : h('div', { class: 'empty' }, '暂无记录')));
  }

  // ------------------------------------------------------------ teams (design/v28-team3.html)
  const ROLE = { admin: '团队管理员', editor: '可编辑', viewer: '只读' };
  const ROLE_HINT = {
    viewer: '能看、能下载团队项目。下载下来是只读的，本地改了不能传回去。',
    editor: '在只读基础上，能把自己改的同步回团队。',
    admin: '能编辑；还能在后台管这个团队的成员和项目。上传和导出自动开通。',
  };
  const TEAM_ACTION = {
    'team.create': '创建了团队', 'team.rename': '改了团队名', 'team.archive': '停用了团队', 'team.restore': '恢复了团队',
    'member.add': '添加成员', 'member.update': '改了权限', 'member.remove': '移出成员',
    'project.share': '上传了项目', 'project.sync': '同步了改动', 'project.export': '导出离线包',
    'project.archive': '下架了项目', 'project.restore': '重新上架', 'project.delete': '移到回收站', 'project.undelete': '从回收站恢复', 'project.purge': '彻底删除',
  };
  const ACCESS = { download: '下载', sync: '同步时取到', export: '导出离线包' };
  const roleSeg = (cur, set) => {
    const el = h('span', { class: 'seg' });
    const paint = () => clear(el, ['viewer', 'editor', 'admin'].map((k) => h('button', { class: k === cur() ? 'on' : '', onclick: () => { set(k); paint(); } }, ROLE[k])));
    paint();
    return el;
  };
  /** Checkbox row whose enabled state follows the role (viewer can't upload; admin has both). */
  const flagBox = (label, hint, get, set, lockedBy) => {
    const box = h('input', { type: 'checkbox' });
    const why = h('span', { class: 'd', style: { fontSize: '11px' } });
    const row = h('label', { class: 'tm-flag' }, box, h('span', null, label), h('span', { class: 'd', style: { fontSize: '11.5px' } }, hint), why);
    const sync = () => { const l = lockedBy(); box.disabled = !!l; box.checked = l === '自带' ? true : l ? false : get(); why.textContent = l ? `（${l}）` : ''; row.classList.toggle('off', !!l && l !== '自带'); };
    box.addEventListener('change', () => set(box.checked));
    sync();
    return { row, sync };
  };
  const teamTab = { id: null, tab: 'members' };

  async function teams(main) {
    const parts = location.hash.replace(/^#\/?/, '').split('/');
    if (parts[1]) return teamDetail(main, parts[1]);
    const r = await api('GET', '/api/v1/admin/teams');
    const add = async () => {
      const n = h('input', { class: 'inp', placeholder: '比如 交付一部', maxlength: 64 });
      const ok = await modal('新建团队', h('div', null, h('div', { class: 'sec', style: { marginTop: 0 } }, '团队名称'), n,
        h('div', { class: 'hint' }, '建好后在团队里添加成员。成员用自己的账号登录 PC 端就能看到团队项目，不需要邀请码，也不需要团队密码。')),
      [{ label: '取消' }, { label: '创建', kind: 'pri', act: () => api('POST', '/api/v1/admin/teams', { name: n.value.trim() }) }]);
      if (ok) { toast(`已创建 ${ok.name}`); location.hash = `#/teams/${ok.id}`; }
    };
    clear(main,
      h('h2', null, '团队', h('span', { class: 'sub' }, r.canCreate ? `${r.teams.length} 个团队` : '你管理的团队')),
      h('div', { class: 'bar' }, h('span', { class: 'grow' }), r.canCreate && h('button', { class: 'btn pri', onclick: add }, '＋ 新建团队')),
      h('div', { class: 'tbl' },
        h('div', { class: 'tr tm-list th' }, h('div', null, '团队'), h('div', null, '成员'), h('div', null, '项目'), h('div', null, '团队管理员'), h('div', null, '创建时间')),
        r.teams.length ? r.teams.map((t) => h('div', { class: `tr tm-list click ${t.archived ? 'tm-arch' : ''}`, onclick: () => { location.hash = `#/teams/${t.id}`; } },
          h('div', null, h('b', { style: { color: 'var(--hi)' } }, t.name), t.archived && h('span', { class: 'tag off', style: { marginLeft: '8px' } }, '已停用')),
          h('div', null, String(t.members)), h('div', null, String(t.projects)),
          h('div', { class: 'd' }, t.admins || '— 还没有'), h('div', { class: 'd' }, when(t.createdAt))))
          : h('div', { class: 'empty' }, '还没有团队。', h('br'), '点右上角「新建团队」，然后把账号加进去。')));
  }

  async function teamDetail(main, id) {
    if (teamTab.id !== id) { teamTab.id = id; teamTab.tab = 'members'; }
    const t = await api('GET', `/api/v1/admin/teams/${id}`);
    const body = h('div');
    const tabs = h('div', { class: 'tm-tabs' }, [['members', '成员与权限'], ['projects', '团队项目'], ['log', '团队日志']].map(([k, l]) =>
      h('span', { class: k === teamTab.tab ? 'on' : '', onclick: () => { teamTab.tab = k; render(); } }, l,
        k === 'members' ? h('small', null, ` ${t.members.length}`) : k === 'projects' ? h('small', null, ` ${t.projects.filter((p) => !p.archived).length}`) : '')));
    const rename = async () => {
      const n = h('input', { class: 'inp', value: t.name, maxlength: 64 });
      const ok = await modal('团队改名', n, [{ label: '取消' }, { label: '保存', kind: 'pri', act: () => api('PATCH', `/api/v1/admin/teams/${id}`, { name: n.value.trim() }) }]);
      if (ok) { toast('已改名'); render(); }
    };
    const archive = async () => {
      const ok = await modal(t.archived ? `恢复「${t.name}」？` : `停用「${t.name}」？`, h('div', null, t.archived ? '恢复后成员又能看到和同步这个团队的项目。' : '停用后成员在 PC 端看不到这个团队，也不能下载和同步；数据都保留，随时可以恢复。'),
        [{ label: '取消' }, { label: t.archived ? '恢复' : '停用', kind: t.archived ? 'pri' : 'dan', value: true }]);
      if (!ok) return;
      try { await api('PATCH', `/api/v1/admin/teams/${id}`, { archived: !t.archived }); toast(t.archived ? '已恢复' : '已停用'); render(); } catch (e) { errToast(e); }
    };
    const del = async () => {
      const n = h('input', { class: 'inp', placeholder: t.name });
      const ok = await modal(`删除团队「${t.name}」`, h('div', null,
        h('div', { class: 'tm-warn' }, `团队里的 ${t.projects.length} 个项目和里面所有的密码都会从服务器上删除，不能恢复。成员电脑上已经下载的不受影响。`),
        h('div', { class: 'sec' }, '输入团队名称确认'), n),
      [{ label: '取消' }, { label: '删除', kind: 'dan solid', act: () => api('DELETE', `/api/v1/admin/teams/${id}`, { confirm: n.value.trim() }) }]);
      if (ok) { toast('已删除'); location.hash = '#/teams'; }
    };
    clear(main,
      h('div', { class: 'tm-crumb' }, h('a', { href: '#/teams' }, '团队'), ' / '),
      h('h2', null, t.name, t.archived && h('span', { class: 'tag off', style: { marginLeft: '10px', verticalAlign: 'middle' } }, '已停用'),
        h('span', { class: 'sub' }, `${t.members.length} 个成员 · ${t.projects.filter((p) => !p.archived).length} 个项目`)),
      !t.secretKey && h('div', { class: 'tm-warn', style: { marginTop: '12px' } }, '⚠ 服务器没有配置 SECRET_KEY：带密码的项目没法上传和下载。请在 deploy/.env 里设置（openssl rand -base64 32），并和数据库分开备份。'),
      h('div', { class: 'bar' }, tabs, h('span', { class: 'grow' }),
        h('button', { class: 'btn', onclick: rename }, '改名'),
        t.sysAdmin && h('button', { class: 'btn', onclick: archive }, t.archived ? '恢复' : '停用'),
        t.sysAdmin && h('button', { class: 'btn dan', onclick: del }, '删除'),
        teamTab.tab === 'members' && h('button', { class: 'btn pri', onclick: () => addMember(t) }, '＋ 添加成员')),
      body);
    if (teamTab.tab === 'members') membersTab(body, t);
    else if (teamTab.tab === 'projects') projectsTab(body, t);
    else await logTab(body, t);
  }

  function membersTab(body, t) {
    const legend = h('div', { class: 'tm-legend' }, ['viewer', 'editor', 'admin'].map((k) => h('div', null, h('b', null, ROLE[k]), ROLE_HINT[k])));
    const save = async (m, patch) => {
      try { const r = await api('PATCH', `/api/v1/admin/teams/${t.id}/members/${m.id}`, patch); Object.assign(m, r); toast('已保存，对方下次刷新就按新权限'); render(); }
      catch (e) { errToast(e); render(); }
    };
    const remove = async (m) => {
      const ok = await modal(`把 ${m.displayName || m.username} 移出「${t.name}」？`, h('div', null,
        '移出后他不能再下载和同步这个团队的项目。', h('br'),
        h('span', { class: 'd' }, '他电脑上已经下载的团队项目会在下次登录时被锁住。如果他一直不联网就收不到通知，这时要彻底切断，只能去改那些服务器上的密码。')),
      [{ label: '取消' }, { label: '移出', kind: 'dan', value: true }]);
      if (!ok) return;
      try {
        const r = await api('DELETE', `/api/v1/admin/teams/${t.id}/members/${m.id}`);
        toast(r.hadSecrets ? '已移出。他之前下载过带密码的项目，必要时请改密码' : '已移出', r.hadSecrets ? 'warn' : 'ok');
        render();
      } catch (e) { errToast(e); }
    };
    const check = (on, disabled, why, onchange) => h('label', { class: `tm-ck ${disabled ? 'dis' : ''}`, title: why || '' },
      h('input', { type: 'checkbox', checked: on, disabled, onchange: (e) => onchange(e.target.checked) }), why && h('small', null, why));
    clear(body, legend,
      h('div', { class: 'tbl' },
        h('div', { class: 'tr tm-mem th' }, h('div', null, '成员'), h('div', null, '角色'), h('div', null, '上传新项目'), h('div', null, '导出离线包'), h('div', null, '最后同步'), h('div')),
        t.members.length ? t.members.map((m) => {
          const role = h('select', { class: 'inp tm-sel', onchange: (e) => save(m, { role: e.target.value }) },
            ['viewer', 'editor', 'admin'].map((k) => h('option', { value: k, selected: k === m.role }, ROLE[k])));
          role.value = m.role;
          return h('div', { class: 'tr tm-mem' },
            h('div', { class: 'tm-who' }, h('span', { class: 'av' }, (m.displayName || m.username).slice(0, 1).toUpperCase()),
              h('span', null, h('b', null, m.displayName || m.username), h('small', null, m.username, m.disabled ? ' · 账号已停用' : ''))),
            h('div', null, role),
            h('div', null, m.role === 'admin' ? check(true, true, '自带', () => {}) : m.role === 'viewer' ? check(false, true, '只读不可', () => {}) : check(m.canUpload, false, '', (v) => save(m, { canUpload: v }))),
            h('div', null, m.role === 'admin' ? check(true, true, '自带', () => {}) : check(m.canExport, false, '', (v) => save(m, { canExport: v }))),
            h('div', { class: 'd' }, m.lastSync ? when(m.lastSync) : '从未'),
            h('div', { style: { textAlign: 'right' } }, h('button', { class: 'btn sm dan', onclick: () => remove(m) }, '移出')));
        }) : h('div', { class: 'empty' }, '还没有成员。点右上角「添加成员」。')),
      h('div', { class: 'tm-note' }, '改动立即生效：对方下次同步或刷新就按新权限走。「导出离线包」只管团队项目；成员自己建的项目导出不受影响。'));
  }

  async function addMember(t) {
    const all = await api('GET', '/api/v1/admin/accounts');
    const inTeam = new Set(t.members.map((m) => m.id));
    const free = all.filter((u) => !inTeam.has(u.id));
    if (!free.length) return toast('所有账号都已经在这个团队里了。要加新人，先到「账号」页创建账号', 'warn');
    let role = 'viewer', canUpload = false, canExport = false, pick = null;
    const search = h('input', { class: 'inp', placeholder: '⌕ 搜姓名或用户名' });
    const list = h('div', { class: 'tm-pick' });
    const drawList = () => {
      const q = search.value.trim().toLowerCase();
      const shown = free.filter((u) => !q || `${u.username} ${u.displayName ?? ''}`.toLowerCase().includes(q)).slice(0, 50);
      clear(list, shown.length ? shown.map((u) => h('div', { class: pick === u.id ? 'on' : '', onclick: () => { pick = u.id; drawList(); } },
        h('b', null, u.displayName || u.username), h('span', { class: 'd mono' }, ` ${u.username}`))) : h('div', { class: 'd', style: { padding: '8px 10px' } }, '没有匹配的账号'));
    };
    search.addEventListener('input', drawList);
    drawList();
    const up = flagBox('上传新项目到团队', '', () => canUpload, (v) => { canUpload = v; }, () => (role === 'admin' ? '自带' : role === 'viewer' ? '需要「可编辑」以上' : ''));
    const ex = flagBox('导出离线包', '带去客户现场用', () => canExport, (v) => { canExport = v; }, () => (role === 'admin' ? '自带' : ''));
    const hint = h('div', { class: 'hint' }, ROLE_HINT[role]);
    const seg = roleSeg(() => role, (v) => { role = v; up.sync(); ex.sync(); hint.textContent = ROLE_HINT[v]; });
    const ok = await modal(`添加成员到「${t.name}」`, h('div', null,
      h('div', { class: 'sec', style: { marginTop: 0 } }, '选择账号', h('span', { class: 'd', style: { fontWeight: 400, marginLeft: '6px' } }, '（在「账号」页创建的）')), search, list,
      h('div', { class: 'sec' }, '角色'), seg, hint,
      h('div', { class: 'sec' }, '额外权限'), up.row, ex.row),
    [{ label: '取消' }, { label: '添加', kind: 'pri', act: async () => {
      if (!pick) throw new Error('请先选一个账号');
      return api('POST', `/api/v1/admin/teams/${t.id}/members`, { userId: pick, role, canUpload, canExport });
    } }]);
    if (ok) { toast('已添加。对方登录 PC 端后就能看到团队项目'); render(); }
  }

  function projectsTab(body, t) {
    const live = t.projects.filter((p) => !p.deletedAt);
    const bin = t.projects.filter((p) => p.deletedAt);
    const toggle = async (p) => {
      try { await api('PATCH', `/api/v1/admin/teams/${t.id}/projects/${p.id}`, { archived: !p.archived }); toast(p.archived ? '已重新上架' : '已下架，成员看不到了'); render(); } catch (e) { errToast(e); }
    };
    const confirmCode = (p, title, warn, label, call) => async () => {
      const n = h('input', { class: 'inp mono', placeholder: p.code });
      const ok = await modal(title, h('div', null, h('div', { class: 'tm-warn' }, warn), h('div', { class: 'sec' }, '输入项目编号确认'), n),
        [{ label: '取消' }, { label, kind: 'dan solid', act: () => call(n.value.trim()) }]);
      return ok;
    };
    const del = async (p) => {
      const ok = await confirmCode(p, `删除项目「${p.name}」`,
        `项目会移到下面的「回收站」，成员马上看不到、不能下载；数据和密码都还在，管理员可以随时恢复。成员电脑上已经下载的副本，可以自己选「重新上传到团队」或「转为我的项目」。`,
        '移到回收站', (c) => api('DELETE', `/api/v1/admin/teams/${t.id}/projects/${p.id}`, { confirm: c }))();
      if (ok) { toast('已移到回收站，可以在下面恢复'); render(); }
    };
    const restore = async (p) => {
      try { await api('POST', `/api/v1/admin/teams/${t.id}/projects/${p.id}/restore`); toast(`已恢复「${p.name}」，成员刷新后就能看到`); render(); } catch (e) { errToast(e); }
    };
    const purge = async (p) => {
      const ok = await confirmCode(p, `彻底删除「${p.name}」`,
        `服务器上的这个项目（${p.conns} 个连接、${p.secrets} 个密码）会永久删除，不能恢复。成员电脑上已经下载的副本不受影响。`,
        '彻底删除', (c) => api('POST', `/api/v1/admin/teams/${t.id}/projects/${p.id}/purge`, { confirm: c }))();
      if (ok) { toast('已彻底删除'); render(); }
    };
    const head = (last) => h('div', { class: 'tr tm-prj th' }, h('div', null, '项目'), h('div', null, '编号'), h('div', null, '连接 / 密码'), h('div', null, '最后修改'), h('div', null, last), h('div'));
    const cell = (p) => [
      h('div', { class: 'mono', style: { fontSize: '11.5px' } }, p.code),
      h('div', null, `${p.conns} / ${p.secrets}`),
      h('div', { class: 'd' }, `${when(p.updatedAt)}${p.updatedBy ? ` · ${p.updatedBy}` : ''}`)];
    clear(body,
      h('div', { class: 'tbl' }, head('谁上传的'),
        live.length ? live.map((p) => h('div', { class: `tr tm-prj ${p.archived ? 'tm-arch' : ''}` },
          h('div', null, h('b', { style: { color: 'var(--hi)' } }, p.name), p.archived && h('span', { class: 'tag off', style: { marginLeft: '8px' } }, '已下架')),
          ...cell(p),
          h('div', { class: 'd' }, p.sharedBy ? `${p.sharedBy} · ${when(p.sharedAt)}` : '—'),
          h('div', { class: 'tm-acts2' },
            h('button', { class: 'btn sm', onclick: () => toggle(p) }, p.archived ? '上架' : '下架'),
            h('button', { class: 'btn sm dan', onclick: () => del(p) }, '删除'))))
          : h('div', { class: 'empty' }, '团队里还没有项目。', h('br'), '有「上传新项目」权限的成员在 PC 端项目上右键「上传到团队」。')),
      bin.length > 0 && [
        h('div', { class: 'sec tm-binh' }, `回收站 · ${bin.length} 个`, h('span', { class: 'd' }, '删除的项目先放在这里，成员看不到。可以恢复，也可以彻底删除')),
        h('div', { class: 'tbl tm-bin' }, head('谁删除的'),
          bin.map((p) => h('div', { class: 'tr tm-prj' },
            h('div', null, h('b', null, p.name), h('span', { class: 'tag off', style: { marginLeft: '8px' } }, '已删除')),
            ...cell(p),
            h('div', { class: 'd' }, `${p.deletedBy ?? '—'} · ${when(p.deletedAt)}`),
            h('div', { class: 'tm-acts2' },
              h('button', { class: 'btn sm pri', onclick: () => restore(p) }, '恢复'),
              h('button', { class: 'btn sm dan', onclick: () => purge(p) }, '彻底删除')))))],
      h('div', { class: 'tm-note' }, '「下架」：项目留在服务器上，成员看不到、不能下载，以后可以重新上架。「删除」：先进回收站，可以恢复；在回收站里「彻底删除」才会真正删掉。连接、主机这些内容在 PC 端改，后台只管谁能用。'));
  }

  async function logTab(body, t) {
    const r = await api('GET', `/api/v1/admin/teams/${t.id}/log`);
    const detail = (l) => {
      const d = l.detail || {};
      if (l.action === 'member.update') {
        const f = d.from || {}, to = d.to || {};
        const bits = [];
        if (f.role !== to.role) bits.push(`${ROLE[f.role] ?? f.role} → ${ROLE[to.role] ?? to.role}`);
        if (f.canUpload !== to.canUpload) bits.push(to.canUpload ? '开通上传' : '取消上传');
        if (f.canExport !== to.canExport) bits.push(to.canExport ? '开通导出' : '取消导出');
        return `${d.user}：${bits.join('，') || '无变化'}`;
      }
      if (l.action === 'member.add') return `${d.user}（${ROLE[d.role] ?? d.role}${d.canUpload && d.role !== 'admin' ? '，可上传' : ''}${d.canExport && d.role !== 'admin' ? '，可导出' : ''}）`;
      if (l.action === 'member.remove') return d.user;
      if (l.action === 'project.sync') return `${l.project ?? ''} · 上传 ${d.pushed} 项${d.prod ? `（生产 ${d.prod} 处）` : ''}`;
      if (l.action === 'project.share') return `${d.name}（${d.code}）· ${d.items} 项`;
      if (l.action === 'project.export') return `${l.project ?? d.code} · ${d.secrets} 个密码`;
      if (l.action === 'team.rename') return `${d.from} → ${d.to}`;
      if (d.code) return `${d.name ?? ''}（${d.code}）`;
      return d.name ?? '';
    };
    // Stacked, not side by side: each table needs its full width for the 详情 / 项目 column.
    clear(body,
      h('div', { class: 'tm-logs' },
        h('div', null, h('div', { class: 'sec', style: { marginTop: 0 } }, '团队日志'),
          h('div', { class: 'tbl' },
            h('div', { class: 'tr tm-log th' }, h('div', null, '时间'), h('div', null, '谁'), h('div', null, '做了什么'), h('div', null, '详情')),
            r.log.length ? r.log.map((l) => h('div', { class: 'tr tm-log' },
              h('div', { class: 'd' }, when(l.at)), h('div', null, l.actor || '—'),
              h('div', null, TEAM_ACTION[l.action] ?? l.action), h('div', { class: 'd' }, detail(l))))
              : h('div', { class: 'empty' }, '还没有记录'))),
        h('div', null, h('div', { class: 'sec', style: { marginTop: 0 } }, '密码取用记录', h('span', { class: 'd', style: { fontWeight: 400, marginLeft: '6px' } }, '谁从服务器拿走了密码')),
          h('div', { class: 'tbl' },
            h('div', { class: 'tr tm-acc th' }, h('div', null, '时间'), h('div', null, '谁'), h('div', null, '项目'), h('div', null, '方式')),
            r.access.length ? r.access.map((a) => h('div', { class: `tr tm-acc ${a.action === 'export' ? 'tm-exp' : ''}`, title: a.ip ? `IP ${a.ip}` : '' },
              h('div', { class: 'd' }, when(a.at)), h('div', null, a.user),
              h('div', null, a.project ?? '（已删除）'), h('div', null, `${ACCESS[a.action] ?? a.action} · ${a.secrets} 个`)))
              : h('div', { class: 'empty' }, '还没有人取用过密码')))));
  }

  const PAGES = { overview, releases, devices, users, tokens, audit, teams, packages };
  render();
})();
