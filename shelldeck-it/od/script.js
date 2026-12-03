
"use strict";

/* ========== 图标 ========== */
function icon(name, cls) {
  return '<svg class="od-icon' + (cls ? ' ' + cls : '') + '" aria-hidden="true"><use href="#i-' + name + '"/></svg>';
}
function esc(s) {
  return String(s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

/* ========== 提示气泡 ========== */
var toastHost = document.getElementById('toasts');
function toast(msg, tone) {
  var el = document.createElement('div');
  el.className = 'toast';
  if (tone) el.dataset.tone = tone;
  el.innerHTML = icon(tone === 'err' ? 'alert' : 'check') + '<span></span>';
  el.querySelector('span').textContent = msg;
  toastHost.appendChild(el);
  setTimeout(function () {
    el.classList.add('toast--out');
    setTimeout(function () { el.remove(); }, 200);
  }, 2200);
}

/* ========== 数据 ========== */
var TREE = [
  {
    id: 'liteaiss', name: 'liteaiss', code: 'LITEAISS', flagged: true, expanded: true,
    envs: [
      {
        id: 'prod', env: 'prod', name: '生产', expanded: true,
        cats: [
          { id: 'prod-srv', name: '服务器', expanded: true, nodes: [
            { id: 'n1', kind: 'ssh', name: '172.16.28.54', conn: 'on' }
          ] },
          { id: 'prod-con', name: '控制台', expanded: true, nodes: [
            { id: 'n2', kind: 'web', name: 'Nacos', conn: 'off' }
          ] }
        ]
      },
      {
        id: 'test', env: 'test', name: '测试', expanded: true,
        cats: [
          { id: 'test-srv', name: '服务器', expanded: true, nodes: [
            { id: 'n3', kind: 'ssh', name: '10.255.60.221', conn: 'on' }
          ] },
          { id: 'test-con', name: '控制台', expanded: true, nodes: [
            { id: 'n4', kind: 'web', name: 'Nacos', conn: 'off' }
          ] }
        ]
      },
      {
        id: 'dev', env: 'dev', name: '开发', expanded: true,
        cats: [
          { id: 'dev-srv', name: '服务器', expanded: true, nodes: [
            { id: 'n5', kind: 'ssh', name: '172.16.28.131-ssh', conn: 'on' }
          ] },
          { id: 'dev-db', name: '数据库', expanded: true, nodes: [
            { id: 'n6', kind: 'my', name: '172.16.28.131-mysql', conn: 'on' }
          ] },
          { id: 'dev-cache', name: '缓存', expanded: true, nodes: [
            { id: 'n7', kind: 'rds', name: '172.16.28.131-redis', conn: 'on' },
            { id: 'n8', kind: 'rds', name: '172.16.28.131-redis-tls', conn: 'on' }
          ] },
          { id: 'dev-mw', name: '中间件', expanded: true, nodes: [
            { id: 'n9', kind: 'es', name: '172.16.28.131-es', conn: 'on' }
          ] },
          { id: 'dev-con', name: '控制台', expanded: true, nodes: [
            { id: 'n10', kind: 'web', name: 'Nacos', conn: 'off' }
          ] }
        ]
      }
    ]
  }
];

var KIND_LABEL = { ssh: 'SSH', my: 'MY', rds: 'RDS', es: 'ES', web: '' };

var TABS = [
  { id: 't1', kind: 'rds', title: '172.16.28.131-redis', state: 'on', view: 'db', env: 'dev' },
  { id: 't2', kind: 'my', title: '172.16.28.131-mysql', state: 'on', view: 'db', env: 'dev' },
  { id: 't3', kind: 'doc', title: '项目', state: 'none', view: 'overview', env: null },
  { id: 't4', kind: 'api', title: 'liteaiss 接口', state: 'none', view: 'api', env: 'test', dirty: true },
  { id: 't5', kind: 'ssh', title: '10.255.60.221', state: 'on', view: 'term', env: 'test' }
];
var activeTab = 't4';

var FAVORITES = [
  { id: 'f1', folder: 'avs', verb: 'POST', name: '授权查询', url: 'https://172.16.28.54:10002/a…' }
];
var HISTORY = [
  { id: 'h1', verb: 'POST', name: '/api/v3/linglong/search/sibs', url: '10.255.60.221:10002', time: '今天 14:22 · 200 · 154 ms' },
  { id: 'h2', verb: 'POST', name: '/api/v3/linglong/search/sibs', url: '10.255.60.221:10002', time: '今天 14:08 · 200 · 162 ms' },
  { id: 'h3', verb: 'GET',  name: '/api/v3/linglong/dict/struct', url: '10.255.60.221:10002', time: '今天 11:47 · 200 · 38 ms' },
  { id: 'h4', verb: 'POST', name: '/api/v3/auth/token', url: '172.16.28.54:10002', time: '昨天 18:30 · 401 · 24 ms' }
];

var REQ = {
  env: 'test',
  verb: 'POST',
  url: 'https://10.255.60.221:10002/api/v3/linglong/search/sibs',
  route: 'auto',
  ignoreCert: true,
  bodyType: 'json',
  body: '{\n  "pageInfo": {\n    "pageNo": 1,\n    "pageSize": 8\n  },\n  "startTime": "2026-11-01 08:00:00",\n  "endTime": "2026-11-02 16:00:00",\n  "structs":["男"]\n}',
  tab: 'body',
  params: [
    { on: false, k: '', v: '' }
  ],
  headers: [
    { on: true, k: 'Content-Type', v: 'application/json' },
    { on: true, k: 'Accept', v: '*/*' },
    { on: false, k: '', v: '' }
  ],
  auth: { type: 'Bearer', token: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0' },
  extract: [
    { on: true, k: 'token', v: '$.data.token' },
    { on: false, k: '', v: '' }
  ],
  listTab: 'fav',
  respTab: 'body',
  /* 响应状态:idle | loading | ok | error */
  respState: 'ok',
  resp: {
    status: 200, statusText: '成功', ms: 154, size: '123 B', direct: true,
    body: '{\n  "code": 200,\n  "message": "成功",\n  "data": {\n    "pageInfo": {\n      "pageNo": 1,\n      "pageSize": 8,\n      "totalNum": 0\n    },\n    "pages": 0,\n    "total": 0,\n    "records": []\n  }\n}',
    headers: [
      ['content-type', 'application/json;charset=UTF-8'],
      ['content-length', '123'],
      ['date', 'Thu, 27 Nov 2026 06:22:14 GMT'],
      ['server', 'nginx'],
      ['x-trace-id', '7f3c91ab20c64e18'],
      ['connection', 'keep-alive']
    ]
  },
  folded: {}
};

var TERM_LOG = {
  't5': 'Last login: Thu Nov 27 09:12:04 2026 from 172.16.28.9\n<b>[ops@test-221 ~]$</b> systemctl status linglong-api --no-pager\n<i>● linglong-api.service - LingLong API Service</i>\n<i>   Loaded: loaded (/etc/systemd/system/linglong-api.service; enabled)</i>\n<i>   Active: active (running) since Thu 2026-11-27 08:41:12 CST; 5h 41min ago</i>\n<i> Main PID: 24871 (java)</i>\n<i>   Memory: 1.2G</i>\n<b>[ops@test-221 ~]$</b> tail -n 3 /data/logs/linglong/api.log\n<i>2026-11-27 14:22:01.118 INFO  c.l.s.SearchService - search/sibs pageNo=1 pageSize=8 cost=154ms</i>\n<i>2026-11-27 14:22:01.119 INFO  c.l.s.SearchService - result total=0</i>\n<i>2026-11-27 14:22:01.120 INFO  c.l.w.AccessLog - POST /api/v3/linglong/search/sibs 200</i>\n<b>[ops@test-221 ~]$</b> '
};

var DB_INFO = {
  't1': { title: '172.16.28.131-redis', env: 'dev', kind: 'Redis 7.2', prompt: '127.0.0.1:6379>',
    log: '<b>127.0.0.1:6379></b> info keyspace\n<i># Keyspace</i>\n<i>db0:keys=1842,expires=640,avg_ttl=183204</i>\n<i>db1:keys=96,expires=12,avg_ttl=42000</i>\n<b>127.0.0.1:6379></b> keys linglong:dict:*\n<i>1) "linglong:dict:struct"</i>\n<i>2) "linglong:dict:area"</i>\n<b>127.0.0.1:6379></b> ttl linglong:dict:struct\n<i>(integer) 3482</i>\n<b>127.0.0.1:6379></b> ' },
  't2': { title: '172.16.28.131-mysql', env: 'dev', kind: 'MySQL 8.0.36', prompt: 'mysql>',
    log: '<b>mysql></b> select count(*) from ll_sib_record;\n<i>+----------+</i>\n<i>| count(*) |</i>\n<i>+----------+</i>\n<i>|    12840 |</i>\n<i>+----------+</i>\n<i>1 row in set (0.01 sec)</i>\n<b>mysql></b> select id, struct_name, created_at from ll_sib_record order by id desc limit 3;\n<i>+-------+-------------+---------------------+</i>\n<i>| id    | struct_name | created_at          |</i>\n<i>+-------+-------------+---------------------+</i>\n<i>| 12840 | 男          | 2026-11-26 17:02:11 |</i>\n<i>| 12839 | 女          | 2026-11-26 16:48:55 |</i>\n<i>| 12838 | 男          | 2026-11-26 16:31:07 |</i>\n<i>+-------+-------------+---------------------+</i>\n<i>3 rows in set (0.00 sec)</i>\n<b>mysql></b> ' }
};

/* ========== 项目树 ========== */
var treeBody = document.getElementById('treeBody');
var treeSearch = document.getElementById('treeSearch');
var treeClear = document.getElementById('treeSearchClear');
var treeQuery = '';
var selectedNode = 'api:liteaiss';

function matches(text) {
  if (!treeQuery) return true;
  return String(text).toLowerCase().indexOf(treeQuery) !== -1;
}

function countNodes(cats) {
  var n = 0;
  cats.forEach(function (c) { n += c.nodes.length; });
  return n;
}

function renderTree() {
  var html = '';
  var hits = 0;

  TREE.forEach(function (p) {
    var envHtml = '';
    var projectHasHit = matches(p.name) || matches(p.code);

    p.envs.forEach(function (env) {
      var catHtml = '';
      var envHit = projectHasHit || matches(env.name);

      env.cats.forEach(function (cat) {
        var visibleNodes = cat.nodes.filter(function (nd) {
          return envHit || matches(cat.name) || matches(nd.name) || matches(KIND_LABEL[nd.kind] || '');
        });
        if (!visibleNodes.length && !envHit && !matches(cat.name)) return;
        var shown = (envHit || matches(cat.name)) ? cat.nodes : visibleNodes;
        hits += shown.length;

        var nodesHtml = '';
        if (cat.expanded) {
          shown.forEach(function (nd) {
            var kindLabel = KIND_LABEL[nd.kind];
            nodesHtml +=
              '<button type="button" class="node node--leaf" role="treeitem" data-node="' + nd.id + '"' +
              ' aria-selected="' + (selectedNode === nd.id ? 'true' : 'false') + '">' +
              (kindLabel
                ? '<span class="kind kind--' + nd.kind + '">' + kindLabel + '</span>'
                : '<span class="node__flag">' + icon('globe') + '</span>') +
              '<span class="node__name od-truncate">' + esc(nd.name) + '</span>' +
              '<span class="conn-dot" data-state="' + nd.conn + '"></span>' +
              '<span class="sr-only">' + (nd.conn === 'on' ? '已连接' : '未连接') + '</span>' +
              '</button>';
          });
        }

        catHtml +=
          '<button type="button" class="node node--cat" role="treeitem" data-toggle="cat" data-id="' + cat.id + '"' +
          ' aria-expanded="' + (cat.expanded ? 'true' : 'false') + '">' +
          '<span class="node__twisty">' + icon('chevron') + '</span>' +
          '<span class="node__name od-truncate">' + esc(cat.name) + '</span>' +
          '<span class="node__count od-nowrap">' + shown.length + '</span>' +
          '</button>' + nodesHtml;
      });

      if (!catHtml && !envHit) return;

      envHtml +=
        '<button type="button" class="node node--env" role="treeitem" data-toggle="env" data-id="' + env.id + '"' +
        ' data-env="' + env.env + '" aria-expanded="' + (env.expanded ? 'true' : 'false') + '">' +
        '<span class="node__twisty">' + icon('chevron') + '</span>' +
        '<span class="env-dot"></span>' +
        '<span class="node__name od-truncate">' + esc(env.name) + '</span>' +
        '<span class="node__count od-nowrap">' + countNodes(env.cats) + '</span>' +
        '</button>' + (env.expanded ? catHtml : '');
    });

    if (!envHtml && !projectHasHit) return;

    html +=
      '<div class="treegroup__label">团队项目</div>' +
      '<button type="button" class="node node--project" role="treeitem" data-toggle="project" data-id="' + p.id + '"' +
      ' aria-expanded="' + (p.expanded ? 'true' : 'false') + '">' +
      '<span class="node__twisty">' + icon('chevron') + '</span>' +
      '<span class="node__name od-truncate">' + esc(p.name) + '</span>' +
      '<span class="code-chip">' + esc(p.code) + '</span>' +
      (p.flagged ? '<span class="node__flag">' + icon('flag') + '<span class="sr-only">已标记</span></span>' : '') +
      '</button>' + (p.expanded ? envHtml : '');
  });

  if (treeQuery && hits === 0) {
    html += '<p class="tree-empty">没有匹配「' + esc(treeQuery) + '」的节点<br>试试 IP 片段或节点类型</p>';
  }

  html +=
    '<button type="button" class="node node--api" role="treeitem" data-node="api:liteaiss"' +
    ' aria-selected="' + (selectedNode === 'api:liteaiss' ? 'true' : 'false') + '">' +
    icon('bolt') +
    '<span class="node__name">接口</span>' +
    '</button>';

  treeBody.innerHTML = html;
  treeBody.setAttribute('role', 'tree');
}

function findById(id) {
  for (var i = 0; i < TREE.length; i++) {
    var p = TREE[i];
    if (p.id === id) return p;
    for (var j = 0; j < p.envs.length; j++) {
      var env = p.envs[j];
      if (env.id === id) return env;
      for (var k = 0; k < env.cats.length; k++) {
        if (env.cats[k].id === id) return env.cats[k];
      }
    }
  }
  return null;
}

function findNode(nodeId) {
  for (var i = 0; i < TREE.length; i++) {
    var p = TREE[i];
    for (var j = 0; j < p.envs.length; j++) {
      var env = p.envs[j];
      for (var k = 0; k < env.cats.length; k++) {
        var cat = env.cats[k];
        for (var m = 0; m < cat.nodes.length; m++) {
          if (cat.nodes[m].id === nodeId) return { node: cat.nodes[m], env: env };
        }
      }
    }
  }
  return null;
}

treeBody.addEventListener('click', function (e) {
  var toggle = e.target.closest('[data-toggle]');
  if (toggle) {
    var obj = findById(toggle.dataset.id);
    if (obj) { obj.expanded = !obj.expanded; renderTree(); }
    return;
  }
  var leaf = e.target.closest('[data-node]');
  if (!leaf) return;
  selectedNode = leaf.dataset.node;
  if (selectedNode === 'api:liteaiss') {
    activeTab = 't4';
    renderTabs(); renderView();
    renderTree();
    return;
  }
  var found = findNode(selectedNode);
  renderTree();
  if (found) openNodeTab(found.node, found.env);
});

treeSearch.addEventListener('input', function () {
  treeQuery = treeSearch.value.trim().toLowerCase();
  treeClear.hidden = treeQuery === '';
  renderTree();
});
treeClear.addEventListener('click', function () {
  treeSearch.value = ''; treeQuery = ''; treeClear.hidden = true;
  renderTree(); treeSearch.focus();
});

/* ========== 会话标签页 ========== */
var tabStrip = document.getElementById('tabStrip');
var viewHost = document.getElementById('viewHost');
var STATE_TEXT = { on: '已连接', pending: '连接中', off: '已断开' };

function tabKindMarkup(t) {
  if (t.kind === 'doc') return '<span class="tab__kind">' + icon('folder') + '</span>';
  if (t.kind === 'api') return '<span class="tab__kind">' + icon('bolt') + '</span>';
  return '<span class="kind kind--' + t.kind + ' tab__kind">' + (KIND_LABEL[t.kind] || '') + '</span>';
}

function renderTabs() {
  var html = '';
  TABS.forEach(function (t) {
    var sel = t.id === activeTab;
    html +=
      '<div class="tab" role="tab" tabindex="' + (sel ? '0' : '-1') + '"' +
      ' aria-selected="' + (sel ? 'true' : 'false') + '" data-tab="' + t.id + '">' +
      (t.state !== 'none'
        ? '<span class="conn-dot tab__state" data-state="' + t.state + '"></span>' +
          '<span class="sr-only">' + STATE_TEXT[t.state] + '</span>'
        : '') +
      tabKindMarkup(t) +
      '<span class="tab__label od-truncate">' + esc(t.title) + '</span>' +
      (t.dirty ? '<span class="tab__dirty" title="有未保存的改动"></span><span class="sr-only">有未保存的改动</span>' : '') +
      '<button type="button" class="tab__close" data-close="' + t.id + '" aria-label="关闭 ' + esc(t.title) + '">' +
      icon('x') + '</button>' +
      '</div>';
  });
  html += '<button type="button" class="tabs__add" id="tabAdd" aria-label="新建会话">' + icon('plus') + '</button>';
  tabStrip.innerHTML = html;
  document.getElementById('statTabs').textContent = String(TABS.length);
  var cur = TABS.filter(function (t) { return t.id === activeTab; })[0];
  document.getElementById('statCurrent').textContent = cur ? cur.title : '—';
  var conns = 0;
  TREE.forEach(function (p) {
    p.envs.forEach(function (env) {
      env.cats.forEach(function (cat) {
        cat.nodes.forEach(function (nd) { if (nd.conn === 'on') conns++; });
      });
    });
  });
  document.getElementById('statConns').textContent = String(conns);
}

tabStrip.addEventListener('click', function (e) {
  var close = e.target.closest('[data-close]');
  if (close) {
    closeTab(close.dataset.close);
    return;
  }
  if (e.target.closest('#tabAdd')) {
    openApiRequestTab();
    return;
  }
  var tab = e.target.closest('[data-tab]');
  if (!tab) return;
  activeTab = tab.dataset.tab;
  renderTabs(); renderView();
});

tabStrip.addEventListener('keydown', function (e) {
  var tab = e.target.closest('[data-tab]');
  if (!tab) return;
  var ids = TABS.map(function (t) { return t.id; });
  var i = ids.indexOf(tab.dataset.tab);
  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
    e.preventDefault();
    var next = ids[(i + (e.key === 'ArrowRight' ? 1 : ids.length - 1)) % ids.length];
    activeTab = next; renderTabs(); renderView();
    var el = tabStrip.querySelector('[data-tab="' + next + '"]');
    if (el) el.focus();
  } else if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    activeTab = tab.dataset.tab; renderTabs(); renderView();
  }
});

function closeTab(id) {
  var i = TABS.map(function (t) { return t.id; }).indexOf(id);
  if (i === -1) return;
  var title = TABS[i].title;
  TABS.splice(i, 1);
  if (activeTab === id) {
    activeTab = TABS.length ? TABS[Math.min(i, TABS.length - 1)].id : null;
  }
  renderTabs(); renderView();
  toast('已关闭会话:' + title);
  var focusTarget = activeTab
    ? tabStrip.querySelector('[data-tab="' + activeTab + '"]')
    : document.getElementById('tabAdd');
  if (focusTarget) focusTarget.focus();
}

function openNodeTab(node, env) {
  var exists = TABS.filter(function (t) { return t.title === node.name; })[0];
  if (exists) {
    activeTab = exists.id;
  } else {
    var view = node.kind === 'ssh' ? 'term' : (node.kind === 'web' ? 'overview' : 'db');
    var t = {
      id: 'n-' + node.id + '-' + Date.now(),
      kind: node.kind === 'web' ? 'doc' : node.kind,
      title: node.name,
      state: node.kind === 'web' ? 'none' : 'pending',
      view: view,
      env: env.env
    };
    TABS.push(t);
    activeTab = t.id;
    if (t.state === 'pending') {
      setTimeout(function () {
        t.state = 'on';
        if (document.body.contains(tabStrip)) { renderTabs(); renderView(); }
      }, 900);
    }
  }
  renderTabs(); renderView();
}

function openApiRequestTab() {
  var t = { id: 'api-' + Date.now(), kind: 'api', title: '新建接口会话', state: 'none', view: 'api', env: REQ.env };
  TABS.push(t);
  activeTab = t.id;
  renderTabs(); renderView();
  toast('已新建接口会话');
}

/* ========== 视图分发 ========== */
function renderView() {
  var t = TABS.filter(function (x) { return x.id === activeTab; })[0];
  if (!t) { viewHost.innerHTML = emptyWorkspace(); return; }
  if (t.view === 'api') viewHost.innerHTML = apiView();
  else if (t.view === 'term') viewHost.innerHTML = consoleView(t, 'term');
  else if (t.view === 'db') viewHost.innerHTML = consoleView(t, 'db');
  else viewHost.innerHTML = overviewView();
  if (t.view === 'api') syncGutter();
}

function emptyWorkspace() {
  return '<div class="state"><span class="state__icon">' + icon('inbox') + '</span>' +
    '<span class="state__title">没有打开的会话</span>' +
    '<span class="state__hint">从左侧项目树选择一个节点,或用标签栏的 + 新建接口会话。</span>' +
    '<span class="state__action"><button type="button" class="btn btn--accentline" id="emptyNew">' +
    icon('plus') + '新建接口会话</button></span></div>';
}

/* ========== 项目总览 ========== */
function overviewView() {
  var allNodes = [];
  TREE.forEach(function (p) {
    p.envs.forEach(function (env) {
      env.cats.forEach(function (cat) {
        cat.nodes.forEach(function (nd) { allNodes.push({ nd: nd, env: env, cat: cat }); });
      });
    });
  });
  var connected = allNodes.filter(function (x) { return x.nd.conn === 'on'; }).length;

  var rows = allNodes.map(function (x) {
    return '<div class="ovrow">' +
      (KIND_LABEL[x.nd.kind] ? '<span class="kind kind--' + x.nd.kind + '">' + KIND_LABEL[x.nd.kind] + '</span>'
        : '<span class="kind kind--web">WEB</span>') +
      '<span class="ovrow__name od-truncate">' + esc(x.nd.name) + '</span>' +
      '<span class="ovrow__meta">' + esc(x.env.name) + ' · ' + esc(x.cat.name) + '</span>' +
      '<span class="conn-dot" data-state="' + x.nd.conn + '"></span>' +
      '<span class="ovrow__meta od-nowrap">' + (x.nd.conn === 'on' ? '已连接' : '未连接') + '</span>' +
      '</div>';
  }).join('');

  return '<div class="overview">' +
    '<h1 class="overview__title">liteaiss</h1>' +
    '<p class="overview__sub">团队项目 · 编号 LITEAISS · 生产 / 测试 / 开发 三套环境</p>' +
    '<div class="od-grid statgrid">' +
      statCard(String(allNodes.length), '节点总数') +
      statCard(String(connected), '已连接') +
      statCard('3', '环境') +
      statCard(String(HISTORY.length), '今日请求') +
    '</div>' +
    '<section class="ovsection">' +
      '<div class="ovsection__head"><h2 class="ovsection__title">节点清单</h2></div>' +
      '<div class="ovlist">' + rows + '</div>' +
    '</section>' +
    '</div>';
}
function statCard(v, l) {
  return '<div class="statcard od-stat"><span class="statcard__value od-nowrap">' + esc(v) + '</span>' +
    '<span class="statcard__label">' + esc(l) + '</span></div>';
}

/* ========== 终端 / 数据库控制台 ========== */
var ENV_NAME = { prod: '生产', test: '测试', dev: '开发' };
function consoleView(t, mode) {
  var info = mode === 'db' ? DB_INFO[t.id] : null;
  var log = mode === 'db'
    ? (info ? info.log : '<i>等待连接…</i>')
    : (TERM_LOG[t.id] || '<i>正在建立 SSH 连接…</i>');
  var prompt = mode === 'db' ? (info ? info.prompt : '>') : '$';
  var kindText = mode === 'db' ? (info ? info.kind : '数据库') : 'SSH 会话';

  if (t.state === 'pending') {
    log = '<i>正在连接 ' + esc(t.title) + ' …</i>';
  }

  return '<div class="console">' +
    '<div class="console__head">' +
      '<span class="console__title">' + icon(mode === 'db' ? 'server' : 'cmd') + esc(t.title) + '</span>' +
      (t.env ? '<span class="console__env" data-env="' + t.env + '">' + ENV_NAME[t.env] + '</span>' : '') +
      '<span class="metric"><span class="metric__value">' + esc(kindText) + '</span></span>' +
      '<span class="metric">状态 <span class="metric__value">' + STATE_TEXT[t.state] + '</span></span>' +
      '<div class="console__right">' +
        '<button type="button" class="btn btn--sm" data-toast="已重新连接">' + icon('refresh') + '重连</button>' +
        '<button type="button" class="btn btn--sm" data-copy-log="1">' + icon('copy') + '复制输出</button>' +
        '<button type="button" class="btn btn--sm btn--ghost" data-close="' + t.id + '">' + icon('x') + '断开</button>' +
      '</div>' +
    '</div>' +
    '<pre class="term" id="termLog">' + log + '</pre>' +
    '<form class="console__input" id="consoleForm">' +
      '<span class="console__prompt">' + esc(prompt) + '</span>' +
      '<label class="sr-only" for="consoleCmd">输入命令</label>' +
      '<input id="consoleCmd" type="text" autocomplete="off" spellcheck="false" placeholder="输入命令后回车执行">' +
      '<button type="button" class="btn btn--sm btn--accentline" id="consoleRun">' + icon('send') + '执行</button>' +
    '</form>' +
    '</div>';
}

/* ========== 接口视图 ========== */
function filledCount(rows) {
  return rows.filter(function (r) { return r.on && r.k; }).length;
}

function apiView() {
  return '<div class="workspace">' + reqListPanel() +
    '<div class="editor">' + subTabs() + '<div class="pane">' + urlBar() +
    '<div class="split">' + reqConf() + respPanel() + '</div></div></div></div>';
}

/* 收藏 / 历史列表 */
var listQuery = '';
function reqListPanel() {
  var isFav = REQ.listTab === 'fav';
  var items = isFav ? FAVORITES : HISTORY;
  var q = listQuery.toLowerCase();
  var shown = items.filter(function (it) {
    if (!q) return true;
    return (it.name + ' ' + it.url).toLowerCase().indexOf(q) !== -1;
  });

  var body = '';
  if (!shown.length) {
    body = '<p class="tree-empty">' + (q
      ? '没有匹配「' + esc(listQuery) + '」的请求'
      : (isFav ? '还没有收藏的请求<br>在请求页点「保存」即可收藏' : '暂无请求历史')) + '</p>';
  } else if (isFav) {
    var folders = {};
    shown.forEach(function (it) { (folders[it.folder] = folders[it.folder] || []).push(it); });
    Object.keys(folders).forEach(function (f) {
      body += '<button type="button" class="folder" aria-expanded="true" data-folder="' + esc(f) + '">' +
        '<span class="folder__twisty">' + icon('chevron') + '</span>' + icon('folder') +
        '<span class="od-fill od-truncate" style="text-align:left">' + esc(f) + '</span>' +
        '<span class="node__count od-nowrap">' + folders[f].length + '</span></button>';
      body += folders[f].map(function (it) {
        return '<button type="button" class="reqitem" data-req="' + it.id + '" aria-selected="false">' +
          '<span class="verb verb--' + it.verb.toLowerCase() + '">' + it.verb + '</span>' +
          '<span class="reqitem__body"><span class="reqitem__name">' + esc(it.name) + '</span>' +
          '<span class="reqitem__url od-truncate">' + esc(it.url) + '</span></span></button>';
      }).join('');
    });
  } else {
    body = shown.map(function (it) {
      return '<button type="button" class="reqitem" data-req="' + it.id + '" aria-selected="false">' +
        '<span class="verb verb--' + it.verb.toLowerCase() + '">' + it.verb + '</span>' +
        '<span class="reqitem__body"><span class="reqitem__name od-truncate">' + esc(it.name) + '</span>' +
        '<span class="reqitem__time">' + esc(it.time) + '</span></span></button>';
    }).join('');
  }

  return '<aside class="reqlist" aria-label="请求列表">' +
    '<div class="search" style="margin-top:12px">' + icon('search') +
      '<label class="sr-only" for="listSearch">搜索请求名称或路径</label>' +
      '<input id="listSearch" type="search" placeholder="搜索名称或路径" autocomplete="off" value="' + esc(listQuery) + '">' +
      '<button type="button" class="search__clear" id="listSearchClear"' + (listQuery ? '' : ' hidden') +
        ' aria-label="清空搜索">' + icon('x') + '</button>' +
    '</div>' +
    '<div class="reqlist__actions">' +
      '<button type="button" class="btn btn--sm btn--accentline od-fill" id="newReqBtn">' + icon('plus') + '新建请求</button>' +
      '<button type="button" class="btn btn--sm btn--ghost" data-toast="curl 导入面板待接入">' + icon('import') + '导入 curl</button>' +
      '<button type="button" class="btn btn--sm btn--ghost" data-toast="变量面板待接入" aria-label="变量">' + icon('braces') + '</button>' +
    '</div>' +
    '<div class="segmented" role="tablist" aria-label="请求来源">' +
      '<button type="button" class="segmented__btn" role="tab" data-listtab="fav" aria-selected="' + (isFav ? 'true' : 'false') + '">' +
        '收藏<span class="segmented__count">' + FAVORITES.length + '</span></button>' +
      '<button type="button" class="segmented__btn" role="tab" data-listtab="hist" aria-selected="' + (!isFav ? 'true' : 'false') + '">' +
        '历史<span class="segmented__count">' + HISTORY.length + '</span></button>' +
    '</div>' +
    '<div class="reqlist__body">' + body + '</div>' +
    '</aside>';
}

function subTabs() {
  var path = '/api/v3/linglong/search/…';
  return '<div class="subtabs" role="tablist" aria-label="接口请求">' +
    '<div class="subtab" role="tab" tabindex="0" aria-selected="true">' +
      '<span class="verb verb--' + REQ.verb.toLowerCase() + '">' + REQ.verb + '</span>' +
      '<span class="subtab__path od-truncate">' + esc(path) + '</span>' +
      '<span class="tab__dirty"></span><span class="sr-only">有未保存的改动</span>' +
      '<button type="button" class="tab__close" style="opacity:1" data-toast="最后一个请求页不可关闭" aria-label="关闭该请求">' + icon('x') + '</button>' +
    '</div>' +
    '<button type="button" class="tabs__add" data-toast="已新建空白请求" aria-label="新建请求">' + icon('plus') + '</button>' +
    '</div>';
}

function urlBar() {
  var busy = REQ.respState === 'loading';
  return '<div class="urlbar">' +
    '<div class="urlbar__row">' +
      '<span class="select select--env">' +
        '<label class="sr-only" for="envSel">运行环境</label>' +
        '<select id="envSel">' +
          opt('prod', '生产', REQ.env) + opt('test', '测试', REQ.env) + opt('dev', '开发', REQ.env) +
        '</select><span class="select__caret">' + icon('caret') + '</span>' +
      '</span>' +
      '<span class="select select--verb">' +
        '<label class="sr-only" for="verbSel">请求方法</label>' +
        '<select id="verbSel">' +
          ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'].map(function (v) { return opt(v, v, REQ.verb); }).join('') +
        '</select><span class="select__caret">' + icon('caret') + '</span>' +
      '</span>' +
      '<span class="urlfield">' +
        '<label class="sr-only" for="urlInput">请求地址</label>' +
        '<input id="urlInput" type="text" spellcheck="false" value="' + esc(REQ.url) + '">' +
      '</span>' +
      '<button type="button" class="btn btn--primary" id="sendBtn"' + (busy ? ' aria-busy="true" disabled' : '') + '>' +
        (busy ? '<span class="spinner"></span>发送中' : '发送' + icon('send')) +
      '</button>' +
      '<button type="button" class="btn" id="saveBtn">' + icon('save') + '保存</button>' +
    '</div>' +
    '<div class="sentline">' +
      '<span class="sentline__label">实际发送</span>' +
      '<span class="sentline__url od-truncate" id="sentUrl">' + esc(REQ.url) + '</span>' +
      '<span class="sentline__opts">' +
        '<span class="minisel">' +
          '<label class="sr-only" for="routeSel">路由方式</label>' +
          '<select id="routeSel">' +
            opt('auto', '路由:自动', REQ.route) + opt('direct', '路由:直连', REQ.route) + opt('jump', '路由:跳板机', REQ.route) +
          '</select><span class="minisel__caret">' + icon('caret') + '</span>' +
        '</span>' +
        '<label class="check"><input type="checkbox" id="certChk"' + (REQ.ignoreCert ? ' checked' : '') + '>忽略证书错误</label>' +
      '</span>' +
    '</div>' +
    '</div>';
}
function opt(v, label, cur) {
  return '<option value="' + v + '"' + (v === cur ? ' selected' : '') + '>' + esc(label) + '</option>';
}

function reqConf() {
  var tabs = [
    { id: 'params', label: 'Params', badge: String(filledCount(REQ.params)), filled: filledCount(REQ.params) > 0 },
    { id: 'headers', label: 'Headers', badge: String(filledCount(REQ.headers)), filled: filledCount(REQ.headers) > 0 },
    { id: 'auth', label: '认证', badge: REQ.auth.token ? REQ.auth.type : '未设置', filled: !!REQ.auth.token },
    { id: 'body', label: 'Body', badge: REQ.bodyType === 'none' ? '无' : REQ.bodyType.toUpperCase(), filled: REQ.bodyType !== 'none' },
    { id: 'extract', label: '响应后提取', badge: String(filledCount(REQ.extract)), filled: filledCount(REQ.extract) > 0 }
  ];
  var tabHtml = tabs.map(function (t) {
    return '<button type="button" class="utab" role="tab" data-utab="' + t.id + '"' +
      ' aria-selected="' + (REQ.tab === t.id ? 'true' : 'false') + '" data-filled="' + t.filled + '">' +
      esc(t.label) + '<span class="utab__badge">' + esc(t.badge) + '</span></button>';
  }).join('');

  var panel;
  if (REQ.tab === 'body') panel = bodyPanel();
  else if (REQ.tab === 'params') panel = kvPanel('params', '参数名', '参数值', '尚未添加查询参数');
  else if (REQ.tab === 'headers') panel = kvPanel('headers', '请求头', '值', '尚未添加请求头');
  else if (REQ.tab === 'auth') panel = authPanel();
  else panel = kvPanel('extract', '变量名', 'JSONPath 表达式', '尚未配置提取规则');

  return '<section class="reqconf" aria-label="请求配置">' +
    '<div class="utabs" role="tablist" aria-label="请求配置分组">' + tabHtml + '</div>' +
    panel +
    '</section>';
}

function bodyPanel() {
  var types = [
    { id: 'none', label: '无' }, { id: 'json', label: 'JSON' },
    { id: 'form', label: '表单' }, { id: 'text', label: '文本' }
  ];
  var chips = types.map(function (t) {
    return '<button type="button" class="chip" data-bodytype="' + t.id + '"' +
      ' aria-selected="' + (REQ.bodyType === t.id ? 'true' : 'false') + '">' + esc(t.label) + '</button>';
  }).join('');

  var bar = '<div class="bodybar">' +
    '<div class="chips" role="tablist" aria-label="请求体类型">' + chips + '</div>' +
    '<div class="bodybar__right">' +
      '<button type="button" class="btn btn--sm" id="formatBtn"' + (REQ.bodyType !== 'json' ? ' disabled' : '') + '>' +
        icon('braces') + '格式化</button>' +
      '<button type="button" class="btn btn--sm" data-copy-body="1">' + icon('copy') + '复制</button>' +
    '</div></div>';

  if (REQ.bodyType === 'none') {
    return bar +
      '<div class="code-empty"><span class="code-empty__title">该请求不发送请求体</span>' +
      '<span class="code-empty__hint">选择 JSON、表单或文本即可开始编辑。</span></div>' +
      '<div class="validation" data-state="ok">' + icon('check') + '当前方法无需请求体</div>';
  }

  var ph = REQ.bodyType === 'form' ? 'a=1&b=2' : (REQ.bodyType === 'text' ? '纯文本内容' : '{ }');
  var v = validateBody();
  return bar +
    '<div class="code">' +
      '<div class="code__gutter" id="gutter" aria-hidden="true"></div>' +
      '<label class="sr-only" for="bodyArea">请求体内容</label>' +
      '<textarea class="code__area" id="bodyArea" spellcheck="false" placeholder="' + ph + '">' + esc(REQ.body) + '</textarea>' +
    '</div>' +
    '<div class="validation" data-state="' + (v.ok ? 'ok' : 'err') + '" id="bodyValidation">' +
      icon(v.ok ? 'check' : 'alert') + esc(v.msg) + '</div>';
}

function validateBody() {
  if (REQ.bodyType !== 'json') return { ok: true, msg: '内容将按' + (REQ.bodyType === 'form' ? '表单' : '纯文本') + '发送' };
  if (!REQ.body.trim()) return { ok: true, msg: 'JSON 为空,将发送 {}' };
  try { JSON.parse(REQ.body); return { ok: true, msg: 'JSON 格式正确' }; }
  catch (err) { return { ok: false, msg: 'JSON 解析失败:' + err.message }; }
}

function kvPanel(key, kLabel, vLabel, emptyText) {
  var rows = REQ[key];
  var hasAny = rows.some(function (r) { return r.k || r.v; });
  var body = '<div class="kvtable">' +
    '<div class="kvrow kvrow--head"><span></span><span>' + esc(kLabel) + '</span><span>' + esc(vLabel) + '</span><span></span></div>' +
    rows.map(function (r, i) {
      return '<div class="kvrow">' +
        '<span class="kvrow__check"><input type="checkbox" data-kv-on="' + key + ':' + i + '"' +
          (r.on ? ' checked' : '') + ' aria-label="启用第 ' + (i + 1) + ' 行"></span>' +
        '<input type="text" value="' + esc(r.k) + '" data-kv-k="' + key + ':' + i + '" placeholder="' + esc(kLabel) + '" aria-label="' + esc(kLabel) + '">' +
        '<input type="text" value="' + esc(r.v) + '" data-kv-v="' + key + ':' + i + '" placeholder="' + esc(vLabel) + '" aria-label="' + esc(vLabel) + '">' +
        '<span class="kvrow__del"><button type="button" data-kv-del="' + key + ':' + i + '" aria-label="删除第 ' + (i + 1) + ' 行">' + icon('trash') + '</button></span>' +
        '</div>';
    }).join('') +
    '</div>' +
    '<div class="kv-add"><button type="button" class="btn btn--sm" data-kv-add="' + key + '">' + icon('plus') + '新增一行</button></div>';

  var hint = hasAny ? '' :
    '<div class="code-empty" style="margin-top:12px"><span class="code-empty__title">' + esc(emptyText) + '</span>' +
    '<span class="code-empty__hint">在上面的空行里填写即可,勾选后才会随请求发送。</span></div>';

  return '<div class="bodybar"><div class="bodybar__right" style="margin-left:0">' +
    '<span class="metric">已启用 <span class="metric__value">' + filledCount(rows) + '</span></span></div></div>' +
    '<div class="od-scroll" style="padding-bottom:16px">' + body + hint + '</div>';
}

function authPanel() {
  return '<div class="bodybar"><div class="chips" role="tablist" aria-label="认证方式">' +
      ['无', 'Bearer', 'Basic'].map(function (a) {
        return '<button type="button" class="chip" data-authtype="' + a + '" aria-selected="' +
          (REQ.auth.type === a ? 'true' : 'false') + '">' + esc(a) + '</button>';
      }).join('') +
    '</div></div>' +
    '<div class="od-scroll" style="padding-bottom:16px">' +
      (REQ.auth.type === '无'
        ? '<div class="code-empty"><span class="code-empty__title">该请求不携带认证信息</span>' +
          '<span class="code-empty__hint">选择 Bearer 或 Basic 后可填写凭据,凭据加密保存在本地保险库。</span></div>'
        : '<div class="formpane">' +
          '<div class="field" id="tokenField"' + (REQ.auth.token ? '' : ' data-invalid="false"') + '>' +
            '<label class="field__label" for="tokenInput">' +
              (REQ.auth.type === 'Bearer' ? 'Token' : '用户名:密码') +
              ' <span class="field__req" aria-hidden="true">*</span><span class="sr-only">必填</span></label>' +
            '<input id="tokenInput" type="text" spellcheck="false" value="' + esc(REQ.auth.token) + '"' +
              ' aria-describedby="tokenHelp">' +
            '<span class="field__help" id="tokenHelp">发送时自动写入 Authorization 头,离开输入框时校验。</span>' +
            '<span class="field__err" id="tokenErr" hidden>' + icon('alert') + '凭据不能为空,否则接口会返回 401。</span>' +
          '</div>' +
          '<div class="field">' +
            '<label class="field__label" for="authScope">适用范围</label>' +
            '<input id="authScope" type="text" value="当前环境:测试" readonly>' +
            '<span class="field__help">切换环境会自动改用该环境保存的凭据。</span>' +
          '</div>' +
        '</div>') +
    '</div>';
}

/* ========== 响应区 ========== */
function statusClass(code) {
  if (code >= 500) return '5xx';
  if (code >= 400) return '4xx';
  return '2xx';
}

function respPanel() {
  if (REQ.respState === 'idle') {
    return '<section class="resp" aria-label="响应">' +
      '<div class="metrics"><span class="metric">尚未发送请求</span></div>' +
      '<div class="resp__body"><div class="state">' +
        '<span class="state__icon">' + icon('send') + '</span>' +
        '<span class="state__title">还没有响应</span>' +
        '<span class="state__hint">确认地址与请求体后点「发送」,响应结果会显示在这里。</span>' +
      '</div></div></section>';
  }

  if (REQ.respState === 'loading') {
    return '<section class="resp" aria-label="响应" aria-busy="true">' +
      '<div class="metrics"><span class="metric">正在请求</span>' +
        '<span class="metric__value od-nowrap">' + esc(REQ.url.replace(/^https?:\/\//, '')) + '</span>' +
        '<div class="metrics__right"><button type="button" class="btn btn--sm" id="abortBtn">' + icon('x') + '中止</button></div>' +
      '</div>' +
      '<div class="resp__body"><div class="skeleton">' +
        '<div class="sk" style="width:38%"></div><div class="sk" style="width:62%"></div>' +
        '<div class="sk" style="width:54%"></div><div class="sk" style="width:70%"></div>' +
        '<div class="sk" style="width:45%"></div><div class="sk" style="width:58%"></div>' +
      '</div></div></section>';
  }

  if (REQ.respState === 'error') {
    return '<section class="resp" aria-label="响应">' +
      '<div class="metrics">' +
        '<span class="status" data-class="5xx">—<span class="status__text">请求失败</span></span>' +
        '<span class="metric">耗时 <span class="metric__value od-nowrap">2,003 ms</span></span>' +
      '</div>' +
      '<div class="resp__body"><div class="state state--err">' +
        '<span class="state__icon">' + icon('alert') + '</span>' +
        '<span class="state__title">连接被拒绝</span>' +
        '<span class="state__hint">无法连通 ' + esc(REQ.url.replace(/^https?:\/\//, '').split('/')[0]) +
          ',请检查端口转发是否开启,或改用跳板机路由。</span>' +
        '<span class="state__action"><button type="button" class="btn btn--accentline" id="retryBtn">' +
          icon('refresh') + '重试</button></span>' +
      '</div></div></section>';
  }

  var r = REQ.resp;
  var cls = statusClass(r.status);
  var bodyHtml = REQ.respTab === 'body' ? renderJson(r.body) : renderHeaders(r.headers);

  return '<section class="resp" aria-label="响应">' +
    '<div class="metrics">' +
      '<span class="status" data-class="' + cls + '">' + r.status +
        '<span class="status__text">' + esc(r.statusText) + '</span></span>' +
      '<span class="metric">耗时 <span class="metric__value od-nowrap">' + r.ms + ' ms</span></span>' +
      '<span class="metric">大小 <span class="metric__value od-nowrap">' + esc(r.size) + '</span></span>' +
      (r.direct ? '<span class="metric">' + icon('link') + ' <span class="metric__value">直连</span></span>' : '') +
      '<div class="metrics__right">' +
        '<div class="chips" role="tablist" aria-label="响应内容">' +
          '<button type="button" class="chip" data-resptab="body" aria-selected="' + (REQ.respTab === 'body' ? 'true' : 'false') + '">Body</button>' +
          '<button type="button" class="chip" data-resptab="headers" aria-selected="' + (REQ.respTab === 'headers' ? 'true' : 'false') + '">' +
            'Headers<span class="segmented__count" style="margin-left:5px">' + r.headers.length + '</span></button>' +
        '</div>' +
        '<button type="button" class="btn btn--sm" data-copy-resp="1">' + icon('copy') + '复制</button>' +
        '<button type="button" class="btn btn--sm" data-copy-curl="1">' + icon('braces') + '复制为 curl</button>' +
      '</div>' +
    '</div>' +
    '<div class="resp__body"><div class="resp__scroll">' + bodyHtml + '</div></div>' +
    '</section>';
}

function renderHeaders(rows) {
  return '<table class="hdrtable"><thead><tr><th>响应头</th><th>值</th></tr></thead><tbody>' +
    rows.map(function (h) {
      return '<tr><td>' + esc(h[0]) + '</td><td>' + esc(h[1]) + '</td></tr>';
    }).join('') + '</tbody></table>';
}

/* JSON 着色 + 可折叠 */
function highlight(line) {
  var out = '';
  var re = /("(?:[^"\\]|\\.)*")(\s*:)?|(-?\d+(?:\.\d+)?)|([{}\[\],])/g;
  var last = 0, m;
  while ((m = re.exec(line)) !== null) {
    out += esc(line.slice(last, m.index));
    if (m[1]) {
      out += m[2]
        ? '<span class="jkey">' + esc(m[1]) + '</span><span class="jpunct">' + esc(m[2]) + '</span>'
        : '<span class="jstr">' + esc(m[1]) + '</span>';
    } else if (m[3]) {
      out += '<span class="jnum">' + esc(m[3]) + '</span>';
    } else {
      out += '<span class="jpunct">' + esc(m[4]) + '</span>';
    }
    last = m.index + m[0].length;
  }
  out += esc(line.slice(last));
  return out;
}

function renderJson(text) {
  var lines = text.split('\n');
  var out = '';
  var hiddenUntil = null;

  /* 预计算每行的缩进层级与可折叠性 */
  var meta = lines.map(function (ln) {
    var opens = (ln.match(/[{\[]\s*$/) !== null);
    var indent = ln.match(/^\s*/)[0].length;
    return { opens: opens, indent: indent };
  });

  for (var i = 0; i < lines.length; i++) {
    var ln = lines[i];
    var key = 'L' + i;
    var folded = !!REQ.folded[key];

    if (hiddenUntil !== null) {
      if (meta[i].indent > hiddenUntil) continue;
      hiddenUntil = null;
    }

    out += '<div class="jline">' +
      '<span class="jline__no">' + (i + 1) + '</span>' +
      (meta[i].opens
        ? '<button type="button" class="jline__fold" data-fold="' + key + '" aria-expanded="' + (!folded) + '"' +
          ' aria-label="' + (folded ? '展开' : '折叠') + '第 ' + (i + 1) + ' 行">' + icon('chevron') + '</button>'
        : '<span class="jline__nofold"></span>') +
      '<span class="jline__text">' + highlight(ln) + (folded ? '<span class="jpunct"> … </span>' : '') + '</span>' +
      '</div>';

    if (meta[i].opens && folded) hiddenUntil = meta[i].indent;
  }
  return '<div class="json">' + out + '</div>';
}

/* ========== 行号同步 ========== */
function syncGutter() {
  var area = document.getElementById('bodyArea');
  var gutter = document.getElementById('gutter');
  if (!area || !gutter) return;
  var n = area.value.split('\n').length;
  var s = '';
  for (var i = 1; i <= n; i++) s += '<span>' + i + '</span>';
  gutter.innerHTML = s;
  gutter.scrollTop = area.scrollTop;
}

/* ========== 复制 ========== */
function copyText(text, okMsg) {
  var done = function () { toast(okMsg); };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text, done); });
  } else {
    fallbackCopy(text, done);
  }
}
function fallbackCopy(text, done) {
  var ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand('copy'); done(); }
  catch (e) { toast('复制失败,请手动选择内容', 'err'); }
  ta.remove();
}

function buildCurl() {
  var parts = ["curl -X " + REQ.verb, "'" + REQ.url + "'"];
  if (REQ.ignoreCert) parts.push('-k');
  REQ.headers.forEach(function (h) {
    if (h.on && h.k) parts.push("-H '" + h.k + ": " + h.v + "'");
  });
  if (REQ.auth.type !== '无' && REQ.auth.token) {
    parts.push("-H 'Authorization: " + REQ.auth.type + " " + REQ.auth.token + "'");
  }
  if (REQ.bodyType !== 'none' && REQ.body.trim()) {
    parts.push("-d '" + REQ.body.replace(/'/g, "'\\''") + "'");
  }
  return parts.join(' \\\n  ');
}

/* ========== 发送 ========== */
var sendTimer = null;
function sendRequest() {
  var v = validateBody();
  if (!v.ok) { toast('请求体不是合法 JSON,已取消发送', 'err'); return; }
  REQ.respState = 'loading';
  renderView();
  if (sendTimer) clearTimeout(sendTimer);
  sendTimer = setTimeout(function () {
    sendTimer = null;
    if (REQ.auth.type !== '无' && !REQ.auth.token) {
      REQ.resp = {
        status: 401, statusText: '未授权', ms: 24, size: '86 B', direct: true,
        body: '{\n  "code": 401,\n  "message": "缺少或无效的 Authorization 头",\n  "data": null\n}',
        headers: [['content-type', 'application/json;charset=UTF-8'], ['content-length', '86'], ['x-trace-id', 'c18a40f7b9e2415d']]
      };
      REQ.respState = 'ok';
      pushHistory(401, 24);
    } else if (REQ.route === 'direct' && REQ.env === 'prod') {
      REQ.respState = 'error';
    } else {
      var ms = 120 + Math.floor(Math.random() * 90);
      REQ.resp = {
        status: 200, statusText: '成功', ms: ms, size: '123 B', direct: REQ.route !== 'jump',
        body: REQ.resp.status === 200 ? REQ.resp.body
          : '{\n  "code": 200,\n  "message": "成功",\n  "data": {\n    "pageInfo": {\n      "pageNo": 1,\n      "pageSize": 8,\n      "totalNum": 0\n    },\n    "pages": 0,\n    "total": 0,\n    "records": []\n  }\n}',
        headers: [
          ['content-type', 'application/json;charset=UTF-8'],
          ['content-length', '123'],
          ['date', 'Thu, 27 Nov 2026 06:22:14 GMT'],
          ['server', 'nginx'],
          ['x-trace-id', '7f3c91ab20c64e18'],
          ['connection', 'keep-alive']
        ]
      };
      REQ.respState = 'ok';
      pushHistory(200, ms);
    }
    REQ.respTab = 'body';
    REQ.folded = {};
    renderView();
    var btn = document.getElementById('sendBtn');
    if (btn) btn.focus();
  }, 900);
}

function pushHistory(code, ms) {
  var path = '/' + REQ.url.replace(/^https?:\/\//, '').split('/').slice(1).join('/');
  HISTORY.unshift({
    id: 'h' + Date.now(),
    verb: REQ.verb,
    name: path,
    url: REQ.url.replace(/^https?:\/\//, '').split('/')[0],
    time: '刚刚 · ' + code + ' · ' + ms + ' ms'
  });
  if (HISTORY.length > 12) HISTORY.pop();
}

/* ========== 主区事件(委托,渲染后依旧有效) ========== */
viewHost.addEventListener('click', function (e) {
  var el;

  if ((el = e.target.closest('[data-toast]'))) { toast(el.dataset.toast); return; }
  if ((el = e.target.closest('[data-close]'))) { closeTab(el.dataset.close); return; }
  if (e.target.closest('#emptyNew') || e.target.closest('#newReqBtn')) { openApiRequestTab(); return; }

  if ((el = e.target.closest('[data-utab]'))) { REQ.tab = el.dataset.utab; renderView(); return; }
  if ((el = e.target.closest('[data-bodytype]'))) {
    REQ.bodyType = el.dataset.bodytype; renderView(); return;
  }
  if ((el = e.target.closest('[data-authtype]'))) {
    REQ.auth.type = el.dataset.authtype; renderView(); return;
  }
  if ((el = e.target.closest('[data-resptab]'))) { REQ.respTab = el.dataset.resptab; renderView(); return; }
  if ((el = e.target.closest('[data-listtab]'))) {
    REQ.listTab = el.dataset.listtab === 'fav' ? 'fav' : 'hist'; renderView(); return;
  }
  if ((el = e.target.closest('[data-req]'))) {
    var all = FAVORITES.concat(HISTORY);
    var item = all.filter(function (x) { return x.id === el.dataset.req; })[0];
    viewHost.querySelectorAll('[data-req]').forEach(function (b) { b.setAttribute('aria-selected', 'false'); });
    el.setAttribute('aria-selected', 'true');
    if (item) {
      REQ.verb = item.verb;
      if (item.name.indexOf('/') === 0) {
        REQ.url = 'https://' + item.url.replace(/^https?:\/\//, '') + item.name;
      }
      REQ.respState = 'idle';
      renderView();
      toast('已载入请求:' + (item.name || item.url));
    }
    return;
  }
  if ((el = e.target.closest('[data-folder]'))) {
    var open = el.getAttribute('aria-expanded') === 'true';
    el.setAttribute('aria-expanded', open ? 'false' : 'true');
    var next = el.nextElementSibling;
    while (next && next.classList.contains('reqitem')) {
      next.hidden = open;
      next = next.nextElementSibling;
    }
    return;
  }

  if ((el = e.target.closest('[data-fold]'))) {
    var k = el.dataset.fold;
    REQ.folded[k] = !REQ.folded[k];
    renderView();
    var again = viewHost.querySelector('[data-fold="' + k + '"]');
    if (again) again.focus();
    return;
  }

  if ((el = e.target.closest('[data-kv-add]'))) {
    REQ[el.dataset.kvAdd].push({ on: true, k: '', v: '' });
    renderView();
    var inputs = viewHost.querySelectorAll('[data-kv-k^="' + el.dataset.kvAdd + ':"]');
    if (inputs.length) inputs[inputs.length - 1].focus();
    return;
  }
  if ((el = e.target.closest('[data-kv-del]'))) {
    var ref = el.dataset.kvDel.split(':');
    var list = REQ[ref[0]];
    list.splice(Number(ref[1]), 1);
    if (!list.length) list.push({ on: true, k: '', v: '' });
    renderView();
    var btns = viewHost.querySelectorAll('[data-kv-del^="' + ref[0] + ':"]');
    var target = btns[Math.min(Number(ref[1]), btns.length - 1)];
    if (target) target.focus();
    else {
      var addBtn = viewHost.querySelector('[data-kv-add]');
      if (addBtn) addBtn.focus();
    }
    return;
  }

  if (e.target.closest('#sendBtn')) { sendRequest(); return; }
  if (e.target.closest('#retryBtn')) { sendRequest(); return; }
  if (e.target.closest('#abortBtn')) {
    if (sendTimer) { clearTimeout(sendTimer); sendTimer = null; }
    REQ.respState = 'idle'; renderView(); toast('已中止请求'); return;
  }
  if (e.target.closest('#saveBtn')) {
    var path = '/' + REQ.url.replace(/^https?:\/\//, '').split('/').slice(1).join('/');
    FAVORITES.push({ id: 'f' + Date.now(), folder: 'avs', verb: REQ.verb, name: path, url: REQ.url });
    REQ.listTab = 'fav';
    var t = TABS.filter(function (x) { return x.id === activeTab; })[0];
    if (t) t.dirty = false;
    renderTabs(); renderView();
    toast('已保存到收藏'); return;
  }
  if (e.target.closest('#formatBtn')) {
    try {
      REQ.body = JSON.stringify(JSON.parse(REQ.body), null, 2);
      renderView();
      toast('已格式化 JSON');
    } catch (err) { toast('JSON 有语法错误,无法格式化', 'err'); }
    return;
  }
  if ((el = e.target.closest('[data-copy-body]'))) { copyText(REQ.body, '请求体已复制'); return; }
  if ((el = e.target.closest('[data-copy-resp]'))) {
    copyText(REQ.respTab === 'body' ? REQ.resp.body
      : REQ.resp.headers.map(function (h) { return h[0] + ': ' + h[1]; }).join('\n'), '响应内容已复制');
    return;
  }
  if ((el = e.target.closest('[data-copy-curl]'))) { copyText(buildCurl(), 'curl 命令已复制'); return; }
  if ((el = e.target.closest('[data-copy-log]'))) {
    var log = document.getElementById('termLog');
    copyText(log ? log.textContent : '', '终端输出已复制');
    return;
  }
  if (e.target.closest('#consoleRun')) { runConsoleCmd(); return; }
});

/* 输入与选择 */
viewHost.addEventListener('input', function (e) {
  var el = e.target;
  if (el.id === 'bodyArea') {
    REQ.body = el.value;
    syncGutter();
    var v = validateBody();
    var box = document.getElementById('bodyValidation');
    if (box) {
      box.dataset.state = v.ok ? 'ok' : 'err';
      box.innerHTML = icon(v.ok ? 'check' : 'alert') + esc(v.msg);
    }
    return;
  }
  if (el.id === 'urlInput') {
    REQ.url = el.value;
    var sent = document.getElementById('sentUrl');
    if (sent) sent.textContent = REQ.url;
    return;
  }
  if (el.id === 'tokenInput') { REQ.auth.token = el.value; return; }
  if (el.id === 'listSearch') {
    listQuery = el.value.trim();
    renderView();
    var again = document.getElementById('listSearch');
    if (again) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); }
    return;
  }
  if (el.dataset && el.dataset.kvK) { setKv(el.dataset.kvK, 'k', el.value); return; }
  if (el.dataset && el.dataset.kvV) { setKv(el.dataset.kvV, 'v', el.value); return; }
});

viewHost.addEventListener('change', function (e) {
  var el = e.target;
  if (el.id === 'envSel') {
    REQ.env = el.value;
    var hosts = { prod: '172.16.28.54:10002', test: '10.255.60.221:10002', dev: '172.16.28.131:10002' };
    var tail = REQ.url.replace(/^https?:\/\//, '');
    var path = tail.indexOf('/') === -1 ? '' : tail.slice(tail.indexOf('/'));
    REQ.url = 'https://' + hosts[REQ.env] + path;
    REQ.respState = 'idle';
    renderView();
    toast('已切换到' + ENV_NAME[REQ.env] + '环境:' + hosts[REQ.env]);
    return;
  }
  if (el.id === 'verbSel') { REQ.verb = el.value; renderView(); return; }
  if (el.id === 'routeSel') { REQ.route = el.value; return; }
  if (el.id === 'certChk') { REQ.ignoreCert = el.checked; return; }
  if (el.dataset && el.dataset.kvOn) {
    var ref = el.dataset.kvOn.split(':');
    REQ[ref[0]][Number(ref[1])].on = el.checked;
    var badge = viewHost.querySelector('[data-utab="' + ref[0] + '"] .utab__badge');
    if (badge) badge.textContent = String(filledCount(REQ[ref[0]]));
    return;
  }
});

function setKv(ref, field, value) {
  var p = ref.split(':');
  var row = REQ[p[0]][Number(p[1])];
  if (!row) return;
  row[field] = value;
  var badge = viewHost.querySelector('[data-utab="' + p[0] + '"] .utab__badge');
  if (badge) badge.textContent = String(filledCount(REQ[p[0]]));
}

/* 失焦校验:只有填过又清空才报错 */
viewHost.addEventListener('focusout', function (e) {
  if (e.target.id !== 'tokenInput') return;
  var field = document.getElementById('tokenField');
  var err = document.getElementById('tokenErr');
  if (!field || !err) return;
  var invalid = REQ.auth.type !== '无' && e.target.value.trim() === '';
  field.dataset.invalid = invalid ? 'true' : 'false';
  err.hidden = !invalid;
});

/* 回车发送 / 终端回车执行 */
viewHost.addEventListener('keydown', function (e) {
  if (e.target.id === 'urlInput' && e.key === 'Enter') { e.preventDefault(); sendRequest(); return; }
  if (e.target.id === 'consoleCmd' && e.key === 'Enter') { e.preventDefault(); runConsoleCmd(); return; }
  if (e.target.id === 'listSearch' && e.key === 'Escape') {
    listQuery = ''; renderView();
    var again = document.getElementById('listSearch');
    if (again) again.focus();
  }
});
viewHost.addEventListener('submit', function (e) { e.preventDefault(); });
viewHost.addEventListener('scroll', function (e) {
  if (e.target.id === 'bodyArea') {
    var g = document.getElementById('gutter');
    if (g) g.scrollTop = e.target.scrollTop;
  }
}, true);

function runConsoleCmd() {
  var input = document.getElementById('consoleCmd');
  var log = document.getElementById('termLog');
  if (!input || !log) return;
  var cmd = input.value.trim();
  if (!cmd) { toast('请输入要执行的命令', 'err'); input.focus(); return; }
  var t = TABS.filter(function (x) { return x.id === activeTab; })[0];
  var prompt = (t && t.view === 'db' && DB_INFO[t.id]) ? DB_INFO[t.id].prompt : '$';
  var appended = esc(cmd) + '\n<i>命令已下发,等待目标主机返回…</i>\n<b>' + esc(prompt) + '</b> ';
  if (t && t.view === 'db' && DB_INFO[t.id]) DB_INFO[t.id].log += appended;
  else if (t) TERM_LOG[t.id] = (TERM_LOG[t.id] || '') + appended;
  log.innerHTML = log.innerHTML + appended;
  log.scrollTop = log.scrollHeight;
  input.value = '';
  input.focus();
}

/* ========== 全局控件 ========== */
var html = document.documentElement;
var themeBtn = document.getElementById('themeToggle');
var themeIcon = document.getElementById('themeIcon');
var themeLabel = document.getElementById('themeLabel');

themeBtn.addEventListener('click', function () {
  var dark = html.dataset.theme === 'dark';
  html.dataset.theme = dark ? 'light' : 'dark';
  themeIcon.innerHTML = '<use href="#i-' + (dark ? 'moon' : 'sun') + '"/>';
  themeLabel.textContent = dark ? '深色' : '浅色';
  themeBtn.setAttribute('aria-label', dark ? '切换深色模式' : '切换浅色模式');
});

var treePanel = document.getElementById('treePanel');
var treeToggle = document.getElementById('treeToggle');
treeToggle.addEventListener('click', function () {
  var collapsed = treePanel.dataset.collapsed === 'true';
  treePanel.dataset.collapsed = collapsed ? 'false' : 'true';
  treeToggle.setAttribute('aria-pressed', collapsed ? 'true' : 'false');
});

document.querySelector('.rail').addEventListener('click', function (e) {
  var btn = e.target.closest('[data-nav]');
  if (!btn) return;
  document.querySelectorAll('.rail__btn').forEach(function (b) { b.removeAttribute('aria-current'); });
  btn.setAttribute('aria-current', 'page');
  var nav = btn.dataset.nav;
  if (nav === 'projects') {
    treePanel.dataset.collapsed = 'false';
    treeToggle.setAttribute('aria-pressed', 'true');
  } else if (nav === 'api') {
    var apiTab = TABS.filter(function (t) { return t.view === 'api'; })[0];
    if (apiTab) { activeTab = apiTab.id; renderTabs(); renderView(); }
    else openApiRequestTab();
  } else {
    toast(btn.dataset.tip + '面板待接入');
  }
});

document.querySelector('.brandbar').addEventListener('click', function (e) {
  var el = e.target.closest('[data-toast]');
  if (el) toast(el.dataset.toast);
});

document.addEventListener('keydown', function (e) {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'w') {
    if (activeTab) { e.preventDefault(); closeTab(activeTab); }
  }
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    var t = TABS.filter(function (x) { return x.id === activeTab; })[0];
    if (t && t.view === 'api') { e.preventDefault(); sendRequest(); }
  }
});

/* ========== 启动 ========== */
renderTree();
renderTabs();
renderView();
