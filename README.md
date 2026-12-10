# Agent Web Plus

**在电脑和手机的同一个网页工作台，使用 Pi Agent 与 Codex。**

**Agent Web Plus** 是包含 **Pi Web Plus** 与 **Codex Web Plus** 两大入口的统一浏览器工作台。其中，**Pi Web Plus** 作为 Pi Agent 的 Web 入口，在 Web 服务所在环境运行；**Codex Web Plus** 作为 Codex 的 Web 入口，通过项目内置执行端连接你自己的 Codex CLI。两者共享同一个工作台前端与后台服务实例，无需分别安装；共用聊天、输入框、会话导航与设置界面，切换时保留各自的会话和工作目录。

手机是同一后台的访问入口。将 Web 服务部署在自己的电脑、WSL 或服务器后，可以在另一台设备上继续查看同一会话、跟踪执行过程、发送后续消息。

[下载安装包](https://github.com/koxircom/agent-web-plus/releases/latest) · [Codex 配置](docs/codex-engine.md) · [旧用户升级](docs/agent-web-compatibility.md) · [反馈问题](https://github.com/koxircom/agent-web-plus/issues)

## 视频介绍

点击下方播放器，即可在当前页面观看完整介绍，无需下载。

https://github.com/user-attachments/assets/e9a60ee1-a29c-447c-8a8f-9ac49dc8a0ca

介绍 Agent Web Plus 双入口、Pi Agent 与 Codex 切换、电脑与手机接续会话，以及 Codex 连接配置。包含中文解说、中文字幕和真实界面演示，时长 2分03秒。

[可选：保存 MP4 到手机（1080p · 约8.8MB）](https://github.com/koxircom/agent-web-plus/releases/download/v1.4.2/Agent-Web-Plus-Introduction-1080p.mp4)

## 核心特性与 v1.30 全面升级

面向个人开发者、团队协同与跨设备远程开发场景，**v1.37.0** 在视觉体验、权限隔离、工程闭环与响应性能上完成全面升级：

- **黑曜石内嵌画布视觉系统与极简交互**：借鉴桌面级深色工作台设计语言，采用深石墨外框（`#111114`）包裹圆角黑曜石主画布（`#070708`），配合胶囊式悬浮会话栏、白色单色主点缀、全局去粗焦点框以及浅色/暗黑/纯黑多主题平滑切换；会话列表支持右键多选与 `Shift+Click` 连续多选，顶栏工具安全审批改为纯图标触发弹出菜单（请求批准 / 帮我批准 / 完全访问权限）。
- **企业级多用户隔离与四层 ACL 权限工作台**：支持邮箱/bcrypt 账号认证与独立「账户与权限管理」弹窗；管理员可维护账号与权限组（内置销售、采购、生产、财务、研发 5 套岗位预设），普通成员可清晰查看个人生效权限明细；服务端硬隔离读写路由与写工具降权，前端按有效权限自适应隐藏受限入口并消除冗余 403 探测。
- **全链路前端与接口响应加速**：治理空闲轮询与本地存储高频写入，隔离大流式消息树样式重算，支持长会话流畅滚动、`/api/auth/providers` 启动预热与指纹化 SWR 缓存、`SessionHistoryPool` 会话切换单飞合流、设置页关键数据预取以及 SSR 首屏用户态注水，显著降低页面卡顿与切换延迟。
- **工程交付闭环与多 Agent 协同**：配套 Pi Agent & Pi Durable `1.9.0` 运行时，内置顶栏单线程 Git Commit / Push / PR 交付胶囊与多文件 Diff 审阅、交互式 Artifacts 画布（HTML / React / Mermaid / PlantUML）、按回合工作区代码快照回滚、LSP 智能场景启停与错误自学习熔断、Swarm 多 Agent 分角色协同、飞书 Webhook 通知及自动复盘经验检索。

## 在 Pi Agent 与 Codex Agent 之间切换

**左上角的 Agent 名称就是切换入口。** 点击名称旁的下拉箭头，在 **Pi Agent**（对应 Pi Web Plus 入口）与 **Codex**（对应 Codex Web Plus 入口）之间选择。手机和电脑使用同一个入口。

### 第一次启用 Codex

1. 在执行主机准备自己的 **Codex CLI**、登录状态和工作区，并启动本项目附带的 Codex 执行端。执行端通常运行在 Linux / WSL，需要 Python 3.11+，不强制使用 Docker。
2. 打开 **设置 → 执行引擎**，启用 **Codex**，填写 Web 服务端可访问的执行端地址。只有执行端启用了密码认证时才填写对应账号和密码。
3. 点击 **保存设置**，再点击 **检测已保存配置**，确认连接和工作区可用。
4. 回到左上角，点击 **Pi Agent ▾ → Codex**，选择工作目录，打开已有 Codex 会话，或点击 **＋** 新建 Codex 会话。
5. 要继续使用 Pi，点击 **Codex ▾ → Pi Agent**。Pi 的模型仍在 **设置 → 模型** 中配置，Codex 使用执行主机自己的 CLI 登录及模型配置。

Codex 未启用时，下拉菜单中的 Codex 选项不可选。开启开关本身不会安装 CLI 或启动执行端，完整步骤见 [Codex 安装与连接](docs/codex-engine.md)。

### 切换后，哪些内容会跟着变化

| 项目 | Pi Agent | Codex Agent |
| --- | --- | --- |
| 会话列表 | Pi 的本机会话 | Codex 执行端允许访问的原生会话 |
| 工作目录 | Web 服务所在环境的目录 | Codex 执行主机上的工作区目录 |
| 新建会话 | 「＋」创建 Pi 会话 | 「＋」创建 Codex 会话 |
| 模型与登录 | Pi 的模型提供方、凭据与配置 | Codex CLI 自己的登录、模型与思考深度 |
| 执行能力 | Pi 工具、扩展、技能等能力 | 执行端声明支持的 Codex 原生能力 |

聊天布局、输入框、图片编辑、会话导航和设置仍使用同一套前端。两种引擎各自保留会话归属和工作目录；切换不会把 Pi 会话转换成 Codex 会话，也不会停止原来在后台运行的任务。新建会话使用当前选中的 Agent。

## Codex Agent 可以做什么

- **继续原生会话**：查看 Codex 工作区、会话历史、模型回复和工具执行过程，发送文本、图片和文件附件；长会话可通过轮次导航定位。
- **排队与引导**：给运行中的任务添加普通后续消息，查看或调整队列，取回、删除条目，或将排队内容引导到当前任务。断线后从后台核对状态与交接记录。
- **目标与计划**：使用 Codex 原生目标和计划模式，目标摘要持续显示在输入框上方。发送成功后，下一条输入回到普通模式；已有目标继续按原生状态显示。
- **上下文与用量**：查看上下文占用和 Token 消耗；在用量统计中选择 **Pi Agent / Codex / 全部**，展开子任务名称、日期与消耗。支持 Codex 当前参考费估算（输入/输出/缓存细分），Codex 参考价源（openai-codex）按需复用原生目录并在后台每 24 小时检查更新缓存（不代表全部提供商后台轮询）；显示明确的参考估算与非账单说明，历史数据不可用时不保证完整账单，缺历史不补造。
- **原生归档治理**：在「设置 → 已归档」面板中支持双引擎切换，直接浏览 Codex 原生已归档会话列表，支持分页滚动加载更多与手动刷新；还原/删除须收到原生确认回执，删除保留界面二次确认，且严格隔离底层数据，不污染 Pi 本地数据。
- **电脑、手机接续**：访问同一个 Web 后台即可查看同一会话。浏览器关闭或临时断网不代表 Codex 任务结束，重连后读取后台状态。
- **辨认 CLI 版本**：分别显示已安装版本与运行中版本。管理员启用运行时更新后，在满足空闲条件时切换进程。

### 与 Codex 桌面端共享历史和队列

需要将执行端的 `historyHome`、`historySocket` 配置到桌面端使用的同一个原生运行时，且 CLI 支持相应队列接口。配置完成后，网页与桌面接续同一会话，**普通消息共用 Codex 原生队列**。独立运行时之间不会自动共享；只填写服务地址也不会自动找到任意电脑上的桌面会话。

计划/目标模式暂不能逐条保存在原生队列中，因此任务忙碌时，此类输入留在草稿，提示空闲后发送。队列交接由后台保存原文、附件和请求标识，并核对回执；结果不明时不盲目重发，也不承诺任何故障下都恰好执行一次。

Codex 尚未对接 Pi 专用分支、工具预设、手动压缩、终端及 HTML 导出；相应入口按引擎能力显示。具体部署和能力范围见 [Codex 配置说明](docs/codex-engine.md)。

## 两种 Agent 共用的工作台功能

| 场景 | 当前能力 |
| --- | --- |
| 两种 Agent，一个工作台 | 左上角切换 Pi Agent / Codex；公共界面与交互统一维护，执行能力按引擎显示；新会话字标与欢迎区域自适应响应式布局，避免视口溢出。 |
| 现代黑曜石视觉与低噪交互 | 石墨外框 + 圆角黑曜石内嵌画布（浅色/暗黑/纯黑多主题自适应）、胶囊式选中列表、白色单色主点缀、全局去粗焦点框，以及顶栏图标化工具安全审批菜单。 |
| 管理长期任务 | 工作目录分组、会话置顶、右键多选与 `Shift+Click` 连续多选、原生归档多引擎管理（Pi Agent / Codex 切换、分页加载与手动刷新、回执确认还原与二次确认彻底删除）、彩色标签、正文搜索及长会话轮次导航。 |
| 多用户与四层 ACL 权限 | 邮箱/bcrypt 登录与「账户与权限管理」控制台，支持账号、岗位权限组预设、个人生效权限查看、服务端读写边界隔离与工具安全降权。 |
| Git 交付、快照与 Artifacts | 顶栏单线程 Git Commit / Push / PR 交付胶囊与多文件 Diff 审阅；按回合工作区代码快照回滚；HTML / React / Mermaid / PlantUML 交互式预览画布。 |
| 智能 LSP 与多 Agent 协同 | 按工程类型智能启停语言服务器并自动熔断高频报错（[自适应 LSP 策略](docs/automatic-learning.md)）；支持 Swarm 多 Agent 分角色编排与 Durable 长任务续跑。 |
| 在手机上继续工作 | 自适应聊天界面、触控图片编辑、文件附件、草稿与阅读位置恢复，配合全链路前端预热与单飞缓存保持秒开切换体验。 |
| 排队和补充消息 | 查看后台队列、取回或删除条目、向进行中的任务补充内容；重连后核对后台状态。 |
| 看清上下文与用量 | 顶栏显示上下文和 Token；用量统计可按 Pi、Codex 或全部筛选，展开子任务明细，并提供 Codex 参考费估算与 openai-codex 参考价目录按需更新。 |
| 复用项目经验与接续历史 | 内置自动复盘与经验检索（[自动复盘](docs/automatic-learning.md)）；完全兼容旧命令、配置目录、历史记录与置顶。 |

## 安装与启动

项目统一总品牌为 **Agent Web Plus**，GitHub 仓库名为 `koxircom/agent-web-plus`。本文介绍面向 **1.37.0**，已验证配套 Pi Agent **1.9.0** 四 SDK 与 Durable 运行时。需要 Node.js **22.19.0 或更新版本**，推荐 Node.js 24 LTS。

从 **1.4.10** 起，官方 Release 规范安装包统一命名为 `agent-web-plus-<version>.tgz`；旧版历史命名的 `pi-web-plus-*.tgz` 仅供历史版本追溯。

> 本页介绍 **1.37.0 版本：在继承 `v1.36.0` Open WebUI 商业化字体排版（离线 Inter Variable）、眼形项目切换图标与 Chromium 滚动条/浮层视觉精修，以及 `v1.35.x` 8 项 OMP 智能体能力（Hashline、TTSR、多 Key/Fallback 池、Watchdog、暂存预览、Schema 校验、Git 拓扑拆单、虚拟 URI/魔法词）与模型失配可视化修复基础上，新增当前会话内 `Ctrl+F`（`⌘F`）即时搜索与跨历史全文高亮跳转（移动端集成至更多菜单），并将跨会话搜索快捷键规范为 `Ctrl+Shift+F`，同时全站统一 `8px` 极细圆角滚动条并优化右侧悬浮式 Minimap 与聊天滚动条停靠位置，保留 Pi Agent & Pi Durable `1.9.0` 完整能力**。本发行配套已验证 Pi Agent & Pi Durable `1.9.0` 运行环境。安装时请从本仓库 Releases 下载对应版本，并保留原数据目录；实际可用安装包以 Releases 页面为准。

```bash
npm install -g https://github.com/koxircom/agent-web-plus/releases/download/v1.37.0/agent-web-plus-1.37.0.tgz
agent-web --no-open
```

也可下载源码 ZIP 后解压构建，或使用 Git：

```bash
git clone https://github.com/koxircom/agent-web-plus.git agent-web-plus
cd agent-web-plus
npm ci
npm run build
node bin/agent-web.js
```

服务默认只监听 `127.0.0.1:30141`。浏览器没有自动打开时，访问 [本机工作台](http://127.0.0.1:30141)。运行源码无需全局安装其他 Pi Web 包。

正式构建包与 SHA256 校验文件在 [GitHub Releases](https://github.com/koxircom/agent-web-plus/releases/latest)。仅从本仓库正式发布的构建包安装；不要把 npm 上的上游 `@agegr/pi-web` 当作本项目的新版本。

### 仅使用 Pi Agent

打开「设置 → 模型」添加自己的模型凭据或登录提供方，然后在左上角选择 **Pi Agent**。已有 Pi 用户保持原来的数据目录即可，默认读取 `~/.pi/agent`。

### 启用 Codex Agent

安装 Web 后，按上方 [第一次启用 Codex](#第一次启用-codex) 完成执行端配置，再从左上角切换。执行端随本项目提供，仍需要用户自己的 Codex CLI 和登录状态。详细配置见 [Codex 安装与连接](docs/codex-engine.md)。

## 原用户升级：数据与命令兼容

- 推荐命令为 `agent-web`，原 `pi-web` 继续可用；源码直接启动可用 `node bin/agent-web.js` 或 `node bin/pi-web.js`。
- 默认数据目录继续是 `~/.pi/agent`，原 `PI_CODING_AGENT_DIR` 与 `PI_WEB_*` 配置继续有效。
- 新别名 `AGENT_WEB_DATA_DIR` 可以指向原数据目录。两个目录变量同时存在时必须指向同一目录，冲突时拒绝启动，不自动搬移或合并数据。
- 会话身份、置顶、设置、Cookie、localStorage 和 IndexedDB 的兼容键保留。保持原主机和端口，浏览器仍能找到原草稿与偏好。
- npm 包内部标识暂保留 `@agegr/pi-web`，以便既有构建包原位升级；项目品牌与源码仓库由本项目独立维护。不要同时安装另一份上游包覆盖它。

完整说明见 [改名兼容与数据接续](docs/agent-web-compatibility.md)。升级前停止旧进程，备份原数据目录；升级后继续使用同一目录，不需要清空历史或重新建立置顶。

## 局域网访问

如需让手机访问，使用自己的主机局域网地址，并设置访问密码：

```bash
# 将示例密码替换为自己的长随机密码，不要提交到仓库。
PI_WEB_PASSWORD='replace-with-your-own-long-random-password' \
node bin/agent-web.js --hostname 0.0.0.0 --no-open
```

Windows PowerShell：

```powershell
$env:PI_WEB_PASSWORD = "replace-with-your-own-long-random-password"
node bin/agent-web.js --hostname 0.0.0.0 --no-open
```

手机访问 `http://你的主机地址:30141`。公网访问应使用 HTTPS 反向代理或可信 VPN；配置外部域名时，将准确域名加入 `PI_WEB_ALLOWED_HOSTS`。模型请求可使用标准 `HTTP_PROXY`、`HTTPS_PROXY` 与 `NO_PROXY`。

`node bin/agent-web.js --help` 可查看端口和监听选项。原环境变量不因改名改变。

## 部署边界

公开源码不包含个人会话、账号、私有主机清单或特定设备重启脚本。同一后台的会话和置顶通过原生状态接口共享；跨不同独立服务器的软件分发、重启和回滚，需要部署者自己的管理方式，项目不自动探测私人设备。

`demo/mock/captured/` 目录名仅为保留导入兼容，其中的配置为界面夹具，不包含登录令牌。`docs/screenshots/` 为历史名称下的合成演示图，不作为当前版本的功能验收。

## 开发与检查

```bash
npm ci
npm run dev
# 类型检查
npx tsc --noEmit
# 发布前脱敏检查
python3 scripts/check-publication.py --root .
```

不要在运行同一 checkout 的开发服务时执行 `next build`。执行引擎和数据迁移的检查应使用隔离目录，不要在真实用户会话中创建测试消息。

## 开源与署名

本项目基于 [agegr/pi-web](https://github.com/agegr/pi-web) 持续维护，使用 [Pi Coding Agent](https://github.com/earendil-works/pi) 与可选的 [Codex CLI](https://github.com/openai/codex)。保留原作者版权与 MIT 许可证；依赖和连接器来源见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

连接故障会默认记录脱敏诊断日志，包含请求关联、错误分类及恢复时长；查看和下载方法见 [连接故障日志](docs/connection-diagnostics.md)。
