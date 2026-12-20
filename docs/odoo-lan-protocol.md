# Odoo LAN 协作锁协议与免 SSH 传输配置指南 (`odoo-addon-lan-v1`)

本文档说明 Agent Web Plus 与 `bin/odoo-addon-lock.py` 协同使用的局域网 Odoo 协作锁协议（`odoo-addon-lan-v1`），以及免 SSH 的 `http` / `shared-dir` 传输配置方式。

## 核心协作原则：Git Worktree 并行开发 + 短租约部署窗口锁

1. **并行改码优先使用 Git Worktree**
   - 多个会话同时修改代码时，应各自在独立的 Git Worktree（`<repo>-worktrees/<branch>`）中开发与自测，避免直接在同一工作目录互相覆盖文件。
2. **仅在共享环境部署窗口使用短租约自动回收锁**
   - 仅当多个会话或实例需要写入同一个共享部署目标（例如共享测试容器或独占外部资源）时，再通过 `odoo_addon_lock` / `resource_lock` 申请短租约锁。
3. **短租约（TTL）、心跳续租与自动回收**
   - 默认租约 TTL 为 **15 分钟（900 秒）**，交接 (`handoff`) 默认保留 **10 分钟（600 秒）**。
   - 会话处于忙碌执行期间，宿主扩展每 60 秒自动发送心跳续租（`renew`）；会话结束进入空闲宽限（默认 120 秒）后，若开启 `autoReleaseOnIdle` 会自动调用 `release_by_session` 释放。
   - 权威端在每次事务入口自动清理已过期租约并唤醒下一位 FIFO 排队者；管理员也可在 Web UI「设置 → 协作接力」中执行「清理过期锁」或经两步内联确认后执行 `force_release`。

---

## 传输模式与配置样例

配置文件默认路径为：`<PI_CODING_AGENT_DIR>/state/odoo-lan-config.json`（未配置时默认 `<HOME>/.pi/agent/state/odoo-lan-config.json`）。

> **安全红线**：切勿在仓库、文档或公开日志中写入任何真实密码、真实 Bearer Token 或私钥内容；以下样例均使用占位符。

### 模式一：`transport: "http"`（跨节点/跨容器推荐，免 SSH）

在权威节点启动零第三方依赖的 `serve-http` 守护进程，并使用 Bearer Token 鉴权（推荐通过 `--token-file` 或环境变量注入）：

```bash
python3 bin/odoo-addon-lock.py serve-http \
  --host 0.0.0.0 \
  --port 19325 \
  --state-root /var/lib/odoo-addon-lock \
  --token-file /run/secrets/odoo_lan_token
```

支持的 HTTP 端点：
- `GET /health`：健康检查。
- `GET /snapshot`：返回当前 `odoo-addon-lan-v1` 权威快照。
- `POST /command`：提交 `status` / `acquire` / `release` / `cancel` / `ack` / `renew` / `release_by_session` / `force_release` 等指令。

客户端（或权威同机 HTTP 客户端）配置样例：

```json
{
  "version": 1,
  "enabled": true,
  "instanceId": "workstation:30141",
  "instanceLabel": "Workstation-30141",
  "role": "client",
  "transport": "http",
  "authorityScript": "bin/odoo-addon-lock.py",
  "http": {
    "url": "http://authority.example.invalid:19325",
    "tokenFile": "/run/secrets/odoo_lan_token",
    "pollIntervalMs": 3000
  }
}
```

> 说明：`http.token` 与 `http.tokenFile` 二选一即可；生产与测试环境均建议优先使用权限受控的 `tokenFile`（如 `0600`），避免明文 token 落盘到普通配置中。

### 模式二：`transport: "shared-dir"`（同宿主机多容器共享卷，免 SSH）

当多个 Agent Web Plus 容器运行在同一宿主机（例如同一台 NAS）并挂载了同一个锁状态卷时，可直接通过共享目录运行权威 CLI/IPC，无需 SSH 与端口暴露：

```json
{
  "version": 1,
  "enabled": true,
  "instanceId": "lan-host:30142",
  "instanceLabel": "宿主机-30142",
  "role": "client",
  "transport": "shared-dir",
  "sharedStateRoot": "/shared-locks/odoo-lan",
  "authorityScript": "bin/odoo-addon-lock.py"
}
```

### 模式三：`transport: "ssh"`（兼容既有 SSH 通道）

若跨主机既无法开放 LAN HTTP 端口也没有共享卷，可保留既有 SSH 通道模式（缺省 `transport` 时向后兼容为 `"ssh"`）：

```json
{
  "version": 1,
  "enabled": true,
  "instanceId": "remote-node:30141",
  "instanceLabel": "远端节点30141",
  "role": "client",
  "transport": "ssh",
  "authorityScript": "/workspace/bin/odoo-addon-lock.py",
  "ssh": {
    "host": "authority.example.invalid",
    "port": 2222,
    "user": "deploy",
    "identityFile": "/root/.ssh/id_ed25519_placeholder",
    "container": "odoo-lock-authority"
  }
}
```

---

## 隐私与故障降级（Fail-Closed）契约

- **公开接口零敏感凭据**：`GET /api/collaboration` 与 `POST /api/collaboration` 绝不返回 `sessionId`、`token`、`generation`、`ownerPid`、`handoffId`、`queueId`；未命名会话标题统一脱敏为 `未命名会话（标题尚未生成）`。
- **故障严格显式暴露**：当配置损坏或权威节点不可达时，公开状态接口会输出 `odoo:authority_status`（`status: "unknown"`）异常卡片，绝不伪装成空闲绿空状态。
