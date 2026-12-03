好，开始迁到 D:\Project\ShellDeck。做法：
- 用**复制**，不是剪切：原来的目录先不动，新目录能正常打包、测试都通过后，你确认了再删旧的
- 四个文件夹都搬：shelldeck（客户端）、shelldeck-server（后台）、shelldeck-it（测试）、design（设计图）
- 不搬 release 文件夹（8.4G，都是以前打的安装包，桌面 shelldeck 文件夹里已经有了），也不搬 node_modules，到新目录重新安装
- 搬完在新目录重新打包一次 + 跑一遍测试，确认没问题，再把两个项目提交到 git（有版本记录、能回退）

做完告诉你。
