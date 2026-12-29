# Agent Web Plus 数据与升级

**Agent Web Plus** 是独立维护的浏览器工作台，面向 **Pi Agent** 与 **Codex** 双引擎；两者共享同一个网页工作台前端与同一套后台服务。界面左上角切换菜单显示为 **Pi Agent** 与 **Codex**。

官方 Release 安装包统一命名为 `agent-web-plus-<版本>.tgz`（例如 `agent-web-plus-1.4.10.tgz`），仅从 [`koxircom/agent-web-plus` GitHub Releases](https://github.com/koxircom/agent-web-plus/releases) 获取。GitHub 仓库为 `koxircom/agent-web-plus`。

## 命令与安装包

使用 `agent-web` 启动服务，支持端口、监听地址及 `--no-open` 选项。官方发布包命名规范统一使用 `agent-web-plus-<版本>.tgz`。

## 数据目录：原位接续

默认目录为 `~/.pi/agent`。已有 `PI_CODING_AGENT_DIR` 配置优先保留；不能因升级自动切到空目录。不复制、合并、重建或删除原数据。

可使用 `AGENT_WEB_DATA_DIR` 指向既有数据目录。若同时配置两个目录变量，它们必须指向同一个目录；冲突时拒绝启动，错误中不输出路径或凭据。支持实际指向同一目录的符号链接。

例如原先配置 `PI_CODING_AGENT_DIR=/srv/my-agent`，升级后保持它即可：

```bash
agent-web --no-open
```

目录内容沿用当前实际存储格式：

- `sessions/`：Pi 原会话及分支身份。
- `settings.json`、模型配置、登录信息和扩展状态：原文件继续使用，未知配置字段保留。
- `execution-engines.json`：Codex 执行端连接设置继续使用。
- Codex 的原生历史、队列、目标和置顶仍由原执行环境及配置中的 `historyHome`、`dataDirectory` 管理；不得因升级重新创建另一套 Codex 配置或复制聊天数据库。

## 浏览器与服务地址

浏览器 localStorage、IndexedDB、Cookie、会话 ID、同步事件名和服务端持久文件名属于既有数据协议，继续保留以兼容历史数据，不随品牌名称全局替换。默认端口仍为 30141。

保持同一协议、主机和端口，可继续使用浏览器原有的草稿、偏好和缓存。更换域名或端口会形成不同浏览器存储来源，不在自动迁移范围内。服务端历史须继续读取同一数据目录。

## 升级检查

在临时 HOME 中准备既有格式会话、置顶与设置，使用 `agent-web` 启动读取，保留原始文件校验值，验证内容和会话身份不变。另验证自定义旧目录、新别名、变量冲突拒绝及命令入口。真实用户数据只做只读检查，不执行合并或迁移写入。
