# ShellDeck

面向现场交付和运维的 Windows 桌面工具。按「项目 / 环境」管理服务器和中间件连接，一个窗口里完成登录、查日志、传文件、看数据、改配置。

给在客户现场做交付的人用：连接多、环境杂、生产和测试容易点错、客户网络出不去互联网。

- 客户端：Electron 45 + TypeScript，当前 1.1.3
- 服务端：Fastify + PostgreSQL 16 + nginx，Docker 部署，当前 1.1.0

## 功能

**连接**

SSH、MySQL、PostgreSQL、Redis、Kafka、Elasticsearch、ZooKeeper、Nacos。连接按 项目 → 环境（生产 / 测试 / 开发）组织，树里按 服务器 / 数据库 / 缓存 / 中间件 / 控制台 分组。内网不通时可以配多级跳板机。支持从 Xshell 的 `.xsh` 会话导入。

**终端与文件**

多标签终端，可左右 / 上下分屏。SFTP 浏览和传文件，远程文件可以本地编辑后自动回传，支持 ZMODEM（`rz` / `sz`）。会话日志去掉控制字符后保存成纯文本。

**数据与中间件**

SQL 查询多标签结果（信息 · 结果 1 · 结果 2），选中文字时按钮变「执行选中」，带表结构视图和建表改表界面。Redis 按类型查看改键；Kafka 看 topic 和消息；ES 查询、字段选择、一键复制 JSON；ZK 看节点；Nacos 看配置。

**工具箱**

内置 18 个常用工具：软件下载、网络探测、JSON 格式化、JSON ⇄ XML、Markdown、文本对比、正则测试、Base64、URL 编解码、GBK 编码转换、JWT 解码、哈希校验、证书解析、CSV → SQL、Cron 表达式、时间戳、子网计算。

**软件下载（工具包）**

客户现场常常下不动软件。先把 Wireshark、Notepad++、JDK 这类安装包上传到公司服务端，现场从内网下载，还能直接传到 SSH 服务器上。大文件分块传输，断点续传，sha256 校验。

**常用命令库**

按 Linux / Docker / K8s / K3s / tcpdump 分类，内置 Docker Compose、K3s 运维等几百条命令，可以收藏和自己添加。

**其他**

主机监控（纯 SSH，不装 agent，读 /proc 和 df / ps / ss）、端口转发、HTTP 接口调试、局域网扫描、证书中心、定时任务。

## 安全

放在公用电脑上也能用：

- **只读模式**：拦截写入命令、删除重命名文件、写 SQL。新建或移动到生产环境时自动开启。
- **危险命令确认**：`rm -rf`、`FLUSHALL`、`DROP` 等要输入连接名才执行。
- **主密码**：所有密码和私钥用主密码加密存在本机保险库，不写进项目包。
- **项目锁**：给单个项目另设密码。锁定后连接打不开、内容看不到，密码单独加密。
- **不保存密码**：某个连接可以选每次连接时输入，关闭后就忘掉。
- **锁屏**：电脑锁屏时一起锁定，也可以改成空闲 N 分钟。
- **SSH 主机密钥校验**：首次连接记录指纹，之后变了就拒绝连接。

## 目录结构

```
shelldeck/          客户端（Electron）
  src/main/         主进程：连接驱动、保险库、团队同步、更新
  src/renderer/     界面：项目树、终端、SQL / Redis / Kafka / ES 标签页、工具箱
shelldeck-server/   服务端（Fastify + PostgreSQL）
  src/              版本发布、软件包、团队、鉴权
  deploy/           docker-compose 和 nginx 配置
  migrations/       建表脚本
shelldeck-it/       集成测试：178 个脚本，真实服务器 + 截图验证
design/             设计稿：49 个 HTML 原型和截图，prd.md 是需求
```

## 开发

需要 Node.js 20+。

```bash
cd shelldeck
npm install
npm start                 # 构建并启动
npm test                  # 单元测试（245 个）
npm run dist              # 打包，产物在 release/
```

国内网络下载 Electron 慢，打包时加镜像：

```bash
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ npm run dist
```

集成测试直接用 Electron 跑脚本，会连真实的测试服务器并截图：

```bash
cd shelldeck-it
../shelldeck/node_modules/.bin/electron shot76.js
```

## 服务端

部署和接口说明见 [shelldeck-server/README.md](shelldeck-server/README.md)。

发布新版本：打包后上传到服务端，`--min-version` 等于本次版本号就是强制升级。

```bash
cd shelldeck
SHELLDECK_SERVER=https://<server>:8443 \
SHELLDECK_TOKEN=<token> \
SHELLDECK_CA=../shelldeck-server/.local/server.pem \
node tools/publish.js --notes-file notes.md --min-version 1.1.3
```

客户端启动时向 `/api/v1/update/check` 查版本，服务端返回 `mandatory` 决定是否强制升级，可以按百分比灰度。

## 约定

- 所有密码、令牌、证书私钥都不进代码库。`.local/`、`.env` 和测试密钥已在 `.gitignore` 里。
- `node_modules/`、`dist/`、`release/` 不提交。
- 改界面前先看 `design/` 里对应的设计稿。
