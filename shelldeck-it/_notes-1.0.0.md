ShellDeck 1.0.0

界面按设计稿全面改版：SSH、MySQL/PG、Redis、Kafka、ES、ZooKeeper、Nacos、新建连接、锁屏。

新功能
- 项目锁：给单个项目设密码，锁定后连接打不开、内容看不到，密码单独加密
- 连接可以不保存密码，每次连接时输入（公用电脑用）
- 电脑锁屏时 ShellDeck 一起锁定（设置里可改为空闲 N 分钟锁定或关闭）
- 锁屏界面新设计，跟随系统主题，可单独设置锁屏背景图
- MySQL 新增查询（多个查询标签）
- 命令库新增 Docker / Docker Compose、K8s、K3s 常用命令，以及 AISS 运维命令

安全修复
- SSH 主机密钥校验（首次记录指纹，变化时拒绝连接）
- 只读模式拦截更多写操作（SET GLOBAL、INTO OUTFILE、LOAD_FILE 等）
- Electron 升级到 45

问题修复
- 锁定后再解锁，旧页面叠在新页面上
- 终端搜索上下切换时反复弹出「已复制」
- ES 筛选栏滚动时固定在顶部
