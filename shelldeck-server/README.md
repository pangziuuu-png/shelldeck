# ShellDeck 服务端

第一期：版本升级（发布、灰度、强制升级、下载、统计）。第二期团队功能的表已经建好（`src/migrations/001_init.sql` 后半部分），接口以后加。

结构：nginx（HTTPS、上传）→ server（Node.js + TypeScript，Fastify）→ PostgreSQL 16。安装包存在 `deploy/data/files`，存储层是接口（`src/storage.ts`），以后可换 MinIO / 对象存储。

## 部署（Linux + Docker）

```bash
cd deploy
cp .env.example .env
vi .env                      # 改 POSTGRES_PASSWORD（openssl rand -base64 24）和 PUBLIC_URL
```

**证书**：放到 `deploy/certs/server.pem` 和 `server.key`。

- 有域名：用正式证书（例如 Let's Encrypt），`SERVER_NAME` 填域名。
- 只有内网 IP：生成自签证书，把 IP 写进证书（客户端会校验）：

```bash
IP=192.168.1.20
openssl req -x509 -newkey rsa:2048 -nodes -days 3650 \
  -keyout certs/server.key -out certs/server.pem \
  -subj "/CN=ShellDeck" -addext "subjectAltName=IP:$IP"
```

自签证书的 `server.pem` 之后要内置到 ShellDeck 客户端里，客户端只信任这一张，不需要每台电脑手动导入。

启动、建管理员、建发布令牌：

```bash
mkdir -p data/files && chown -R 1000:1000 data/files     # 服务以非 root（uid 1000）运行，要能写安装包目录
docker compose up -d --build
docker compose exec server node dist/src/cli.js create-admin admin      # 按提示输两次密码
docker compose exec server node dist/src/cli.js create-token ci         # 打印一次，给发布脚本用
curl -k https://$IP/healthz                                             # {"ok":true}
```

以后要走外网：配域名和正式证书，改 `.env` 里的 `PUBLIC_URL`、`SERVER_NAME`，重启即可，数据不用动。

### 备份

```bash
docker compose exec -T db pg_dump -U shelldeck shelldeck | gzip > backup-$(date +%F).sql.gz
tar czf files-$(date +%F).tgz data/files
```

### 升级服务端

```bash
git pull && docker compose up -d --build     # 启动时自动执行数据库迁移
```

## 发布新版本（在打包的电脑上）

```bat
cd shelldeck
npm run dist
set SHELLDECK_SERVER=https://192.168.1.20
set SHELLDECK_TOKEN=sdt_...
set SHELLDECK_CA=C:\path\server.pem          :: 自签证书时
node tools/publish.js --notes-file notes.md                     :: 全量发布
node tools/publish.js --rollout 20                              :: 先推 20% 的设备
node tools/publish.js --min-version 0.21.0                      :: 低于 0.21.0 必须升级
node tools/publish.js --channel beta                            :: 测试渠道
node tools/publish.js --draft                                   :: 只上传，到后台再发布
```

每个文件上传后用 sha512 校验，不一致会拒绝并提示重传。

## 规则

- **灰度**：每台设备对每个版本有固定的 0～99 分桶，从 10% 调到 30% 时，原来的 10% 仍在里面。灰度外的设备拿到的是上一个全量版本。
- **强制升级**：低于某个已发布版本 `min_version` 的客户端必须升级，而且不受灰度限制（不然需要升级的设备可能收不到）。暂停该版本后强制随之取消。
- **状态**：草稿 → 已发布 ⇄ 暂停 → 撤回。已发布的版本不能改文件、不能删除，只能撤回（撤回后不再提供下载）。要修问题就发新版本号。
- **渠道**：测试渠道的客户端也会收到正式版；正式渠道收不到测试版。
- **设备**：客户端生成随机 ID，只记录版本、渠道、是否便携版和最后在线时间，不收集个人信息。

## 安全

- 密码 scrypt 存储；连续 5 次输错锁 15 分钟；同 IP 登录限速；不存在的用户名和密码错误返回同样的提示。
- 会话令牌和 API 令牌只存 sha256，令牌明文只在创建时显示一次。发布令牌只能建草稿、上传、发布，不能管用户或看统计。
- 改密码、停用、改角色后，该用户的其他会话全部失效；至少保留一个可用管理员。
- 上传的文件名、类型、大小都校验，存储路径由服务端生成；下载链接带文件 ID，名字对不上返回 404。
- 管理操作全部写审计日志（不含密码）；服务日志屏蔽 Authorization 头。
- 数据库只在 Docker 内网，不对外开端口。数据库密码还是 `change-me` 这类示例值时服务拒绝启动。
- 客户端 IP 以 nginx 看到的来源地址为准（nginx 覆盖 X-Forwarded-For，服务端只信任一层代理），自己伪造的头绕不过登录限速，也写不进审计日志。
- 只给办公网用：编辑 `deploy/allow.conf`，取消注释里的 `allow 网段;` 和 `deny all;`，再 `docker compose restart nginx`。默认不限制。
- 安装包目前没有代码签名。客户端只信任内置的服务器证书，下载后核对 sha512，网络上的中间人改不了包；但持有发布令牌的人可以发布任意安装包，所以：
  - 发布令牌只放在打包的那台电脑上（`set SHELLDECK_TOKEN=...` 只在当前命令行窗口有效，不要写进脚本或提交到 git）；
  - 负责打包的人变了、电脑换了或怀疑泄露时，在管理后台「令牌」里撤销旧的，再 `create-token` 建新的；
  - 升级服务器的 443 端口只对办公网开放（见上一条）。
- 第二期团队功能：密码、私钥、证书这些敏感信息在客户端加密后再上传，服务器只存密文（`team_secrets.ciphertext`），服务器上没有解密的钥匙。

## 接口

公开（客户端用）：

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/v1/update/check?version=&channel=&device=&portable=1` | 返回是否有新版本、更新说明、是否强制、下载地址和 sha512 |
| GET | `/update/win-x64/{stable\|beta}/latest.yml` | electron-updater 的更新源（头 `X-Client-Version`、`X-Device-Id`） |
| GET | `/files/{id}/{文件名}` | 下载，支持 Range 和多段 Range（增量下载） |
| GET | `/healthz` | 健康检查 |

管理（`Authorization: Bearer <会话或令牌>`）：

| 方法 | 路径 | 权限 |
|---|---|---|
| POST | `/api/v1/auth/login`、`/logout`；GET `/me`；POST `/password` | — |
| GET/POST | `/api/v1/admin/releases` | 列表：管理员；新建：管理员或发布令牌 |
| GET/PATCH/DELETE | `/api/v1/admin/releases/{id}` | 管理员（改说明、灰度、强制版本、暂停/撤回；删除仅草稿） |
| PUT | `/api/v1/admin/releases/{id}/files?kind=nsis\|blockmap\|portable&name=&sha512=` | 管理员或发布令牌，原始字节流 |
| POST | `/api/v1/admin/releases/{id}/publish` `{rollout}` | 管理员或发布令牌 |
| GET | `/api/v1/admin/stats?days=30` | 管理员 |
| GET/POST/PATCH | `/api/v1/admin/users` | 管理员 |
| GET/POST/DELETE | `/api/v1/admin/tokens` | 管理员 |
| GET | `/api/v1/admin/audit` | 管理员 |

错误统一是 `{"error":{"code":"...","message":"中文说明"}}`。

## 开发

```bash
npm install
npm test                          # 单元 + 接口测试（PGlite：进程内真 Postgres，不需要装数据库）
node test/e2e-dev.mjs             # 用真实 HTTP + publish.js 上传 ../shelldeck/release 里的安装包，electron-updater 解析校验
node test/e2e-prod-path.mjs       # 跑生产入口 index.js / cli.js + pg 驱动（PGlite 当 Postgres 服务）
```
