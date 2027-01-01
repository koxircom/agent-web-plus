# Changelog

All notable changes to Agent Web Plus (AWP) are documented in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and Semantic Versioning.

## [1.53.53] - 2027-01-01

### Fixed
- 安全加固（多租户 RBAC 越权阻断）：在 /api/files、/api/file-index、/api/git/status、/api/git/diff、/api/worktrees、/api/cwd/browse、/api/cwd/validate、/api/default-cwd 与 /api/home 共 9 条路由中前置校验 member 角色会话归属与 Windows/POSIX 目录白名单，彻底封堵通过 ?engine=codex / connectionId / 远程 ACP 绕过目录沙箱及泄露管理员主目录的隐患。
- 功能炸弹修复（HTTPS 与跨设备删除会话死锁）：修复会话删除前用量封存硬编码请求 http://<host>:30149/usage/refresh 在 HTTPS 站点触发浏览器 Mixed Content 拦截及远程客户端 127.0.0.1 拒绝连接导致新会话无法删除的问题，优先走同源 HTTPS POST /api/usage/ledger 一步封存校验，并仅在纯 HTTP 集中式模式下回退 :30149。
- 运行时风暴根治（10 分钟僵尸 RpcSession 无限重启循环）：修复 /api/events/multiplex 与 lib/agent-event-stream.ts 建立 SSE 流后仅申请一次 90 秒存活租约却从未续租的缺陷，新增周期性 lease.renew() 心跳续租，彻底消除打开标签页每 10 分钟空闲误杀并重载 20+ 扩展与 MCP 工具的后台风暴。
- 多用户隐私隔离（用量账本与协作锁脱敏）：GET/POST /api/usage/ledger 对 member 账号按可见会话实时过滤 sessions/buckets、剥离全局 ACP 统计并重算 totals（100% 通过账本强校验）；GET /api/collaboration 对非管理员脱敏他人占用会话标题与排队提示；清理 /api/provider-usage/query 路由策略方法错配。
- 显性 UI 修复（用量统计“筛选模型”缺失“全部模型”选项）：修复 UsageDashboardTab.tsx 与 pi-usage-panel.js 模型下拉框直接渲染具体模型列表导致初始误显示首个具体模型且切换后无法切回全部模型的问题，补齐 <option value="all">全部模型</option>。
- 持久化 Sidecar 稳定性与提速（MCP 并行握手与故障熔断）：lib/durable-parity-bridge.mjs 将 MCP 服务探测由串行改为 Promise.all 并行（保持确定性注册顺序），将启动握手超时收敛至 6 秒并新增 60 秒失败冷却熔断（手动强制重载可穿透），消除离线/未授权 OAuth MCP 反复超时刷屏。
- 移动端/紧凑视口体验与长连接内存卫生：移动端侧边栏顶栏新增一键收起侧边栏按钮，右侧空文件面板新增“打开工作区终端 / 显示侧边栏”快捷入口，并为本地图片解析、会话交接记忆、PlantUML 授权与队列提交列表加上 LRU 容量上限与失败 Promise 自清理。

## [1.53.52] - 2027-01-01

### Fixed
- 修复动态懒加载弹窗与设置子页（`AppShellDynamicPanels.tsx`、`AppShellModals.tsx`、`AppShellTopBar.tsx`、`SettingsPanel.tsx`、`SettingsSectionMeta.tsx`）在异步 Chunk 解析完成后由 `Dynamic*` 切换至 `Resolved*` 组件引用导致整窗卸载重挂载、冷启动切换「浏览器标签页 / 帮助」等菜单被强制跳回「常规」及丢失未保存状态的严重缺陷；封装恒定外层组件标识的 `createFastDynamicComponent`，兼顾已预热 0 帧直出与冷加载原地无缝挂载。
- 修复「设置 › 已归档 › Codex」（`CodexArchivedPanel.tsx`、`app/api/execution-engines/connections/route.ts`、`lib/execution-engines/codex-engine.ts`）未识别内置原生 Codex（`native`）连接、误连历史离线测试桥接导致 HTTP 502 报错，以及 `codex:native:*` 会话分页切片与还原回执（`accepted` / `source`）校验缺失的问题。
- 修复输入框 `+` 附件与模式菜单（`NativeComposerAddMenu.tsx`、`NativeComposerModeControls.tsx`）焦点在菜单外按 `Escape` 无法关闭、首次点击懒加载延迟，以及英文界面下硬编码中文文案的问题。
- 修复容器冷启动预热与打开会话 SSE 重连并发初始化重型会话服务造成事件循环阻塞，以及 `lib/runtime-telemetry.ts` 5 分钟直方图滚动重置时漏重置累计 `jankCount` / `maxMs` 导致调试面板永久锁死 `问题：1 / 高负载` 的问题（`lib/extension-cache-warmer.ts`、`lib/runtime-telemetry.ts`、`lib/rpc-manager.ts`、`lib/model-runtime.ts`、`lib/execution-engines/codex-pi-shared-models.ts`、`lib/pi-models-loader.ts`、`lib/skills-service.ts`、`instrumentation-node.ts`）：新增 `withYieldingExtensionServices` 对多模块 TypeScript 扩展子模块分片预热 `/tmp/jiti` 与 `extensionCache`（冷启动 `stallCount = 0`），Codex 共享模型目录切换轻量 `ModelRuntime.create({ refreshOnCreate: false })`（耗时 `2548ms -> 46ms`），并在 5 分钟窗口滚动与零阻塞冷启动收尾时同步重置亚秒级 `jankCount` 窗口，保留真实 `>=2s` 阻塞记录。
- 修复侧边栏会话排序/分组切换按钮（`SessionSidebarItemHelpers.tsx`）在两种模式下提示恒为「按时间排序」的误导文案、英文（`en`）界面下设置侧栏与主工作台多处中英混排漏翻、左下角账号胶囊与设置齿轮 1px 负边距重叠（`app/globals.css`），以及右侧面板收起后内联 `SwarmPanel` 仍保持 `open={true}` 后台轮询的问题（`AppShell.tsx`）。

## [1.53.51] - 2027-01-01

### Changed
- 后端热点接口与启动保活提速：/api/skills 跳过扩展/主题冷加载（冷耗时 ~2.9s 降至 ~44ms，保活命中 <5ms）并纳入启动及 210s 保活预热；/api/auth/providers 与 ModelRuntime 在磁盘指纹未变时扩展 24h SWR 窗口并加入定时保活；/api/lsp-policy 与 /api/codex-update 新增二进制 stat(ino/size/mtime) 内存版本缓存与单飞去重，常规页优先 localOnly=1 秒显本地版本；Swarm 看板列表（/api/swarm）新增按文件 stat 指纹的内存摘要缓存，避免重复解析大体积历史 JSON。
- 全量设置标签与特殊弹窗零瀑布流秒开：新增 lib/modal-data-prefetch.ts 并扩展 lib/settings-tab-prefetch.ts，覆盖全部设置分页（常规/模型/技能/子代理/插件/MCP/执行引擎/协作接力/已归档/用量统计）与特殊弹窗（Git 多文件 Diff、代码快照回滚、会话接力移交、工作区目录选择器）的触发器悬停预取及首帧同步缓存直出（0 骨架闪烁）。
- 弹窗拆包与主线程渲染减负：将 GitMultiDiffModal 从首屏主包拆分为按需动态加载并恢复 AppShellModals / AppShellTopBar 预加载组件 0 帧直出（getResolved*）；为 GitMultiDiffModal 的 DiffCodeStream 增加文件级 React.memo 隔离与 .fileCard content-visibility: auto 离屏跳过排版；将 ModelSelector 模型过滤与配额锁匹配从 O(N²) 降为 O(N) 预索引查表。

## [1.53.50] - 2027-01-01

### Fixed
- 消除用量统计 Worker 冷启动加载完整扩展运行时触发外部 MCP 连接超时（11.4s -> ~50ms）：`lib/usage-pricing.ts` 改用轻量 `ModelRuntime.create(getAgentDir())` 读取内置 `openai-codex` 与 `models.json` 费率，不再拉起 `mcp-bridge`。
- 用量账本 HTTP 载荷瘦身 90% 与内存字节缓存（10.94MB -> 1.16MB / ~192KB gzip，热请求 1457ms -> <5ms）：`lib/usage-ledger-worker-entry.ts` 对超过 3 天的历史分桶裁剪仅 `24h` 窗口所需的逐消息 `timeline` 明细（不改动磁盘账本与任何汇总口径），拆分 GET/POST 独立单飞队列消除全量扫描阻塞读取，并在 `lib/usage-ledger-service.ts` 与 `instrumentation-node.ts` 增加 `statToken` 解析缓存及启动后台预热。
- 账本校验 `usageLedgerCore.validate` 提速 ~30x（568ms -> ~2-15ms）：预计算北京时间自然日 UTC 毫秒区间替代逐条 `timeline` 构造 `Date().toISOString()`。
- 全量/后台账本生成增量加速（避免每次重扫 1.5GB+ 未变更 `.jsonl` 会话文件与重复解析 90MB+ 状态文件）：`bin/usage-guard/generate-usage-ledger.js` 对已封存 `complete=true` 且 `size/mtimeMs` 未变的会话按文件头快速跳过并累加 `fileAudit`，状态采用 Copy-On-Write 与增量 `patchLedgerForSessions` 局部更新。
- 前端用量统计秒开架构（0ms Loading 白屏）：新增 `lib/usage-ledger-client-cache.ts` 提供模块级内存快照单例、`AppShell` 空闲预取、设置入口悬浮预加载、异步非阻塞 `sessionStorage` 持久化（修复原先 >10MB 触发 `QuotaExceededError` 导致每次重拉的问题），并在 `SettingsPanel` 内同步挂载 `UsageDashboardTab` 实现点开即显。

## [1.53.49] - 2026-12-31

### Fixed
- **会话有待答问题（ask_user）却不自动弹出问答面板**：待答请求属于「当前状态」而非历史事件，只有在订阅建立前刚好被缓冲的事件才会重放。切换/重新打开会话、事件流重连或以 `afterSeq` 续订时，服务端不再下发仍挂起的请求，前端兜底的 `?interactions=1` 读取又可能因事件流版本号变化被作废，于是问题一直挂在那里等回答、界面却什么都不显示。现改为：任何订阅（新建快照、续订、legacy SSE、batch 快照）都会重放当前仍挂起的阻塞式交互请求，并按 id 去重。

## [1.53.48] - 2026-12-30

### Fixed
- **任务已结束但界面仍显示「运行中」十余秒**：Pi 引擎下 `agent_settled` / `prompt_done` 到达后，界面结束运行态必须等一次 `GET /api/agent/:id`（内部走会话 `get_state` RPC）返回；该读取在回合收尾、代理或服务端负载下变慢时，侧栏早已判定完成并播放完成提示音，主界面却一直停在「运行中」直到读取返回（实测慢响应下滞后约 12 秒）。现改为先用权威运行时快照（`/api/agent/running`，与侧栏完成信号同源、不经 `get_state` RPC，3 秒超时）判定：空闲则立即结束运行态并刷新会话，仍忙、无法判定或仍有提交在途时回退到原有完整状态校验，不会提前结束新任务。

## [1.53.47] - 2026-12-30

### Fixed
- **usage-guard 封存失败单测断言对齐契约**：`bin/usage-guard/windows-session-delete.test.cjs` 中「封存中途失败仍释放并关闭锁 fd」用例此前仍断言旧版退出码 `1`；而 `pi-usage-seal-worker.cjs` 与 `pi-usage-delete-guard.cjs` 已升级为按组隔离失败并通过 `exit 0` + `{ ok: true, targets: {}, failures }` 返回失败详情。现改为校验新契约（同时保留锁关闭先于 unlink 与锁文件清理断言），`bin/usage-guard/*.test.cjs` 18/18 全绿。

## [1.53.46] - 2026-12-30

### Fixed
- **用量统计因单行损坏整份失效**：`bin/usage-guard/generate-usage-ledger.js` 遇到非末尾畸形会话行（如写入中断留下的 NUL 行）会直接抛错，导致整份 token 账本快照生成失败、用量面板显示「未能获取到有效的账本快照数据」且计数全 0。现改为跳过畸形行并记入 `audit.malformedLines` 与有界样本 `audit.malformedSamples`；worker 失败日志补充真实错误信息。
- **速度胶囊文字未垂直居中**：`.pi-enh-model-speed` 的 `line-height: 1.2` 在胶囊内留下 leading，文字落在胶囊上半部。改为 `line-height: 1` + 对称 `2px` 上下内边距 + `justify-content: center`，覆盖 React 组件、DOM 引擎兜底、CSS 与 demo 四处渲染。
- **服务重启打断的请求不再静默**：重启/部署时被掐断的 turn 已写入 transcript 但不会有回复，此前既无输出也无错误提示。现检测「末条为 user 消息且早于当前进程启动时间且无运行活动」，给出提示并提供一键重新发送。

### Added
- **部署可追溯性**：无 git 元数据的导出源码树部署时，`.awp-deploy-meta.json` 增记 `sourceDir` 与 `.next` 的 `buildId`。

## [1.53.45] - 2026-12-30

### Fixed
- **模型启用开关响应延迟**：`PUT /api/models/enabled` 不再每次重建整套 agent 运行时（扩展 + MCP bridge，实测 6–9.3 秒），改用缓存运行时并在写入后后台重建（实测 3–6 毫秒）；前端改为点击即按预测翻转、服务端拒绝时回滚，并不再因在途请求锁死同面板其它开关。
- **排队发送后原文残留在输入框**：`sendQueued()` 此前只在 `onRegistered` 且满足一串条件时清空输入框，会话切换/会话提升/草稿水合/缺少 durable 注册回调都会静默跳过，导致已发送文本留在存储草稿里并在下次切换会话时被水合回输入框（进而造成重复发送）。现改为记住提交内容，条件不满足时清除只装着该文本的存储草稿，并在提交被接受后再兜底执行一次。

## [1.53.44] - 2026-12-30

### Fixed
- **统一状态新鲜期常量与漏改位置对齐**：新增共享模块 `lib/status-freshness.ts`，将 `hooks/useTabFavicon.ts`、`lib/session-completion-view.ts`、`components/SessionSidebar.tsx`（BroadcastChannel 接收窗口与 Codex 过旧校验）、`lib/project-status-store.ts`、`lib/native-project-status-engine.ts` 全部对齐至可见 30 秒 / 后台 12 秒。
- **真正重叠执行等待快照查询与状态采样**：`/api/agent/running` 与 `/api/events/multiplex` 改为先发起异步 `getRpcWaitingSessionsSnapshot()` 再执行同步 `getRpcProjectStatusSnapshot()`，并去掉 `Promise.resolve` 假并行包装。
- **终结已停用 legacy Codex 桥接的 15 秒 502 日志风暴**：`lib/codex-attention-monitor.ts` 在 `codex-connections.json` 明确将 `legacy` 置为 `enabled: false` 时跳过后台轮询，避免持续向 `127.0.0.1:19099/api/login` 发起失败连接淹没诊断日志。
- **项目切换边界与死代码清理**：`components/AppShell.tsx` 中 `activeProjectKeyRef` 改在 `suppressCwdBumpRef` 返回之后更新并对 cwd 做斜杠/盘符归一化比较；移除 `components/app-shell/useAppShellExecutionEngine.ts` 中已无调用方的 `restoreWorkspaceContext` 死代码及多余参数/导入。
- **增强服务端事件循环卡顿诊断**：复用 `lib/runtime-telemetry.ts` 新增 `stallCount`、`stallThresholdMs`、`recentStalls` 环形缓冲与脱敏路由并发计数（`beginTrackedHttpRequest`），冻结 ≥2 秒时记录单行 `[event-loop-stall]` 告警并暴露于 `/api/health?detail=1`。

## [1.53.43] - 2026-12-30

### Fixed
- **状态轮询偶发慢响应导致整页“状态待确认”修复**：`/api/agent/running` 轮询失败此前会立即清空快照并把所有会话降级为未知状态；现保留最近一次已校验快照直到新鲜期（可见标签 30 秒，后台标签 12 秒），仅持续不可用才降级。
- **服务端状态快照同源化**：`runningSessionIds` 与 `statusSnapshot.executions` 改为同一次采样（Pi/ACP），避免运行边界瞬间两次采样不一致被客户端整包拒绝。（注：`multiplex` 异步重叠与 `Promise.resolve` 假并行已在 `1.53.44` 修正。）

## [1.53.42] - 2026-12-30

### Fixed
- **切换工作项目后底部 composer 项目未跟随修复**：`suppressCwdBumpRef` 由一次性布尔改为记录待抑制的目标 cwd，仅当侧栏同步的 cwd 与目标一致时才跳过重挂载；初始 cwd 校验后残留的抑制标志不再吞掉用户第一次项目切换，左上角切换项目后底部 composer 立即跟随到新项目并同步更新 URL。
- **切换项目不再自动跳回上次打开的会话**：跨项目切换始终停留在目标项目的新会话创建界面（保留该项目新会话草稿），不再由 `restoreWorkspaceContext` 自动恢复旧会话。

## [1.53.41] - 2026-12-29

### Fixed
- **Codex 引擎输入框模型胶囊名称被截断修复**：Codex 共享 Pi 模型列表的显示名形如 `Deepseek-V4.1-Flash (x0.00) · workbuddy2api`，此前 `composerModelLabel` 仅剥离尾部括号，中间的倍率括号与 provider 后缀导致按钮在 220px 宽度内被截断成 `(x0.00) · ...`；现先剥离尾部 ` · provider` 后缀并清理名称中的括号元数据，按钮仅显示简洁模型名（下拉列表仍保留完整名称以区分渠道）。

## [1.53.40] - 2026-12-29

### Fixed
- **模型选择器“加载模型…”长时间等待修复**：`loadPiModelsForCwd` 不再为列出模型而调用 `createAgentSessionServices`（该路径会初始化完整资源加载器并加载扩展/MCP，单个 MCP 连接超时即可阻塞 3~5 秒）；改为仅创建 `ModelRuntime` 与 `SettingsManager` 读取模型目录与 enabledModels，并显式刷新模型目录后释放运行时。模型目录加载由约 3.2~4.9 秒降至约 40~90 毫秒，模型列表与启用范围保持不变。

## [1.53.39] - 2026-12-29

### Fixed
- **批量删除单个损坏会话不再拖垮整批**：seal worker 改为按顶层会话（含级联子会话）分组原子封存，单个会话出现 malformed JSON / 截断行 / 不完整 ingestion 时只让该组失败并回执具体原因，同批其他正常会话继续完成删除；同时隔离组内失败会完整回滚账本 state/events，避免坏文件污染用量账本。
- **批量删除卡顿与界面锁死修复**：seal worker 超时由固定 30 秒改为按待删除文件总体积动态放宽（20MB/s 追加，上限 10 分钟），避免大型历史会话批量封存被误杀；删除任务日志改为按 32 帧/100ms 批量 fsync，显著降低大批量删除期间主线程同步落盘阻塞；批量删除进行中允许退出多选并正常点击打开会话，不再全量禁用列表交互。

## [1.53.38] - 2026-12-28

### Fixed
- **修复行内引用后输入框光标左偏压字及引用后空格被镜像层吞没的问题**：移除 `.awp-inline-quote-mirror-token` 的 `font-weight: 450` 字重加粗覆盖，改为严格继承底层 `<textarea>` 的 `font`/`font-weight`/`letter-spacing`/`word-spacing`，消除可变字体（如 `MiSans VF`、`Inter`）在镜像层比透明 `<textarea>` 宽 5~7px 导致点击「引用」后末尾空格视觉消失、继续输入正文时光标向左偏移压在最后一个字符（如句号 `。`）上的问题。
- **完善引用镜像层排版同步与点击原子边界保护**：`ChatInput` 的 `syncMirror` 补齐 `font-variation-settings`、`font-kerning`、`font-feature-settings`、`word-spacing` 等字形度量同步及 `clientWidth`（扣减纵向滚动条宽度）与末尾换行符 `\u200b` 高度对齐；`NativeQuoteAnnotations` 在 `setSelectionRange` 后同步刷新 `composerSelectionMemory`，并在点击/轻触行内引用片段内部时自动将折叠光标吸附至引用末尾空格之后，避免移动端点击输入框误拆蓝色引用片段。

## [1.53.37] - 2026-12-28

### Added
- 新增持久化 LSP / 静态检查工具链管理器（lib/lsp-toolchain.ts）与 /api/lsp-policy 工具链探测及一键安装接口，支持将 typescript-language-server（含 TypeScript 运行时）与 Ruff（SHA-256 校验）持久化安装至 <agentDir>/bin 与 <agentDir>/lsp-tools，主容器与 Durable 侧车共享且重建容器不丢失。
- 打通 lib/lsp-auto-policy.ts 的 defaultCommandExists 对 <agentDir>/bin 持久化目录的优先检索，升级 scripts/sync-lsp-extension-policy.mjs 自动向 pi-lsp-extension（lsp-core.ts、formatter-core.ts、analyzer-core.ts）注入 <agentDir>/bin 搜索路径与子进程 PATH，并修复 lsp.ts 在 agent_end 及 Odoo 降级模式下吞掉 Ruff 格式化与静态诊断反馈的问题。
- 优化「设置 → 常规 → LSP 智能启停与错误自学习」面板（components/settings/LspPolicySection.tsx），新增持久化检查引擎就绪状态、版本号、一键安装/重装与 Odoo Ruff 激活状态徽章，按钮组等高水平对齐并适配桌面/平板/手机端响应式布局。

## [1.53.36] - 2026-12-27

### Fixed
- **长用户消息展开后不再溢出覆盖下方会话**：`components/message/UserMessageBubble.css` 为展开态用户气泡增加 `max-height: min(75vh, 600px)` 与内部纵向滚动，并显式渲染细滚动条；`app/enhancements.css` 移除会误伤新气泡的移动端 `max-height` 强制规则，长消息展开后可在气泡内滚动查看，不再与下方助手消息重叠。

## [1.53.35] - 2026-12-27

### Changed
- **独立品牌化落地**：项目包名统一为 `agent-web-plus`，CLI 保留 `agent-web`；包内可见文案、组件名（`AgentWebBrand`）、图标、静态资源路径（`/agent-web-assets`）、增强脚本与加载器、日志前缀、Basic Auth 域及 README/docs/demo 全部切换为 Agent Web Plus，不再显示原分叉品牌字样。
- **环境变量新命名**：新增 `AGENT_WEB_*` 环境变量并在启动时桥接到旧 `PI_WEB_*` 读取；设置页与 i18n 文案显示 `AGENT_WEB_PASSWORD` / `AGENT_WEB_DISABLE_MCP`，MCP 密码引用检测与子进程环境清洗同时兼容旧 `PI_WEB_PASSWORD` / `PI_WEB_DISABLE_MCP`。
- **依赖声明对齐**：Pi SDK 依赖声明由 1.10.0 对齐到实际运行环境 1.12.0（`@earendil-works/pi-coding-agent`、`pi-agent-core`、`pi-ai`、`pi-mcp`、`pi-durable`、`pi-codemode`），并同步 `package-lock.json`。

## [1.53.34] - 2026-12-27

### Fixed
- **Windows 端 ACP 配置接口 `500` 修复**：Windows 私密配置存储白名单（`lib/windows-private-config-store.cjs` 与 `bin/windows-private-config-store.ps1`）补充 `acp-settings.json`，并同步写入临时文件名校验正则，修复 Windows 上 `/api/execution-engines/acp` 读取 ACP 设置时报“私密配置文件名不受支持”导致 `500` 的问题。

## [1.53.33] - 2026-12-27

### Fixed
- **系统组件并发升级改为队列串行**：同时点击 Pi Agent 与 Pi Durable 升级时，第二个请求不再直接返回 `409 已有系统组件正在升级` 失败，而是进入 `queued` 排队状态；当前升级完成后自动继续下一个组件，全部完成后统一重启一次服务。同一组件在执行/排队期间重复点击仍返回 `409` 防重复。
- **Pi Agent / Pi Durable 升级 `ETARGET` 失败修复**：npm 安装与 dry-run 参数由 `--prefer-offline` 改为 `--prefer-online`，强制校验并刷新过期的包元数据缓存，避免新版本刚发布时命中旧 packument 缓存导致 `No matching version found` 升级失败与回滚。

## [1.53.32] - 2026-12-27

### Changed
- **输入框面板底纹与边界对比度增强**：`.chat-composer-card` 增加柔和顶部渐变底纹、内高光与更清晰的边框；深色主题（`dark`/`black`/`pine`）下提升 `--chat-composer-bg`（dark `#1b1b21`、black `#1b1b1f`）并使用更明亮的边界与阴影，解决手机端输入框与上方正文区域融在一起、界限不清的问题。
- **移除顶栏重复的手机实时画面图标**：桌面与手机顶栏不再渲染 `data-topbar-phone-screen` 手机图标，统一保留侧边栏底栏设置左侧的手机图标入口。

## [1.53.31] - 2026-12-26

### Fixed
- **`PUT /api/models-config` 跨特性陈旧快照 `409` 冲突根治**：在 `ModelsConfig`、会话已读水位（`native-sidebar-watermarks`）、置顶会话（`native-archive-state-engine`）与快捷入口（`native-settings-panels-engine`）写回 `PUT /api/models-config` 时统一剥离服务端独立权威管理的 `archivedSessions`/`archivedRevision` 与 `sessionTags*`/`sessionColors*`/`enhancementStateRevision` 叠加字段，消除标签或归档并发更新后模型配置保存与侧边栏状态同步连续报错 `409` 的问题。
- **`/api/agent/[id]` 会话关闭竞态与接力审阅未捕获 `500` 修复**：`GET /api/agent/[id]` 在 `get_state` 竞态遇到会话正在关闭时安全返回 `{ running: false }`；`POST /api/agent/[id]` 在空闲会话关闭前置未执行拦截时自动衔接 `startRpcSession` 重建；`?handoffReview=1` 增加异常兜底，避免挂载目录权限不满足私密账本要求时穿透为 `0` 字节 `500`。
- **`/api/files`、`/api/sessions/[id]` 并发文件变更 `500` 与文本预览 UTF-8 边界修复**：`GET /api/files/[...path]` 并发遇到 `ENOENT`/`EACCES`/`EISDIR` 时准确映射为 `404`/`403`/`400`；`readTextPreviewChunk` 修复短读/文件并发截断时的 `truncated` 误判及小块续字节回退下界守卫（`sequenceStart > 0`）；`GET`/`PATCH /api/sessions/[id]` 在主线程补充读取/写入期间遇到并发文件移除时分别返回 `409`/`404` 而非 `500`。
- **失效/未授权标签页轮询与诊断上报风暴指数退避**：为 `SessionSidebar` 运行态轮询（`/api/agent/running`）、`connection-diagnostics-client` 失败队列冲刷（`/api/diagnostics/connections`）、`FileWatchClient`（`watch-meta`）及 `ClientEventMux` 重连补充指数退避上限，保留首次瞬时故障极速恢复体验的同时彻底消除 `401`/`403`/跨域死循环请求风暴。

## [1.53.30] - 2026-12-26

### Fixed
- **首页 `web vX.Y.Z` 版本号一键升级二次确认死循环修复**：修复点击 `NewSessionBrandHeader` 外部版本号按钮确认升级时，第二次点击的 `pointerdown` 先触发 `RuntimePackageUpgradeControl` 外部点击重置逻辑导致 `confirmUpdate` 被清零并无限重新进入待确认态的问题。
- **排队面板乐观预览行 (`pending`) 删除越界修复**：在 `ComposerQueue` 中新增 `deletePendingPreview`，修复对尚未切入权威队列的 `pending` 预览行点击行内删除或更多菜单删除时越界调用 `bridge.action("delete", index)` 的问题。
- **连续多条引导/排队预览身份同步、失败清理、回合结束残留及图片保存 `requestAnimationFrame` 修复**：修复 `ChatInput` 中早期预览被归档进 `archivedQueuedPreviews` 后丢失异步 `onRegistered` 身份或发送失败后残留为幽灵卡片的问题；在流式结束且无在途提交时自动清空临时预览，按出现序号精确核销重复短文本引导，并为图片编辑保存补充 `typeof requestAnimationFrame === "function"` 安全判空。
- **Codex 飞书待处理通知监控启动误报修复**：`lib/codex-attention-monitor.ts` 同时检查异常 `error.code`（如 `codex_connection_required`）与 `不可达` 文案，消除 Legacy Codex 桥接未启用时每次启动 45 秒后的误报警日志。

## [1.53.29] - 2026-12-26

### Fixed
- **离线/清缓存页“HTTP 静态资源未刷新: Failed to fetch”与返回参数丢失修复**：为 `public/offline.html` 与 `public/clean-cache.html` 增加带退避重试的 HTML 探测（3 次，`6s` 单次 `AbortController` 超时）、静态资源限并发（6 路）+ 单请求重试及 `18s` 总超时，解决服务重启/VPN 闪断或大 chunk 下载时立即误报失败的问题；修复 `getRedirectUrl()` 丢弃 `engine`/`cwd` 等查询参数的问题；所有动态错误改为 `textContent` 安全渲染并映射为可读中文提示。
- **Service Worker `cacheFirst` 尊重强制刷新指令并同步单测**：修复 `public/sw.js` 在 `request.cache` 为 `reload`/`no-store`/`no-cache` 时仍直接返回旧缓存的问题；同步修正 `public/sw.test.mjs` 对 `RETAINED_PREVIOUS_STATIC_CACHES = 2` 的断言并新增 `cache: "reload"` 用例。

## [1.53.28] - 2026-12-26

### Fixed
- **手机/折叠屏桌面模式按回车误发消息修复**：修复 Android 折叠屏展开或平板 Chrome 自动启用“桌面版网站”时同时伪装 `X11; Linux` UA 与 `navigator.userAgentData.platform = "Linux"` 导致 `isMobileEnvironment()` 提前误判为桌面端、按下软键盘回车直接发送而非换行的问题，并补充 HarmonyOS / OpenHarmony 移动设备识别及 `(pointer: coarse/fine)` 媒体查询联动更新 `enterKeyHint`。
- **引导后继续输入新内容仍停留在红色停止键修复**：移除 `canQueueStreamingMessage` 与 `sendQueued` 对 `!queuedPreviewVisible` 的阻塞，支持在上一条引导/排队预览尚未被服务端 `requestIds` 核销时保留多条待同步预览（`archivedQueuedPreviews` / `ComposerQueue.pendingPreviews`）并立即切回引导/发送按钮（隐藏红色停止键），同时补齐无 `requestIds` 场景下的文本核销兜底。

## [1.53.27] - 2026-12-25

### Changed
- **冷启动模型与 Codex 会话列表首屏极速响应（`< 300ms`）**：为 Pi `/api/models` 与 Codex Native 环境探测/会话列表（`/api/sessions?engine=codex`、`/api/models?engine=codex`）引入纯内存 SWR（Stale-While-Revalidate）、启动预热与 `3.5m` 活跃工作区内存保活、`codex app-server` 冷启动并发互斥锁、双槽位（活跃/归档）会话缓存及配置指纹跳过写盘机制，彻底消除冷切与缓存过期时的数秒阻塞且零额外 NVMe 写入。
- **设置与账号管理删除按钮统一为无文字矢量垃圾桶二次确认**：新增 `TrashConfirmIconButton`，将「设置 › 会话标签」、Pi/Codex 归档列表、成员与权限组管理、子代理、模型服务商/模型/请求头及插件详情的删除/移除按钮统一为中性矢量垃圾桶图标（零文字标签）+ 原地纯红底白标二次确认交互。

## [1.53.26] - 2026-12-25

### Fixed
- **对话存在选中文本时文件面板与终端按钮失灵修复**：修复页面任意位置存在非折叠文本选区时，点击 `<button>` 不会自动清除选区导致 `useFilePanelActivation` 永久拦截顶栏「显示文件面板」、「更多控件 › 终端」及文件树按钮的问题。
- **顶栏「当前操作权限」菜单聚焦优化**：支持切换或重选当前权限项关闭顶栏浮层后，焦点自动回到主输入框而非停留在顶栏权限按钮上。
- **设置 › 模型页面残留英文界面文案汉化**：将请求头编辑器 `+ Add header` 与 API Key 命令前缀提示统一替换为简体中文。

## [1.53.25] - 2026-12-25

### Fixed
- **全链路输入框自动聚焦（原生源码实现）**：修复点击「新建」（含快速连点与当前已在新会话）、点击切换/重选历史会话、划词「引用」与会话菜单「插入到对话」、切换模型（含点选当前同款模型及过滤框回车确认）、切换推理深度、切换执行模式/极速模式/计划目标模式、选完附件图片或移除附件胶囊、切换 Agent 执行器、切换项目/Worktree 及切换顶部操作权限后光标未自动落入主输入框或掉到 `<body>`/触发按钮上的问题；同时保留移动端防误弹软键盘与活动搜索框/重命名框/弹窗防抢焦点保护。
- **打开空闲历史会话偶发 HTTP 409 控制台报错与历史缓存指纹回归修复**：修复 `GET /api/sessions/[id]` 与 `GET|HEAD /api/sessions/[id]/context`（`lib/session-context-service.ts`）读取磁盘快照期间并发 `lease`/`models` 预热挂载空闲已持久化 `RpcSession` 时误判写入状态变化抛出 409 的竞态，并修复转录通知开启时 `HEAD`/`GET` 页面指纹不一致与 `sm.getCwd`/`readSessionHeader` 边界保护缺失的问题。
- **表单字段语义属性与 Codex 飞书监控假告警降噪**：为主输入框与模型/项目/Worktree 过滤框补齐 `name` 属性清零浏览器表单无障碍告警，并为 `codex-attention-monitor` 补充 `ECONNRESET`/`aborted` 瞬态断连识别避免容器日志误报。

## [1.53.24] - 2026-12-24

### Added
- **AWP 版本号一键升级**：检测到 GitHub 有新版本且当前安装可升级时，`web vX.Y.Z` 版本号本身变为可点击升级入口（点击进入确认态，再次点击执行），与 Pi/Codex/agy 的“升级到 vX.Y.Z”确认流程一致；不可升级的部署形态仍保留 GitHub 外链。
- **无 Git 的 Docker/源码部署支持一键升级**：`lib/runtime-self-updater.ts` 对存在 `.next` 构建产物且目录可写的 `local-source` 部署（如 30141/30142）允许下载官方发行包、校验 SHA256 并覆盖运行产物，保留 `app/`、`components/` 源码目录，失败自动回滚并重启容器生效。

### Changed
- **Windows 本地安装升级后自动重启**：AWP 本体升级完成后复用独立的 Windows 重启 helper 自动拉起新进程并让页面轮询恢复，不再停留在“请重启服务生效”。

## [1.53.23] - 2026-12-24

### Changed
- **「已引导」队列徽章改为灰白中性配色**：
  - `components/ComposerQueue.css`：`.pi-enh-queue-steer-badge` 的文字、边框、底色由蓝色系改为基于主题正文色 `var(--text)` 的中性灰白（深色主题 `#e4e4e7`，与会话正文文本颜色一致）；移除浅色主题的蓝色覆盖规则，由主题变量自动适配。

## [1.53.22] - 2026-12-23

### Changed
- **版本更新胶囊的底纹更明显**：
  - `components/NewSessionBrandHeader.tsx`：有更新的版本行胶囊背景由 `color-mix(var(--bg-panel) 55%, transparent)` 改为 `color-mix(in srgb, var(--text) 8%, var(--bg-panel, var(--bg)))`（深色主题略微提亮、浅色主题略微加深，与页面底色形成可辨认的填充），边框透明度由 62% 提升到 88%。

## [1.53.21] - 2026-12-23

### Changed
- **版本胶囊边框只包住有更新的那一项**：
  - `components/NewSessionBrandHeader.tsx`：移除 `version-info-col` 整列的胶囊边框/底色，改为仅对有更新或升级进行中的版本行（`web-version-row` / `pi-version-row` / `durable-version-row` 各自 `data-pi-version-pill="true"`）加圆角边框与两行排布；无更新的版本行保持普通纯文本横排，更新完成后该行自动恢复。
- **升级失败时直接显示失败原因**：
  - `components/RuntimePackageUpgradeControl.tsx`：compact 失败态在“升级失败·重试”下方显示具体原因（如“当前有正在运行的会话或后台任务，请等待任务空闲或中止后再执行升级”），不再只藏在悬停 `title` 中。
  - 回归断言同步更新 `components/new-session-codex-brand.test.mjs` 与 `components/RuntimePackageUpgradeControl.test.mjs`。

## [1.53.20] - 2026-12-23

### Changed
- **版本号有更新时改为多行胶囊边框柱，避免横向过宽；更新完成后自动恢复原纯文本布局**：
  - `components/NewSessionBrandHeader.tsx`：当 Web / Pi / Durable 存在可用更新或升级任务进行中时，`version-info-col` 增加 `data-pi-version-pill="true"` 与圆角边框柱样式（`padding:6px 10px`、`border-radius:14px`、半透明底色）；每个版本项拆为两行（版本号 + 最新版本链接同行，升级按钮/进度单独一行），形成多行胶囊边框柱，宽度由最长更新文案决定，不再因版本号与按钮并排而撑宽。
  - 更新完成（`updateAvailable=false` 且无进行中进度）后自动移除胶囊边框、恢复 `flex-direction:row` 的纯文本三行状态。
  - `components/RuntimePackageUpgradeControl.tsx` 新增 `onRunningChange` 回调，点击升级瞬间即通知父级切换胶囊柱布局。
  - 新增回归断言 `components/new-session-codex-brand.test.mjs`。

## [1.53.19] - 2026-12-23

### Fixed
- **切换会话不再自动弹手机面板，隐藏面板即收起手机工作标签**：
  - `components/app-shell/useAppShellFileAndTrustOps.ts`：切换会话（`currentPanelScopeKey` 变化）时从 `preserveWorkTab` 移除手机分支，并主动清空 `phoneWorkTabOpen`，不再自动 `setRightPanelOpen(true)` 重开手机面板。
  - 新增“隐藏右侧面板即关闭手机工作标签”的清理 effect；恢复会话面板时仅当 `rightPanelOpen && activeFileTabId` 同时存在才打开（避免手机标签残留导致空白/自动弹出）。
  - 新增回归单测 `tests/v15319-phone-no-auto-open.test.mjs`；手动入口（顶栏/底栏手机按钮）保持可用。

## [1.53.18] - 2026-12-23

### Fixed
- **窄屏下版本信息块换行后不再漂移，始终对齐输入框顶部直线段右端**：
  - `components/NewSessionBrandHeader.tsx` 为 `version-info-col` 增加 `marginLeft: auto`；当手机等窄屏因存在“升级到 v1.11.0”/更新外链而触发 `flex-wrap` 换行时，版本列仍贴齐底部信息栏右侧内边距（与输入框卡片 18px 圆角直线段右端一致），不再被 `space-between` 放到第二行左侧。
- **Pi/Durable 一键升级实时显示下载/解析速度与已用时**：
  - `components/RuntimePackageUpgradeControl.tsx`：compact 按钮直接展示可读速度与计时（如 `下载中 40% · 3.2 包/秒`、`检查版本… · 2.1 请求/秒`、`构建中 88% · 已用 2m10s`），不再只在悬停 `title` 里提供速度；inline 进度同步展示。
  - `lib/runtime-self-updater.ts`：npm 进度解析改为 4 秒滑动窗口瞬时速率（回退平均值），支持 `http fetch GET 304` 与 `http cache` 命中行（cache 行计入包下载）；dry-run 依赖解析阶段也开启 `--loglevel=http` 并实时更新元数据请求数与请求/秒，下载/解析阶段不再长时间只显示“检查版本…”。
- **聊天历史图片支持重新编辑**：
  - `components/NativeReadonlyImageGallery.tsx`、`NativeReadonlyImageGallery.module.css`：历史图片只读画廊新增“编辑图片”按钮（仅在可添加到对话的聊天消息场景显示），点击后载入图片进入原生标注/裁剪编辑器（`NativeImageAnnotationEditor`）；保存后把编辑结果作为新附件添加到当前对话输入框，不修改已发送的历史消息；取消/关闭返回画廊。
- 同步版本与发布记录：`package.json`、`package-lock.json`、`enhancements/modules/manifest.json`、`docs/releases/v1.53.18.md`。

## [1.53.17] - 2026-12-22

### Fixed
- **会话导航不再误报“加载失败”，默认改为“点击加载更多”**：
  - `lib/enhancement-chat-bridge.ts` 新增 `createEarlierHistoryLoaderDetailed` / `loadEarlierNativeHistoryResult`，区分 `loaded / busy / no-more / error`；`isLoading`、cursor 未就绪、请求空响应/会话切换等暂态返回 `busy`，不再被当作加载失败。
  - `components/ChatMinimap.tsx` 移除打开导航时的自动加载，按钮默认显示“点击加载更多（还有 N 轮）”；`busy` 自动短暂重试且不显示失败，真正异常重试一次后才显示“加载失败，点击重试”；无进展（压缩/空页）停止本次加载但保留可点击重试。
  - `components/chat-window/useChatWindowScrollAndHistory.ts` 注册详细加载结果 bridge（保留 `loadEarlier` 布尔兼容）。

## [1.53.16] - 2026-12-22

### Fixed
- **Windows 打包版升级只处理生产依赖，避免无 lock 全量解析 700+ devDependencies 导致长时间卡住**：
  - `lib/runtime-self-updater.ts` 打包发行版 `npm install` 增加 `--omit=dev --prefer-offline`（回滚同样只处理生产依赖），不再解析/安装 devDependencies；源码模式保持 `--include=dev`。
  - npm 元数据解析阶段也显示请求速度（请求/秒），下载阶段显示包/秒与当前包名。

## [1.53.15] - 2026-12-22

### Fixed
- **升级进度在服务重启后不丢失，前端自动完成刷新**：
  - `lib/runtime-self-updater.ts` 将升级进度持久化到 `state/runtime-upgrade-progress.json`（阶段变化与 restarting/completed/error 时落盘）；服务重启后 GET 读取持久化结果，并将超过 4 秒的 `restarting` 状态自动转为 `completed`，前端据此轮询 `/api/health` 并自动刷新页面。
  - `RuntimePackageUpgradeControl` 轮询增加兜底：升级任务运行后若 GET 恢复响应且 `upgradeProgress` 消失、`updateAvailable=false`，直接进入重启恢复轮询并刷新。
  - 进度解析补充 `npm http cache`（cache hit）行；进入构建阶段时清空包列表 detail，避免进度详情残留。

## [1.53.14] - 2026-12-22

### Fixed
- **Pi Agent / Pi Durable 一键升级增加实时进度与下载速度，并修复群晖源码模式升级失败**：
  - 升级改为后台任务：`/api/pi-update`、`/api/durable-update` POST 立即返回 `upgradeProgress`，GET 返回当前任务进度；`RuntimePackageUpgradeControl` 每秒轮询并显示阶段（准备/解析/下载/安装/校验/构建/重启）、已获取包数/总数、包/秒速度、当前包名与最近 npm 日志。
  - `defaultExec` 改为流式 `spawn`（Windows 通过 `cmd.exe /d /s /c npm`），实时解析 `npm http fetch GET 200` 与 `npm run build` 输出（Next.js 编译/静态页面进度）；compact 模式升级中显示“下载中 40% / 构建中 88% / 重启中…”，失败显示“升级失败·重试”并带完整错误提示。
  - 源码模式升级执行 `npm install --include=dev`，补齐群晖容器重启后被裁剪的 devDependencies（typescript/tailwindcss/@tailwindcss/postcss 等），避免 `npm run build` 失败回滚；安装/构建超时提升至 600s，并在源码模式先 dry-run 获取待安装包总数用于真实百分比进度。
  - 修复 `RuntimePackageUpgradeControl` 在异步返回后的完成/重启检测：`restarting` 结果自动轮询 `/api/health` 并刷新页面；历史完成状态不会触发重复 reload。

## [1.53.13] - 2026-12-22

### Fixed
- **Windows 预编译发行版支持点击一键升级 Pi Agent / Pi Durable 核心**：
  - `lib/runtime-self-updater.ts` 放宽 `inspectAwpRuntimeLayout` 的 `sdkCanUpgrade` 判定：打包发行版（如 Windows npm 全局安装）只要安装目录可写且 `node_modules/@earendil-works` 中存在 Pi 核心依赖，即允许原地升级，不再被“预编译发行版随主版本统一打包升级”拦截。
  - 打包版升级跳过 `npm run build`（无源码树，运行时通过 `serverExternalPackages` 与 durable worker 从 `node_modules` 加载新版依赖），无 `package-lock.json` 时自动追加 `--no-package-lock`。
  - 修复 Windows 上 `execFile("npm.cmd")` 抛 `spawn EINVAL`：统一通过 `cmd.exe /d /s /c npm ...` 调用 npm。
  - 升级完成后在 Windows 打包版自动安排 detached 重启（等待旧进程退出并释放端口后，以原端口/主机参数重新拉起 `bin/agent-web.js`），返回 `restarting: true`，前端自动轮询健康检查并刷新页面生效。
  - `components/NewSessionBrandHeader.tsx` 使用 `/api/pi-update` 返回的运行时 `installedVersion` 显示 Pi 当前版本，升级后版本号即时更新，不再停留在构建时注入的旧版本。

## [1.53.12] - 2026-12-22

### Fixed
- **修复手机投屏画面在窄屏/视口切换时被横向拉扁变形**：
  - `components/PhoneScreenPanel.css` 移除 `.phone-screen-frame` 与 `.phone-screen-img` 上无条件的 `height: 100%`，改为默认 `width: auto; height: auto; max-width: 100%; max-height: 100%;`，避免窄视口或标签页切换时 `max-width` 夹紧宽度而 `height: 100%` 仍强制撑满导致画面压扁。
  - `components/PhoneScreenPanel.tsx` 新增 `ResizeObserver` 监听舞台实际可用尺寸，结合帧流元信息 `parsed.width/height` 与 `<img> onLoad` 原始宽高实时等比计算 `fitFrameStyle`（`scale = min(stageW / natW, stageH / natH)`），确保桌面/手机任意尺寸与横竖屏切换下始终 100% 等比无畸变、点击坐标像素精确。

## [1.53.11] - 2026-12-22

### Changed
- **取消打开会话后自动弹出手机屏幕**：
  - `components/AppShell.tsx` 移除 `autoOpenPhoneForRun` 及对 `activePhoneSubagent` / `PHONE_TOOL_ACTIVE_EVENT` 的自动弹窗逻辑；后续仅在用户主动点击入口按钮时打开右侧「手机」面板，不再打断会话阅读。
  - 将手机桥接探测改为页面挂载时无条件执行（不再依赖 `piExecutionReady` / 已选会话），确保未运行会话也可直接查看并控制手机屏幕。

### Added
- **左下角新增手机投屏快捷入口（增强功能开关控制，接入默认开启）**：
  - `components/app-shell/AppShellSidebar.tsx` 与 `app/globals.css` 在左下角「账号」与「设置」按钮之间新增 `sidebar-footer-phone-btn` 快捷按钮（`data-sidebar-phone-screen="true"`），支持一键打开/关闭右侧手机实时画面面板。
  - `lib/native-plugin-registry-catalog.json` 注册增强功能开关 `sidebar-phone-screen-shortcut`（「底栏手机投屏快捷入口」，默认 `defaultEnabled: true`），在「设置 → 增强功能 → 快捷操作」中可随时显隐；检测到手机桥接接入后默认显示按钮。
  - 同步更新 `tests/v1530-phone-screen-drawer.test.mjs` 与 `tests/v1538-phone-panel-and-subagent-tab.test.mjs` 回归单测。

## [1.53.10] - 2026-12-22

### Fixed
- **彻底消除手机画面右上角悬浮胶囊重叠遮挡（将开关与状态点移入右栏标签栏）**：
  - `components/PhoneScreenPanel.tsx` 与 `components/PhoneScreenPanel.css` 删除 `position: absolute` 压在画面右上角的 `.phone-screen-rail-collapsed`，新增受控 props（`controlsOpen` / `onControlsOpenChange` / `onStatusChange` / `hideInlineToggle`）；收起态画布边缘到边缘 0 遮挡，展开态右侧 `38px` 竖直工具条以 flex 兄弟并排 0 重叠。
  - `components/AppShell.tsx` 与 `components/app-shell/AppShellRightPanelTabs.tsx` 提升手机工具条开关与状态摘要，仅在激活「手机」标签页时于右栏顶栏 `[⛶]` 按钮左侧紧邻处渲染状态圆点与竖直工具条切换开关（`data-phone-controls-toggle`），零占用画面高度且全宽度零重叠。
- **修复「发送待确认」（`uncertain` / `unconfirmed`）已送达消息滞留与 Windows 非 Durable 会话被离线 Sidecar 误拦撤销**：
  - `lib/composer-queue-identity.ts` 将 `selectVisibleRetainedSubmissions` 的 1:1 文本+时间窗核销状态扩展覆盖 `uncertain` 与 `unconfirmed`；`components/ComposerQueue.tsx` 命中核销时同步调用 `releasePromptSubmission` 清理过期本地备份，并在手动撤销/删除收到 `already_loaded` / `not_found` 时安全释放本地孤儿备份。
  - `lib/rpc-manager/AgentSessionWrapper.ts` 修复 `recallQueuedMessage` 对非 Durable 会话无条件依赖离线 Sidecar 的问题：优先查本地回执状态（已送达直接返回 `already_loaded`、非 Durable 提交走本地回执撤销或返回 `not_found`），不再因离线 Sidecar 误报「无法确认 Sidecar 排队状态，未执行撤销」锁死撤销。
  - 新增 `tests/v15310-phone-no-overlap-and-unconfirmed-reconcile.test.mjs` 综合回归单测。

## [1.53.9] - 2026-12-22

### Changed
- **取消聊天区假乐观引导蓝气泡，所有排队与引导消息统一收口在队列托盘（唯一事实源）**：
  - `components/ChatWindow.tsx` 彻底移除聊天流中渲染的假乐观引导气泡（`data-awp-optimistic-steer`、「已发送 · 等待回合切入」与旧方框「撤回」按钮），消除刷新后位置跳变与双源割裂；同时精确计算工具/子任务忙碌态 `isToolBusy`（`bashRunning` / `running_tools` / `running_command` / `activeToolResults.inProgress`）经 `ChatInput` 透传给队列托盘。
  - `hooks/useComposerQueueBridge.ts` 的 `promote` 不再写入聊天区假蓝气泡，改为队列托盘内即时乐观升格（0ms 切为 `steer` 态、失败回滚，刷新前后与服务端 `steering` 队列完全一致）。
  - `components/ComposerQueue.tsx`、`components/ComposerQueue.css` 与 `components/ChatInput.tsx` 不再因乐观引导隐藏托盘内未消费的 `steer` / `follow-up` 行；运行中 `steer` 行留在托盘并展示蓝色呼吸点 + 紧凑蓝色 `已引导` 微胶囊 + `[↩] [🗑]`（无 `→` 与 `...`），悬停提示按 `isToolBusy` 精准区分「需等当前工具/子任务结束后切入」与「当前步骤结束后立即切入」。
  - 新增 `tests/v1539-unified-queue-steer.test.mjs` 回归单测。

## [1.53.8] - 2026-12-22

### Changed
- **手机投屏面板重构为最大画幅 + 可一键切换的竖直右侧工具条**：
  - `components/PhoneScreenPanel.tsx` 与 `components/PhoneScreenPanel.css` 移除顶部 36px 横向标题栏（「手机画面」「实时画面」等文字）与底部 44px 横向导航按钮栏，改为横向舞台布局并解除 `calc(100vh - 156px)` 高度限制（`height: 100%; max-height: 100%; object-fit: contain;`），释放全部纵向空间最大化展示手机竖屏画面。
  - 默认收起控制按钮（`controlsOpen = false`，持久化至 `localStorage`），仅在右上角保留极简竖直状态点与展开开关；展开后在右侧边缘展示 `36–40px` 紧凑竖直纯图标工具条（收起开关、竖排状态/FPS、暂停/继续、刷新、返回、桌面、多任务、浮层发送文字、清理悬浮小窗），零占用纵向高度。
- **队列状态圆点语义明确与键盘聚焦轮廓生效**：
  - `components/ComposerQueue.tsx` 与 `components/ComposerQueue.css` 为队列状态圆点新增 `data-queue-dot-kind`（`steer` 柔和蓝色呼吸点 vs `follow-up` 排队点 vs `running` 执行点）及零裁切 Portal 胶囊悬停说明，清晰解释当前队列状态。
  - 队列辅助按钮（`.pi-enh-queue-sort` / `.pi-enh-queue-image-badge` / `.pi-enh-queue-text`）改用 `box-shadow` inset 聚焦高亮绕开全局 `outline: none !important`，键盘 `Tab` 轮廓清晰可见。

### Fixed
- **修复点击顶栏子代理机器人图标被运行中的「手机」标签页反复抢焦点挡住**：
  - `components/AppShell.tsx` 重构 `autoOpenPhoneForRun` 按 `runKey` 单次自动弹出，并通过 ref 读取当前标签页状态解耦 `useEffect` 依赖；当用户主动点击顶栏 `[🤖]` 切换至「子代理」标签页或其他工作标签页后，正在运行的 `phone-operator` / `phone_*` 工具事件绝不再把「手机」标签页抢回前端。
  - 新增 `tests/v1538-phone-panel-and-subagent-tab.test.mjs` 综合回归单测。

## [1.53.7] - 2026-12-21

### Fixed
- **第 3 轮收敛排雷精修（顶栏兄弟位移防漂移、跨机时钟偏斜防幽灵行复活与键盘无障碍轮廓）**：
  - `components/app-shell/TopbarLiveWorkIndicators.tsx`：修正顶栏容器选择器为真实类名 `.ag-topbar-bar` 与 `[data-mobile-toolbar="true"]`，并在 Tooltip 展示期间为父容器增挂 `MutationObserver`，实时比对 `getBoundingClientRect()` 位移（`> 1px`），彻底消除右侧兄弟元素（Token 用量、手机/抽屉按钮）增删或宽度变化导致固定定位 Tooltip 脱锚漂移的问题，同时保持静止悬停 1.5s 零误杀。
  - `lib/composer-queue-identity.ts`、`components/ChatWindow.tsx` 与 `components/ComposerQueue.tsx`：`DeliveredUserMessage` 新增浏览器同源观测时间戳 `clientObservedAt`（按 `sessionId` 隔离，仅对会话首次加载后实时新到达的用户消息打浏览器 `Date.now()`，不污染历史旧消息）；`claimDeliveredMessageMatch` 优先使用 `clientObservedAt` 对账并在 `ComposerQueue` 中对已核销项做单调锁定，彻底根治浏览器比群晖 NAS 时钟快 `> 500ms` 时已投递行在助手回复瞬间“复活”为幽灵行的缺陷。
  - `components/ComposerQueue.css`：补齐 `.pi-enh-queue-sort:focus-visible`、`.pi-enh-queue-image-badge:focus-visible` 与 `.pi-enh-queue-text:focus-visible` 的清晰键盘聚焦指示器；同步调深浅色主题下 `.pi-enh-queue-stop:hover` 与溢出菜单删除确认态文字对比度。

## [1.53.6] - 2026-12-21

### Fixed
- **第 2 轮对抗排雷精修（队列核销、删除确认防重叠加与顶栏位移防漂移）**：
  - `lib/composer-queue-identity.ts` 与 `components/ChatWindow.tsx`：`DeliveredUserMessage` 新增 `hasAssistantReplyAfter` 标记；对已有回复的旧轮次消息禁止无时间戳匹配并收紧时间下界，彻底根治「先普通发送相同短句（如 `继续`）并回复完毕、5 秒内再排队发送第 2 条同文本」被误核销消失的问题，同时保留先排队后送达再回复的正常核销与尾部消息 3–5s 时钟偏斜容差。
  - `components/ComposerQueue.tsx` 与 `components/ComposerQueue.css`：点击删除进入 `[🗑 确认]` 确认态时立即隐藏冗余悬停 Tooltip，消除双层提示与按钮展宽后 Tooltip 旧坐标右偏 +16px 问题；暗色/纯黑主题下删除确认态文字提亮为 `#f87171` 提升可读性。
  - `components/app-shell/TopbarLiveWorkIndicators.tsx`：在 `.ag-live-work-tooltip` 展示期间通过 `ResizeObserver` 监听顶栏容器尺寸变化，快捷键折叠侧栏或外源展开面板导致按钮位移时立即关闭 Tooltip，防止旧坐标漂移。
- **第 2 轮未读蓝点竞态闭环与底栏样式对齐**：
  - `components/SessionSidebar.tsx`：收紧 `loadSessions` 中清除 `optimisticReadGuard` 的条件（须同时满足 `fetchStartedAt >= guard.readAt`、非在途 PATCH 且确属点击后新推进），修复点击后旧 `/api/sessions` 响应误清保护导致蓝点回闪的问题。
  - `components/session-sidebar/useSessionSidebarPinAndRead.ts` 与 `lib/session-read-actions.ts`：休眠 >12s 补发队列 `pendingExplicitAckIdsRef` 改为带 `20s` TTL 的 `Map<string, number>`，在会话重新运行、手动标未读或出现晚于入队时刻的新完成态时主动清理并仅在后端确认成功后移出，绝不误吞新未读；新增 `pendingCodexReadResyncIdsRef` 与 `settleOptimisticRead` 代际校验修复快速「已读→未读→已读」漏发第 2 次 PATCH 与旧 PATCH 误结算；跨 Tab `storage` `newlyRead` 同步立即 settle。
  - `app/composer.css`：清理死规则 `:has(+ .extension-status-line)` 并为 `.extension-status-shelf.has-widgets.has-runtime-status .extension-widget-triggers` 补齐右侧分隔与宽度约束。

## [1.53.5] - 2026-12-21

### Fixed
- **全面排雷修复队列与顶栏 Portal Tooltip 卡死、删除二次确认可视性及移动端对齐**：
  - `components/ComposerQueue.tsx` 与 `components/ComposerQueue.css`：清理按钮卸载/变 `disabled`/离焦及 `window.resize`/外部 `pointerdown` 时的 `.pi-enh-queue-tooltip` 残留，并补齐左缘夹紧；纯图标删除按钮首次点击进入 `.pi-enh-queue-delete-confirming` 原地展宽为带红框文字的紧凑「确认」胶囊，离焦与移动端无 hover 时一眼可辨；`sendNowRow` 顶层统一并发防重入锁。
  - `lib/composer-queue-identity.ts`：`selectVisibleRetainedSubmissions` 改为 1:1 消费匹配，修复短时间内连续发送相同短句时第 2 条排队消息被误核销的问题。
  - `components/app-shell/TopbarLiveWorkIndicators.tsx`、`app/live-work.css`、`lib/subagent-status-indicator.ts` 与 `components/SubagentWorkPanel.tsx`：顶栏 `.ag-live-work-tooltip` 改为实时读取 `pillModel.tooltip` 并在卸载/缩放/外部点击时彻底清理、放宽左右边缘阈值至 `160px`；修复移动端 `390px` 顶栏 `.ag-live-work-btn.is-mobile` 垂直贴顶偏移（新增 `align-self: center`）；统一 `queued` 状态映射为 `waiting` 并补齐右侧抽屉琥珀色。
- **加固未读蓝点乐观保护多边界与渲染性能**：
  - `lib/session-read-actions.ts`、`components/SessionSidebar.tsx` 与 `components/session-sidebar/*`：精细化 Codex 乐观已读保护（区分 `settledAt` 与短滞后窗，新发送/新活跃立即清除保护防止误吞 1–2s 快速回复）；多标签页 `BroadcastChannel` 透传 `startedAt: pollStartedAt`、跨 Tab `storage` 同步双向更新 `optimisticReadGuard`；`Recents` 跨项目点击联动清理子代理未读；休眠切回超过 12s 点击 Pi 未读会话时自动排队补发 `acknowledgeExplicitRead`。
  - `app/composer.css`：消除底栏 `hasWidgets && hasRuntimeContent` 孤立右边框，并允许窄屏 `.composer-status-detail` 弹性收缩省略。
  - `components/ChatWindow.tsx` 与 `components/ChatInput.tsx`：用 `useRef` 结构化对比稳定 `deliveredUserMessages` 引用消除流式每 token 高频重建；`<LazyComposerQueue>` 挂载守卫同源传入 `optimistic`、`nativeRequestIds` 与 `isReconciled`；同步修复 `components/ComposerQueue.feedback.test.mjs` 与 `tests/v1522-followup-fixes.test.mjs` 回归断言。

## [1.53.4] - 2026-12-21

### Changed
- **顶栏子代理多状态入口重构为「紧凑分色计数胶囊」并统一左右状态术语**：
  - `lib/subagent-status-indicator.ts` 新增细粒度状态模型与单一事实源文案映射（`SubagentDetailStatus` / `formatSubagentStatusLabel` / `summarizeSubagentStatuses` / `buildSubagentPillModel` / `formatSubagentPillTooltip`），统一顶栏与右侧 `SubagentWorkPanel` 的状态文案与色彩语义（`运行中` / `已失败` / `已中断` / `等待中` / `已暂停` / `已完成`），解决此前「已中断」在顶栏被误显示为「已暂停」及多状态丢失计数的问题。
  - `components/app-shell/AppShellTopBar.tsx`、`TopbarLiveWorkIndicators.tsx` 与 `app/live-work.css` 将活跃或混合状态改版为紧凑分色计数胶囊（`.ag-subagent-pill`）：机器人图标 + 按 `运行中(蓝呼吸) > 已失败(红) > 已中断/等待/已暂停(橙) > 已完成(绿)` 排序的非零 6px 色点与等宽数字（`tabular-nums`）；全部已完成且无异常时自动降噪为低饱和度中性按钮 `[🤖 N]`（`.ag-subagent-pill.is-neutral`）。
  - 移除按钮原生 `title` 避免双弹窗，在鼠标悬停与键盘聚焦时通过 `document.body` Portal 渲染防裁切胶囊悬浮提示（`.ag-live-work-tooltip`），展示完整分布明细（如「子代理共 2 个：已中断 1 · 已完成 1」），兼顾暗/亮主题对比度。
  - 同步更新 `lib/subagent-status-indicator.test.mjs`、`components/SubagentWorkPanel.test.mjs` 与 `components/app-shell/TopbarLiveWorkIndicators.test.mjs` 回归单测。

## [1.53.3] - 2026-12-21

### Fixed
- **修复点击未读会话时侧栏蓝色圆点延迟消失及轮询闪回**：
  - `components/session-sidebar/SessionSidebarItemHelpers.tsx` 与 `components/SessionSidebar.tsx` 在 `handleSelectSessionFromList` 入口最先同步触发 `onImmediateMarkRead`（覆盖 `Recents`、项目分组列表、搜索结果、工作组父子会话及外部/URL 切换），不再等待会话视图预取、历史消息加载或滚动渲染后才派发已读事件，实现点击瞬间零延迟清除蓝点。
  - `components/session-sidebar/useSessionSidebarPinAndRead.ts` 在 `markSessionsRead` 中立即写入乐观已读保护、同步调用 `markProjectCompletionRead(id)` 清理项目完成未读态、同步清除本地 `unreadSessionIds` 与 Codex `allSessions[].unread` 并异步同步服务端已读确认。
  - `lib/session-read-actions.ts` 新增单调乐观已读保护（`recordOptimisticRead` / `clearOptimisticRead` / `reconcileServerUnreadWithOptimisticReads`，TTL `8000ms`），在 `loadSessions`（`/api/sessions`）与 `accept`（`/api/agent/running`）中拦截点击前发起的在途旧快照与短缓存滞后，杜绝蓝点闪回；当服务端确认已读、会话重新运行、收到新后台完成或手动「标记未读」时立即释放保护，确保后续新回复仍正常提示未读。
  - 补充 `lib/session-read-actions.test.mjs` 回归单测覆盖乐观已读保护与点击同步清除路径。

## [1.53.2] - 2026-12-21

### Changed
- **队列行内操作按钮纯图标化 + 参考图风格图标与零裁切胶囊悬浮提示**：
  - `components/ComposerQueue.tsx` 与 `components/ComposerQueue.css` 将队列行内所有操作按钮（`引导`、`撤销`、`立即发送`、`停止`、`删除`）常态统一为 `26×26` 圆形纯图标按钮（统一 `15×15` / `1.75px` 描边，`引导` 与 `立即发送` 采用简洁水平右箭头 `→`，`撤销` 采用向左回退弯箭头 `↩`，`删除` 为双竖纹垃圾桶轮廓，`停止` 为圆角方块），常态不再占用行内文字空间；`删除` 首次点击原地确认态（`.pi-enh-queue-delete-confirming`）与 `...` 溢出菜单项仍保留清晰提示。
  - 按钮保留 `aria-label` 并移除原生 `title` 避免双弹窗重叠；鼠标 `:hover` 与键盘 `:focus-visible` 时通过 `createPortal(..., document.body)` 渲染胶囊圆角悬浮提示（`.pi-enh-queue-tooltip`，近右缘自动右对齐），彻底规避队列列表 `overflow-y: auto` 对首行顶部的裁切，兼顾暗/亮双主题对比度。
- **全站运行中计时与耗时徽章替换彩色秒表 Emoji 为单色 SVG 秒表图标**：
  - 新增共享单色 SVG 秒表图标组件 `components/StopwatchIcon.tsx` 与 DOM 工具 `lib/stopwatch-icon.ts`（`14×14`、`viewBox="0 0 16 16"`、`stroke="currentColor"`、`data-pi-stopwatch-icon="true"`），统一替换 `NativeLiveStopwatch`（`运行中 ...`）、`NativeTurnDuration`、`ProcessDetailsGroup` 与 DOM 兜底计时器中的彩色 `⏱` Emoji；暗色主题呈清晰纯白，亮色主题自动适配深炭黑。
  - 同步更新队列与计时器相关回归单测。

## [1.53.1] - 2026-12-21

### Changed
- **底栏去冗余与临时替换切换（Slot Switching）**：
  - `lib/composer-status-bar.ts` 移除已在输入框上方展示的常规运行态与生成速度（`stopping` / `running-tools` / `running-command` / `waiting-followup` / `waiting-model` / `streaming` / `running`），底栏仅保留同步/临时系统状态（`offline-error`、`syncing`、`retrying`、`compacting`、`queue-sync`、`model-switching`、`waiting-input`）与轻量临时通知。
  - `components/ExtensionStatusBar.tsx` 在同步状态或轻量通知出现时暂时隐藏常规扩展状态行（如 `LSP`），状态结束或通知消失后自动切回；新增 `isSessionRunning` 属性，会话空闲时过滤过时 `Elapsed` 计时器。
- **排队消息交互全面理顺（恢复引导、按钮直出与状态分治）**：
  - 新增纯逻辑模块 `lib/composer-queue-actions.ts` 统一队列行操作规则：流式运行中的 `follow-up` 排队行恢复「引导」（`promote`）按钮，行内直接展示「引导 / 撤销 / 删除」3 个按钮；`steer` 排队行直出「撤销 / 删除」2 个按钮；操作数 `<= 3` 时全部行内直出，不再渲染多余的 `...` 菜单（超过 3 项时通过 `splitQueueRowActions` 自动拆分溢出菜单）。
  - 正在运行的队列行仅显示「停止」（调用会话中止），行内与菜单均不提供撤销或删除且行文本不可点击；会话空闲时滞留的排队行切换为安静的「待发送」标记并提供「立即发送 / 撤销 / 删除」行内操作。

### Fixed
- **修复队列「撤销」按钮图标与无 `requestId` 已送达消息滞留**：
  - `components/ComposerQueue.tsx` 新增向左回退弯箭头 `undo`、圆角方块 `stop` 与向上发送 `send` 图标，撤销按钮改用弯箭头图标替代原先误导性的铅笔图标。
  - `lib/composer-queue-identity.ts` 支持通过 `deliveredUserMessages` 按归一化文本与时间窗（`timestamp >= createdAt - 5000`）自动核销缺少 `requestId` 的已送达 retained backup 消息，消除空闲会话底部残留队列行。
  - 新增 `tests/v1531-queue-ux-and-idle-cleanup.test.mjs` 综合回归单测。

## [1.53.0] - 2026-12-21

### Added
- **右侧抽屉内置「手机实时画面与交互控制」面板（自动识别唤起 + 网页内直接人工接管）**：
  - 新增服务端安全代理路由 `/api/phone-screen/status`、`/api/phone-screen/stream`（SSE 变化驱动实时帧流）与 `/api/phone-screen/action`（`tap`/`swipe`/`drag`/`key`/`text`/`dismiss_floating`），通过 `lib/phone-screen-bridge.ts` 自动读取环境变量或 `mcp.json` 中的 `scrcpy-dive` 配置，Bearer Token 严格留在服务端零前端暴露，并限制仅允许 loopback / 内网地址防 SSRF。
  - 右侧工作抽屉新增「手机」Tab（`PHONE_SCREEN_WORK_TAB_ID`）与 `components/PhoneScreenPanel.tsx`：自适应竖屏居中显示，支持鼠标左键点按、长按、拖拽滑块（闲鱼/淘宝滑块验证可直接在网页右侧拖动完成）、滚轮上下滑，底部提供「返回 / 桌面 / 多任务 / 发送文字 / 清理悬浮小窗」快捷控制条，并实时显示当前前台 App 与 AI 触控落点涟漪。
  - 当会话启动 `phone-operator` 子代理或调用任意 `phone_*` / `scrcpy_*` 工具时自动在右侧抽屉打开「手机」Tab（手动关闭后同次任务内不反复打扰）；手机桥接可用时顶栏同步展示紧凑手机开关按钮，不可用时自动隐藏零占位。
  - 新增 `tests/v1530-phone-screen-drawer.test.mjs` 回归单测与契约断言。

## [1.52.43] - 2026-12-21

### Changed
- **输入框底部统一动态状态与通知栏（移除遮挡输入框的同步浮标）**：
  - 移除原先固定悬浮在输入框左上角、容易遮挡正文输入的 `HistorySyncCapsule`（`正在同步最新内容…`）及 `app/enhancements.css` 中失效的 `position: fixed` 覆盖规则，并将同步失败提示一并收敛至输入框下方的统一状态栏。
  - 新增 `lib/composer-status-bar.ts` 状态解析与轻量通知路由，在 `components/ExtensionStatusBar.tsx` 中复用原有 36px 底部状态槽（无扩展状态时与输入框左右对齐、零高度抖动；存在 `LSP`/扩展组件时无缝融合在同一底栏），按优先级动态切换：同步失败（含内联「重试」）、正在同步最新内容、上游自动重试、压缩上下文（含「取消」）、排队消息核对、切换模型、停止/工具执行/命令执行/等待模型/实时生成（含 `tok/s` 速率）、等待确认输入。
  - 轻量单行非错误通知（`info`/`success`/`internal-quiet` 且无恢复操作）路由至底栏右侧微胶囊（支持悬停暂停自动消失、去重计数 `×N` 与一键关闭），可操作错误与恢复指引仍保留在右上角 `NoticeShelf`。
  - 新增 `tests/v15243-composer-status-bar.test.mjs` 回归单测与契约断言。

## [1.52.42] - 2026-12-21

### Fixed
- **修复新建会话标题闪现「待核实的提交」及顶栏滞留「新会话」**：
  - `components/app-shell/useAppShellSessionLists.ts`：`retained:<sessionId>` 不再硬编码 `name: "待核实的提交"`，改为使用压缩换行后的首句消息预览作为 `firstMessage`（`name: previewTitle ? undefined : "新会话"`），让侧栏从发送第 1 帧起直接显示预览标题直至自动命名完成；同时使用 `isUsableSessionPreview()` 避免空记录 `"(no messages)"` 被误判为已有服务端历史。
  - `components/session-catalog-helpers.ts` 与 `components/AppShell.tsx`：新增 `isUsableSessionPreview()`，`mergeCatalogRow()` 与 `hydrateSelectedSession()` 在早到响应仅含空串或 `"(no messages)"` 时保留本地已有的首句预览 `firstMessage`；`handleSessionCreated()` 同步过滤 `"(no messages)"`。
  - `components/SessionSidebar.tsx`：当 `displayFirstMessage === title` 时不再重复拼接悬停 `title` 提示。
  - 新增 `tests/v15242-session-title-preview.test.mjs` 回归单测与契约断言。

## [1.52.41] - 2026-12-21

### Fixed
- **修复顶栏子代理「运行中」数字误显总数的问题**：`components/app-shell/AppShellTopBar.tsx` 原先将总计数量 `subagentIndicator?.count` 与最高优先级状态 `subagentIndicator?.state` 配对传给 `TopbarLiveWorkIndicators`，导致 1 个运行中 + 1 个已完成时顶栏误显示为「运行中 2」（`aria-label` 也误报「2 个运行中」）；现改为读取匹配当前展示状态的计数 `subagentIndicator?.counts?.[liveSubagentState] ?? 0`（1 个运行中仅显示「运行中」、提示「子代理 · 1 个运行中」，2 个及以上运行中显示对应运行数，全部完成时仍显示已完成总数），并补充契约与渲染单测。

## [1.52.40] - 2026-12-21

### Fixed
- **修复部署后频繁弹出 `Loading chunk ... failed` 白屏/报错框**：将既有 `lib/chunk-load-recovery.ts`（`isChunkLoadError` + 15 秒 `sessionStorage` 冷却防循环保护）接入 `app/error.tsx`、新增 `app/global-error.tsx` 与 `components/ChunkLoadRecoveryListener.tsx`（挂载于 `app/layout.tsx`），在渲染边界、根布局与动态 `import()` 失败时自动单次刷新加载新版本，并在冷却期内展示友好提示。
- **修复会话导航（ChatMinimap）在单轮/已加载完成会话上显示「加载失败，点击重试」**：`hooks/useNavigationIndex.ts` 对普通 Pi 会话直接跳过服务端 `/navigation` 探测（消除无效请求与瞬断误报），对 `codex:`/`acp:` 增加 `cache: "no-store"` 与 1 次瞬断自动重试；`ChatMinimap.tsx` 在 `!historyState.hasEarlierMessages` 时自动清除陈旧 `loadError` 并在 `res === false` 前复核真实分页状态。
- **消除 `/mcp reload` 弹出「Agent Web Plus 增强自检失败；请查看守护日志」**：外部 `agent-web-enhancement-guardian.cjs`（Windows 与群晖双端同步）新增 `/app` 路径识别并适配 `retired: true && runtimeMode: "native-ts"`（不再要求已退役的 `/agent-web-enhancements.js`）；同步 Windows `agent-web-enhancement-self-heal.ts` 为静默诊断模式。

## [1.52.39] - 2026-12-21

### Fixed
- **修复 Durable Sidecar 队列撤销误杀当前会话（严重缺陷）**：`bin/awp-durable-worker.mjs` `/abort` 原先在 `abortSubmission()` 后仍无条件调用 `conv.abort()`，且把 `already_placed`/`settled` 误判为 `aborted: true`；现新增 `submissionOnly: true` 严格仅撤销 queued 提交并仅在 `submissionResult === "aborted"` 时返回成功，不再广播整会话 `abort` 事件。`AgentSessionWrapper.recallPendingPrompt()` 透传 `submissionOnly: true`，且在 `getSubmissionStatus()` 异常时 fail-closed 返回 `uncertain`，避免误撤仍在飞的 Sidecar 消息。
- **修复侧栏带标签会话行仍停留在 60px 的遗漏**：`app/enhancements.css` 中 `.pi-enh-session-row-host[data-pi-enh-has-tags="true"]` 从 `60px !important` 同步缩至 `53px !important`（约 88.3%，内边距 `4px`、标签行上间距 `3px`），与虚拟列表 `32 + 21 = 53` 完全一致；更新 `components/SessionSidebar.bootstrap.test.mjs` 与 `tests/v15238-session-row-height.test.mjs`。
- **修复引导后消息短暂回弹进队列与撤销闪回**：`lib/optimistic-steer-store.ts` 在 `reconcileOptimisticSteers()` 命中文本兜底并清理乐观气泡时记录已核销 `requestId`，防止 `deliveredRequestIds` 刷新前 `retainedSubmissions` 再次回弹到队列条；`ComposerQueue.undoBackupEntry()` 成功后同步标记 `markQueueIdentityRecalled()` 避免旧快照闪回；队列等待呼吸点增加柔和扩散环以贴近子代理运行态。
- **清理冗余代码**：移除 `components/message/tool-row-summary.ts` 中重复的 `statsFromUnifiedDiff` 兜底分支。

## [1.52.38] - 2026-12-21

### Changed
- **侧栏会话行高度缩小到约 88%**：原生会话行基线高度 `36px → 32px`、带标签额外高度 `24px → 21px`（总高 `60px → 53px`，虚拟列表/元数据引擎同步更新）；同步调整增强插件会话行高度 `54px → 48px`、带标签 `72px → 63px`（额外 `18px → 15px`），侧栏列表更紧凑。

### Tests
- 新增 `tests/v15238-session-row-height.test.mjs` 校验原生与元数据引擎的会话行高度常量保持一致（32px / 额外 21px）。

## [1.52.37] - 2026-12-21

### Fixed
- **排队消息交互升级（去掉「引导」+ 处理态 + 可撤销）**：ComposerQueue 移除排队行的「引导」按钮与文案，改为轻量“等待 agent 处理中”呼吸状态动画（支持 `prefers-reduced-motion`）；未加载运行的排队消息可「撤销」回填草稿，已加载/运行中的消息拒绝撤销。
- **消除引导后的重复「等待队列确认」行**：optimistic steer 与本地 pending submission 同源时按 `requestId`/token/同源文本立即从队列展示中过滤，无需等待下一次队列签名刷新；`accepted`/`sending` 等 pending/backup 行不再锁死整行操作。
- **durable Sidecar 队列身份与撤销**：活跃 Sidecar 的 follow-up 透传原 `requestId` 并清理已提升的旧队列项；新增 `recall_pending_prompt` RPC（严格绑定会话与 requestId，仅允许撤销仍处于 queued 尚未 placed/运行的消息，Sidecar 仅在 queued 状态调用 `abortSubmission`）。
- **修复旧版协作锁永不过期**：对缺少 `expiresAt` 的历史 v1 held/handoff 锁按 `acquiredAt/createdAt + 默认 TTL` 判定过期，`reapExpiredLeases()`/运行时过期检测/交接消费前校验统一兜底，避免跨月占用阻塞后续会话。

### Tests
- 更新 `components/ComposerQueue.test.mjs`、`tests/v1522-followup-fixes.test.mjs`；新增 `components/ComposerQueue.queue-ux.test.mjs`、`lib/composer-queue-identity.ts` 相关测试与协作锁旧租约测试（`lib/collaboration-store.test.mjs`、`lib/collaboration-runtime.test.mjs`）。
- 队列/聊天输入相关测试 114 项通过；协作锁相关 36 项通过；`tsc --noEmit` 与版本同步检查通过。

## [1.52.36] - 2026-12-21

### Changed
- **聊天工具过程记录改为 Antigravity 风格紧凑单行**：`ToolCallBlock` 在过程组与独立消息中统一显示小状态图标、人类可读动作摘要（如「运行命令 npm test」「读取 foo.ts」「编辑 screen-state.ts +53 -1」「执行子任务 …」）、右侧状态/耗时/展开箭头；命令首行截断并遮蔽常见密钥/令牌，编辑/写入/补丁从 diff 或输入推导 `+N -M` 统计，异常或缺失输入安全兜底，不再默认堆砌大号「运行命令 · 成功 · 查看技术详情」卡片。
- **技术详情默认折叠且展开后子滚动**：单条工具参数/输出/diff 默认收起，展开容器限制 `min(30vh, 320px)`（移动端更小）并 `overflow-y: auto`、`overscrollBehavior: contain`；过程组展开容器限制 `min(44vh, 460px)`（移动端更小）同样内部滚动，避免把聊天页撑成超长页面。
- **保留既有交互与可见性**：web 插件卡片、等待回答时的展开、结果图片始终可见、子代理打开会话按钮（保持行内）、错误红色提示、自动折叠偏好、过程组摘要/成本/缓存命中/commentary/流式 thinking 均保持兼容。

### Tests
- 新增 `components/message/tool-row-summary.test.mjs` 覆盖命令/读取/搜索/编辑/写入/补丁/子任务摘要、diff 与输入统计、密钥遮蔽、长文本截断及异常输入兜底。
- 更新 `components/MessageView.test.mjs` 覆盖紧凑行默认折叠、展开详情与过程组的固定最大高度子滚动样式、编辑统计、失败状态与子代理描述展示。

## [1.52.35] - 2026-12-21

### Fixed
- **子代理工作面板保持全量列表**：`scopedSubagentsForSession` 改为只要选中会话属于当前会话族（主会话或任一子代理），就按 `family.root.id` 祖先校验返回该主会话下全部合法子代理；点击查看某个子代理时右侧列表不再只剩当前这一个，当前卡片高亮「当前会话」，跨族伪造条目仍被过滤。
- **子代理视图按 Esc 直接返回主会话**：`ChatWindow` 在 Pi 子代理视图挂载 `document` capture 阶段 Escape 监听，按 Esc 调用 `onReturnToParent` 回到父会话并保留右侧子代理面板；同时阻止右侧面板的全局 Escape 关闭逻辑与全局 abort 快捷键误触发。尊重 IME 组字、`defaultPrevented`、修饰键以及模态/菜单/查找栏/引用工具条等已有 Escape 消费者。

### Tests
- 更新 `lib/subagent-scope.test.mjs`：任一族成员选中均返回全部同族子代理，保留 forged/unrelated 过滤断言。
- 新增 `components/ChatWindow.subagent-escape.test.mjs` 与 `components/chat-window/subagent-escape.ts` 单元测试覆盖 Esc 返回条件、遮罩保护、阻止面板关闭与监听清理。

## [1.52.34] - 2026-12-21

### Fixed
- **修复 Windows 本机 Pi 会话偶发 React #185（Maximum update depth exceeded）**：`SessionSidebar` 的跨系统 cwd 清理守卫在 Windows 服务器上也会清空合法的 `D:\...` 工作目录，随后自动选项目又设回，形成 `selectedCwd` 的 `null ↔ D:\...` 循环并触发 `/api/worktrees` 连续请求 26 次直至页面崩溃。现仅在非 Windows 服务器（`process.platform !== "win32"`）启用该清理，并由 `AppShellSidebar` 透传 `serverPlatform`。
- **Windows 本机引擎 cwd 记忆同步放行**：`useAppShellExecutionEngine` 的 Pi/ACP 本地路径守卫在 Windows 服务器上保留 Windows 盘符路径，不再在切换引擎时误丢弃合法工作目录。

### Tests
- 新增 `tests/v15234-windows-cwd-guard.test.mjs`，防止 Windows 服务器再次误清空盘符 cwd 或遗漏平台透传。
- 扩充 `tests/v15222-engine-cwd-isolation.test.mjs`：`platform: "win32"` 下 Pi 与本地 ACP 允许 Windows 盘符路径。

## [1.52.33] - 2026-12-21

### Changed
- **执行引擎状态秒开**：`probeAcpEnvironment(false)` 复用服务端缓存的环境状态（已认证 5 分钟、未认证 60 秒、错误 15 秒），过期时先返回旧值并在后台单飞刷新；点击「重新检测」或保存配置/登录/登出仍强制实时探测。缓存按 ACP 配置与 `agy` 二进制指纹（mtime/size）校验，配置或 CLI 更新自动失效。
- **AGY CLI 版本读取缓存**：`readInstalledAcpCliVersion` 按二进制指纹缓存 `--version` 结果 5 分钟，避免每次请求重复拉起 `agy`；重置发现缓存或 CLI 更新后失效。

### Tests
- 新增 `lib/execution-engines/acp-environment-cache.test.mjs`，验证非强制探测命中缓存、强制检测绕过缓存、重置缓存与配置变更失效、CLI 版本探测不重复拉起。

## [1.52.32] - 2026-12-21

### Fixed
- **中文输入法组词时引用内容不再变白**：移除输入框组词态将 textarea 文字恢复正文色并隐藏镜像层的覆盖规则；组词期间继续由同步镜像层渲染蓝色引用 token，正在输入的正文仍随 textarea 实时可见。
- **插入引用后自动保留一个空格**：引用 token 插入到输入框时，末尾自动补一个空格（后文已有空白则不重复），光标落在空格之后，接着打字不再紧贴引用预览。

### Tests
- 新增 `tests/v15232-quote-composing-color.test.mjs`，防止组词态覆盖引用配色/隐藏镜像层回归。

## [1.52.31] - 2026-12-21

### Changed
- **子代理胶囊改为中性灰白机器人图标 + 语义边框**：顶栏与子代理面板中的 `Lucide bot` 图标、文字和数量统一改为克制的灰白色（深色 `rgba(226,229,236,0.78)` / 浅色 `rgba(30,34,45,0.74)`），不再染成高亮绿/红/黄/蓝；运行状态仅由外圈语义色边框、微弱底色与 6px 圆点区分。

### Tests
- 更新 `components/app-shell/TopbarLiveWorkIndicators.test.mjs` 断言图标保持中性灰白、无高亮绿/蓝文字覆盖。

## [1.52.30] - 2026-12-21

### Changed
- **子代理 Logo 升级为 Lucide `bot`（T3 Code 默认同款，ISC）**：替换原手绘机器人图标，统一用于顶栏与子代理工作面板。
- **子代理四态状态升级为方案 D 轻语义胶囊**：采用低饱和语义色底/描边 + 6px 状态圆点（`running` 蓝色呼吸脉冲、`paused` 琥珀静态、`failed` 珊瑚红静态、`completed` 翠绿静态）+ 桌面文字状态标签 + 数量；手机窄屏自动隐藏文字保持紧凑，并兼容 `prefers-reduced-motion` 与深浅色主题。

### Tests
- 更新 `components/app-shell/TopbarLiveWorkIndicators.test.mjs` 断言 `Lucide bot` 路径、`dot` 变体、语义胶囊类与文字标签。

## [1.52.29] - 2026-12-21

### Fixed
- **构建/发布互斥与版本幂等**：`scripts/awp-checked-build.sh` 新增共享 `.awp-build.lock` 独占锁并默认 `AWP_WEBPACK_CACHE_DIR=/tmp/awp-webpack-cache`；`scripts/deploy-synology-instance.sh` 新增端口级 `flock` 互斥、构建锁校验、`--expected-build-id`、`--notice-seconds`，以及同版本同 `BUILD_ID` 健康运行时幂等退出 `0`（`DEPLOY_ALREADY_UP_TO_DATE`）。
- **统一空闲发布守护脚本**：新增 `scripts/awp-idle-deploy.sh`，强制单实例 `flock` 防止多会话并行抢跑。
- **重启前状态广播**：发布重启前写入 `state/deploy-pending.json` 并通过 `GET /api/health` 只读透出 `deployPending`，完成后由 `trap` 自动清理。

### Tests
- 新增 `scripts/awp-deploy-guards.test.mjs`（4 项守卫与语法校验）。

## [1.52.28] - 2026-12-21

### Fixed
- **修复新会话发送遇重启/404 时卡在「待核实的提交 / 未生成服务端会话」**：当提交已被服务端拒绝（`404` / `prompt_rejected`）且原文已退回输入框后，自动将草稿无损迁移至新的未发送会话并退出失效的临时会话视图，不再显示截断的 160 字幽灵卡片和无效「重试加载」按钮。
- **空待核实卡片自动恢复**：刷新或切回已无本地待核实记录（`items.length === 0` 且 `Session not found`）的临时会话时，自动回到新会话并保留草稿；手动兜底按钮同步改为「回到新会话」。

### Tests
- 在 `lib/prompt-submissions.test.mjs` 新增两项回归：`404 prompt_rejected` 与 `rejected` 回执在本地待核实会话上释放后自动触发 `onPendingSessionRejected`。

## [1.52.27] - 2026-12-21

### Added
- **图片预览底部工具栏新增「复制」按钮**：位于「下载」旁，点击将当前图片转换为 PNG 并写入系统剪贴板，成功后提示「已复制图片到剪贴板。」；浏览器不支持剪贴板写入、非安全上下文或图片转换失败时给出明确提示（仍可使用下载 / 添加到对话）。

### Tests
- 新增 `components/NativeReadonlyImageGallery.test.mjs`：复制按钮位置、剪贴板写入、PNG 转换与错误提示回归。

## [1.52.26] - 2026-12-21

### Fixed
- **顶栏 Token/金额不再被遮挡或裁切**：桌面顶栏统计容器保持固有宽度（`flex: 0 0 auto`），长标题与窄窗口由标题（`flex: 0 4 auto`）吸收宽度压力；Token 文本在极端受限时优先省略、金额保持完整，与「更多操作 ⋮」恢复间距；清理顶栏统计旧 `!important` 覆写。
- **子代理只在关联会话中查看与显示**：`SubagentWorkPanel` 移除原始工具输出（CSS/HTTP 响应头等）与轮询，点击子代理卡片直接以正常会话视图打开（`ChatWindow` 消息气泡、执行摘要、输入框、返回主对话、中止）；`scopedSubagentsForSession` 严格限制子代理仅在自身/父/祖先会话可见可打开，无关会话自动关闭子代理页签且不显示顶部子代理状态。
- **顶栏子代理状态改为四态 SVG 小动画**：移除旋转圆环 `.ag-live-work-ring`，新增 `SubagentStatusGlyph`：running 三柱脉冲、paused 双柱呼吸、failed 抖动叉、completed 对勾描边；支持 `prefers-reduced-motion` 与 aria 标签，多子代理按 running > failed > paused > completed 汇总。

### Tests
- 新增 `lib/subagent-scope.test.mjs`、`lib/subagent-status-indicator.test.mjs`、`components/SubagentWorkPanel.test.mjs`，更新 `components/app-shell/TopbarLiveWorkIndicators.test.mjs` 等子代理作用域与四态断言。
- 更新 `components/SessionUsageSummary.test.mjs`、`components/pi-qa-fixes-14814.test.mjs`：顶栏固有宽度、Token 省略、金额优先回归。

## [1.52.25] - 2026-12-21

### Fixed
- **修复中文输入法组字时按回车变成换行 / 发送失败**：桌面端输入法组字期间按 Enter 只确认候选并阻止 textarea 默认换行；空格/鼠标选词或按键释放后立即重新按 Enter 可正常发送，不再被 100ms 组合宽限窗口吞掉或留下多余换行。
- **修正桌面触屏 / 二合一设备被误判为手机端**：`isMobileEnvironment` 统一共享判定，Windows / macOS / Linux 桌面平台与 `userAgentData` 桌面信号优先于粗指针兜底，避免 Windows 触屏本或平板模式按 Enter 被当作手机换行；iPadOS 桌面 UA 与 Android 桌面版网站仍正确识别为移动端。

### Changed
- **新会话输入框上方工具条紧凑重排**：将执行器、工作区、复制其他引擎草稿 3 个独立胶囊合并为单一 26px 紧凑胶囊组（按钮高度 22px、间距 1px、总宽 161px → 108px，约 -33%）；其他执行器没有草稿时隐藏永远置灰的复制按钮，仅在可复制时出现。

### Tests
- 扩充 `components/ChatInput.test.mjs`：IME 组字按 Enter 阻止换行、组字后新按 Enter 正常发送回归。
- 扩充 `lib/native-composer-enhancements.test.mjs`：Windows 触屏 / 二合一桌面优先、Android 桌面版网站、iPadOS 桌面 UA 判定回归。
- 更新 `components/composer-engine-draft-copy.test.mjs`：紧凑工具条尺寸与禁用复制按钮隐藏断言。

## [1.52.24] - 2026-12-21

### Changed
- **会话打开更快（整合上游 Agent Web Plus v0.23.0 性能改进）**：
  - 打开已缓存但落后于会话最新活动的会话时，先以 `force` 重读最新窗口并替换缓存，再切换并只渲染一次最新消息，避免先渲染旧窗口、再因强制读取结果二次渲染；重读沿用原有 200ms 等待上限，慢或失败时仍直接打开旧缓存。
  - 启动或注册实时会话时立即释放同一会话文件的只读预览 SessionManager 缓存，避免只读预览与可写会话副本并存占用内存，同时保留其他会话缓存与在途读者快照。

### Tests
- 扩充 `lib/session-view-prefetch.test.mjs`：缓存过期判定、过期重读后一次切换、慢/失败回退、同 revision 保留窗口与并发重读测试。
- 扩充 `lib/rpc-manager-lifecycle.test.mjs`：启动实时会话释放只读预览缓存且不驱逐其他会话的回归测试。

## [1.52.23] - 2026-12-21

### Fixed
- **修复 Windows Chrome 会话菜单移到底部时阻尼浮动消失**：`SessionRowMenu` 贴底钳制在 `12px` 安全边距时，`useLiquidGlassMenu` 的 `maxDy` 被压至 `0px`，导致鼠标移到菜单底部失去向下浮动；现当视口高度允许时为 `SessionRowMenu` 主菜单及子菜单预留 `8px` 浮动余量（仍严守 `12px` 视口安全边距不裁剪），底部动效与模型/思考深度菜单完全一致。
- **增强手机端菜单上下滑动阻尼弹性**：触摸滑动期间恢复完整 `±8px` 浮动振幅（不再压至 `5px`）、将长按触发滑动的阈值从 `120ms` 调至 `90ms`，并在触摸拖拽早期即触发柔和阻尼浮动；`app/liquid-glass.css` 将滑动期 pill/面板过渡升级为带微回弹的阻尼曲线（`115ms` / `210ms` `cubic-bezier(0.22, 1.24, 0.36, 1)`，全主题生效）。

### Tests
- 新增 `tests/v15223-menu-damping-and-headroom.test.mjs`，保持 `tests/v1525-menu-tags-misans.test.mjs` 安全边距断言全绿。

## [1.52.22] - 2026-12-21

### Fixed
- **切换执行引擎/ACP Profile 时项目目录自动切换与隔离**：修复从 Windows ACP（如 `D:\antigravity`）切回 `Pi Agent` 或容器 ACP 时沿用旧目录导致侧栏「未找到会话」和「模型错误：Directory does not exist: /app/D:\antigravity」的缺陷。`useAppShellExecutionEngine` 现按 `pi` / `acp` / `acp:<profileId>` / `codex` 独立记忆工作目录（同步持久化 `localStorage`），并在切换引擎或 ACP Profile 时自动恢复各自目录（无记录时清空由侧栏自动选新引擎的首个项目）。
- **修复多处跨系统路径污染**：新增 `lib/cwd-os.ts`，统一修复 `/api/cwd/validate`、`/api/agent/new`、`/api/models`、`/api/models/enabled`、`/api/worktrees` 在 Linux 容器下把 Windows 盘符路径 `path.resolve` 成 `/app/D:\...` 的问题；远程 Windows ACP Profile 下 `/api/cwd/validate` 与 `/api/agent/new` 放行 Windows 路径直达远端 `agy.exe`。
- **侧栏同步修复**：`useSessionSidebarProjects` 在 `selectedCwdProp` 显式置 `null` 时正确清空 `selectedCwd`；`SessionSidebar` 切换引擎时同步刷新 `customPathValue` 并拦截跨系统残留路径。

### Tests
- 新增 `tests/v15222-engine-cwd-isolation.test.mjs`。

## [1.52.21] - 2026-12-20

### Added
- **Antigravity ACP 双 Profile 并存切换**：`acp-settings.json` 新增向后兼容的 `profiles[]` 与 `activeProfileId` 字段，每个 Profile 独立维护 `binaryPath`、`homeDir`、`permissionPolicy`、`sandbox`、`defaultModel`，切换时自动同步顶层运行字段、清空发现缓存并重启探测，避免「Antigravity 容器」与「Antigravity Windows 本机」会话库相互覆盖。
- **极简环境切换按钮**：`设置 → 执行引擎 → Antigravity` 在配置多个 Profile 时内联展示切换按钮组，一键在容器与 Windows 本机官方 `agy.exe acp --stdio` 之间切换。

### Tests
- 扩充 `lib/execution-engines/acp-settings.test.mjs` 校验双 Profile 切换、独立参数保持与非法 ID 拒绝。

## [1.52.20] - 2026-12-20

### Fixed
- **排队消息重启中断不再自动反弹进输入框**：自动恢复路径检测到 `recalled` 且原因为 `runtime_exit`（非手动点击恢复/核对）时，不再调用 `handleRestoreRecall` 把排队原文倒回输入框；改为携带 `recoveryReason: "runtime_exit"` 保留在队列备份栏（显示「重启未发出」），保持输入框干净便于直接发送“继续”或按需手动移回。

### Tests
- 新增 `tests/v15220-runtime-exit-no-bounce.test.mjs`，并同步回灌 `30141` 直改的 `v1.52.19` 基线消除双实例分叉。

## [1.52.19] - 2026-12-20

### Fixed
- **新会话页键盘弹出遮挡修复**：键盘打开时收起大标题水印并让上方信息栏（引擎/项目/版本号）贴底完整显示；移除 `NewSessionBrandHeader` 的 `minHeight:100%` 百分比溢出，避免输入框上方的信息栏被压缩裁切或与输入框重叠。
- **新会话页信息栏宽度对齐**：`hero-bottom-bar` 左右内边距各增加输入框圆角半径 18px（桌面 34px / 移动 26px），使引擎、项目、复制按钮与版本号列的两侧边缘对齐输入框顶部直线段两端，而不是输入框最外侧宽度。

## [1.52.18] - 2026-12-20

### Changed
- **侧栏会话行统一右侧 SVG 状态槽位（Antigravity 风格）**：移除标题前的转圈圈与未读蓝点，所有会话标题统一左对齐；将标题最右侧原本始终显示时间的位置升级为 16×16 统一状态槽位，按状态互斥切换：
  - 运行中：2×2 四点顺时针呼吸跑马灯 SVG（缓慢流动逐个亮起，支持 `prefers-reduced-motion` 降速）。
  - 完成未读：6px 纯蓝圆点（无光晕）。
  - 待回复（`attention`）：琥珀色圆圈问号 SVG。
  - 异常停止（`interrupted`）：红色圆圈感叹号 SVG。
  - 状态待确认（`unknown`）：中性灰虚线圆圈横杠 SVG。
  - 已读/空闲（含点击未读会话后）：紧凑相对时间（如 `1m` / `3m` / `2h`）。
  - 各图标的悬浮 `title` 均附带相对时间信息，不丢失时间上下文。

### Tests
- 更新 `components/SessionSidebar.indicator.test.mjs`、`tests/codex-attention.pw.mjs`、`tests/session-spinner-motion.pw.cjs` 以校验统一右侧槽位与四点跑马灯相位动画。

## [1.52.17] - 2026-12-20

### Added
- **Ctrl+L 引用选中文本（不显示快捷键提示）**：选区工具条支持 `Ctrl+L` 直接引用当前消息选区；按钮不显示快捷键文字，仅保留不可见的无障碍 `aria-keyshortcuts`。

### Fixed
- **会话信息上下文占用优化**：会话已有可靠 token 统计但运行态未返回实时上下文占用时，基于持久化消息最近一次有效 assistant usage 与模型上下文窗口推导只读上下文占用，前端优先当前选中会话并回退持久化 usage，减少“当前会话未返回实时上下文占用”占位与无意义 loading 环。
- **隐藏队列卡片悬停小横条**：移除队列高度拖拽手柄的鼠标悬停显示规则；默认隐藏，仅在真实拖拽或键盘 focus-visible 时显示，保留拖拽调高与双击重置功能。
- **修复无选中会话时上下文统计空值崩溃**：为 `AppShellToolbar`/`AppShellTopBar` 的当前会话上下文统计增加空值/选中会话守卫，避免初始 `sessionStats` 为 null 且未选中会话时访问 `contextUsage` 导致页面渲染崩溃。

### Tests
- 新增/更新 `components/chat-window/QuoteSelectionToolbar.shortcut.test.mjs`、`components/ComposerQueue.resize.test.mjs`、`components/SessionUsageSummary.test.mjs`、`app/api/sessions/runtime-route.test.mjs`、`lib/pi-context-usage.test.mjs` 与 `tests/v15217-queue-tasks.test.mjs`；同步修正删除会话返回字段、上下文格式（K/800K）与会话信息面板的过时测试断言。

## [1.52.16] - 2026-12-20

### Changed
- **引用改为像文本一样插入输入框**：取消固定在输入框顶部的引用 rail 与 `text-indent`/`padding-top` 绕排；点击引用后在 textarea 光标处插入 `❝ 预览` 真实文本片段（未聚焦时追加到末尾），引用与正文自然换行、混排、可移动光标/撤销/删除；输入框内通过同步镜像层保留蓝色引用样式。
- **发送时按正文位置序列化引用**：输入文本含内联引用 token 时，引用块在 token 原位置输出，不再全部提升到消息顶部；删除输入框引用文本后对应引用不再发送，不含 token 的旧引用仍保留顶部兼容格式。
- **按上次输入光标位置插入**：记录 textarea 的用户光标/选区，选中消息文本导致实时选区归零时仍在上次光标处插入引用，多个引用按插入顺序自然混排换行。

### Tests
- 新增 `tests/v15216-inline-quote-flow.test.mjs`。

## [1.52.15] - 2026-12-20

### Fixed
- **恢复未选中会话标题的灰阶层级**：`app/sidebar-tag-overrides.css` 将暗色/黑色主题未选中会话标题由硬编码 `#e2e5ea` 恢复为原生 `var(--text-muted)`（`#a3a3a3`），选中/批量选中标题保持 `#ffffff`，未选中列表不再与选中项同样亮。
- **修复工作区下拉框右边界与桌面会话行不对齐**：`SessionSidebar` 通过 `ResizeObserver` 测量侧栏会话滚动容器的实际滚动条占位（桌面 6px、overlay/触屏 0px）并写入 `--pi-sidebar-scrollbar-width`；工作区下拉框使用 `margin-right: calc(-4px + var(--pi-sidebar-scrollbar-width, 0px))`，使左右边界与下方会话行及下拉菜单一致。

### Tests
- 新增 `tests/v15215-sidebar-muted-and-gutter-alignment.test.mjs`。

## [1.52.14] - 2026-12-20

### Changed
- **侧栏细节对齐**：桌面端侧栏顶部控制行（Pi 品牌/引擎切换、新建、搜索、排序）上移 8px，与主区域顶栏的侧边栏折叠按钮中心对齐；工作区/项目下拉框左右各扩展 4px，与下方会话列表项（左右 6px 边距）等宽；侧栏会话列表滚动条在桌面指针设备上改为与手机端一致的 6px 轨道与 4px content-box 滑块（原 14px 轨道 + 6px 滑块），收窄侧栏右侧滚动条区域。

### Tests
- 更新 `components/SidebarScrollbar.regression.test.mjs`，新增 `tests/v15214-sidebar-detail-alignment.test.mjs`。

## [1.52.13] - 2026-12-20

### Fixed
- **修复模型选择菜单加载瞬间闪现未启用模型**：`lib/engine-scoped-model-options.ts` 的 Pi 分支在 `/api/models` 返回前（`modelList` 为空）会回退到 `modelNames`（SSR `readBootstrapModelNames` 读取的 `models.json` 全量名称 + localStorage 缓存），导致点击模型菜单后的 1~2 秒先展示未开启开关的模型，随后才切换为 `enabledModels` 过滤后的启用模型。现删除该回退，仅以 `/api/models`（`resolveVisibleModels` 按 `enabledModels` scope 过滤）返回的 `modelList` 作为菜单选项来源；加载期间 `ModelSelector` 保持“加载模型…”状态，不再闪现未启用模型。

### Tests
- 更新 `lib/execution-engines/acp-model-isolation.test.mjs`，新增 `tests/v15213-model-selector-enabled-scope.test.mjs`。

## [1.52.12] - 2026-12-20

### Changed
- **精简「会话信息」弹窗并收窄宽度**：移除 `components/app-shell/AppShellTopBar.tsx` 中「更多信息」折叠区及其会话/项目/消息统计与复制按钮逻辑，仅保留 Token、费用、上下文与缓存命中率核心信息；同步删除 `useAppShellLayoutAndPanels.ts`、`AppShell.tsx`、`app-shell-helpers.ts` 中不再使用的会话字段复制状态、回调与类型。会话信息面板桌面宽度由 `820px` 收窄至 `480px`，移动端由全宽 `100vw - 16px` 收窄至 `340px` 并保持居中与窄屏安全边距，其他顶栏面板宽度保持不变。

### Tests
- 更新 `components/app-shell/topbar-popover-geometry.test.mjs`、`tests/v1522-followup-fixes.test.mjs`，新增 `tests/v15212-session-info-compact.test.mjs`。

## [1.52.11] - 2026-12-20

### Fixed
- **修复已取消的排队消息在跨端/Windows Chrome 队列栏长期卡在「发送待确认」**：服务端对已撤回或已删除的排队消息写入终态回执 `status: "cancelled"`（如 `weflow` 会话 `01a2921d-60ff-7738-b4ce-89d2038db225` 的 4 条 `followUp` 回执），旧逻辑在 `settleNonUnknownPendingReceipt` 中仅调用 `markObservedPromptTerminal` 将本地记录转为 `uncertain` 并保留显示。现为 `selectQueueRetainedSubmissions` 增加 `hiddenKeys`，在非 Codex 会话收到明确的 `status: "cancelled"` 回执时记录 `cancelledKeys`，自动从队列托盘与恢复提示中隐藏并停止重复轮询（仍遵循 `task897` 安全契约，不静默破坏原始备份）。
- **统一左侧会话栏与右侧对话区滚动条宽度并改为仅滚动时出现**：`app/sidebar-tag-overrides.css` 原先强制给 `[data-pi-native-session-scroll]` 着色且悬停加粗（`14px - 2×4px = 6px` → `7/8px`），覆盖了 `.scrollbar-subtle` 的隐藏逻辑；同时 `app/globals.css` 使用 `1.5px` 边框在 Windows `dpr=1` 下存在半像素取整差异，且 `hooks/useScrollbarVisibility.ts` 绑定了 `pointerenter` 导致悬停即常显。现统一两侧可见胶囊宽度为精确整数 **`6px`**（右侧 `8px - 2×1px`、左侧保留 `14px` 易拖拽热区 `14px - 2×4px` 且悬停/按住不加宽），移除 `pointerenter`/`pointerleave` 显示触发，仅在 `scroll` 时出现并在停止滚动 `700ms` 后自动隐藏。

### Tests
- 新增 `tests/v15211-cancelled-queue-and-scrollbar.test.mjs`。

## [1.52.10] - 2026-12-20

### Fixed
- **修复强制刷新后首次点击模型选择器按钮先消失再出现的闪烁**：`components/chat-input/ChatInputLazyControls.tsx` 的 `LazyToolbarModelSelector` 原先在首次点击时立刻卸载占位按钮并切换到无 `loading` 兜底的 `next/dynamic` `LazyModelSelector`，导致组件解析期间按钮消失（实测约 `330ms` `isConnected: false`）再重新挂载。改为模块级缓存 `loadModelSelectorComponent()` 并在挂载后静默预热；即便用户在预热完成前就抢点，也保持占位按钮留在原地直到模块就绪后无缝切换，彻底消除首次点击“先消失再出现”。

### Tests
- 新增 `tests/v15210-model-first-click-no-vanish.test.mjs`。

## [1.52.9] - 2026-12-20

### Fixed
- **修复跨端反复编辑/召回排队消息导致输入框重复累加**：`lib/queue-recall-client.ts` 新增 `dedupeRecalledTextAgainstDraft()`，在 `restoreRecalledPrompts()` 回填前过滤已存在于当前会话草稿中的相同段落（保留 `mergeRestoredSubmissionText` 原有拼接语义不变），避免 Apple 端反复撤回重发后 Windows 输入框堆积多份相同文本。
- **修复模型与思考档位胶囊双层焦点框**：`app/composer.css` 移除 `.chat-composer-control-capsule` 内层按钮的默认 `:focus-visible` 白色轮廓与阴影，仅保留外层单层细腻蓝框（`1.5px`，`outline-offset: 1px`），消除白+蓝双圈重叠。
- **修复中断/重启后「发送待确认 / 重启未发出」备份队列项按钮永久禁用卡死**：`components/ComposerQueue.tsx` 将 `recalled` / `unconfirmed` / `uncertain` 备份行从硬编码 `pending: true` 锁死中解耦，允许直接点击「回填草稿」（调用 `onRestoreRecall` 去重回填并释放本地备份）或两段点击「删除」（调用 `discardPromptSubmission` / `releasePromptSubmission`），避免僵尸条目永远发送不出也删不掉。

### Tests
- 新增 `tests/v1529-queue-dedupe-focus-recovery.test.mjs`。

## [1.52.8] - 2026-12-20

### Changed
- **复刻 Google Gemini Agent 风格的长用户消息折叠效果**：
  - `components/message/UserMessageBubble.css`：移除原先整行底部的垂直渐隐遮罩（`linear-gradient(to bottom, #000 58%, transparent 100%)`），改为仅覆盖末行右侧尾部的水平渐隐过渡（`color-mix(..., var(--user-bg))`）+ 右下角无边框深炭黑圆角胶囊展开/收起按钮（`#1f1f1f`、`34×24px`、`#e6e6e6` 折线箭头，展开时平滑旋转 `180°`）。
  - `components/message/UserMessageView.tsx`：新增 `measureCollapsedLineHeight()` 按完整可见行底边自动吸附折叠高度（防止末行下方文字或芯片被截成半截），恢复并渲染右下角展开/收起按钮（`data-user-message-toggle="true"`），气泡内边距微调为 `12px 18px`。

### Tests
- 新增 `tests/v1528-gemini-user-bubble.test.mjs`。

## [1.52.7] - 2026-12-20

### Fixed
- **修复会话菜单滑动时底部高亮胶囊突然跳跃**：
  - `components/SessionRowMenu.tsx`：新增 `hoverClose` ref；当鼠标移出「会话标签」触发 `closeTags`（180ms）切回 `main` 时跳过 `useLayoutEffect([view])` 对首项「置顶会话」的自动 `.focus()`，消除从下方菜单项（如「多选」`y=206px`）瞬移回首项（`y=5px`）再甩回鼠标位置的跳跃，以及移出菜单后高亮在首项重新显现并在下次进入底部时横跨整张菜单飞入的问题；键盘 `Escape` / `ArrowLeft` 返回仍保持聚焦「会话标签」。
  - `hooks/useLiquidGlassMenu.ts`：`onFocusIn` 仅在 `:focus-visible` 键盘聚焦或当前正悬停同项时移动高亮胶囊，防止任何非键盘程序化 `.focus()` 抢占悬停态；`onListLeave` 在无选中项时延时 `180ms` 清除 `awpPlaced`，避免长时间离开后再从底部进入时发生跨菜单飞入。
  - `app/liquid-glass.css`：新增 `:has(.pi-native-session-menu-item.is-danger.is-confirming:hover) > .awp-lg-pill { opacity: 0 !important; }`，点击删除进入猩红确认态瞬间隐藏底层高亮胶囊。

### Tests
- 新增 `tests/v1527-menu-pill-jump.test.mjs`。

## [1.52.6] - 2026-12-20

### Fixed
- **Windows 菜单流动高亮与字体锐度修复**：`hooks/useLiquidGlassMenu.ts` 在 `prefers-reduced-motion: reduce` 下仅关闭面板视差漂移（`--awp-lg-dy`）并保留 `.awp-lg-pill` 悬停滑动（`220ms`），坐标与尺寸统一 `Math.round` 取整消除亚像素抖动；`app/liquid-glass.css` 将菜单动画 `fill-mode` 改为 `backwards` 并移除常驻 `will-change: transform, opacity`，在 `<=1.25dppx` Windows 屏适当提高毛玻璃背景不透明度；`components/SessionRowMenu.tsx` 将删除项高度统一为 `32px`。

### Changed
- **美化菜单删除确认态**：将 `.pi-native-session-menu-item.is-danger.is-confirming` 升级为饱满猩红渐变底纹（`#e53935 → #c81e1e`）+ 纯白文字与纯白图标（`#ffffff`），并在 `.is-confirming` 上隐藏 `.awp-lg-pill`。

### Tests
- 新增 `tests/v1526-win-menu-glide-and-confirm.test.mjs`。

## [1.52.5] - 2026-12-20

### Fixed
- **P0 修复会话右键菜单贴底溢出与悬停「会话标签」主菜单上跳**：`components/SessionRowMenu.tsx` 改用 `offsetWidth` / `offsetHeight` / `scrollHeight` 测量布局尺寸，主菜单锚点仅在首次打开、视口变化或主菜单自身尺寸变化时重算，切换子菜单不再移动主菜单；`useLiquidGlassMenu` 主菜单 `syncKey` 移除 `view` 依赖，`clampSessionMenu` 与菜单/子菜单统一保留 12px 视口安全边距，并对 `--awp-lg-dy` 浮动位移按剩余视口空间钳制；子菜单独立定位并支持自身 `overflow-y: auto`。
- **P0 重构「会话标签」子菜单色标并恢复悬停编辑按钮**：彻底移除 Unicode `○`，改为左侧 8px 实心圆润色点 + 右侧 `✓` / `−` 选中标记；修复 `app/globals.css` 误命中 `span:last-child` 导致状态图标被截断的选择器；非批量模式每行恢复 `data-edit-tag="true"` 悬停铅笔编辑按钮并打开现有标签编辑面板，关闭/取消时重置编辑草稿。
- **P0 全局字体切换为小米 MiSans VF（本地自托管）**：从 `misans@5.0.0` 本地化 56 个 `MiSansVF` 切片 `woff2` 至 `public/fonts/misans/`，重写 CSS 全部 `url()` 为 `/fonts/misans/...` 并通过 `app/layout.tsx` 静态引入，零 CDN 外链并保留 `LICENSE.txt`；`--font-sans` 以 `MiSans VF` 优先，`.markdown-body` 与 `html, body` 改为 `font-weight: 400; letter-spacing: 0;`，`.markdown-body strong` / 标题调整为 `font-weight: 600`，废除 350 字重与挤碎汉字的负字距。
- **P1 同步修复 `SidebarMenu` 同源越界风险**：`components/SidebarMenu.tsx` 改用 `offsetWidth` / `offsetHeight` 测量，安全边距提升至 12px；`app/sidebar-menu.css` 宽度与最大高度同步扣除 24px。

### Tests
- 更新 `tests/v1523-image-editor-and-font.test.mjs` 字体断言，新增 `tests/v1525-menu-tags-misans.test.mjs` 覆盖菜单零跳动、色标与编辑按钮、安全边距/浮动钳制及 MiSans 本地零外链与许可证校验。
- 核查并安全回收 `30141` 遗留 3 条普通 `accepted`（无 `entryId`、无活跃 flight）回执，保留原文/图片文件不删除。

## [1.52.4] - 2026-12-20

### Fixed
- P0 移除 app/error.tsx 自动 reload 与「应用版本已更新」全屏弹窗，改为极简内联重试/手动刷新兜底
- public/sw.js activate 保留最近 2 代 agent-web-static-* 缓存，cacheFirst 仅缓存 HTTP 200 basic 响应
- lib/prompt-delivery.ts 支持按需回收超时 (>10m) 且无存活 owner 的普通 accepted 历史回执（默认保守关闭）
- lib/execution-engines/acp-engine.ts 在提前 end_turn 暂停 followUp 自动出队时向前端发送可见通知并刷新队列状态
- 修复 5 条过期/失配历史单测，保持真实行为覆盖且不删测试
- 为 acp-server-*.log 增加轻量节流轮转清理（保留活跃文件、7 天及最新 50 份上限）
- 对齐 30140 与 30141 的 nas-command-guard.ts，并确认 ::highlight 查找高亮已保留在构建 CSS 中

## [1.52.3] - 2026-12-20

### Changed
- **重构图片标注/裁剪编辑器为单行极简工具条（任务 1B）**：按确认示意图更新 `components/NativeImageAnnotationEditor.tsx`、`components/NativeImageAnnotationEditor.module.css` 与 `components/NativeComposerImageDialog.tsx`，顶部单行 `48px`（`画笔 | 矩形 | 裁剪` + `● 4px ▾` 样式浮层 + 内联 `×`）、底部单行 `52px`（`撤销 / 清除` + `取消 / ✓ 裁剪 / 保存`），移除常驻提示行与底部状态行并改为 1.2s 悬浮 HUD 胶囊；左右留白 `58px → 10px`，`<=360px` 自动切换纯图标兜底。默认线宽档位对齐示意图为 `细 2px / 中 4px / 粗 8px`（默认 `4px`）。
- **对齐全局字体至 Antigravity 截图风格**：调整 `app/globals.css` `--font-sans` 将 `'Noto Sans SC'` 置于 CJK 首位（搭配自托管 `Inter` 拉丁），并将 `.markdown-body` 字重调至 `350`、`strong` 调至 `650`；图片编辑器统一继承 `var(--font-sans)`。

### Tests
- 新增 `tests/v1523-image-editor-and-font.test.mjs`。

## [1.52.2] - 2026-12-20

### Fixed
- **P0 修复重启后排队消息永久卡在「发送待确认」**：将 `recoverInterruptedPiPrompts` 接入服务端启动恢复路径（`lib/prompt-delivery.ts` 为 `accepted` 状态写入轻量 `runtimeOwner` 并新增 `findPromptDeliveryHashesWithAcceptedQueue` / `recoverInterruptedPiPromptsOnBoot`，在 `instrumentation-node.ts` 启动后非阻塞回收因服务重启中止的 `steer`/`followUp` 回执为 `recalled (runtime_exit)`，完整保留原文与图片并由前端现有草稿恢复链路接管）。
- **优化 `ComposerQueue` 与 `queueBackupPresentation` 恢复交互**：`runtime_exit` 显示「重启未发出」；未确认或已丢失条目隐藏误导性 `引导` 按钮，改为 `回填草稿` 与放弃删除。
- **P2 收紧 `/api/models/quota-status` 鉴权一致性**：补充 `isAnyAuthEnabled` + `resolveRequestWebUser` defense-in-depth `401` 校验。

### Changed
- **优化行内文件链接快捷按钮**：`components/LocalPathActions.tsx` 与 `lib/native-chat-view/local-file-links.ts` 统一改用白色线框 SVG 图标（移除彩色 emoji）；修复「文件夹」按钮直接把 Linux `/workspace/...` 传给 Windows 资源管理器导致打开错位置的问题（映射为真实 SMB 路径 `\\10.0.0.2\docker2\<instance>\workspace\...`）；将「复制」按钮改为通过 `/api/files/...` 读取并复制文件本身（文本复制正文、图片复制 `image/png`、不支持的二进制明确提示，绝不静默回退复制路径）。
- **精简「会话信息」弹窗（任务 1A）**：`components/app-shell/AppShellTopBar.tsx` 默认仅展示核心 `Token` 统计区（手机端支持长值自动换行防横向溢出），原会话信息、项目信息与消息计数收纳进默认折叠的 `<details>`「更多信息」。

### Verified
- 核实 `components/MessageView.tsx` 已通过 `QuotaAwareModelLogo` 完整接入 `useModelQuotaLocks` 与 `ModelLogo` `exhausted` 灰态，并新增回归测试锁定该链路。
- 查明 `01a2916f` L325 compaction 为上游 `pi-coding-agent` split-turn 策略在单超长 user turn 下的误导性前半段文案（真实 100+ 次工具进度完整保留于下半段 `Turn Context (split turn)` 与 `details.modifiedFiles`）。
- 同步修复宿主机扩展 `/root/.pi/agent/extensions/nas-command-guard.ts` 对 `http://10.0.0.2` URL 的 SMB 正则误拦截。

## [1.52.1] - 2026-12-20

### Removed
- 完整移除 Live Portal（PORTAL）内嵌预览功能：删除 `PortalPreviewBar` / `PortalCanvasDrawer` 组件与样式、`lib/portal-detector.ts`、`POST /api/portals/probe` 接口、`lib/portal-detector.test.mjs` 与旧测试 `tests/v138-portals-and-diff-annotations.test.mjs`；`AppShellChatWindowArea` 不再渲染 PORTAL 预览条，`AppShellModals` 恢复仅使用普通 `ArtifactCanvasDrawer`，diff 行级批注测试迁移为 `tests/v138-diff-annotations.test.mjs`。
- 移除 Live Portal 专属支持：恢复页面默认 `frame-ancestors 'self'` 与 `X-Frame-Options: SAMEORIGIN`（删除 `sameHostFrameAncestorSources` / `framingHostname` 及 `proxy.ts` 同机跨端口放宽），删除路由策略中的 `/api/portals/probe` 条目与相关测试断言。

## [1.52.0] - 2026-12-20

### Added
- WorkBuddy2API 额度锁自动读取：新增 `lib/workbuddy-model-locks.ts` 与只读接口 `GET /api/models/quota-status`，从 `/panel/api/overview` 的 `model_locks` 提取 `cn`/`global` realm 映射、`locked`/`partial` 状态、`unlock_at`/`reason.resetAt` 恢复时间，输出严格脱敏结构（不含账号 UID、昵称、Token、代理、requestId 或原始上游 reason 文本）；内置 20s TTL 缓存、并发 single-flight、强制刷新 3s 限频、4s 超时与未配置/失败静默降级。
- `lib/usage-limit-recovery.ts` 新增异步兜底 `resolveWorkbuddyUsageLimitFallback` / `recordUsageLimitFailureWithFallback`：当 Sub2API 剥离上游 `6004` `resetAt` 仅返回泛化 `429` 时自动读取 WorkBuddy 锁恢复时间并驱动既有自动续跑调度，接入 `AgentSessionWrapper` 与 `rpc-command-handler` 错误路径。
- `ModelLogo` 支持 `exhausted` 灰态（`filter: grayscale(1)`、`opacity: 0.48`、`data-model-logo-exhausted="true"`）；模型选择器与消息模型头对被锁模型显示灰色官方 Logo 及恢复时间提示，`partial` 冷却模型保持彩色并显示 `N/M 冷却 · HH:mm 恢复`；新增 `workbuddy` provider 品牌标识（面板无官方图形资源，不手写近似图标）。
- 新增轻量客户端 hook `useModelQuotaLocks`：仅在挂载延迟、模型选择器打开、收到 `awp:model-quota-429` 事件及最早解锁时间单次定时器时刷新，页面隐藏时暂停，无空闲轮询。

### Changed
- 30140 测试容器固定 `PI_WEB_SWARM_AUTO_RESUME=0`（web 与 durable），并注入 WorkBuddy 面板环境变量（仅 compose，不写入源码）。

### Fixed
- 修复 `lib/native-session-search-engine.ts` 前缀收窄跨目录身份问题：当前目录已移除的会话不再从旧缓存复活，并用当前目录元数据替换结果。
- 修复 3 条历史失配测试断言：`tests/v131-0-unified-tasks-and-swarm.test.mjs` 收紧为仅活跃 Codex/ACP 子代理刷新允许 5s 间隔且受 `parentCodexRunning` 与 `visibilityState` 守卫，并更新 topbar 任务弹层返回契约为现行 `onReturnToParent`/`onOpenSwarm`/`onOpenCodexSubagent`；`lib/session-search-cache.test.mjs` 与 `lib/session-search-coverage.test.mjs` 迁移到现行 `lib/native-session-search-engine.ts` / `lib/native-session-navigation-engine.ts` 原生模块，恢复缓存命中/失效、目录作用域、标签隔离、前缀收窄、覆盖率保留与 identity lookup 校验。

## [1.51.74] - 2026-12-20

### Fixed
- 修复 Swarm 协作面板打开时右上角状态长期卡在「连接中…」的问题：在 `ClientEventMux.subscribe()` 同帧退订再订阅且频道仍在 `activeStreamChannels` 中时立即补发当前连接态；同时在 `subscribeSwarmBoardChannel` 收到实时事件时对非 `connected/follower` 状态执行自愈。
- 修复同容器临时验证服启动误抢占生产 Swarm 看板、误报「服务重启导致执行中断」并重复派发 Worker 的并发缺陷：在 `SwarmBoardRuntimeMetadata` 中引入跨进程 `owner` 租约（PID、instanceId、hostname、heartbeatAt），运行期间每 20s 续期、`finally` 释放，`recoverInterruptedBoards` / `resumeSwarm` / `startSwarmRun` 遇到仍存活且心跳未过期的其他进程租约时跳过或返回 409 冲突。
- 修复「任务与协作」弹层显示全部会话历史 Swarm 看板及顶栏角标被他会话污染的问题：按当前会话家族根 `scopeSessionId` 传递 `?sessionId=` 并在客户端、`SWARM_BOARDS_CHANGED_EVENT` 广播及 mux 推送层统一做归属过滤（无 `parentSessionId` 的历史/脚本看板保留在全局协作看板），同步收紧 `useChatWindowSwarmAndStats` 启动后匹配逻辑不跨会话回退 `boards[0]`。
- 恢复在 `v1.51.70–1.51.73` 合并过程中遗失的三项 `01a28f44` 修复：`reconcileOptimisticSteers` 接入 `userMessageRequestId` 精确对账消除重复引导气泡；“已发送 · 等待回合切入”引导气泡恢复内联「撤回」按钮（原子召回回填草稿，失败保留气泡并报错）；`FileViewer` 恢复 `Source`/`Preview` 图标按钮（悬停/无障碍保留名称）及支持分页与 HTTP LAN 回退的「复制源码全文」按钮。

## [1.51.73] - 2026-12-20

### Fixed
- 将 30141/30142 上残留的更早受管 `composer-modes.ts` 副本（旧版暂停立即 abort、恢复不续做）纳入受管指纹识别，使内置新版目标控制扩展真正接管；此前这些旧副本因指纹不在白名单而覆盖了新版内联实现。

## [1.51.72] - 2026-12-20

### Changed
- 完整移除侧栏会话模型与思考深度标签功能：删除原生 `SessionModelLabel` 组件及侧栏渲染，移除模型元数据缓存/拉取/持久化引擎与跨标签同步，清理插件注册表、默认设置、会话删除清理挂钩、CSS 及历史补丁中的相关代码。

### Fixed
- 文件预览动态分块预加载由最长 2.5 秒的空闲等待改为挂载后 150ms 立即后台预热，避免重会话页面首次点击本地文件链接仍等待文件面板分块加载。

## [1.51.71] - 2026-12-20

### Fixed
- 目标暂停改为等待当前任务与队列任务完成后再生效，不再立即 `abort` 中断当前回合；暂停等待期间当前轮次、工具调用和队列任务继续执行，结算后才进入 `paused` 并冻结计时。
- 空闲会话中队列残留项点击“引导”不再抛出 `Cannot promote queued message: session is not streaming`：将 follow-up 原子提升为 steering 后启动一次运行消费队列，保留原 requestId、附件与防重身份；压缩或 shell 运行中仍安全拒绝且不改动队列。
- 恢复目标时若检测到上次暂停中断的未完成回合或残留队列，自动发起一次隐藏续做回合，先核对已完成部分、避免重复修改/提交/发布，再继续完成队列任务；正常无遗留的恢复保持空闲等待用户输入。

### Added
- 会话搜索持久化 SQLite 提取文本索引：支持 size/mtime/ctime/ino/dev 增量失效、超过 32MiB 单行自动回退既有 streaming 扫描、按权威会话目录清理孤儿索引行、损坏库隔离并重建、索引文件 0600 权限，以及启动/搜索路由非阻塞后台预热与空索引显式 coverage 回退。真实 354 会话（约 1.49GB）预热后查询约 100-200ms，覆盖完整且无截断。
- 文件点击预览性能优化：空闲或悬停本地文件链接时预加载 FileViewer 动态分块；源码先以轻量行立即渲染、浏览器空闲后再渐进升级语法高亮；文件监听连接建立不再重复触发一次文件读取与 git diff。

## [1.51.70] - 2026-12-20

### Added
- 顶栏状态区新增 Swarm 协作与 Subagent 工作活动图标：有运行中任务时自动显示，两者共用强调色底、旋转工作环与计数徽章的统一工作态样式；无活动任务时自动隐藏。
- 右侧文件面板新增“协作看板”与“子代理”工作标签：Swarm 看板以 `inline` 模式嵌入右侧面板，取代旧的顶栏弹层；子代理视图以小窗口卡片展示工作状态，可逐项展开查看实时工作记录、上下轮工具调用，并可打开完整会话。

### Changed
- 任务与协作弹层、`/swarm` 命令与协作看板入口统一改为打开右侧面板工作标签；切换会话时保留已打开的工作标签。
- 侧栏隐藏 Swarm 后台 Worker 会话（`relation.kind = "swarm_worker"`）：新 Worker 会话写入 `agent-web:swarm-worker` 元数据，旧 Worker 会话按 `parentSession` 与 Swarm 任务提示前缀自动识别；同步排除未读统计、完成通知与父会话删除级联。
- 将“发起并行协作”改为幂等请求序号，可重复从顶栏 / 任务列表重新打开新建表单而不丢失已有看板状态。

## [1.51.66] - 2026-12-20

### Changed
- 移除侧栏模仿 t3code 的 Working 折叠分区：未置顶且运行中的会话不再被移动到 Recents 下方的独立 Working 分组，恢复显示在原主会话列表中并保留原有运行状态指示、标题扫光与等待用户输入展示。
- 移除 `lib/t3code-working-shelf.ts`、侧栏 Working 样式与 SidebarWorkingShelf 回归测试，并清理等待会话类型对 Working 模块的依赖。

## [1.51.65] - 2026-12-20

### Fixed
- 移除 .awp-working-shelf 上的 margin-top: auto（改为 flex: 0 0 auto），让 Working 栏自然紧跟在 Recents 列表下方，不再被固定推至左下角 Pi Admin 上方
- 修复运行中会话标题扫光动画 awp-running-title-shimmer：原 background-repeat: no-repeat 与 120% -> -100% 偏移导致渐变整体移出文本区域、左侧文字变为透明缺失（如仅显示“。和去...”）；现改为 background-size: 200% 100%、background-repeat: repeat、200% -> 0% 无缝循环，并显式锁定 display: block / text-align: left / direction: ltr
- 新增回归单测 components/SidebarWorkingShelf.regression.test.mjs 防止底部固定与左侧扫光裁切回退

## [1.51.64] - 2026-12-19

### Fixed
- 基于压缩摘要（summary）与 firstKeptEntryId 后保留消息实现 CJK/ASCII 感知的压缩后上下文 Token 估算（优先采用 Pi 原生 exact tokensAfter / estimatedTokensAfter，安全钳制至 [0, contextWindow]）。
- 压缩完成后顶栏 17×17px 上下文进度环立即显示真实估算进度弧，不再退化为灰色虚线空圆圈；无摘要且无保留消息时安全回退为“已压缩”。
- “会话信息”弹窗上下文行与顶栏悬浮提示明确标注 `~X / Y（Z%，刚压缩估算；压缩前 N，下次模型调用后更新精确值）`，待下一次模型调用返回精确 usage 后自动无缝切换为精确值。
- 保持 idle-compaction 直接读取 Pi SDK 原始 getContextUsage()，不受前端展示估算值影响，避免触发重复压缩。

## [1.51.63] - 2026-12-19

### Changed
- P0: Add fast line pre-filter before JSON.parse() in lib/session-search.ts (skip non-user/assistant lines, toolResult/thinking/custom entries, zero-alloc raw needle check with escape/unicode safety, and strip large embedded base64 image data URIs).
- P1: Add bounded 4-file concurrent scanning with exact byte-budget reservation, deterministic newest-first ordering, and prompt AbortSignal cancellation in lib/session-search.ts; fix aborted outer AbortSignal fallback in lib/native-session-search-engine.ts so it never retries realFetch.
- P2: Add zero-disk-write bounded in-memory LRU cache (64 MiB total cap, 4 MiB per-entry cap) keyed by (filePath, size, mtimeMs) in lib/session-search.ts.
- Add regression tests covering P0 escape/unicode/base64 parity, P1 bounded concurrency ordering and AbortSignal hygiene, and P2 LRU cache hit, invalidation, and 4 MiB per-entry cap.

## [1.51.62] - 2026-12-19

### Fixed
- Queue row and menu delete buttons now use the distinct R1 coral-red armed confirmation fill, border, and inner glow (`rgba(255, 69, 58, 0.26)` background, `rgba(255, 69, 58, 0.65)` border, `#ff6961` icon) so the first click is unmistakably different from hover/idle.
- Queue `...` menu and hover preview now ignore capture-phase scroll events from unrelated containers (such as `.chat-messages` auto-scrolling during assistant streaming) and re-anchor cleanly on resize instead of closing unexpectedly.
- Added regression tests in `components/ComposerQueue.queue-bugs.test.mjs` covering both armed delete state separation and streaming-safe scroll handling.

## [1.51.61] - 2026-12-19

### Fixed
- 彻底消除队列消息重新编辑（recall）回到输入框时的闪烁与垂直跳动（v1.51.61）：移除 `hooks/useComposerQueueBridge.ts` 中在文本渲染后下一帧 `requestAnimationFrame` 强制重排并触发 `data-awp-recall-enter` 的逻辑
- 将 `app/liquid-glass.css` 中 `awp-recall-text-settle` 及 `[data-awp-recall-enter="true"]` 改为零位移、零透明度闪烁（`animation: none; transform: none; opacity: 1`），保持 330ms 弹窗动画与 `#1f3b9c` 气泡不变
- 将 `components/ComposerQueue.css` 中 `awp-queue-row-recall-exit` 改为纯透明度淡出（移除 `translate3d(0, 4px, 0)`）
- 新增回归测试覆盖队列召回零闪烁/零垂直位移约束（`components/ComposerQueue.feedback.test.mjs`）

## [1.51.60] - 2026-12-19

### Fixed
- 修复侧边栏带标签会话行（如 `Pi未完成`）与下一行发生 18px 垂直重叠的 P0 回归问题：将 `app/enhancements.css` 中遗留的 `72px !important` 覆盖规则与JS/虚拟列表高度统一对齐为 `60px`（`SESSION_LIST_ITEM_HEIGHT=36` + `SESSION_TAG_ROW_EXTRA=24`）
- 将 `lib/native-sidebar-metadata-engine.ts`、`lib/sidebar/session-metadata.ts` 与 `lib/native-registry-helpers-engine.ts` 中遗留的 `54 * index` 回退坐标更新为使用 `SESSION_NORMAL_ITEM_HEIGHT * index` / `deps.sessionNormalItemHeight * index`
- 为带标签行外层容器排除 `[data-pi-workgroup-children]` 并改用 `min-height: 60px !important`，避免压缩工作组父子项容器
- 新增侧边栏无标签/单标签/多标签行高与非重叠回归测试（`components/SessionSidebar.bootstrap.test.mjs`）

## [1.51.59] - 2026-12-19

### Fixed
- ModelSelector 使用确定性 groupAndSortModelOptions 分组与排序逻辑（按供应商名与模型名稳定排序），单供应商真实模型列表在预加载/部分加载阶段同样保留分组标题与图标，空列表加载中显示「加载模型…」避免无分组闪现
- LazyToolbarModelSelector 移除脆弱的 20 帧 requestAnimationFrame 轮询与合成 btn.click()，改为捕获触发器坐标并通过 defaultOpen / initialAnchorRect 直接以展开态挂载 ModelSelector，确保首次点击可靠展开并保持打开
- 新增 components/ModelSelector.test.mjs 回归测试覆盖首帧分组排序、单供应商标题、loading 空态与首次点击展开契约

## [1.51.58] - 2026-12-19

### Changed
- 将顶栏上下文进度环（`.session-usage-ring` 与 `.session-usage-ring-svg`）由 `20×20px` 缩小至 `17×17px`（85%），保留 `viewBox="0 0 20 20"` 比例与垂直居中对齐。

## [1.51.57] - 2026-12-19

### Changed
- 重构聊天引用交互为 Antigravity 风格行内蓝色引用标签（Inline Blue Quote Chip）：点击划词浮窗「引用」直接向输入框当前行插入不可编辑的行内蓝色引用标签（前置蓝色双引号 SVG + 截断浅蓝正文 + ...），光标紧随标签之后与用户输入同行流动
- 移除聊天引用的旧顶部横幅卡片（1 条注释 ×）、悬浮序号图钉（①）及悬浮评论编辑弹窗，保留紧凑毛玻璃划词浮窗 .pi-enh-quote-bar（复制 | 引用，awp-lg-panel-enter 330ms，blur 39px saturate 1.35）
- 支持单条/多条引用标签叠加、悬停/点击只读暗色毛玻璃全文预览浮窗、Backspace 原子删除标签；发送时保留完整未截断引用上下文并同步在用户蓝色消息气泡（#1f3b9c）中渲染行内蓝色引用标签
- 保持原有单受控 textarea.chat-input-textarea 与 IME/Enter/Shift+Enter/粘贴/草稿持久化/队列撤回行为不变，30141 与 30142 未改动

## [1.51.56] - 2026-12-19

### Changed
- Added reusable monochrome 4×4 geometric pixel Pi logo component (`components/PiLogo.tsx`) exporting `PiLogo` and `PI_LOGO_PATHS` (`viewBox="0 0 4 4"`, `fill="currentColor"`).
- Replaced the legacy `π` brand/engine mark with `<PiLogo />` / pixel paths in `components/EngineMarkIcon.tsx` (`EngineMarkIcon` and `EngineBrandLockup`), `components/ExecutionEngineSwitcher.tsx` (17px sidebar header trigger), `components/ChatWindow.tsx` (13px compact engine pill above composer), `components/PiWebBrand.tsx` (login/welcome brand mark), `app/icon.svg`, and `lib/tab-favicon.ts`.
- Updated `components/EngineMarkIcon.test.mjs` to assert the 4×4 pixel SVG `viewBox` and paths for `pi`.

## [1.51.55] - 2026-12-19

### Fixed
- 右侧文件预览面板新增平滑触控右滑关闭手势（支持左边缘/空态/标题栏拖动与回弹/关闭阈值，保护横向滚动容器与输入控件）。
- 修复 durableRunActive 运行期间 promote_queued_message 未转发至 sidecar steer 的问题，确保持久化运行可接收置顶引导消息。
- 修复乐观引导隐藏第 1 条排队消息时引发快照长度不匹配导致后续队列项“引导/更多/排序”按钮被锁死的问题，并补充单测。
- 修复引用注释蓝色编号图钉在滚动或软键盘弹出时溢出到输入框或顶栏的问题，严格按可见对话区域裁剪并监听 visualViewport。
- 修复引用注释评论编辑器在软键盘弹起或空间不足时遮挡输入框/原文的问题，自动停靠在 .chat-composer-card 上方 8px 或在桌面端上翻避让。

## [1.51.54] - 2026-12-19

### Changed
- 设置弹窗「常规 → 聊天字体大小」滑块上方新增实时排版预览框（中英文、行内代码与数字样本，随滑块实时更新字号）。
- 会话右键菜单二段确认删除状态（`确认永久删除（不可撤销）`）采用 R1 珊瑚红样式：`rgba(255, 69, 58, 0.16)` 底色（悬停 `0.24`）、`0.5px` 细描边 `rgba(255, 69, 58, 0.34)`、文字与垃圾桶图标 `#ff6961`。

## [1.51.53] - 2026-12-19

### Changed
- 精简输入框底部模型选择器触发按钮文案：循环剥离末尾括号后缀（如 `（国内版 x0.00）`、`(付费) (x0.00)`），保留完整名称在 `title`/`aria-label` 悬停提示与下拉列表选项中。

## [1.51.52] - 2026-12-19

### Fixed
- 修复打开侧栏会话右键/长按菜单时全屏背景被液态玻璃虚化成蓝黑雾面的问题（1000085101.jpg）：liquid-glass.css 的 [role="menu"] 选择器误命中了全屏 fixed inset:0 的 .pi-native-session-cascade 外壳，现已排除并强制 backdrop-filter: none / background: transparent，同时完整保留内层菜单卡片 .pi-native-session-menu 的 blur(39px) saturate(135%) 与 awp-lg-panel-enter (330ms) 动效

## [1.51.51] - 2026-12-19

### Changed
- 优化全局字体栈为 Antigravity 风格：英文/数字继续使用本地内置 InterVariable（零外网 CDN 依赖），中文回退顺序优化为 PingFang SC / Hiragino Sans GB / Noto Sans CJK SC / Noto Sans SC / HarmonyOS Sans SC / Microsoft YaHei UI；等宽字体优先 JetBrains Mono / Geist Mono / SF Mono / Cascadia Code / Fira Code
- 精细化排版细节：正文字重 400 / 行高 1.65 / 字距 -0.006em，标题字重 560，侧栏会话标题字重 450（选中 500）/ 行高 1.45 / 字距 -0.011em，时间戳与统计徽章启用 tabular-nums
- 深色/纯黑主题行内代码胶囊（.markdown-inline-code）升级为柔和透明底（rgba(255,255,255,0.06)）+ 细描边（rgba(255,255,255,0.09)）+ 柔和冷蓝文字（#9ec5ff），字号 0.86em、内边距 0.12em 0.42em

## [1.51.50] - 2026-12-19

### Changed
- 侧栏会话列表行与 Working 搁架行移除模型名与思考深度显示（保留底部输入框模型/思考选择器），并精简冗余代码与 CSS
- 重构会话行为单行 Codex 风格：标题左对齐省略号截断，紧凑时间戳（<1m/3m/1h/23h/1d/7d，tabular-nums）右对齐到标题行末尾，运行中 spinner 与扫光仅作用于标题文字，标签行仅在有标签时展示
- 同步将单行默认高度调整为 36px（含标签行 +18px），保持虚拟列表几何与实际渲染一致

## [1.51.49] - 2026-12-19

### Fixed
- In hooks/useLiquidGlassMenu.ts placePill, subtract listEl.clientLeft and listEl.clientTop so 1px borders on scrollable [data-awp-lg-list] containers do not shift .awp-lg-pill by 1px and create 2px left/right asymmetry on ThinkingSelector

## [1.51.48] - 2026-12-19

### Fixed
- Pass columnEndInset from ChatWindow into NewSessionBrandHeader so hero-bottom-bar matches ChatInput paddingRight (16 + columnEndInset) and maxWidth; aligns web/pi/durable version stamp strictly flush with .chat-composer-card right edge and context chips flush with left edge (0px delta)
- Fix .awp-lg-pill width/offset calculation in hooks/useLiquidGlassMenu.ts by unscaling getBoundingClientRect() deltas with listEl.offsetWidth/offsetHeight so the pill fills symmetrically between menu left/right margins even when measured during awp-lg-panel-enter scale(0.955) and keeps the checkmark cleanly inside the pill
- Soften static 64x64 PNG noise grain opacity from 0.038/0.036 down to 0.015/0.014 (~39% of prior intensity) for silky dark liquid glass with zero coarse speckling

## [1.51.47] - 2026-12-19

### Fixed
- Replace bouncy awp-send-bubble-jelly scale animation on [data-awp-recall-enter="true"] with crisp zero-scale downward text settle (awp-recall-text-settle: opacity 0->1, translate3d(0, -4px, 0)->translate3d(0, 0, 0), 200ms cubic-bezier(0.22, 1, 0.36, 1) both) with zero prefers-reduced-motion downgrade
- Add coordinated 170ms fade-down exit animation (awp-queue-row-recall-exit) on departing queue rows via data-awp-queue-exit="true" in ComposerQueue.css and useComposerQueueBridge.ts (reverted cleanly if recall throws)
- Includes all v1.51.46 Option B liquid-glass performance optimizations (static 64x64 PNG noise tile, contain: layout paint, and 26px modal backdrop blur while keeping small menus/popovers/.pi-enh-quote-bar at 39px)

## [1.51.46] - 2026-12-19

### Changed
- Replace live SVG feTurbulence filter in --awp-lg-noise-svg with a pre-rendered 64x64 static 4-bit grayscale PNG noise tile data URI (2.1 KB) to eliminate per-frame SVG filter rasterization overhead
- Add GPU compositing hints (will-change: transform, opacity; contain: layout paint;) on large modal/dialog surfaces (.settings-dialog-surface, .account-modal-card, .project-trust-dialog, .cp-dialog, .directory-picker-panel, etc.)
- Option B blur micro-tune: lower large modal/dialog backdrop-filter blur from 39px to 26px (--awp-lg-modal-blur: 26px) while keeping small menus, dropdowns, popovers, .awp-working-shelf, and .pi-enh-quote-bar at blur(39px) saturate(135%)
- Keep awp-lg-panel-enter (330ms cubic-bezier(0.22, 1.24, 0.36, 1)) unchanged with zero prefers-reduced-motion downgrade

## [1.51.45] - 2026-12-19

### Changed
- Replace the speech-bubble SVG in the 条注释 badge with a crisp, symmetric solid-filled rounded teardrop opening double-quotes SVG (Q4, 11px × 11px) in muted soft grey rgba(255, 255, 255, 0.58)
- Add inline style overrides on .pi-enh-annotation-badge-icon and its svg to override legacy 14px stroke rules from app/enhancements.css without modifying other pill or modal CSS

## [1.51.44] - 2026-12-19

### Changed
- 点击「引导」时立即将排队消息移出队列栏并乐观插入会话列表，同时触发与普通发送一致的入场动效（data-awp-send-enter / awp-send-bubble-jelly 340ms）与平滑滚动；后台异步执行 promote_queued_message RPC，成功/流式回显后无闪烁去重核销，失败时自动回滚恢复队列项

## [1.51.43] - 2026-12-19

### Changed
- 移除 app/globals.css 中 .pi-running-session-spinner/.head/.halo 的 prefers-reduced-motion 降级规则，始终保持 0.95s / 1.2s 全速旋转与呼吸
- 侧栏运行中会话标题（.pi-native-session-row[data-pi-running="true"] .pi-native-session-title）新增克制的 2.2s 横向扫光流动效果（awp-running-title-shimmer），保留非运行态原色不变

## [1.51.42] - 2026-12-19

### Changed
- 引导/排队列表（.chat-composer-stack-list）隐藏右侧滚动条（scrollbar-width: none 与 ::-webkit-scrollbar { display: none }），保留纵向滚动能力
- 排队/引导消息召回重新编辑时新增平滑落位动画（awp-composer-recall-enter，300ms cubic-bezier(0.22, 1, 0.36, 1)，不受 prefers-reduced-motion 降级影响）

## [1.51.41] - 2026-12-19

### Changed
- 移除长用户消息气泡右下角的收起箭头按钮，避免展开后底部多余占位
- 长用户消息改为点击气泡直接展开，点击气泡外部（不含划词「复制 | 引用」浮窗）自动收拢；划词选中文本或点击内部链接/按钮不会误触发折叠

## [1.51.40] - 2026-12-19

### Changed
- 划词浮窗「复制 | 引用」（.pi-enh-quote-bar）整体等比缩小至 75%（文字 15px→11px、按钮最小高度 38px→28px、最小宽度 68px→51px、内边距 6px 16px→4px 12px、圆角 12px→9px）
- 「复制 | 引用」浮窗接入统一暗灰毛玻璃与弹入动效（rgba(18, 22, 30, 0.69)、blur(39px) saturate(1.35)、awp-lg-panel-enter 330ms 与 prefers-reduced-motion 淡入兜底）

## [1.51.39] - 2026-12-19

### Changed
- 长用户消息气泡改为约 128px 紧凑折叠高度并增加底部柔光渐隐遮罩，保留原有蓝色气泡背景不变
- 长用户消息新增展开/收起箭头按钮（aria-expanded），点击可完整展开或折叠回紧凑视图，短消息不显示箭头或遮罩
- 用户消息气泡内滚动条默认隐藏，仅在悬停或聚焦时显示细滚动条

## [1.51.38] - 2026-12-19

### Fixed
- 禁用发送后强制空白占位（promptAnchorSpacerRef）与 scrollUserMsgToTop()（useChatWindowScrollAndHistory.ts / useSessionScrollController.ts），改为自然贴底跟随 scrollToBottom("auto")，彻底消除发送时把消息顶到最上方出现大块黑底、完成后又掉下来的剧烈跳动
- liquid-glass.css：排查确认无桌面端 @media (pointer: fine) / 断点屏蔽 awp-lg-panel-enter；在 prefers-reduced-motion: reduce（Windows 关闭「动画效果」时触发）下由 animation: none 改为无眩晕 160ms 纯透明度淡入 awp-lg-reduced-fade（保留零缩放/零位移）

## [1.51.37] - 2026-12-19

### Changed
- 顶栏上下文进度环（SessionUsageSummary.tsx）低占用绿色 `#22c55e` 改为 `var(--text)` 与正文文字同色（克制单色 macOS 风格），保留 70%+ 黄 / 90%+ 红告警色
- 完整保留 v1.51.36 全部修复：原生流体划选松手直选菜单（useLiquidGlassMenu.ts 修复 capture 吞 click）、无遮挡 340ms 发送动效（移除 composer z-index: 2）、桌面输入框 0px 左右齐平（useChatColumnInset.ts 补回 16px minimap 差值）、右侧文件面板按 sessionId 独立隔离（useAppShellFileAndTrustOps.ts）

## [1.51.36] - 2026-12-19

### Changed
- 复刻原生 ColorOS/iOS 流体划选菜单手感（useLiquidGlassMenu.ts）：短菜单（scrollHeight <= clientHeight + 2，如 ThinkingSelector）touch-action: none，按下即刻进入划选模式，松手（pointerup）直接提交点击选中并去重（450ms），不回弹到旧选项
- 长可滚动菜单（scrollHeight > clientHeight + 2，如 ModelSelector）保留原生快速滑动滚动；按住 120ms（移动容差 < 8px）后锁定滚动进入划选（data-awp-lg-scrubbing），靠近顶部/底部 28px 边缘自动平滑滚动，松手直接选中指针下合法菜单项（跳过搜索框、禁用项与分组标题）
- liquid-glass.css §10：划选期间液态玻璃胶囊使用丝滑 70ms cubic-bezier(0.22, 1, 0.36, 1) 过渡（非生硬 0ms 瞬移、非拖沓 330ms），面板微幅 ±5px 跟随（90ms），松手后恢复 330ms
- 保留设置弹窗、菜单弹窗、权限账号弹窗开启动画（330ms / blur(39px) saturate(1.35) / rgba(18, 22, 30, 0.69)）、v1.51.35 无弹跳发送/排队动效与 Working 分区不变

## [1.51.35] - 2026-12-19

### Fixed
- 修复短菜单（如 ThinkingSelector）触控滑动高亮胶囊不跟手问题：非滚动菜单自动设置 touch-action: none，长滚动菜单保留 pan-y
- 新增 pointerdown/pointermove + document.elementFromPoint 实时逐行追踪（rAF 合批），滑动期间通过 data-awp-lg-dragging="true" 临时关闭 330ms 滞后过渡实现 1:1 跟手，松手后自动恢复阻尼动画
- 完整保留设置弹窗/菜单弹窗开启动效与毛玻璃参数、v1.51.34 Gemini 三段式发送联动动效、Working 折叠架、图片预览按钮及侧栏文字层级

## [1.51.34] - 2026-12-19

### Changed
- 复刻 Gemini 原版发送三段式联动动效（1000085019.mp4）：(1) 输入框卡片提升至 z-index: 2，textarea 与格式化输入框平滑过渡高度与内边距收缩（280ms cubic-bezier(0.22, 1, 0.36, 1)）
- (2) 消息滚动容器仅在新发送气泡入场期间启用 scroll-behavior: smooth 平滑上推，不影响切换会话与日常滚轮浏览
- (3) 发送气泡自输入框上沿后方流式升起（500ms / 排队行 480ms，translate3d(0,38px,0) scaleX(0.95) scaleY(0.92) -> 前 140ms 淡入 -> 柔和缓冲 scaleX(1.015) scaleY(0.988) -> scale(1)），完整保留 v1.51.33 全站弹窗/菜单毛玻璃与开启动效及设置/菜单原始参数

## [1.51.33] - 2026-12-19

### Changed
- 将设置弹窗与菜单弹窗的 macOS 暗色毛玻璃材质及 awp-lg-panel-enter 开启动效统一扩展至全站所有弹窗、对话框、浮层与菜单（含账户与权限弹窗 .account-modal-card、项目信任、检查点回滚、目录选择器、交接会话、分享链接、多文件 Diff、Codex 升级确认、统一任务浮层、会话标签选择器、顶栏浮层及各类 [role=menu]/[role=listbox]）
- 为账户与权限弹窗顶部栏和内容区启用半透明玻璃层级，保持零 feDisplacementMap 折射及 prefers-reduced-motion 守卫
- 严格保持设置弹窗、菜单弹窗、v1.51.32 发送/排队消息动效、Working 折叠架、图片预览按钮及侧栏文字层级不变

## [1.51.32] - 2026-12-19

### Changed
- 将发送消息入场动画时长从 330ms 放缓至 650ms，排队消息入场动画从 360ms 放缓至 640ms，采用 cubic-bezier(0.22, 1.25, 0.36, 1) 弹性阻尼曲线
- 优化 awp-send-bubble-jelly 与 awp-queue-row-jelly 关键帧：translate3d(0, 18px, 0) scale(0.90/0.92) -> scale(1.03/1.028) -> scale(1)，入场轨迹与回弹更清晰可见
- 严格保持设置弹窗、菜单弹窗开启动画及毛玻璃参数、Working 折叠架、图片预览按钮与侧栏文字层级完全不变

## [1.51.31] - 2026-12-19

### Added
- 复用 pingdotgg/t3code 侧边栏 Working 折叠分区模式（新增 lib/t3code-working-shelf.ts）：将未置顶、未分组且运行中的会话拆入 Recents 下方的可折叠 Working 分区（mt-auto，默认折叠并持久化状态，折叠时保留当前打开的运行中会话，支持 2s 退出宽限期与完成/待确认时回到 Recents 顶部，空时自动隐藏）。
- 修复图片预览灯箱左右切换按钮（< / >）在白底截图上的低对比度奶白反光与过大遮挡问题：统一收紧为 36–38px 圆形暗色毛玻璃按钮（rgba(18,22,30,0.82) + 0.5px 暗外环 + 去 glare 伪元素），增加舞台水平安全边距（56px）避免遮挡截图边缘文字。

## [1.51.30] - 2026-12-19

### Changed
- 将深色液态玻璃菜单与滑动胶囊收紧为原生 macOS 克制质感：0.5px 细暗外环 + 顶部 0.5px 内高光、均匀冷灰 vibrancy 选中胶囊（去刺眼白光）、18px 外圆角、无硬框内凹搜索栏与更深外投影

## [1.51.29] - 2026-12-19

### Fixed
- 修复桌面端底部输入框（ChatInput）与上方消息列（ChatWindow）左右宽度不齐平问题：同步扣除 minimap 安全留白差值（CHAT_MINIMAP_RESTING_GUTTER - CHAT_COLUMN_PADDING = 16px）与滚动条占位

## [1.51.28] - 2026-12-19

### Fixed
- 修复深色液态玻璃菜单悬停「删除会话」文字变白问题，保留红色警示色与图标
- 为会话菜单二级/编辑子菜单（tags / editor）同步挂载 useLiquidGlassMenu 液态玻璃浮层与滑动胶囊
- 优化滑动胶囊命中稳定性（pointermove + pointer-events: none）与打开时优先锁定当前选中项
- 升级菜单与设置弹窗为 iOS 27 / macOS 27 细节：隐藏原生粗滚动条、同层 inset 斜角高光、顶部/底部 Scroll Edge Fade 渐隐、同心圆角与 22px 设置弹窗圆角
- 增强发送消息与队列项果冻弹性入场动画幅度（360ms），并将新建消息检测窗口放宽至 15s

## [1.51.27] - 2026-12-19

### Changed
- 暗色模式下拉菜单（ModelSelector / ThinkingSelector / EngineModeSelector / SidebarMenu / SessionRowMenu）升级为烟熏液态磨砂玻璃（blur(39px)、rgba(18,22,30,0.69)、1px 高光边、极淡噪点、零 feDisplacementMap 折射）并接入 ±8px 阻尼浮动与单颗滑动胶囊高亮（330ms cubic-bezier(0.22,1,0.36,1)，展开首帧无过渡定位防重影）
- 设置弹窗（SettingsPanel）接入同套暗色烟熏液态玻璃材质，左侧导航栏同步单颗滑动高亮胶囊
- 消息发送与发送到队列（UserMessageView / ComposerQueue）统一接入 330ms / 1.2x 果冻弹性上浮落位动效（仅动画 transform 与 opacity，历史加载不重播，兼容拖拽排序与 prefers-reduced-motion）

## [1.51.26] - 2026-12-18

### Changed
- 精确对齐深色模式用户消息气泡背景色为参考图实测采样色值 #1f3b9c（文字 #dee5ff）
- 调整用户消息气泡圆角至 24px 并增加左右内边距至 18px，使单行呈现柔和全半圆胶囊圆弧、多行保持饱满大圆角矩形

## [1.51.25] - 2026-12-18

### Changed
- 统一将前端下拉/弹出菜单中位于文字左侧的勾选标记（✓）移至文字右侧对齐，保持左侧文字工整对齐并预留固定右侧勾选槽位（SidebarMenu 工作目录/引擎/侧栏菜单、ModelSelector 模型选择菜单、ThinkingSelector 思考强度菜单、EngineModeSelector 执行模式菜单、ExecutionEngineSettings 引擎选择列表、SessionRowMenu 会话标签菜单）

## [1.51.24] - 2026-12-18

### Changed
- 深色模式（dark / black 主题）用户消息气泡调整为深钴蓝色（#1b4085）配近白文字（#f3f4f6）与无边框圆角样式，同时优化气泡内行内代码、链接与引用块对比度；浅色主题保持不变。

## [1.51.23] - 2026-12-18

### Changed
- 顶部会话栏 `components/SessionUsageSummary.tsx` + `components/SessionUsageSummary.css`：将 `上下文 X / Y` 横向文本替换为紧凑的 20px SVG 圆圈进度环（绿→黄→红三段色，保留无障碍 `aria-label`、`title` 悬浮明细与点击弹窗详情）。
- 基于 `.ag-topbar-bar` 容器查询（`<= 560px`）与移动端断点（`<= 640px`），窄屏/手机分栏下自动隐藏行内 `Token` 与费用文本，并在 `components/app-shell/AppShellToolbar.tsx` 放宽标题 `maxWidth` 至 `min(100%, 440px)`，显著延长会话标题可见长度；宽屏桌面保留行内 `Token` 与费用显示。
- 优化 `components/app-shell/AppShellTopBar.tsx` 会话信息弹窗中的上下文展示格式为 `已用 / 上限 (百分比%)`，窄屏点按进度环即可查看完整上下文、Token 构成与费用明细。

## [1.51.22] - 2026-12-18

### Added
- P0-1: Persist `promptCacheExpiresAt` in `lib/native-turn-usage.ts` (explicit/5m/1h ephemeral window, null fallback), prioritize warm pre-expiry compaction in `lib/idle-compaction.ts` & `AgentSessionWrapper.getIdleCompactionHandle()` (preserving 75%/350k + 30m cooldown fallback), and display a subtle cache TTL pill in `components/NativeTurnUsage.tsx`.
- P0-2: Enable Codex/ACP parity for `supportsCheckpoints` & `supportsHandoff` in `lib/execution-engine-capabilities.ts`, remove `501` gates in `checkpoints/route.ts` (degrading cleanly to `files_only` rollback and non-Git handling) and `handoff/route.ts`, and emit `portable_context` v1 payloads in `lib/thread-handoff.ts`.
- Unit tests: Add focused coverage in `lib/native-turn-usage.test.mjs`, `lib/idle-compaction.test.mjs`, and `lib/thread-handoff.test.mjs`.

## [1.51.21] - 2026-12-18

### Added
- Add tap/click detail popover for Odoo addon pills (.pi-enh-odoo-addon-pill) so mobile/touch users can view full addon version/source details without switching the parent session row.
- Render popover via portal in Linear/Notion dark micro-card style with viewport-clamped positioning and dismissal on outside tap, repeat tap, Escape, or sidebar scroll while preserving desktop hover tooltips.

## [1.51.20] - 2026-12-18

### Fixed
- Fix inverted right/next chevron icon in NativeReadonlyImageGallery.tsx (line 497): replace left-pointing SVG path (m10 6 1.41 1.41L6.83 12l4.58 4.59L10 18l-6-6z with translate(4 0)) with standard symmetric right chevron (M8.59 16.59 10 18l6-6-6-6-1.41 1.41L13.17 12z)
- Verified previous/next button onClick handlers, disabled bounds, aria-labels/titles, and ArrowLeft/ArrowRight keyboard handlers are properly wired

## [1.51.19] - 2026-12-18

### Changed
- Remove the 2px left inset box-shadow status bar from sidebar session rows in app/sidebar-tag-overrides.css without altering virtual-list geometry (no border-left)
- Add subtle Linear/Notion elevated dark micro-card lift on sidebar session rows (rgba(255,255,255,0.03) resting, crisp hover/selected states)
- Standardize Odoo addon pills (.pi-enh-odoo-addon-pill) to neutral dark gray chips (rgba(255,255,255,0.055)) with no colored borders or tints, keeping the 5px status dot as the sole carrier of all 5 functional colors (green/orange/blue/amber/white)
- Keep flex-row wrap layout (gap: 4px 5px) and harmonize custom user tags (.pi-enh-session-tag-pill) with the neutral micro-card palette

## [1.51.18] - 2026-12-18

### Changed
- 侧边栏 Odoo 插件标签改为无边框扁平淡底色标（3px 圆角、保留实色圆点与绿/橙/蓝/黄功能色），并与自定义标签视觉统一
- 插件标签容器改为 flex-wrap 紧凑横排换行
- 为含 Odoo 插件状态标签的会话行新增左侧 2px inset 状态色条（warning > test-pending > compat > latest），保留选中态细框且不破坏虚拟列表几何尺寸

## [1.51.17] - 2026-12-18

### Changed
- 清理经只读死代码审计确认安全的 A 类冗余文件与历史日志（释放约 12.5 MB 体积及 4,574 行零引用代码）
- 移除旧合并备份 hooks/useAgentSession.ts.orig（4,195 行 / 210.8 KB）及历史日志目录 scripts/qa/.quality-runs/（231 文件 / 12.22 MB）与空目录 test-results/
- 移除 6 个零引用死代码文件：lib/urgent-mounted-entry.tsx、lib/tab-orbit-original.ts、lib/browser-storage.ts、lib/use-branding-decorations.ts、lib/learning-migration-receipts.ts、lib/learning-snapshot.ts
- 保留全部 B 类（130 条 API 路由、运维脚本、框架入口）与 C 类（28 个退役 lib/native-*-engine.ts 引擎及关联契约测试）不动

## [1.51.16] - 2026-12-18

### Changed
- 柔和化欢迎画布右下角版本信息（web/pi/durable/codex/agy）与输入框模型选择按钮文字在深色主题下的亮度，统一对齐左下角 Pi Admin / 管理员色调（--pi-footer-name-fg: #c2c4cd 与 --text-dim: #8b8f99），消除刺眼纯白眩光；浅色主题保持原有对比度。
- 将侧边栏 Recents 卡片中橙色待发布/测试中插件胶囊（.pi-enh-odoo-addon-pill.is-test-pending）边框、圆点与微光饱和度及不透明度整体柔化约 40%（rgba(235, 142, 78, 0.62) / rgba(238, 142, 76, 0.72)），在深色主题下更轻盈克制，同时与绿色最新胶囊保持清晰区分。

## [1.51.15] - 2026-12-18

### Added
- **Odoo 插件标签三色状态**：新增测试库版本快照（`testVersions`），标签按正式版/测试版双基准判定：绿色=已发布最新（不低于正式版），橙色=测试版已更新、正式版未发布（测试版领先正式且会话达到测试版），白色=历史版本。
- **悬停提示**：显示会话版本、正式版、测试版、状态说明、来源引擎/会话与时间。

### Fixed
- **版本记录只增不减**：会话扫描/重算得到旧版本时不再覆盖已记录的新版本，并同步修正状态文本中的版本号。

## [1.51.14] - 2026-12-18

### Fixed
- 修复 lib/file-access.ts 未放行新版默认工作目录 ~/pi-cwd/<YYYYMMDD>（原正则仅匹配旧版 ~/pi-cwd-<YYYYMMDD>），解决点击“使用默认目录”后 /api/worktrees、/api/models、/api/project-trust 报 403 Access denied 的问题
- 在 POST /api/default-cwd 创建默认目录后立即调用 allowFileRoot(dir)，避免 30s allowedRoots 缓存导致首次切换仍报 403
- 通过容器内无头 Chromium（Playwright）完成桌面 1440×900 与移动 390×844 视口点检；确认 /api/enhancement-state 在未初始化目录返回 409 NOT_INITIALIZED 属既定契约，保留不变

## [1.51.13] - 2026-12-18

### Fixed
- 补齐 AppShell 对 `pi-enh-open-session` 与 `pi-enh:session-reload` 兜底事件的监听与清理：跨会话跳转调用 `handleOpenSession`，当前会话刷新调用 `setRefreshKey`/`setSessionRefreshKey`/`hydrateSelectedSession`。
- 从 `lib/native-plugin-registry-catalog.json` 与生成的 `lib/enhancement-settings.generated.ts` 移除 2 个零引用遗留开关（`ask-user-batch-prototype`、`file-panel-overlay-guard`）及 1 个遗留参数（`session-memory-cache.maxSessionsMobile`），保留仍在使用的 `subagent-model-override` 与 `session-memory-cache.maxSessions`。
- 清理 4 个无派发源的废弃事件监听：`pi-chat-save-scroll-position`、`pi-mail-collapse-change`、`pi-enh-state-hydrated`（2 处）、`pi-enhancements-ready`。
- 在 `components/AppShell.navigation-race.test.mjs` 新增事件接线回归测试。

## [1.51.12] - 2026-12-18

### Fixed
- **禁用移动端/触控屏长按侧栏会话项触发的系统拖拽悬浮卡片（OPPO ColorOS 文件中转站 / Chrome HTML5 Drag-to-Share）**：`components/SessionSidebar.tsx` 在触控/移动设备（含折叠屏桌面视图）及右键菜单已打开时强制设置 `draggable={false}`，在 `onDragStart` 中拦截触控/手写笔与非拖拽态的原生拖拽并调用 `preventDefault()`/`stopPropagation()`，同时在弹出长按菜单时清理残留选区；`app/globals.css` 对 `.pi-native-session-row[draggable="false"]` 及 `@media (pointer: coarse), (hover: none)` 下的会话行及子元素统一禁用 `-webkit-user-drag`、`-webkit-touch-callout` 与文本选中，桌面端鼠标拖拽会话到输入框功能保持不变。

## [1.51.11] - 2026-12-18

### Fixed
- **移除右侧文件/预览面板打开时的重复分栏切换按钮**：`components/AppShell.tsx` 向 `AppShellTopBar` 透传 `rightPanelOpen`，`AppShellTopBar.tsx` 在右侧面板打开时隐藏顶栏 `⋮` 旁边的 `.desktop-file-panel-toggle`，仅保留右侧面板头部最右端的单个收起/切换按钮（面板关闭时仍由顶栏右侧按钮负责打开），同时兼容桌面分栏、全屏与移动端视图。
- **修复移动端回车换行识别回归并补齐软键盘 `enterKeyHint`**：`lib/native-composer-enhancements.ts` 与 `lib/native-composer-workflow-engine.ts` 恢复对旧键 `pi-enh-device-mode-override` 与 `__PI_FORCE_MOBILE__` 的兼容，并将粗粒度触控兜底判定升级为 `(pointer: coarse) && !(pointer: fine) && !(hover: hover) && hasTouch`（覆盖宽屏折叠屏、横屏手机、平板及桌面版 UA 场景，同时保证带触控屏的鼠标笔电仍保持回车发送）；`components/ChatInput.tsx` 为 `<textarea>` 新增 SSR 安全的动态 `enterKeyHint`（移动端 `enter`、桌面端 `send`）。

## [1.51.10] - 2026-12-17

### Fixed
- **彻底修复顶部「长任务状态」误弹与状态错乱**：
  - `lib/durable-run-journal.ts` 默认在 `detectInterruptedRuns()` 与 `consumeContinuation()` 中排除普通对话（`mode: "standard"`，仅显式传 `includeStandardRuns` / `autoContinueStandardRuns` 时纳管）；抽取 `supersedePriorSessionRuns()` 在 `beginRun()` 开跑新回合及 `completeRun()` 任意终态（`completed` / `failed` / `aborted`）时立即收敛遗留 `active`/`interrupted`/`circuit_open` 记录，并拦截历史上早于新推进记录的陈旧中断。
  - `lib/rpc-manager/AgentSessionWrapper.ts` 跟踪 `activePiRunMode` 与 `activePiRunJournalCompleted`，优雅关闭或销毁（`shutdown()`/`destroy()`）未结束的普通对话回合时主动收敛为 `aborted`，杜绝僵尸 `active` 记录（显式 `durable` 模式保留供重启续跑）。
  - `components/DurableStatusBanner.tsx` 与 `components/AppShell.tsx` 增加 `interrupted` / `circuit_open` 对 `mode === "durable"` 的前端硬门控，按 `sessionTasks` / `conversationState` 严格隔离全局 Sidecar 徽标（避免本地 `journal-rpc` 误标「独立侧车 · 扩展 N 工具 · 按需延迟 M」），并通过 `durableRefreshKey` 在回合结束与横幅操作后即时刷新横幅而不重载 `ChatWindow`。
- **修复 DeepSeek 思考后接正文与工具调用被误判「未返回可见正文」**：`lib/enhancement-chat-bridge.ts` 对 `splitAssistantDisplayRuns()` 切分出的中间片段（`!last`）不再伪造 `stopReason: "stop"`；`ChatWindow.tsx` 与 `MessageView.tsx` 透传并尊重 `withNotices`，消除 `[thinking, text, toolCall]` 步骤在过程折叠区内误弹黄色无正文警告的问题。

## [1.51.9] - 2026-12-17

### Fixed
- **画布左上/左下圆角与边框粗细 1:1 对齐 Antigravity**：`app/globals.css` 将 `.ag-chat-canvas-sheet` 桌面端圆角调至 `10px`（`--ag-canvas-sheet-radius`），悬停/聚焦时的 `::before` 边框采用 `1.35px` 柔和描边与 `inset 6px 0 12px -4px` 内羽化，并将渐变遮罩收紧至 `2px -> 11px`，消除顶边向右延伸过长的亮尾，实现平时静息均匀细边、悬停仅左缘与圆角弧线自然柔和亮起。

## [1.51.8] - 2026-12-17

### Fixed
- **侧栏圆角边界悬停显现对齐 Antigravity**：`app/globals.css` 将 `.ag-chat-canvas-sheet.has-sidebar-open::before` 的左侧竖边与左上/左下圆角提亮边框默认改为 `opacity: 0`（平时仅保留四边极浅均匀的 `--ag-canvas-edge` 细边，与 Antigravity 静息态一致），仅在鼠标悬停、键盘聚焦或拖拽 `.sidebar-resize-handle` 时平滑显示左侧圆角边界线。

## [1.51.7] - 2026-12-17

### Fixed
- **中断提醒自愈收敛**：`lib/durable-run-journal.ts` 在同会话后续回合 `completeRun()` 完成时自动收敛早先跨进程遗留的 `active`/`interrupted`/`circuit_open` 记录，且 `detectInterruptedRuns()` 自动忽略早于最新 `completed` 回合的陈旧中断记录，解决双机接力自动续做或继续对话后顶部橙色「长任务状态」横幅残留不消失的问题。
- **代码快照跳过原因透传**：`lib/git-checkpoint.ts`、`app/api/sessions/[id]/checkpoints/route.ts` 与 `components/CheckpointRollbackModal.tsx` 支持透传最近一次或当前工作区快照跳过原因（如 `repo-too-large`、`timeout`、`disabled`），当因目录文件超限未生成快照时直接给出明确提示与排查方向。
- **侧栏与画布交界 Antigravity 风格对齐**：`app/globals.css` 去除桌面端画布外侧冗余左边距与暗色外投影晕染，并将 `.ag-chat-canvas-sheet` 改为四边极浅底框（`::after`）+ 左侧竖边及左上/左下圆角渐变提亮（`::before` mask），悬停或拖拽侧栏手柄时仅同步提亮左侧边界弧线，顶部边框保持低调平滑。

## [1.51.6] - 2026-12-17

### Fixed
- **恢复侧栏与圆角画布之间的 8px 留白**：画布左侧边距恢复为 `--ag-canvas-gap`（8px），圆角卡片与侧栏分离，不再紧贴侧栏导致圆角边界看起来贴在侧栏上；完整圆角边框与悬停提亮保持不变。

## [1.51.5] - 2026-12-17

### Fixed
- **侧栏与聊天画布边界圆角完整贴合**：移除拖拽手柄单独绘制的竖直线段，改由画布自身的完整圆角边框（弧线 + 直线一体）承担边界，圆角处不再断开；悬停、聚焦与拖拽时通过 `:has()` 同步提亮整圈边框。

## [1.51.4] - 2026-12-17

### Changed
- **Odoo 插件更新标签改为版本号判定并显示最新来源**：
  - 侧栏 Odoo 插件标签以生产库 `ir_module_module.latest_version` 为权威最新版本：会话记录版本（结构化 `version` 字段，回退从状态文本提取）与最新版本一致才显示绿色，落后即显示白色（历史版本），不再只按最后写入的会话 ID 判断。
  - `/api/session-addon-updates` 新增 `latestVersions` / `latestSources`（60 秒缓存，失败自动回退），悬停提示显示最新版本、来源引擎（Pi / Antigravity / Codex）、会话名称与更新时间。
  - `update-session-odoo-addons.js` 记录结构化版本与来源并跨项目会话统一统计；`record_session_addon_update.py` 支持 `--engine` / `--session-title` / `--version`。

## [1.51.3] - 2026-12-17

### Changed
- **会话列表宽度拖拽手柄对齐 Antigravity 风格**：桌面端侧栏拖拽手柄改为零净布局宽度的边界覆盖层，侧栏与圆角聊天画布直接贴合，不再产生 6px 空隙与双线错位；分隔线仅在画布圆角直线段显示并精确贴合画布左缘，悬停/聚焦/拖拽时平滑提亮，支持浅色、深色、纯黑与松绿主题。

## [1.51.2] - 2026-12-17

### Fixed
- **手机端回车换行保护设置断链修复**：`lib/native-composer-enhancements.ts` 与 `lib/native-composer-workflow-engine.ts` 改为读取设置面板实际保存的 `deviceMode`（兼容旧 `environmentMode` 与旧版 legacyKey），并在 UA 上报桌面端时仍以粗粒度触控 + 无精细指针 + 视口 <= 900px 识别手机，修复“强制移动端/桌面端”不生效及手机桌面版 UA 回车直接发送的问题。
- **ESC 键误触中止保护重新接入**：`components/ChatInput.tsx` 的流式任务 Escape 处理读取 `esc-guard` 插件开关；开启时保留原生两步确认防误触，关闭时恢复单次 ESC 立即中止。
- **清理失效的增强设置控件**：从增强设置面板移除不再被原生缓存读取的“内存缓存上限”滑块（原生驻留缓存固定 20 会话 / 128MiB 上限）；将已在 v1.42.7 退役的“收起列表底栏会话标题”插件标记为 `alwaysOff` 停用。

## [1.51.1] - 2026-12-17

### Fixed
- **修复分栏 Diff 视图行内批注键不一致导致的编辑器无法展开问题**：
  - 修复 `components/file-viewer/DiffViewSection.tsx` 中分栏模式（Split Diff View）渲染行内批注/编辑器时 `leftKey` / `rightKey` 误带入行索引后缀 `:${ri}` 与点击按钮 `lineKey` 不一致的缺陷，确保分栏与堆叠视图行内批注创建、展示与切换一致可用。
- **GitHub Actions CI Gate 全链路测试夹具与契约对齐**：
  - 将 v1.13–v1.29 单元测试、`test:contracts`、`bench:v113`、`qa:release`（22 个分片）、v1.10–v1.20 Playwright E2E 门禁与 Tier-1 Core（27 个规格）全面对齐至 v1.51.0 架构（`NativeClientBootstrap`、模块化 `hooks/use-agent-session/*` 与 `components/app-shell/*`、Antigravity 顶栏三点收纳菜单、环境光字标 `hero-ambient-watermark`、原生 `sidebar-decorations-store` / `project-status-store` 及三引擎 ACP 支持）。
  - 全部静态检查（Node 22/24 TypeScript、版本同步、发布安全扫描、增强冻结校验、Playwright 清单覆盖）、Python 测试、生产构建与端到端门禁 100% 通过。

## [1.51.0] - 2026-12-16

### Added & Improved
- **内置 Codex 共享 Pi Agent 模型（严格排除 Google 账号登录模型）**：
  - 新增 Pi 共享模型发现与过滤模块（`lib/execution-engines/codex-pi-shared-models.ts`）：自动发现 Pi Agent 已配置的 OpenAI-compatible 自定义代理/API Key 提供方及 ChatGPT `openai-codex`，并通过硬排除规则拒绝所有 Google 账号 OAuth 登录提供方（如 `google-ai-ultra`、`google-gemini-cli`、`google-antigravity` 及所有 `google-*` 协议/OAuth 凭据）。
  - **零明文凭据配置同步**：在 `CODEX_HOME/config.toml` 的 AWP 托管区块自动生成 `[model_providers.awp_pi_<slug>]`（`wire_api = "responses"`、仅写 `env_key`），凭据仅注入子进程运行环境变量，绝不落盘明文密钥或覆盖 ChatGPT OAuth 刷新令牌所有权。
  - **多提供方会话路由与防错**：统一以 `pi/<piProvider>/<rawModelId>` 编码跨提供方模型，发送给 Codex 协议时自动剥离前缀并透传 `modelProvider`；`thread/list` 自动携带全部提供方列表、`thread/resume` 支持提供方自愈、`set_model` 支持同提供方无缝切模型并友好提示跨提供方限制。
  - **免重复登录即用 & 设置开关**：未单独登录 Codex ChatGPT 账号时，只要存在可共享的非 Google Pi 模型即自动进入就绪态（仅展示可调用的共享模型），同时在「设置 → 内置 Codex」提供“共享 Pi Agent 模型（自动排除 Google 账号登录模型）”开关并保留独立 ChatGPT 设备码登录入口。

## [1.50.0] - 2026-12-16

### Added & Improved
- **三引擎原生高级能力全面释放（Pi + Antigravity ACP + 内置 Codex CLI）**：
  - **Pi Agent 原生 `pi-mcp` 切换**：停用仅支持 HTTP 的旧 `extensions/mcp-bridge.ts`，恢复 Pi 1.10.0 内置 `pi-mcp` 扩展，原生支持 `stdio` + `http` MCP 并在 `codemode` 模式下低上下文占用暴露全部工具。
  - **Antigravity CLI (ACP) 模式切换、上下文压缩与 Swarm 编排**：
    - 端到端暴露 `Default` / `Accept edits` / `Plan` 原生模式切换（`set_mode` + `session_settings` + 共享输入框控件）。
    - 开放手动 `/compact` 上下文压缩（经由 ACP 原生斜杠命令流式执行并回传 `compaction_start`/`compaction_end`/`session_usage`，同步启用 `capabilities.compact = true`）。
    - **Swarm Worker 全面支持 `"acp"` 引擎**：支持 Pi + Codex + Antigravity 三引擎混合编排，含只读 Worker 自动切 `Plan` 模式、运行中 `steer` 与 `abort` 控制，以及多语言面板徽章/选择器。
  - **内置 Codex CLI (`codex-native`) 原生高级协议补齐**：
    - 原生协作模式（`collaborationMode: "default" | "plan"`）与极速档位（`serviceTier: "fast" | null`），支持会话级切换与新建会话透传。
    - 原生会话分支（`thread/fork`，启用 `capabilities.branch = true`）与历史回滚（`thread/revert` / `/revert`）。
    - 原生代码审查（`review/start` / `/review`，支持未提交更改、`--base <分支>`、`--commit <sha>` 及自定义说明）与 `enteredReviewMode`/`exitedReviewMode` 事件渲染。
    - 原生多子代理协作渲染（`collabAgentToolCall` 与 `subAgentActivity` 同时覆盖流式事件与历史回放）。
    - 动态 `get_commands` 合并内置命令（`/review`、`/compact`、`/plan`、`/default`、`/fast`、`/revert`）与 `skills/list` 技能目录（冷态自动退回无子进程目录扫描），不再返回空列表。
    - 完整队列操作对齐 ACP（`get_queue_actions` / `get_queued_message` / `promote_queued_message` 直推 `turn/steer` / `recall_queued_message` / `delete_queued_message` / `recall_all_queued_messages` / `reorder_queued_message`）。
  - **极简共享前端控件与斜杠命令解锁**：
    - 新增共享 `EngineModeSelector`（与 `ThinkingSelector` 同胶囊、同高度与移动端自适应收缩）及 Codex 极速档位胶囊按钮，无冗余弹窗。
    - 全引擎解锁 `/compact`、`/plan`、`/default`、Codex `/fast`、`/review`、`/revert` 及斜杠命令补全菜单（自动按名称去重）。

## [1.49.1] - 2026-12-16

### Added & Improved
- **低 NVMe 写入构建与部署机制固化（代码 + 脚本 + 文档三层约束）**：
  - `next.config.ts`：生产构建（`next build --webpack`）新增 Linux `/proc/mounts` 内存盘校验——仅当 `AWP_WEBPACK_CACHE_DIR` 指向已核实的 `tmpfs`/`ramfs`（或显式传入 `AWP_ALLOW_DISK_WEBPACK_CACHE=1` 逃生阀）时启用文件系统缓存；未传参数或指向普通磁盘路径时默认强制 `config.cache = false`，从源码层杜绝 ~1.1 GB `.next/cache/webpack` 意外落盘损耗 SSD。新增 `tests/next-config-webpack-cache.test.mjs` 覆盖 6 项构建缓存策略回归用例。
  - `scripts/deploy-synology-instance.sh`：Step 3 升级为增量 `rsync -a --delete --checksum --human-readable --stats`（无 `rsync` 时自动降级 `tar`），跳过源/目标同目录自覆写，未改动 `.next` chunk、`public/pdfjs`、文档与源码实现 0 字节写入，并输出本次实际同步文件数/传输字节数且在 Step 4 强断言 `/app/.next/cache` 不存在。
  - `AGENTS.md` + `docs/low-write-build-deploy.md`：固化禁止 `docker run --rm` 临时构建、复用现成 `pi-agent-awp-test` 内存盘构建、多改动合并单次 `next build` 与 `rsync` 增量升级规范。
- **Pi MCP（`stdio` + `http`）向 Antigravity ACP 与内置 Codex CLI 双向互通**：
  - `lib/execution-engines/shared-agent-env.ts`：新增统一解析函数 `readPiSharedMcpServers`，同时支持 Pi `mcp.json` 中已启用（`enabled !== false && disabled !== true`）的 `stdio`（如 `rea`）与 `http` MCP，严格过滤含未展开 `${...}` 或 `!` 命令占位符的参数/环境变量/请求头，并支持保留 `bearerTokenEnv` 环境变量名引用。
  - **Antigravity ACP 同步**：`ensureAcpSharedEnvironment` 新增幂等同步 `antigravity-home/.gemini/config/mcp_config.json`（严格对齐 `agy` 官方 JSON schema：`stdio` 使用 `command/args/env`，`http` 使用 `serverUrl/headers`），兼容 0 字节空文件；通过同目录托管清单 `.awp-shared-mcp.json` 完整保留用户手工配置的 MCP 且在 Pi 停用/删除条目时自动清理，与 `v1.49.0` 的 `readAcpProfileMcpNames` 去重及 `GetMcpServerStates` 就绪轮询无缝衔接。
  - **Codex CLI 同步**：`syncCodexConfigToml` 扩展托管区块支持生成标准 `[mcp_servers.<name>]`（含 `command`/`args`/`cwd`/`[mcp_servers.<name>.env]` 以及 `url`/`bearer_token_env_var`/`http_headers`），与 `codex mcp add` 字节级对齐，同时保留托管区块外用户自定义段落。
  - `lib/execution-engines/acp-engine.ts`：补齐 `forceDiskReload()` 透传 `this.profileMcpNames`，避免强制重载时重复注入 Profile MCP。

## [1.49.0] - 2026-12-16

### Added & Improved
- **Antigravity ACP 二期全面对齐 T3 Code（`pingdotgg/t3code`）**：
  - **原生并发 `session/prompt` 盘中纠偏（`agy >= 1.5.0`）**：不再通过 `session/cancel` 暴力掐断正在进行的上下文与子智能体，直接并发下发 `session/prompt`（含 busy 自动重试），被覆盖的旧 prompt 仅归并用量并忽略其早退 `end_turn`；`agy < 1.5.0` 或存在待决权限弹窗时自动回落旧路径。
  - **`_meta.antigravity` 深度透传 + Profile MCP 去重与就绪等待**：支持在 `session/new|resume|load|fork` 中按能力门控注入 `_meta.antigravity.systemPrompt.append` 与 `_meta.antigravity.eagerMcpServers`（`agy >= 1.5.26`）；扫描 `.gemini/config/mcp_config.json` 与启用插件实现 MCP 自动去重，并在首次 `session/prompt` 前通过每进程 `--log-file` 发现本地语言服务端口，调用 ConnectRPC `GetMcpServerStates`（250ms 轮询、10s fail-open）等待 Profile MCP 就绪。
  - **10 秒 `usage_update` 静默探测 + 15 分钟无活动看门狗**：收到 `usage_update` 且静默 10 秒后，只读校验 Cortex SQLite `step_type=15 & status=3`（或 `step_type=17` 隐藏错误），自动回收卡死的 `session/prompt` 并重建 `agy` 子进程；配套 60s 切片、带 10s 宿主机休眠容忍的 15 分钟无活动兜底。
- **内置 Codex CLI（`codex-native`）全面对标 T3 Code 架构重构**：
  - **共享暖 `CodexAppServerClient` 池与进程硬化**：启动参数增加 `-c thread_unload_delay_secs=0` 避免写锁冲突，注入 `CODEX_INTERNAL_ORIGINATOR_OVERRIDE=agent-web-plus`，OAuth 模式清除宿主泄漏的 `OPENAI_API_KEY`/`OPENAI_BASE_URL`；`initialize` 声明 `optOutNotificationMethods: ["turn/diff/updated"]` 并复用 30s 空闲暖进程池、`model/list` 全量分页、`SIGTERM → 2s SIGKILL`、`stderr` 精选摘要与未知服务端请求安全返回 `-32601`（杜绝默认自动放行）。
  - **零冷启历史读、单飞去重与冷开 SSE 修复**：新增 `readNativeCodexSessionStateFast` 与懒代理 `getNativeCodexEventStreamSession`（根治冷开 Codex 会话触发 `session_shutdown` 断流与 `?extensionUi=1` 为空）；支持 rollout 文件指纹缓存、`sync=1&baseRevision=...` 返回 `unchanged`、10 分钟空闲 / 最多 4 实例 LRU `thread/unsubscribe` 回收，并跳过 `codex:native:` 侧栏悬停预取。
  - **修复 Token 与上下文窗口算术错误**：改用 `last.totalTokens` 计算当前上下文窗口占用（修复原误用累计 `total` 导致进度条爆 100% 的问题），修复 `cachedInputTokens` 与 `reasoningOutputTokens` 双算，并引入每轮增量用量累加器。
  - **协议交互与容错完善**：`turn/steer` 先发后落并附带竞态自动回退 `turn/start`（无幻影重复气泡）、补齐 `mcpServer/elicitation/request`（URL/不可填表单安全 `cancel`）与 `item/permissions/requestApproval`、监听 `serverRequest/resolved`、支持多问题 `requestUserInput` 与会话级审批缓存；`thread/resume` 自动解档/等待关闭态；`turn/start` 补传 `sandboxPolicy` + `summary: "auto"` + UTF-16 `toWellFormed()`；分离 `plan` 与 `thinking`、区分 `willRetry` 错误重试、透传并分类 `turn.error`、补齐 `contextCompaction` / `model/rerouted` / `turn/plan/updated` 与流式/历史 `toolResult` 结构一致。

## [1.48.15] - 2026-12-16

### Fixed & Improved
- **根治 Antigravity ACP 点击会话“内容一闪而过变黑屏”与并发重放竞态**：
  - `lib/execution-engines/acp-engine.ts`：引入严格的 `connected` 就绪态（仅在 `initialize` + `authenticate` + `session/resume|load` 全部完成后才置 `true`），修复 `isAlive()` / `ensureConnected()` 在 `session/load` 尚未结束时即放行并发读返回空消息 `messages: []` 覆盖前端缓存导致永久黑屏的缺陷；为 `getAcpRuntime()` 补齐 `inFlightRuntimeMap` 单飞去重，彻底消除同会话重复启动多个 300 MB `agy` 子进程。
  - 将 ACP `snapshotRevision` 升级为带数据库指纹的 `acp:v2:<count>:<mtime>-<size>`，自动失效旧版浏览器 IndexedDB 中可能残留的空快照 `acp:0`。
- **移植 T3 Code（`pingdotgg/t3code`）懒加载架构，历史 ACP 会话加载提速百倍（<20ms 秒开，零冷启）**：
  - `lib/execution-engines/acp-session-journal.ts` + `lib/execution-engines/acp-history-usage.ts` + `lib/execution-engines/acp-engine.ts`：持久化已结算历史消息与 SQLite 会话库指纹（含 WAL），冷读 `readAcpSession` 直接从本地磁盘缓存 <20ms 返回完整记录且支持 `sync=1&baseRevision=...` 返回 `unchanged`（60 B 替代 730 KB），无需为纯浏览冷启 300 MB `agy` 进程；仅首次加载或实际发消息时按需拉起。
  - `app/api/sessions/[id]/state/route.ts` + `app/api/events/multiplex/route.ts` + `app/api/agent/[id]/events/route.ts`：接入零冷启 `readAcpSessionStateFast` 与懒绑定 `getAcpEventStreamSession`，彻底消除点开历史会话时状态接口与 SSE 通道暗中拉起 `agy` 进程。
  - `lib/session-view-prefetch.ts`：跳过对 `acp:` 会话的侧栏鼠标悬停预取，防止划过列表时一次性并发炸出 5+ 个 300 MB `agy` 进程拖慢整机。
- **全面“抄作业”落地 T3 Code 成熟的 Antigravity ACP 协议加固**：
  - `clientCapabilities` 对齐 T3 Code：`fs.writeTextFile: false`（恢复 `agy` 原生精准 diff 编辑而非整文件覆写）、`terminal: false`（恢复 `agy` 原生 shell/守护进程执行器）、新增 `elicitation: { form: {} }` 与 `session: { notices: {}, compaction: {} }`；默认注入 `AGY_CLI_DISABLE_AUTO_UPDATE=1` 与启动预认证 `authenticate`。
  - 优先复用本地缓存消息走 `session/resume` 跳过全量重放，并在 `session/resume` 与 `session/load` 后自动按 `journal.modelId → thinkingLevel → modeId` 顺序回写恢复，彻底杜绝冷重连静默降级。
  - 新增 30 分钟空闲自动回收 + 最多 4 个空闲实例 LRU 淘汰（`ANTIGRAVITY_IDLE_TIMEOUT_MS`），自动创建缺失的 `.gemini/antigravity/conversations` 目录消除日志刷屏。
  - `lib/execution-engines/acp-projection.ts` + `acp-history-usage.ts`：对齐 T3 Code，将非零退出码的 `execute`/`run_command` 规范为 `isError: true`，并在 `end_turn` 无正文输出时读取只读 SQLite `step_type=17` 暴露被掩盖的配额/网络/签名等真实上游错误。

## [1.48.14] - 2026-12-16

### Fixed & Improved
- **修复 `#` 会话引用选择器在默认执行器非 Pi 时返回 0 项并补齐无障碍语义**：
  - `components/chat-input/useChatInputCompletions.ts`：`#` 会话列表请求显式携带当前执行器参数 `/api/sessions?engine=<engine>`（并在切换执行器时重置缓存），彻底修复系统默认引擎为 ACP/Codex 时在 Pi 会话中输入 `#` 始终显示「0 个匹配项 / 未找到匹配的会话」的问题；同步修复 `lib/native-archive-state-engine.ts` 与 `lib/sidebar/archive-pin-state.ts` 归档标题同步未带 `?engine=pi` 的缺陷。
  - `components/chat-input/ChatInputPopovers.tsx`：为 `#` 会话选择弹窗与选项补齐 `role="listbox"`、`aria-label`、`role="option"` 与 `aria-selected`。
- **修复消息内目录路径点击 `👁️` 预览报错 `Not a file`**：
  - `components/FileViewer.tsx`：当右侧文件标签打开目录路径收到 `Not a file` 时，自动回退拉取 `/api/files/...?type=list` 并渲染可点击浏览的目录列表（支持进入子目录/打开文件、返回上级与刷新），同时对目录标签停用 `useFileWatch` 避免产生 400 监听错误。
- **修复双侧栏开启时桌面顶栏用量统计与 `更多控件`/`文件面板` 按钮重叠遮挡**：
  - `components/app-shell/AppShellTopBar.tsx` + `components/app-shell/AppShellToolbar.tsx` + `components/SessionUsageSummary.tsx`：补齐顶栏与统计容器 `minWidth: 0; maxWidth: 100%; flex: 0 1 auto; overflow: hidden` 约束，中等视口（如 ~1100px 同时展开左栏和右栏）下上下文指标平滑省略，不再覆盖右侧 `⋮` 与文件面板按钮。
- **修复输入框图片附件缩略图首次点击无法打开预览的问题**：
  - `components/ImagePreview.tsx` + `components/chat-input/ChatInputLazyControls.tsx`：移除脆弱的 20 帧 `requestAnimationFrame` 轮询点击逻辑，改为通过确定性 `autoOpen` / `onAutoOpenHandled` 挂载即打开，消除懒加载耗时略长时首次点击无响应的缺陷。
- **优化左侧栏标签筛选条水平溢出滚动提示**：
  - `app/enhancements.css`：`.pi-enh-session-tag-filter-bar` 保持静默单行紧凑高度，悬停时展示 3px 细滚动条提示可横向滚动。

## [1.48.13] - 2026-12-16

### Fixed & Improved
- **根治 TTSR 安全守卫流式误杀与 `<system-interrupt>` 伪装用户气泡问题**：
  - `lib/ttsr-extension.ts` + `lib/ttsr-rules.ts`：工具类安全规则改为在 `tool_call` 阶段对完整解析参数执行前置拦截（零副作用），取消对未完整 JSON 流式片段 `toolcall_delta` 的提前正则匹配，彻底消除 `rm -f /volume5/...` 被截断成 `rm -f /` 或 SQL 尚未输出 `WHERE` 即触发中断的误杀；同时收紧 `enterprise-destructive-shell-guard` 仅拦截递归根目录删除（`rm -rf /` / `rm -rf /*`）。
  - `lib/message-display.ts` + `components/message/UserMessageView.tsx` + `lib/turn-number.ts` + `lib/learning-runtime.ts`：识别 `<system-interrupt>` 系统守卫消息并改为紧凑左对齐折叠提示条展示，不再渲染为右侧用户气泡或占用用户轮次序号 `#N`，同时跳过无效的历史经验召回。
- **完善 DSML 伪工具标签过滤（兼容竖线间空格与纯标签归类）**：
  - `lib/inline-thinking.ts` + `lib/message-display.ts`：兼容 `</ | | DSML | | parameter>` 等竖线间带空格形态，`stripInlineThinkingText` 同步剥离 DSML 残片，并修复 `getAssistantNoReplyReason` 结合 `sourceBlock` 准确识别纯 DSML 泄漏为 `leaked-tool-call`。
- **同执行器原地切换文件夹、执行器草稿隔离、跨执行器复制按钮与根治已删图片复活**：
  - `components/AppShell.tsx` + `components/app-shell/AppShellChatWindowArea.tsx` + `components/session-sidebar/useSessionSidebarProjects.ts` + `hooks/useAgentSession.ts`：输入框上方文件夹选择器改走原地切换 `handleSelectNewSessionProjectCwd` 并阻断侧栏 `selectedCwdProp` 回传 `onCwdChange` 的回声循环，切换目录不再整页刷新、不跳转历史会话、输入内容与附件原样保留。
  - `lib/draft-store.ts` + `components/chat-input/useChatInputAttachmentsAndDrag.ts` + `components/app-shell/useAppShellExecutionEngine.ts`：新会话草稿与停放槽按执行器（`pi`/`codex`/`acp`）隔离，引入 `lineageToken` 防止多跳迁移重复出图；`removeImage` 同步落盘且显式清空时彻底清理同执行器 `parked-new`、`new-scoped` 及旧版遗留目录草稿键，彻底根治删过的图片反复复活。
  - `components/chat-window/ComposerEngineDraftCopyButton.tsx` + `components/ChatWindow.tsx` + `components/ChatInput.tsx` + `app/composer.css`：在文件夹按钮旁新增对齐一致（`24px`）的跨执行器输入复制按钮，支持一键/菜单复制其他执行器的文本、图片、文件与会话引用并支持撤销。

## [1.48.12] - 2026-12-16

### Fixed & Improved
- **彻底清除上游 DeepSeek 模型泄漏到正文/思考中的 DSML 伪工具标签残片**：
  - `lib/inline-thinking.ts` 新增 `hasLeakedPseudoToolTags` 与 `stripLeakedPseudoToolTags`：不再只隐藏“整段纯标签”的文本块，而是从自然语言正文与思考块中剥离全角/半角、单/双竖线及带属性的 DSML 开闭标签（如 `</｜DSML｜ parameter>`、`</｜DSML｜ invoke>`、`</｜DSML｜ calls>`、`<｜DSML｜ parameter ...>...</｜DSML｜ parameter>` 成对块），并清理仅残留的裸伪工具闭合标签；流式输出时同时剥离未闭合的尾部标签片段。
  - 剥离过程跳过围栏代码块与行内代码，保留文档/代码示例中的字面标签，不误伤正常 Markdown。
  - `expandInlineThinkingBlocks` 与 `splitInlineThinkingText` 统一接入清理，纯标签文本块仍被识别为 `leaked-tool-call` 并隐藏。
- 测试：`lib/inline-thinking.test.mjs` 新增正文尾部残片、成对块、代码块保留、思考块清理与流式尾部残片回归用例。

## [1.48.11] - 2026-12-16

### Fixed & Improved
- **优化上下文压缩后的占用显示，消除误导性“占用未知”提示**：
  - `lib/post-compaction-context.ts` + `lib/rpc/rpc-command-handler.ts`：当 Pi 会话刚刚完成手动或空闲自动压缩且尚未发起下一次模型调用时，保留 `tokens: null`（避免触发重复压缩），并补充 `postCompaction: true` 与 `compactedFromTokens` 标记。
  - `hooks/useAgentSession.ts` + `hooks/use-agent-session/session-stats-and-cache.ts` + `components/SessionUsageSummary.tsx` + `components/app-shell/AppShellTopBar.tsx`：顶栏与“会话信息”弹窗改显示 `已压缩 / <窗口>` 及明确说明“刚完成上下文压缩（压缩前 xxx），下一次模型调用后更新实时占用”，不再误报“运行态没有可用的最近模型用量记录，当前占用 Token 数未知”。
  - `components/chat-window/useChatWindowSwarmAndStats.ts`：将 `postCompaction` / `compactedFromTokens` 纳入 `ctxKey`，确保压缩态变化时顶栏即时刷新。

## [1.48.10] - 2026-12-16

### Fixed & Improved
- **彻底修复上游模型思考泄漏与伪压缩摘要“不说人话”输出**：
  - `lib/inline-thinking.ts` 在查找思考闭合标签时跳过围栏代码块与行内反引号代码（避免思考中提及 `` `</thinking>` `` 时提前截断、把后续大段英文推理泄漏到正文）。
  - 兼容 `<thinking>` 与 `</think>` 混用闭合，以及思考内出现多余/提前闭合标签（`</thinking>... </thinking></thinking>`）时自动合并到底，不再漏出中间推理句。
  - 将 `isLeakedPseudoToolCallText` 扩展至 DeepSeek 全角/半角 DSML 伪工具标记（如 `</｜｜DSML｜｜ parameter>` / `</｜｜DSML｜｜ invoke>`），避免原始标记暴露到正文。
  - 识别上游模型在长上下文误触发的内部压缩摘要泄漏（紧随 `<analysis>...</analysis>` 后的结构化 `<summary>...</summary>`），折叠进思考块而非直接向用户输出上万字原始摘要文本（常规 HTML `<details><summary>` 不受影响）。
- **修复长回合任务完成后结果不自动刷新（需手动刷新才出来）**：
  - `lib/prompt-recovery.ts` + `hooks/useAgentSession.ts`：长回合（超过 50 条尾窗）结束拉取历史快照时，利用摘要树 `d.tree` 与 `promptEntryIds` 识别已落盘但滑出 50 条尾窗的旧用户消息与中间助手步骤，避免把本轮开头用户消息错误追加到最终回复底部造成“结果未刷新”假象。
  - `hooks/use-agent-session/processAgentEvent.ts`：SSE 断线或事件缓冲淘汰触发 `gap` 重连后收到空闲 `connected` 握手时，只要提交请求已送达（不再处于 dispatching），即便 `rpcPromptPendingRef` 尚未等到 `prompt_done` 也立即触发 `reconcileAgentState`，避免终态结果卡住不刷新。
  - `hooks/useAgentSession.ts`：`finishPromptWithoutStream` 在确认服务端空闲后强制发起 `loadSession(sid, false, false, { force: true })`，避免复用落盘前的在途快照。
- **单测补齐**：`lib/inline-thinking.test.mjs`、`lib/prompt-recovery.test.mjs` 与 `hooks/use-agent-session/processAgentEvent.connected.test.mjs` 共 103 项全绿。

## [1.48.9] - 2026-12-16

### Fixed & Improved
- **修复上游模型泄漏思考内容到正文（大段英文推理 / 空项目符号）**：
  - 兼容畸形开标签（如 `<thinkingNow …`、`<thinkingThe screenshot …` 缺少 `>`）与嵌套多余 `</thinking>` 闭合标签，将其统一折叠进思考块，不再作为正文段落显示。
  - 残留的纯 `</thinking>`/`</think>`/`</analysis>` 片段视为隐藏文本，消除聊天区里只有圆点没有内容的空项目符号。
- **Provider 报错可读化（如 502 上下文超限）**：
  - 新增 `lib/provider-error-display.ts`：解析网关嵌套 JSON（`message` 字符串里再套 JSON），提取 provider 自带的中文标题/提示（`displayMsg.zh` / `displayTips.zh`）与机器原因（如 `prompt is too long: 1295250 tokens > 1048576 maximum`），原始载荷折叠进「原始错误」详情。
  - `components/MessageView.tsx` 的结构化错误用正文字体展示标题与提示，非结构化错误保持原样。

## [1.48.8] - 2026-12-16

### Fixed & Improved
- **修复 ACP（Antigravity）运行中实时 token 速度徽章严重偏低与随工具等待持续衰减**：
  - 实时阶段不再只用可见文本字符估算 token：ACP 运行期每秒读取 CLI 已写入的 SQLite 会话步骤库（真实 provider output / decode 时长 / TTFT / 步数），通过 \`turn_speed_metrics\` 事件推送给前端，实时徽章直接显示权威净解码速度（如 196.8 t/s 而非 4.8 t/s）。
  - 流式消息记录最后分片时间戳 \`lastTokenAt\`，\`buildActiveTurnLiveSpeed\` 将活跃步骤的时长截止到最后一个流式分片，不再把工具执行/等待时间计入生成时长，消除实时速度随等待持续衰减。
  - 在缺少权威指标时，按最近一个已完成回合的真实 output 与估算值比例，为实时字符估算增加换算系数（上限 60x），避免 Gemini 隐藏思考 token 导致的约 24x 低估。
  - 新增单测与 ACP 运行期集成测试（多步骤权威指标覆盖、等待期不衰减、换算系数、流式 reducer、SQLite 轮询推送）。

## [1.48.7] - 2026-12-16

### Improved & Fixed
- **执行引擎登录账号严格隔离（Pi / Antigravity / Codex 各用各的账号）**：
  - 三引擎登录凭据分别独立存放：Pi 使用 \`<agentDir>/auth.json\`，内置 Codex 使用 \`<codex-native-home>/auth.json\`（CODEX_HOME），Antigravity 使用 \`<antigravity-home>/.gemini/antigravity-cli/\`；互不读取、复制或同步。
  - 更新共享规则生成器（\`shared-agent-env.ts\`）：移除“共享 credentials/”误导表述，新增「Engine Login Isolation（引擎登录账号隔离）」章节并写明各引擎凭据路径与禁止跨引擎复用规则；共享的仅限工作区、SSH、Git、Skills、规则与记忆。
  - 新增 \`lib/execution-engines/auth-isolation.test.mjs\` 回归测试，覆盖独立 home、凭据文件不复制/不链接、子进程环境隔离与规则文案。

## [1.48.6] - 2026-12-16

### Improved & Fixed
- **新建会话自动聚焦输入框（桌面端）**：进入新建会话草稿（`new:` draftKey）时自动将光标放入输入框末尾，无需再手动点击；移动端/粗指针设备仍由 `focusEditable` 拒绝自动聚焦，避免间接弹出软键盘。仅在草稿切换时聚焦一次，不抢其他控件焦点。
- **新会话首页中央 `Agent Web Plus` 水印字体加粗**：`Agent` / `Web` 字重由 240 调整为 480，`Plus` 由 520 调整为 680，改善此前过于单薄的视觉观感。

## [1.48.5] - 2026-12-16

### Fixed & Improved
- **彻底修复内置 Codex 首页版本误报「未安装」与点击升级误跳 GitHub 链接（完整复用 AGY 原生原地安装/升级交互）**：
  - 修复 `lib/execution-engines/codex-native-settings.ts` 中 `isNativeCodexPreferred()` 在旧版 `execution-engines.json` 仍存在且尚未生成 `codex-native-settings.json` 时错误返回 `false`（连带导致 `30141` 回退旧桥接并误报 `codex 未安装`）的问题：现对 `"native"` 显式标识及已安装内置 CLI 的实例始终优先走原生内置模式。
  - `components/CodexCliUpgradeControl.tsx` 完整对标 `AcpCliUpgradeControl.tsx` 新增 `variant="compact"` 与实时进度状态；`components/NewSessionBrandHeader.tsx` 在内置 Codex 模式下直连 `/api/execution-engines/codex-native/cli` 并内嵌紧凑「一键安装 / 升级到 vX.Y.Z（原地二次确认）」按钮，彻底移除外跳 GitHub 的误导链接。
- **重塑三引擎统一新会话首页留白视觉（极简浅色居中水印）**：
  - 移除 Pi Agent / Codex / Antigravity 三引擎新会话页左下角输入框上方的 `PiWebBrand` 品牌块，保留清爽的引擎图标胶囊与工作目录胶囊。
  - 在新会话页中央留白区域新增三引擎统一的极浅竖向渐隐 `Agent Web Plus` 设计师排版水印（基于本地 `InterVariable` 240 超细体与 520 中粗体字重对比 + 顶部 24% 至底部 2.5% 竖向微光渐隐，自动适配深浅主题）。

## [1.48.4] - 2026-12-15

### Improved & Fixed
- **飞书任务通知按引擎精准区分标题、附带会话名、支持自定义耗时阈值，且严格等队列排空后再通知**：
  - 修复 `lib/feishu-webhook-notifier.ts` 固定输出「`Pi Durable 任务已完成`」的问题：现按来源自动区分 `Antigravity` / `Codex` / `Pi Agent` / `Pi Durable`，并在标题后优雅附带清洗截断后的会话名（如 `Antigravity 任务已完成 · 修复汇率倒挂`）；多任务批处理时附带 `共完成 N 个队列任务` 汇总。
  - **队列排空后再通知（三引擎统一）**：
    - `lib/execution-engines/acp-engine.ts`（Antigravity）将飞书通知移至 `while (current)` 队列循环退出之后，只要 `steeringQueue` 或 `followUpQueue` 仍有待办任务，继续顺序执行且绝不中途打扰，全部队列任务完成后统一按总耗时合并发送 1 条提醒。
    - `lib/execution-engines/codex-native-engine.ts`（内置 Codex）新增 `followUpQueue` 排队与 `queue_update` 同步，并在全部排队任务排空后触发统一的 `Codex` 飞书通知。
    - `lib/durable-run-journal.ts` 与 `lib/rpc-manager/AgentSessionWrapper.ts`（Pi Durable）新增 `deferNotification` 与 `sessionTitle`，队列未清空时暂缓发送，排空后合并发送并附带会话名与队列任务数。
  - **可配置触发阈值**：飞书通知配置新增 `minDurationSeconds`（默认 `10` 秒，支持 `0`~`3600` 秒，失败始终立即通知），在「设置 → 通知管理 → 飞书 Webhook 通知」提供紧凑的「完成阈值（秒）」输入框与更清晰的事件开关文案。

## [1.48.3] - 2026-12-15

### Fixed
- **修复内置 Codex（`connectionId === null`）在 `NewSessionBrandHeader` 跳过 `/api/codex-update` 轮询的问题**：
  - 移除 `components/NewSessionBrandHeader.tsx` 对 `connectionId === null` 的提前返回，使内置 Codex 首页正常拉取原生 CLI 版本并展示极简单行 `codex v0.177.4`。

## [1.48.2] - 2026-12-15

### Fixed
- **统一内置 Codex 首页版本角标与 `/api/codex-update` 原生状态**：
  - `app/api/codex-update/route.ts` 在内置 Codex 模式下直连 `lib/execution-engines/codex-cli-updater.ts` 返回真实安装版本（如 `v0.177.4`），不再回落旧远程桥接。
  - `components/NewSessionBrandHeader.tsx` 在内置 Codex 模式下与 `pi` / `agy` 对齐显示简洁的 `codex v0.177.4`，彻底消除旧桥接残留的「连接端 CLI 版本暂不可用 / 运行状态暂不可用」文案。

## [1.48.1] - 2026-12-15

### Fixed
- **修复内置 Codex 切换时侧边栏工作区丢失回归**：
  - 修复 `components/app-shell/useAppShellSessionLists.ts` 中 `deriveAppShellCatalogScope` 在内置 Codex 模式（`selectedCodexConnectionId === null`）下将 `catalogConnectionId` 错误回退为 `"legacy"`，导致 `SessionSidebar` 误判为旧远程桥接并清空当前本地 `/workspace/*` 工作区的问题；内置模式现统一解析为 `"native"`，并在 `AppShell`、`AppShellSidebar` 与 `SessionSidebar` 中零闪烁保留当前共享工作区与集成终端入口。

## [1.48.0] - 2026-12-15

### Added & Improved
- **全新原生内置 Codex 引擎（彻底告别 HTTP 桥接与 Python 连接器）**：
  - 新增 `lib/execution-engines/codex-native-engine.ts`、`codex-native-settings.ts`、`codex-cli-updater.ts` 及 `/api/execution-engines/codex-native(/cli)` 路由，在 AWP Node 进程内通过官方 **`codex app-server`（NDJSON JSON-RPC 2.0 over stdio）** 直接驱动 Codex，零额外容器、零桥接端口、零 Python 守护进程。
  - 支持在「设置 → 执行引擎」中一键从 npm 安装/升级官方 `@openai/codex` CLI（持久化至 `/root/.pi/agent/bin/codex`，独立 `CODEX_HOME` 隔离防多端 OAuth refresh token 轮换互踢），同时支持 **ChatGPT 设备码登录（远程 HTTPS/局域网浏览器免 localhost 回调）** 与 **OpenAI API Key / 自定义代理 Base URL（如 CLIProxyAPI）** 双认证模式。
  - 精简移除「设置 → 执行引擎」中臃肿的远程桥接与多连接管理界面，统一为 Pi Agent / 内置 Codex / Antigravity 三引擎极简卡片体验；切换任意引擎无缝保留当前本地 `/workspace/*` 工作区、文件浏览器、Git Diff、Worktree 与终端能力。
- **Pi Agent ⇄ Antigravity ⇄ 内置 Codex 三引擎全文件共享底座**：
  - 新增统一共享层 `lib/execution-engines/shared-agent-env.ts`（幂等零抖动，无变更时零磁盘写入）：
    - **工作区与终端**：三引擎同容器运行，100% 共用 `/workspace/*`。
    - **SSH / Git / GH / NPM**：内置 Codex 保留容器真实 `HOME`（仅隔离 `CODEX_HOME`）并注入 `PI_CODING_AGENT_DIR`，天然共享 `/root/.ssh`、`/root/.gitconfig`、`/root/.config/gh` 与 `.npmrc`。
    - **Skills**：自动将 `/root/.pi/skills`、`/root/.pi/agent/skills`、`.agents/skills` 按技能软链至 `${CODEX_HOME}/skills`（保留用户自定义技能并自动清理已删源技能），并通过 `skills/extraRoots/set` 自动挂载项目级 `<cwd>/.pi/skills`（零 Git 仓库污染）。
    - **规则、记忆与 MCP**：受管生成 `${CODEX_HOME}/AGENTS.md` 与 `config.toml`（`project_doc_max_bytes = 65536`、自动同步 `/root/.pi/agent/mcp.json` HTTP MCP、内联 `APPEND_SYSTEM.md`、索引全局 `AGENTS.md`、安全提取 SSH `Host` 别名零私钥泄露），并与 Pi Agent / Antigravity 双向互通 `<cwd>/.llm-wiki/`、`${agentDir}/learning/` 与 `${CODEX_HOME}/memories/`。

## [1.47.15] - 2026-12-15

### Fixed & Improved
- **Antigravity（ACP）与 Pi Agent 共享 Skills、SSH/Git/GH、全局规则与长期记忆**：
  - 新增 `lib/execution-engines/acp-shared-env.ts` 并在 `acp-engine.ts` 所有 `agy` 子进程启动前幂等同步（无变更时零磁盘写入）：
    - **SSH / Git / GH / NPM 共享**：自动将隔离的 `antigravity-home/.ssh` 安全软链到宿主机共享 `~/.ssh`（优先选择包含 `config` 或私钥的目录，无密钥时回退 `${agentDir}/ssh`，自动合并并替换仅有 `known_hosts` 的空目录，绝不覆盖用户自有密钥），同步软链 `.gitconfig`、`.config/gh` 与 `.npmrc`。
    - **Skills 自动共享**：向 `antigravity-home/.gemini/config/skills.json` 无损合并注册 `/root/.pi/skills`、`${agentDir}/skills`、`.agents/skills`、`.codex/skills` 及工作区相对 `.pi/skills`（UTF-8 无 BOM，保留既有自定义配置，零 Git 仓库污染）。
    - **规则与记忆互通**：生成严格控制在 18 KB 内（低于官方 24 KB 截断上限）的受管 `~/.gemini/config/GEMINI.md`（及 `~/.gemini/GEMINI.md` 指针），内联 `APPEND_SYSTEM.md`、自动提取超大 `AGENTS.md` 章节行号索引、注入仅含 `Host` 别名的 SSH 提示（零密钥泄露），并声明与 Pi Agent 双向共享 `<cwd>/.llm-wiki/` 与 `${agentDir}/learning/`。
    - **环境变量对齐**：`buildAcpChildEnv`、`startAcpLogin` 与受控终端 `terminal/create` 统一传递 `PI_CODING_AGENT_DIR`，确保共享脚本与工具定位到同一 Pi Agent 目录。
- **精简会话行菜单「复制会话链接」交互**：
  - 移除 `components/SessionRowMenu.tsx` 点击「复制会话链接」后在菜单底部新增的「链接已复制」提示行与 900ms 延迟关闭逻辑，复制成功后立即静默收起菜单，保持极简体验。

## [1.47.14] - 2026-12-15

### Fixed & Improved
- **全面优化模型生成速度（`t/s`）算法（对标 Ollama / Open WebUI / Cherry Studio / LobeChat #7845）**：
  - 修复 Antigravity（ACP）多步工具调用回合出现上万 `t/s`（如 `11132.2 t/s`）以及页面刷新后因计入工具执行耗时导致速度被腰斩的双重失真：`acp-history-usage.ts` 精确解析每步 LLM 的 `t1`（请求发起）、`t6`（首字到达）与 `t8`（生成完成）及单步输出 Token，分别汇总净解码耗时（`decodeDurationMs`，剔除首字等待与工具耗时）与端到端生成耗时（`generationDurationMs`），在回合结束瞬间与刷新回放后保持 100% 一致并自动回填历史会话。
  - `lib/native-model-speed.ts`、`lib/streaming-message.ts` 与 `hooks/use-agent-session/processAgentEvent.ts` 统一支持 `firstTokenAt` 净解码口径（含思考/正文/工具参数首个流式 Token），并按 LobeChat #7845 防爆规范设置 `>= 250ms` 且 `>= 20 Tokens` 的流式窗口门槛，单块瞬时突发自动回退端到端步耗时；多步聚合严格校验分子分母范围一致，彻底杜绝将整轮累计输出除以单步耗时。
  - `components/MessageView.tsx` 悬停提示清晰展示净解码速度、首字耗时（TTFT）、端到端参考速度、有效步数与总输出 Token（徽章本体保持极简）。
- **新会话上下文引擎胶囊移除下拉箭头**：
  - `components/ChatWindow.tsx` 与 `app/composer.css` 移除新会话输入框上方引擎图标胶囊内的 `▾` 下拉箭头并收敛为居中的 `32×32px` 圆形纯 Logo 按钮，与右侧工作区胶囊视觉更利落。

## [1.47.13] - 2026-12-15

### Fixed & Improved
- **暗黑主题高光白色柔和化精修**：
  - 参照官方 Antigravity 图标柔和冷灰银色调（`#bcbdc6`），将 `dark` / `black` 暗黑主题下刺眼的纯白 `--pi-brand-fg`（`#FFFFFF`）收敛为柔和银白 `#bcbdc6`（`pine` 主题同步调整为 `#c2cec6`），全面消除欢迎页 `π+ Agent Web Plus` 大标识、左上角执行引擎 Logo、新会话引擎胶囊及菜单选中项在深色背景下的刺眼炫光。
  - 柔和化侧边栏左下角管理员圆形头像与用户名亮度（`--pi-avatar-admin-bg: #b8bac4`、`--pi-footer-name-fg: #c2c4cd`，对比度仍满足 WCAG AAA），同时为新会话胶囊内部按钮补齐 `--model-selector-radius: 999px` 消除展开态边角棱感；浅色主题保持原有高对比深墨色不受影响。

## [1.47.12] - 2026-12-15

### Fixed & Improved
- **修复切换 Antigravity 报错 `LEGACY_SETTINGS_MIGRATED`（切换失败）**：
  - 修复 `lib/execution-engine-settings.ts` 中 `saveExecutionEngineSettings` 在未修改 `codex` 字段、仅切换 `defaultEngine`（如 `pi -> acp`）时仍无条件校验 `codex-connections.json` `legacy` 连接一致性并抛 `409 LEGACY_SETTINGS_MIGRATED` 的缺陷；补充停用/编辑迁移连接后自由切换引擎的单元测试。
- **执行引擎切换器紧凑化与官方 SVG Logo + 字体品牌重设计**：
  - `components/EngineMarkIcon.tsx` 替换为 1:1 还原官方实心流线拱形轮廓的 Antigravity SVG（移除错误的镂空三角形 `A` 路径），优化 Pi Agent `π` 光学视觉比例，并新增统一矢量组件 `EngineBrandLockup`（软件官方 SVG Logo + 官方字体矢量字标：Antigravity 几何无衬线 / Codex `OpenAI Sans` / Pi Agent `Noto Sans Mono`）。
  - `components/ModelSelector.tsx` 新增 `renderTriggerLabel`、`panelMinWidth` 与 `compactMenu` 支持，将引擎下拉菜单从 `240px` + `18px` 大号文字收束为精致紧凑的 `154px` 品牌菜单。
  - `components/ExecutionEngineSwitcher.tsx`（侧边栏左上角）与 `components/ChatWindow.tsx`（新会话输入框上方上下文胶囊）保持完全一致的交互与视觉规范：收起态仅显示当前选中引擎的清晰矢量 Logo（+ 展开箭头），悬停提示显示完整引擎名；展开态统一呈现紧凑的官方 SVG Logo + 官方字体菜单。

## [1.47.11] - 2026-12-15

### Fixed & Improved
- **会话导航微缩脊线触达热区与原生滚动条避让精修**：
  - 将常态透明微缩脊线容器调整为 `MINIMAP_RESTING_WIDTH = 22`（位于 `right: 8px`，紧贴 8px 原生滚动条内侧），移除 `::before` 伪元素外延覆盖，彻底消除直接点按轨道时的指针拦截与拖动右侧原生滚动条的冲突；视觉上仍保持无边框无背景的轻盈 `5px` 节点与 `7px` 高亮当前轮次标点。
  - 将桌面端轻量安全留白调整为 `CHAT_MINIMAP_RESTING_GUTTER = 32`，在 Windows（8px 滚动条）与 macOS/覆盖式滚动条环境下以及 `2000px` 宽屏模式下均严格保证正文、行内代码、表格与时间戳物理零遮挡（较 `v1.47.8` 夺回 `16px` 有效阅读宽度），并通过 `minimap-drag-stability` 真实 Chromium 拖拽与点击展开全量回归验收。

## [1.47.10] - 2026-12-15

### Fixed & Improved
- **会话导航「贴边微缩脊线 + 悬停平滑展轨」零遮挡重设计**：
  - `components/ChatMinimap.tsx` 与 `components/ChatMinimap.module.css` 将常态桌面导航轨收束为紧贴滚动条边缘（`right: 8px`）的无背景无边框微缩脊线（含清晰当前轮次标点与书签标点）；鼠标悬停或触控按住拖动时 150ms 平滑展开为完整 `36px` 毛玻璃导览条与预览抽屉，移开自动归位。
  - `components/ChatWindow.tsx` 与 `components/chat-window/useChatWindowScrollAndHistory.ts` 引入轻量桌面安全留白 `CHAT_MINIMAP_RESTING_GUTTER`，在消除正文/表格/时间戳遮挡的同时释放窄屏与分屏阅读宽度。

## [1.47.9] - 2026-12-15

### Fixed & Improved
- **彻底修复 HTTP/1.1 浏览器 6 连接池被零窗口僵死占满导致网页刷新卡死与「状态待确认」的问题**：
  - 修复 `lib/client-event-mux.ts` 在 `pagehide`、`beforeunload` 及浏览器内存节省冻结（`document` `freeze`）事件时未主动关闭 `EventSource` 且未覆盖 `direct` 模式的问题，页面刷新/挂起瞬间释放 SSE 连接并在 `pageshow` / `resume` 或取消卸载后自动按 `lastSeq` 无缝恢复。
  - 修复前端多层 `fetch()` 链路（`hooks/useAgentSession.ts`、`components/SessionSidebar.tsx`、`lib/native-session-navigation-engine.ts`、`lib/native-session-cache-engine.ts`、`lib/native-history-order-engine.ts`、`lib/native-chat-view/session-lifecycle-and-fetch.ts`）在响应被缓存替换、并发失效、状态码提前返回或重试丢弃时未调用 `response.body?.cancel()`，避免大体积会话 JSON / 图片响应滞留 TCP 零窗口（`probe`）占死 HTTP/1.1 连接槽位。
  - 为 `app/api/files/[...path]/route.ts` 的 `createFileBodyStream` 补齐基于 `controller.desiredSize` + `fileStream.pause()` / `pull() -> resume()` 的流控背压（`highWaterMark: 256 KB`），防止媒体预加载（如 `<video preload="metadata">`）在暂停读取时冲爆上游 TCP 发送队列。

## [1.47.8] - 2026-12-15

### Fixed & Improved
- **Antigravity（ACP）输出异常、假耗时、重复思考块与卡死工具态全链路修复**：
  - 修复 `acp-engine.ts` 中 `readAcpSession` / `acpSessionPage` 在流式运行期返回未封口 `activeAssistant`、与 SSE `streamingMessage` 叠加导致实时思考块重复显示的问题（新增 `getSettledMessages()` 并在 `ChatWindow.tsx` 补充去重保护）。
  - 修复 `acp-projection.ts` 在跨步骤封口 `sealActiveAssistant` 时未收尾未闭合工具态导致 `运行命令 · 进行中` 卡片永久卡住的问题（同步下发 `tool_execution_end`）。
  - 修复 `acp-projection.ts` 在 `session/load` 历史回放时误写入当前 `Date.now()`，并在 `acp-history-usage.ts` 中解析 SQLite `steps.metadata` protobuf 真实 `created_at`/`completed_at` 时间戳回填至 `acp-journals/`，彻底消除历史回合显示「14 小时」「11 小时」假耗时与错误时间的问题。
  - 为 `AcpRuntime` 补齐 `getCurrentTaskTiming()` 与 `agent_start`/`getState` 的 `taskTiming`，`readAcpSession` 改用 `runtime.buildSessionStats()` 并按真实消息时间戳生成 `created`/`modified`，修复运行中计时重置、顶栏缺少 `$` 费用以及侧边栏修改时间持续跳秒的问题。
  - 修复工具执行期模型生成速度持续被拉低的问题：`acp-projection.ts` 在首个 `tool_call` 到来时冻结 `completedAt`，`lib/native-model-speed.ts` 的 `buildActiveTurnLiveSpeed` 在工具调用等待期间保持速率稳定。
  - 为 `listAcpSessions` 增加 singleflight 去重，延长 ACP 模型目录缓存至 5 分钟并复用空闲在线 Runtime 连接与内存模型目录，大幅缩短页面加载时的并发 API 阻塞。
- **前端 Markdown 渲染闪烁、上下文状态、布局遮挡与多宿主同步修复**：
  - `MarkdownBody.tsx` 导出 `preloadMarkdownRenderer()` 并在 `ChatWindow` 挂载时提前预加载渲染分包，消除打开会话后长时段显示原始 `**Markdown**` 纯文本的问题；同时修复 `lib/markdown-link-safety.ts` 在 `v1.47.7` 误拦截 `[app](app.ts:42)` 裸 `file:line` 站内文件链接的问题。
  - 修复 `hooks/useAgentSession.ts` 在空闲 ACP 会话 `runtimeAlive === false` 时清空已持久化 `contextUsage` 导致顶栏闪烁/停留「上下文 不可获取」的问题。
  - 将 `PortalPreviewBar` 改为聊天区顶部独立流式条（无活跃端口时高度为 0），彻底消除对顶部用户截图和工具卡片的覆盖遮挡；桌面端为 `ChatWindow` 消息列预留右侧 `ChatMinimap` 宽度，避免表格、引用块和时间戳被右侧导览条遮挡。
  - 修复 `SessionSidebar.tsx` 工作区状态点空值提示拼接为「当前工作区：；其他工作区：…」，优化窄侧边栏 `Antigravity` 引擎切换文字截断，并为 `NativeQuoteAnnotations` 补齐跨标签页 `storage` 同步与孤立注释栏清理。

## [1.47.7] - 2026-12-14

### Fixed & Improved
- **引用注释发送/删除后彻底清空防复活**：修复 `NativeQuoteAnnotations.tsx` 中 `writeAnnotationsToStorage` 误拦空列表写入导致发送/删除最后一条注释后 `localStorage` 未清理、紧接着被 `resync()` 瞬间复活并重复拼接到后续消息的问题；补齐跨会话提交清理、跨宿主实时同步与 `registerAnnotationOwner` 卸载回收。
- **运行状态栏底部留白与三端对齐**：为消息列底部与运行中状态行（`[data-pi-native-agent-status]` / bash 运行行）增加原生留白（`padding-bottom` + `scroll-padding-bottom`），确保运行计时条与排队栏/输入框保持清晰间距。
- **Antigravity（ACP）未读蓝点、瞬态卡死、只读分享与本地子智能体联动**：修复 `content-viewed` 事件对 `acp:` 会话误发 `engine: "pi"` 导致已读蓝点不消失的问题；修复 `mergeCatalogRow` 未清除 `transient`/`submissionPending`；恢复 ACP `/share` 与「任务与协作」本地子智能体列表及详情查看。
- **全量逻辑缺陷修复与 6 轮架构收敛**：统一执行引擎能力矩阵 `lib/execution-engine-capabilities.ts`；RPC 命令默认拒绝策略表与严格 `RpcCommandHost` 类型（同时修复 `startRpcSession` 漏传 `webUser` 的权限校验缺口）；双维登录限流与已删除权限组 fail-closed；有界 LRU/通道缓冲与 `BackgroundSupervisorRegistry` 生命周期管理；Swarm 跨进程可重入锁与定价目录同步；修复 `lib/usage-pricing.ts` 手动 provider+model 定价被其他内置 provider 覆盖及 `GET /api/usage/pricing` 空参数崩溃；统一 Markdown 链接安全过滤与 ACP 投递去重。

## [1.47.6] - 2026-12-14

- Fix `acp-history-usage.ts` loading `node:sqlite` inside Next.js Webpack server bundles by calling `process.getBuiltinModule("node:sqlite")` before `createRequire(import.meta.url)` fallback, restoring live `/api/sessions/:id` SQLite token & cost recovery.

## [1.47.5] - 2026-12-14

### Added
- **Antigravity（ACP）Token 用量与美元费用发版前验收门禁（`qa:acp-usage`）**：
  - 新增 `scripts/qa/acp-usage-gate.cjs` 与 `package.json` 中的 `qa:acp-usage` 脚本，统一固化 `lib/session-stats.test.mjs` 与 6 组 ACP 协议/投影/日志/定价/隔离回归用例，并支持通过 `--base-url` + `--session` 对目标实例校验历史与实时会话的累计 Token 与 `$` 费用接口返回值，防止 `Token —` 或 `$0` 再次漏检。

## [1.47.4] - 2026-12-14

### Fixed
- **Antigravity（ACP）历史与实时 Token 统计、费用（USD）估算及顶栏显示全面修复**：
  - 修复 `lib/session-stats.ts` 中 `mergeSessionStats` 当 `fileStats.cost === 0` 时未将历史消息按定价目录折算出的 `loaded.cost` 作为基线、导致整段会话费用始终归零的问题。
  - 修复 `hooks/use-agent-session/session-stats-and-cache.ts` 中 `data.usage.tokens === null` 时无条件覆盖 `stats.tokens` 并把 `tokenUsageAvailable` 置为 `false` 从而触发顶栏显示 `Token —` 的问题。
  - 新增 `lib/execution-engines/acp-history-usage.ts`，接入容器内置 `node:sqlite` 读取 `agy` 历史库 `steps.metadata` / `gen_metadata` 中的每步 Token 与模型标识，在 `reloadFromDiskOnConnection` 自动补全 `turnMetrics` 与上下文占位并关联 `model-pricing-catalog.json` 半月价格库核算每轮与总费用；同时修复 `acp-engine.ts` 的 `usage_update` 实时 `_meta.antigravity.turnUsage` 捕获、`acp-projection.ts` 多步骤工具轮次的 `buildNativeTurnUsages` 兼容，以及 `acp-usage-ledger.ts` 汇总费用。

## [1.47.3] - 2026-12-14

### Fixed
- **Antigravity（ACP）重命名标题防回写覆盖 & 右侧终端面板彻底解锁**：
  - `acp-session-journal.ts` 与 `acp-engine.ts` 为用户通过 `set_session_name` 或 `auto-name` 确认的标题增加 `titleLocked` 锁定标记；`session/load` 回放不再写入 `journal.title`，且 `agy` 延迟下发的 `session_info_update` 自动标题不再覆盖已锁定标题。
  - 修复 `useAppShellFileAndTrustOps.ts`、`AppShellSidebar.tsx` 与 `AppShell.tsx` 中 `handleOpenTerminal`、`panelTabs` 和 `<TerminalPanel>` 仍受 `piExecutionReady` 门控的问题，开放 `activeExecutionEngine === "acp"` 会话从顶栏/溢出菜单及侧边栏直接打开右侧终端面板。

## [1.47.2] - 2026-12-14

### Fixed & Improved
- **Antigravity（ACP）全功能衔接补齐（重命名持久 / 防删除僵尸复活 / 生成标题 / 首页默认模型 / 心跳租约 / 分叉图文继承 / 终端与菜单对齐）**：
  - `acp-engine.ts` 的 `set_session_name` 在 `agy` 返回 `-32601 Method not found: session/set_title` 时优雅降级为本地 `acp-journals/` 持久化，`reloadFromDiskOnConnection`、`getAcpRuntime` 与 `listAcpSessions` 优先读取用户重命名标题。
  - `listAcpSessions`、`searchAcpSessions` 与 `readAcpSession` 接入 `findSessionDeletionTombstone`，彻底阻止已删除 ACP 会话在刷新后从 `agy` 重出列表「僵尸复活」，并在 `deleteAcpSession` 一并清理 `antigravity-cli/brain` 与 `annotations` 残留目录。
  - 打通 `POST /api/sessions/[id]/auto-name` 对 `acp:` 会话的自动标题提炼与持久保存，消除 501 报错。
  - `useNewSessionCreator.ts` 补齐首页新会话对 ACP 用户首选模型的透传；`/api/agent/[id]/lease` 返回 ACP 运行中/等待授权/子智能体真实状态；`fork` 通过 `cloneAcpSessionJournal` 继承父会话图文历史。
  - `ChatWindow.tsx`、`UserMessageView.tsx`、`SessionUploadRecords.tsx`、`AppShellTopBar.tsx`、`AppShellToolbar.tsx`、`SessionRowMenu.tsx` 对齐 `acp` 引擎标识，开放本地 ACP 顶栏/菜单「终端」入口并隐藏会报 501 的「交接新会话」。

## [1.47.1] - 2026-12-14

### Fixed
- **Antigravity（ACP）队列持久化核销、历史图文自愈恢复与「引导」零黄框**：
  - `acp-engine.ts` 在 `startPromptLoop` 先原子写入 `acp-journals/` 再调用 `commitPromptDelivery`，并在队列删除/撤回时同步 `cancelPromptDelivery` / `recallPromptDelivery`，彻底消除已发送消息在刷新/重启后继续显示为 `发送待确认` 的问题。
  - `reloadFromDiskOnConnection` 自动核销历史卡在 `accepted` 状态的 `prompt-deliveries-v1` 记录，同时把残留记录中的用户图片附件补回当前会话与 `acp-journals/` 持久层。
  - 修复 `AcpTranscriptAssembler.rehydrateFromJournal` 用 `journalTurns` 数组下标对比 `t` 导致增量图文消息重载丢图的索引错误，改为按 `turnIndex` 与归一化文本匹配。
  - 区分运行中「引导 (`steer`)」打断与用户手动「终止 (`abort`)」：`steeringInterrupt && !abortRequested` 时将打断段平滑收尾为 `"toolUse"` / `"stop"` 并结束残留工具等待态，不再误弹「生成已中断，模型未输出最终正文。」黄色告警框；`app/api/agent/[id]/route.ts` 与 `hooks/useAgentSession.ts` 同步增加空闲期自动核销兜底。

## [1.47.0] - 2026-12-14

### Fixed
- **Antigravity（ACP）P0 消息顺序、生成速率、图片持久化、发送待确认残留与上下文用量修复**：
  - `AcpTranscriptAssembler` 跨工具调用自动拆分为独立 assistant 消息步，并在 `session/load` 回放结束时调用 `finishReplay()`，恢复「说明文本 → 工具卡片 → 最终总结」的严格时间序，同时避免工具执行耗时拉低 `t/s`。
  - 新增原子持久化旁路日志 `acp-journals/`（`lib/execution-engines/acp-session-journal.ts`），保存 ACP 用户图片附件、`requestId`、时间戳及每轮用量；结合 `prompt-recovery.ts` / `prompt-observation.ts` / `prompt-submissions.ts` 的 `allowMissingReplayImages` 与 `hooks/useAgentSession.ts` 空闲历史兜底校验，自动核销历史遗留带图 `发送待确认`。
  - 解析并持久化 `usage_update` 与 `session/prompt` 回包 `_meta.antigravity.turnUsage` / `usage`，在 `readAcpSession()`、`acpSessionPage()` 与 `getState()` 中真实显示顶部栏上下文百分比与 Token 消耗。

### Added
- **Antigravity（ACP）P1 + P2 全协议与平台集成补齐**：
  - 完整实现客户端 ACP `terminal/*`（`create`/`output`/`wait_for_exit`/`kill`/`release`，工作区作用域限制、256KB 输出上限、`dispose()` 自动清理）、`elicitation/create` & `elicitation/complete`（表单与 URL 确认联动飞书回调）、全部 19 种 `sessionUpdate` 类型、`session/resume` 热恢复、`session/fork` 会话分叉、`get_commands` 斜杠命令面板与 Trusted 项目 HTTP MCP 自动透传。
  - 打通 `acp:` 会话的 HTML 导出（`/export`）、只读分享（`/share` + 顶栏菜单）、思考详情与工具输出按需读取（`thinking` / `tool-result` / `tool-result-image`）、轮次导航（`/navigation`）、原生子智能体列表（`/subagents`）、磁盘重载（`/disk-reload`）、已读完成同步（`session-completions/viewed`）、飞书授权/问询卡片双向回调（`lib/feishu-callback-handler.ts`）及 `acpUsage` 独立账本聚合（`lib/execution-engines/acp-usage-ledger.ts`，不触碰 Pi 核心用量校验）。

## [1.46.16] - 2026-12-14

### Fixed
- **顶部栏上下文显示与缺失态精确化（Pi & Antigravity）**：
  - `hooks/useAgentSession.ts`、`hooks/use-agent-session/session-stats-and-cache.ts` 放开非 Codex 引擎（Pi / ACP）在运行态切换、revision 竞态或历史回放期间的 `contextUsageUnavailable` 更新，确保已加载 `Token` 时不再显示无效的 `上下文 — / —`，并在 `lib/execution-engines/acp-engine.ts` 中返回真实回合用量 `stats`/`usage` 与 `/copy`（`get_last_assistant_text`）支持。
- **Antigravity（ACP）基础日常功能补齐**：
  - 补齐 `lib/execution-engines/acp-engine.ts` 的 `searchAcpSessions` 与 `app/api/sessions/search/route.ts` 的 `engine === "acp"` 分支（支持标题、目录与实时消息全文搜索），以及 `listAcpSessions()` 合并运行态新标题与消息数；
  - 补齐 `app/api/sessions/[id]/checkpoints/route.ts` 与 `app/api/sessions/[id]/handoff/route.ts` 的 `isAcpSessionId` 分支，并在 `ChatInput.tsx`、`ChatWindow.tsx`、`AppShellTopBar.tsx`、`AppShellToolbar.tsx`、`runBuiltinSlashCommand.ts` 中屏蔽 ACP 暂不支持的 `!` 本地 Bash 模式、分支/交接/快照与 Pi 扩展斜杠命令。

### Changed
- **精简左侧边栏会话列表元信息行**：
  - 按用户要求在 `components/SessionSidebar.tsx` 移除会话元信息行中冗长的「`N 条消息`」计数与边框 `Antigravity` 标签（三引擎共享统一极简布局）。

## [1.46.15] - 2026-12-14

### Fixed
- **Antigravity（ACP）排队消息操作（引导 / 删除 / 移回编辑 / 排序 / 全部召回）v2 协议对齐**：
  - `lib/execution-engines/acp-engine.ts` 将 `get_queue_actions`、`get_queued_message`、`promote_queued_message`、`recall_queued_message`、`delete_queued_message`、`recall_all_queued_messages` 升级为标准的 v2 协议响应，并补齐 `reorder_queued_message` 拖拽排序与 `set_session_name` 后的会话列表缓存失效。
  - `components/ComposerQueue.tsx` 与 `components/ChatInput.tsx` 支持 `executionEngine === "acp"` 启用全部队列操作按钮（不再因不匹配 v2 快照而灰显不可用）。
- **Antigravity（ACP）日常接口链路补齐**：
  - 补齐 `app/api/sessions/[id]/state/route.ts`、`app/api/sessions/batch-delete/route.ts` + `lib/session-batch-delete.ts`、`app/api/sessions/[id]/auto-name/route.ts`、`app/api/sessions/[id]/context/route.ts`（`HEAD`）与 `app/api/agent/[id]/route.ts`（`handoffReview`）的 `isAcpSessionId` 分支，修复页面刷新恢复运行态/授权弹窗及批量删除 ACP 会话失败的问题。
- **Antigravity（ACP）项目状态显示「状态待确认」误报**：
  - `lib/execution-engines/acp-engine.ts` 与 `app/api/agent/running/route.ts` 接入 `ProjectStatusLedger`，在 `/api/agent/running?engine=acp` 响应中按真实运行、待授权、结束与异常状态输出标准 `statusSnapshot` (`version: 1`) 与 `interactionState` (`version: 1`)。
  - `lib/enhancement-sidebar-bridge.ts`（`__PI_ENH_GET_EXECUTION_ENGINE__`）与 `lib/project-status-store.ts`（`createProjectStatusModel`、`currentProjectStatusEngine`、`sessionEngineOf`）补齐 `"acp"` 与 `acp:` 会话前缀识别，不再丢弃 Antigravity 状态快照或长期停留在 `"unavailable"`。
  - `components/SessionSidebar.tsx` 与 `lib/tab-status.ts` 在 `executionEngine === "acp"` 下同步更新并解析 `piSelection`，消除项目下拉列表、会话行与标签页图标的状态误报。

## [1.46.14] - 2026-12-14

### Fixed
- **Antigravity（ACP）模型列表严格隔离（禁止串出 Pi Agent 缓存模型）**：`buildEngineScopedModelOptions` 在 `acp` / `codex` 模式下不再回退到跨引擎 `localStorage` `modelNames` 缓存（彻底消除 Antigravity 下拉框出现 `OPENAI-CODEX` / `SUB2API` / `GPT-*` 模型的问题），且仅保留当前引擎归属的 `antigravity-acp` 模型。
- **切换执行引擎时重置模型目录并防并发竞态**：`useSessionModelsAndTools` 在切换执行引擎或连接时立即清空旧引擎 `modelList` / 默认模型 / 思考深度，并通过 `modelLoadGenRef` 与 `AbortController` 拦截过期重试响应覆盖当前引擎状态。
- **服务端 `/api/models` 与 SSR 补齐 ACP 分支**：当 `defaultEngine === "acp"` 且未显式携带 `?engine=acp` 时，`/api/models` 正确路由至 `acpModels()` 而不再回落到 Pi Agent 模型目录；`app/page.tsx` 不再向 ACP 首屏注入 Pi Agent `initialModelNames`。
- **ACP 模型探测跨路由共享缓存与并发去重**：`acp-engine` 将 `cachedCatalog` / `cachedSessionList` / `inFlightProbe` 收敛到 `globalThis`，避免页面同时请求多个接口时并发拉起多个 `agy acp` 进程竞争锁；临时探测失败返回 `503` 触发前端自动重试，真正未认证则返回 `authRequired` 与清晰提示。

## [1.46.13] - 2026-12-14

### Fixed
- Fixed duplicate user messages in Antigravity (ACP) sessions (`#2` and `#3` rendered identically) by propagating `requestId` and `entryId` on `beginUserTurn` `message_start`/`message_end` events so optimistic bubbles reconcile cleanly, ignoring live `user_message_chunk` echoes, and deduplicating retried `requestId` submissions.
- Fixed streaming steering and follow-up messages bouncing back to the composer in running Antigravity (ACP) sessions by implementing in-runtime `steeringQueue`/`followUpQueue`, mid-turn `session/cancel` steer dispatch, `queue_update` events, full queue recall/promote/delete commands, and `agent_settled`/`prompt_done` settlement events.
- Fixed rapid "+ New Session" clicks right after submitting a new chat aborting the in-flight first prompt: when the submitting `ChatWindow` unmounts during session creation, `runSessionSend.ts` now migrates the detached draft directly via `migrateIdentifiedDraft` and `useAgentSession.ts` preserves pending drafts until promoted so the first session finishes dispatching in the background.

### Improved
- Updated the empty new-session welcome layout (`NewSessionBrandHeader.tsx`, `ChatWindow.tsx`, `app/composer.css`) so the `Agent Web Plus` brand logo aligns directly above the left engine/workspace switcher buttons, while those switcher pills and the right-hand version column share a unified bottom baseline above the composer.

## [1.46.12] - 2026-12-14

### Fixed
- Eliminated false `Antigravity CLI 检测超时` failures on `30141` when `agy session/list` exceeds `5s`: `probeAcpEnvironment` now uses `session/new` (~65ms) directly for combined auth + catalog discovery when cache is cold, raises `withOneShotAcpConnection` timeout to `12s` (and `/api/models?engine=acp` client timeout to `18s`), and serves warm `cachedCatalog` entries in `acpModels()`.

## [1.46.11] - 2026-12-14

### Improved
- Decoupled Antigravity (ACP) base model selection and thinking depth across `acp-projection.ts`, `acp-engine.ts`, session hooks, and `AcpExecutionEngineSection.tsx`: model selectors now list clean base models while the thinking selector manages per-model supported reasoning depths (`low` / `medium` / `high` / `xhigh` or `off` for orchestrator) natively via `session/set_config_option`.
- Fixed `set_thinking_level` in `AcpRuntime` so it sets ACP `thought_level` (instead of overwriting `session/set_mode`), added `thinkingLevel` application in `createAcpSession`, synced `getState()` / `session_settings`, and retained backward compatibility with legacy composite model IDs (e.g. `claude-opus-5-5-low`).

## [1.46.10] - 2026-12-14

### Fixed
- Prevented `AppShellSidebar.tsx` and `SessionSidebar.tsx` from treating an empty or mismatched-engine SSR `bootstrap` snapshot (e.g. `defaultEngine: "acp"` returning `[]` when the user opens `/?engine=pi`) as an authoritative empty catalogue and skipping `loadSessions()`, which previously caused all existing sessions to appear cleared (`未找到会话`).

## [1.46.9] - 2026-12-14

### Improved
- Scoped the Execution Engine settings pane strictly to the currently selected engine (`Pi Agent`, `Codex`, or `Antigravity`) so switching to Antigravity no longer leaves the Codex panel visible (and vice versa).
- Refined the Codex configuration card by removing duplicate save notices, clarifying its Codex Bridge remote/host execution model, moving `CodexUpgradeControl` forward, and tucking `旧版单连接配置` cleanly below remote connection management.

## [1.46.8] - 2026-12-14

### Improved
- Clarified ACP permission policy wording in `AcpExecutionEngineSection.tsx` (`每次操作均需人工确认` / `编辑类操作自动确认，其余询问` / `全部自动确认（免人工审批）`).
- Replaced the raw `<select>` and redundant middle `Codex · 已启用` / `Antigravity · 未认证` tab strip in `ExecutionEngineSettings.tsx` with an elevated core `默认执行引擎` hero selector card and clean collapsible `<details>` configuration sections.

## [1.46.7] - 2026-12-14

### Fixed
- Fixed an infinite fetch/render flicker loop on the Antigravity settings buttons (`检查中…` / `重新检测` / `使用官方 Google 账号登录`) caused by inline `onStatusChange` / `onStatusUpdate` callbacks sitting inside `useCallback`/`useEffect` dependency arrays in `AcpExecutionEngineSection.tsx`, `AcpCliUpgradeControl.tsx`, and `RuntimePackageUpgradeControl.tsx`.
- Removed the vector engine logo from the top-left sidebar `ExecutionEngineSwitcher.tsx` per user preference, leaving clean text-only labels (`Antigravity` / `Codex` / `Pi Agent`).

## [1.46.6] - 2026-12-14

### Fixed
- Replaced hardcoded `"1.43.0"` in `acp-engine.ts` ACP `initialize` handshakes with dynamic `resolveAcpClientVersion()` (`NEXT_PUBLIC_APP_VERSION` / `package.json`).

## [1.46.5] - 2026-12-13

### Improved
- Redesigned `/` command/skill and `@` plugin/file autocomplete popups in `ChatInputPopovers.tsx` and `CompletionVisuals.tsx` as sleek single-line full-bleed rows with left semantic SVG icons, blue query-match substring highlighting, inline single-line descriptions, and minimal section labels.

## [1.46.4] - 2026-12-13

### Fixed
- Synced `SessionSidebar`'s resolved `recentProjects` (`onProjectsChange`) into `AppShell`'s `chatProjectOptions` with `bootstrap.sessions` fallback and full project path labels, fixing the composer project picker (`ChatWindow`) showing only the active folder name under Antigravity/empty-session modes instead of all workspace projects (such as `/workspace/work` and `/workspace/odoo`).

## [1.46.3] - 2026-12-13

### Improved
- Added live transfer size (`48.5/115.6 MB`), smoothed real-time speed (`136 KB/s` / `2.4 MB/s`), resume attempt indicator, and ETA details to `AcpCliUpgradeControl.tsx` and `lib/execution-engines/acp-cli-progress.ts`.
- Added `.part.meta.json` digest sidecars, automatic 7-day stale cache pruning, `12`-attempt resume budget, and optional `AWP_AGY_MIRROR_URL` LAN mirror support with automatic SHA-512-verified fallback to the official Google URL in `lib/execution-engines/acp-cli-updater.ts`.

## [1.46.2] - 2026-12-13

### Fixed
- Rewrote the Antigravity CLI (`agy`) installer in `lib/execution-engines/acp-cli-updater.ts` to run asynchronously via `202 Accepted`, stream downloads to persistent `.part` files with HTTP `Range` resumption (`45s` chunk stall timeout, up to 6 resumes), fall back to `./antigravity` tar extraction, and report live download/verification/extraction progress in `AcpCliUpgradeControl.tsx`.
- Added `readInstalledAcpCliVersion()` pre-checks and immediate `child.on("error")` listeners across `lib/execution-engines/acp-engine.ts` so a missing `agy` binary returns structured `400 ACP_CLI_NOT_INSTALLED` errors instead of crashing the server with `spawn agy ENOENT`.

### Changed
- Replaced the tiny mask/emoji indicators in `ChatWindow.tsx` and `ExecutionEngineSwitcher.tsx` with official crisp vector SVGs (`components/EngineMarkIcon.tsx` for Pi Agent, Codex, Antigravity, and Workspace) and turned the composer engine and project pills into interactive upward-opening switchers.

## [1.46.1] - 2026-12-13

### Fixed
- Surfaced one-click **一键安装** actions and explicit `未安装` labels in `lib/codex-update.ts`, `components/CodexUpgradeControl.tsx`, `components/NewSessionBrandHeader.tsx`, and `components/settings/GeneralMaintenanceSection.tsx` whenever the connected Codex host or local Antigravity CLI (`agy`) is missing.

## [1.46.0] - 2026-12-13

### Added
- Added unified self-update runtime (`lib/runtime-self-updater.ts`) and `POST` one-click upgrade endpoints for **Agent Web Plus** (`/api/app-update`), **Pi Agent SDK** (`/api/pi-update`), and **Pi Durable SDK** (`/api/durable-update`) with active-task guards, checksum/clean-git verification, build rollback, and automatic container restart.
- Added idle-guarded `POST /shutdown` support in `bin/awp-durable-worker.mjs` and `requestShutdown()` in `lib/durable-worker-client.ts` so the durable sidecar restarts cleanly after SDK upgrades.
- Added unified `RuntimePackageUpgradeControl.tsx` and integrated one-click check & upgrade buttons for **AWP**, **Pi Agent**, and **Pi Durable** alongside **AGY CLI** and **Codex CLI** in `GeneralMaintenanceSection.tsx` and `NewSessionBrandHeader.tsx`.

## [1.45.3] - 2026-12-13

### Removed
- Removed the redundant top `VersionStaleBanner` notification (`发现新版本 ... 立即刷新`) from `AppShellTopBar.tsx`, keeping the compact inline `服务 v...（页面 v...）` indicator inside `ExecutionEngineSwitcher.tsx`.

## [1.45.2] - 2026-12-13

### Fixed
- Resolved `selectedConnectionId` from `/api/execution-engines/connections` before querying `/api/codex-update` in `components/settings/GeneralMaintenanceSection.tsx` so active Codex CLI versions and upgrade buttons appear accurately.

## [1.45.1] - 2026-12-13

### Fixed
- Isolated `agentDir` and `persistBinaryPath` in `installOrUpdateAgyCli` (`lib/execution-engines/acp-cli-updater.ts`) so tests never mutate host `acp-settings.json`.
- Wired `/api/codex-update` snapshot loading into `GeneralMaintenanceSection.tsx` so `Codex CLI` shows live version state and compact upgrade button alongside `Antigravity CLI (agy)`.

## [1.45.0] - 2026-12-13

### Added
- Official Antigravity CLI (`agy`) one-click installer and updater (`lib/execution-engines/acp-cli-updater.ts`, `app/api/execution-engines/acp/cli/route.ts`) using Google's official manifest endpoint with origin allowlist and SHA-512 verification.
- `AcpCliUpgradeControl` component integrated into `AcpExecutionEngineSection`, `GeneralMaintenanceSection`, and `NewSessionBrandHeader` alongside existing `CodexUpgradeControl`.

## [1.44.5] - 2026-12-13

### Changed
- Constrained the welcome version stack row in `components/NewSessionBrandHeader.tsx` and `components/ChatWindow.tsx` to `calc(var(--chat-content-max-width, 820px) + 32px)` with matching horizontal padding so it sits directly above the right edge of the composer box on wide monitors.

## [1.44.4] - 2026-12-13

### Fixed
- Initialized `executionEngine` and `executionEngineRef` synchronously from `initialBootEngine` (`useAppShellExecutionEngine.ts`) and re-triggered workspace validation if `tabOpen` switches the engine during fast boot, fixing `?engine=acp&cwd=...` getting stuck on "正在打开工作区...".

## [1.44.3] - 2026-12-13

### Fixed
- Resolved `?engine=acp&cwd=...` reload deadlock in `useAppShellExecutionEngine.ts` by aligning `initialCwdEngineRef` with `navigationEngine(initialNavigation)` and `bootEng`.
- Retained local workspace directories in `SessionSidebar` / `useSessionSidebarProjects` when using `Antigravity` (`acp`) with zero prior Antigravity sessions, preventing the project selector from appearing emptied while keeping engine session lists separate.

## [1.44.2] - 2026-12-13

### Changed
- Moved the new-chat welcome version readout (`components/NewSessionBrandHeader.tsx`, `components/ChatWindow.tsx`) to the bottom-right above the composer in a right-aligned vertical stack.
- Showed `agy` CLI version (`readAcpLocalCliStatus` via `/api/execution-engines/acp?localOnly=1`) when `Antigravity` (`acp`) is selected instead of Pi/Durable versions, so each engine displays its own CLI version.

## [1.44.1] - 2026-12-13

### Fixed
- Display the `Antigravity` icon and badge instead of `Pi Agent` in the composer context chip (`components/ChatWindow.tsx`, `components/PiWebBrand.tsx`) and browser tab settings preview (`components/BrowserTabSettings.tsx`) when switching to Antigravity (`acp`).
- Avoid HTTP 401 console errors and red `Model error` banners when switching to `Antigravity` prior to Google/API-key sign-in (`lib/execution-engines/acp-engine.ts`), keeping authentication enforcement at session launch.

## [1.44.0] - 2026-12-13

### Changed
- **将 Antigravity（ACP）正式整合进顶部 Agent 切换菜单与「设置 → 执行引擎」页面**：
  - 侧边栏引擎切换器 `components/ExecutionEngineSwitcher.tsx` 直接展示 **Pi Agent / Codex / Antigravity** 三引擎切换（移除顶部 `+` 旁独立 `ACP` 按钮，直接复用标准 `+` 新建、列表过滤、运行状态轮询与模型选择器）。
  - 核心执行引擎上下文与配置（`lib/execution-engine-context.ts`、`lib/execution-engine-settings.ts`、`lib/session-list.ts`、`app/api/sessions/route.ts`、`app/api/agent/running/route.ts`、`app/api/cwd/*`、`components/app-shell/useAppShellExecutionEngine.ts`）统一支持 `"pi" | "codex" | "acp"`，且各引擎会话列表完全独立隔离。
  - 「设置 → 执行引擎」（`components/ExecutionEngineSettings.tsx` 与 `components/AcpExecutionEngineSection.tsx`）将「默认执行引擎」下拉与 **Codex / Antigravity** 选项卡整合为一体，状态联动且布局紧凑。

## [1.43.1] - 2026-12-13

### Fixed
- **消除侧边栏「列表暂时无法刷新，已保留上次读取的会话。」等瞬断噪音提示，改为后台静默自动恢复**：
  - `components/SessionSidebar.tsx` 在已有会话列表缓存时不再把后台刷新瞬断写入 `setError` 弹出红色告警，而是通过指数退避定时重试并在服务恢复、标签页回到前台或网络 `online` 时自动拉取恢复；仅在冷启动空列表连续 3 次失败时才展示读取异常且继续后台自动重连。同时将 `handleNewAcpSession` 错误隔离至 `acpCreateError`（5 秒自动消退），避免误触发目录刷新提示。
  - `hooks/useAgentSession.ts` 与 `components/ChatWindow.tsx` 新增瞬态同步错误的后台指数退避自动重连，并对已渲染历史消息的短暂网络/重启抖动给予 20 秒后台自愈宽限期，不闪烁 `SessionOfflineErrorBanner`；同时收敛内部 Watchdog `concern` 诊断通知与 `useExtensionUiController.ts` 已结束交互请求的多余弹窗。
  - `lib/execution-engines/acp-engine.ts` 为一次性 CLI 探活与列表查询增加 5 秒超时保护与未认证状态 60 秒缓存，避免拖慢 `/api/sessions` 刷新。

## [1.43.0] - 2026-12-13

### Added
- **官方 Antigravity CLI（ACP）合规接入**：
  - 安装官方 Linux 原生 `agy` CLI（`1.5.30`）与官方 `@agentclientprotocol/sdk`（`2.15.0`），通过标准 `agy acp --stdio` 协议桥接（`lib/execution-engines/acp-engine.ts`、`lib/execution-engines/acp-projection.ts`、`lib/execution-engines/acp-settings.ts`、`lib/execution-engines/acp-session-id.ts`），支持独立命名空间 `acp:<sessionId>`、历史回放、模型切换、工作区边界校验与权限确认。
  - 提供独立设置面板 `components/AcpExecutionEngineSection.tsx`（集成在「设置 → 执行引擎」）与 `/api/execution-engines/acp`，支持官方 Google OAuth 两步授权登录（`agy acp --login`）、官方 `GEMINI_API_KEY`（`0600` 持久化存储，页面不回显）、权限策略与沙箱开关；启用的工作区侧边栏新增 `ACP` 快速新建入口与列表 `ACP` 徽标，且完全不影响现有 Pi / Codex 双引擎切换契约。

### Changed
- **Pi Agent SDK 与 Durable Sidecar 升级至 `1.10.0`**：
  - 全部 9 个 `@earendil-works/pi-*` 依赖包（`pi-ai`、`pi-agent-core`、`pi-coding-agent`、`pi-durable`、`pi-codemode`、`pi-mcp`、`pi-schema`、`pi-telemetry`、`pi-tui`）精确锁定更新至 `1.10.0`，通过 `check-sdk-baseline.cjs` 与完整 TypeScript 类型检查。

## [1.42.11] - 2026-12-13

### Fixed
- **消息末尾携带 `/swarm`（如 `安装到群晖30141 /swarm`）无法触发多代理协作**：
  - `lib/swarm-command.ts` 新增 `extractTrailingSwarmCommand()` 与围栏/反引号/路径边界校验，`isSwarmCommandText()` 与 `parseSwarmCommand()` 同时支持前置 `/swarm <目标>` 与尾部 `<目标> /swarm [flags]`，并跳过代码围栏、行内反引号、URL/路径（如 `/api/swarm`）与句中提问正文；`hooks/use-agent-session/runSessionSend.ts` 同步复用该识别。
- **模型泄露残缺 XML 伪工具调用标记（如 `<parameter name="bash">`）并提前结束时页面空白无提示**：
  - `lib/inline-thinking.ts`、`lib/message-display.ts`、`lib/enhancement-chat-bridge.ts`、`components/MessageView.tsx` 识别纯 `<parameter>` / `<invoke>` / `<function_calls>` / `<tool_call>` 残留（`noReplyReason: "leaked-tool-call"`），不再把隐形 XML 标签渲染成空白正文，而是明确提示模型因输出未生效工具标记而提前结束。

## [1.42.10] - 2026-12-13

### Fixed
- **未闭合 `<thinking>` 或无正文提前结束时页面空白无提示**（`lib/inline-thinking.ts`、`lib/message-display.ts`、`lib/enhancement-chat-bridge.ts`、`components/MessageView.tsx`）：
  - 在 `lib/inline-thinking.ts` 新增 `hasUnclosedInlineThinking()` 与共用扫描逻辑，精准识别首段未闭合 `<thinking>`/`<think>`/`<analysis>` 标签；
  - 在 `lib/message-display.ts` 新增 `getAssistantNoReplyReason()`，在已完成的助手回合未产出可见正文时区分 `unclosed-thinking`、`thinking-only`、`aborted`、`empty`；
  - `splitAssistantDisplayRuns()` 在末尾无 `public` 片段时自动补出状态提示行，不再把仅思考的终态消息默默吞进折叠过程分组；`MessageView` 统一使用紧凑琥珀色提示条告知原因（如未闭合 `<thinking>` 导致完整内容被折叠到上方过程/思考记录），并补齐中英双语 i18n 文案与回归单测。

## [1.42.9] - 2026-12-12

### Changed
- **会话交接（Thread Handoff）摘要质量重做，消除「已完成」被只读命令刷屏、「待办」把正文误判为任务**：
  - `lib/thread-handoff.ts` 新增 `isLowValueCommand()` 与只读探查命令清单：`cd`/`ls`/`cat`/`head`/`tail`/`grep`/`rg`/`find`/`echo`/`pwd`/`stat`/`md5sum`/`wc`/`du`/`df`/`env`/`ps`/`ss` 以及只读型 `git status|log|diff|show|branch|remote|rev-parse`、`docker ps|images|inspect|logs`、`curl -s` 等一律不再计入「已完成事项」，只有真正产生变更或验证结果的命令（`npm run build`、`node --test`、`git push` 等）才保留，从根本上解决 8 条名额被 `ls -la` 占满、真实成果被挤出的问题。
  - `extractSectionBullets()` 新增 `mode: "section" | "strict"` 双模式：「已完成」沿用段落收集，而「未完成待办」改用 strict 模式，只识别显式 `- [ ]`、`TODO:`、`待办：`、`未完成：`、`下一步：` 行内标记，不再把助手正文里随口提到「下一步 / push」的整段话抓成待办。
  - 新增 `ThreadHandoffOverrides` 与 `applyThreadHandoffOverrides()`：允许前端对提炼结果做删除覆盖，且覆盖后的条目仍受原有上限与去重约束。
- **交接弹窗支持逐条剔除噪声**（`components/SessionHandoffModal.tsx`、`SessionHandoffModal.module.css`）：
  - 「已完成 / 关键文件 / 未完成待办」三段不再只显示前 4 条，改为完整列出并支持逐条删除（`×` 按钮，带无障碍标签与禁用态），删除后的结果通过新增的可选 `overrides` 字段提交，后端在 `POST /api/sessions/[id]/handoff` 中据覆盖值重建交接提示词，保证用户编辑真正生效。
  - `overrides` 为向后兼容的可选参数，未提供时行为与旧版完全一致；Codex 会话、目录权限、模型白名单等既有约束不变。

### Added
- `lib/thread-handoff.test.mjs` 新增回归用例：断言只读探查命令不进「已完成」、真实产出命令保留、markdown 勾选项优先、正文里的「下一步 / 公开推送」不被误判为待办、显式未勾选任务仍保留。

## [1.42.8] - 2026-12-12

### Changed
- **顶栏会话标题改纯只读展示，「生成标题」移入 `⋮` 菜单，打开 `⋮` 保持会话列表开启**：
  - `useAppShellLayoutAndPanels.ts` 中 `handleMobileToolbarMoreToggle` 不再收起左侧会话列表，打开 `⋮` 菜单时保持原会话列表状态。
  - `AppShellToolbar.tsx` 将左上会话标题改为纯只读展示节点（取消点击触发自动重命名），同时将「生成标题」动作放入 `AppShellTopBar.tsx` 右侧 `⋮` 菜单中统一触发。

## [1.42.7] - 2026-12-12

### Changed
- **顶栏布局简化与直接显示会话标题**：
  - 取消原先按宽度动态折算隐藏顶栏按钮的逻辑，改为固定在右侧文件面板按钮左侧放置垂直三点菜单（`⋮`），统一收纳「任务与协作」「快照」「终端」「调试」「交接新会话」「分享只读链接」6 项次级功能。
  - `AppShellToolbar.tsx` 新增 `resolveTopbarSessionTitle()`，顶栏左上原「生成标题」位置直接显示当前会话标题（超长省略，点击仍可重新生成标题；无标题新会话回退显示「生成标题」）。
  - 归档 `ExtensionStatusBar.tsx` 中“收起侧栏后在底部状态条展示会话标题”的旧逻辑（`collapsed-sidebar-session-title` 标为已归档关闭），释放底部状态条完整显示原生状态。

### Fixed
- **会话导航面板背景与边界清晰度**：优化 `components/ChatMinimap.module.css`（`.preview`、`.toolbar`、`.turn`）为独立浮层卡片背景（`var(--ow-menu-bg)`）、全四周对比边框、圆角及阴影，彻底消除暗色模式下与正文融合混杂的问题。
- **只读分享页 `/share/[token]` 滚动与排版**：在 `components/SharedSessionView.module.css` 中放开分享视图根节点的页面滚动，避免被全局 `html, body { overflow: hidden }` 锁死；同时在 `components/SharedSessionView.tsx` 中将连续无正文的过程步骤折叠为紧凑的「执行过程」分组，区分用户卡片与正文 Markdown 排版以提升阅读体验。

## [1.42.6] - 2026-12-12

### Fixed
- **输入框已有文字时 `/` 无法打开斜杠命令菜单**：在 `components/chat-input/chat-input-helpers.tsx` 新增 `extractSlashQuery()` 与 `applySlashCommandToValue()`，并在 `components/ChatInput.tsx` 及 `components/chat-input/useChatInputCompletions.ts` 接入。除行首 `/`、`／` 外，在空格、标点或中文等非 ASCII 字符后输入 `/`（如 `你好 /swa`、`已有文字/`）也可唤起斜杠命令菜单，且选择命令仅替换末尾 `/query` 片段而保留前文；同时避免对 ASCII URL 或文件路径误触发。
- **`<analysis>` 内联推理标签原样泄漏到正文**：`lib/inline-thinking.ts` 在 `<thinking>`、`<think>` 基础上补充识别 `<analysis>`（含未闭合片段与代码块豁免），防止模型将推理分析标签直接裸露在正式回复文本中。

## [1.42.5] - 2026-12-12

### Added
- **Token 消耗金额展示与模型价格半个月自动同步**：
  - `lib/token-cost-pricing.ts` 新增模型单价归一化、大小写与前缀归一化匹配、`calculateTokenCostUsd()` 及内置/精选 2026 模型费率表，当持久化记录未保存费用或费用为 `0` 时自动按模型单价回算美元消耗（显式免费模型保持 `$0.00`）。
  - `lib/model-pricing-sync.ts` 与 `/api/usage/pricing` 新增每 15 天（半个月）一次的模型价格同步调度与按需刷新：从 `models.dev/api.json`、内置及精选费率更新 `models.json` 中缺失或为 `0` 的模型费率，同时保留手工自定义费率与免费标记，并经纯 Node 无 SDK 依赖的 `lib/pricing-catalog-store.ts` 持久化读取 `state/model-pricing-catalog.json`（避免 CJS Worker 误加载 ESM SDK）。
  - 顶部状态栏 `components/SessionUsageSummary.tsx`（`Token` 旁显示 `$` 金额及悬浮明细）与回合明细 `components/NativeTurnUsage.tsx` 全链路接入 `useUsagePricingRates()`，当历史消息或模型缺少原位费用时自动展示回算后的美元金额。

### Fixed
- **流式消息块偶发 `Cannot read properties of undefined (reading 'type')` 崩溃**：`lib/streaming-message.ts` 改为使用 `WeakMap` 槽位跟踪与 `sanitizeContentBlocks()` 压缩输出，彻底消除乱序 `contentIndex` 或 `snapshot` 中的空洞/`undefined` 块；同步为 `lib/inline-thinking.ts`、`lib/message-display.ts`、`components/MessageView.tsx`、`components/chat-window/chat-render-plans.ts`、`components/chat-window/useChatWindowSwarmAndStats.ts`、`hooks/use-agent-session/processAgentEvent.ts`、`lib/session-stats.ts`、`lib/native-turn-usage.ts` 及 `lib/native-model-speed.ts` 补充防御性空块过滤。

## [1.42.4] - 2026-12-11

### Fixed
- **Live Portal 预览打不开（10.0.0.2 拒绝连接）**：根因是本应用对页面统一发送 `Content-Security-Policy: frame-ancestors 'self'` 与 `X-Frame-Options: SAMEORIGIN`，而 Live Portal 画布用 `<iframe>` 嵌入的是**同机另一个端口**（:30141 页面嵌入 :30140），端口不同即跨源，浏览器据此拒绝加载。`lib/frame-ancestors.ts` 新增 `sameHostFrameAncestorSources()`，按请求 Host 生成 `http://<host>:*` 与 `https://<host>:*`，把放行范围严格限制在同一台机器；`proxy.ts` 在页面响应上应用它。新增 `PI_WEB_FRAME_ANCESTORS_SAME_HOST=0` 可回到仅 `'self'` 的严格基线。
- **设置页「学习」分区未接线**：`components/LearningSettings.tsx`（自动复盘 / 经验记录 / 技能采纳 UI）与 `app/api/learning` 后端均已完整实现，但设置面板从未引用该组件，用户无从进入。现已在 `settings-navigation` 注册 `learning` 分区，并在设置面板 Agent 分组下接入该分区（含图标与三语言标签）。

## [1.42.3] - 2026-12-11

### Changed
- **输入框引擎标识改用原生品牌小 logo 并与设置页面对齐**：`components/ChatWindow.tsx` 新会话上下文胶囊不再使用 `⌘` 字符图标，改为原生矢量 `PiWebBrandIcon`（Pi / Codex 自动切换），尺寸 11px、颜色继承、垂直居中；`app/composer.css` 的胶囊同步去掉等宽字体并收紧间距，视觉上与设置页左栏的品牌行保持一致，去掉了多余的符号提示。

## [1.42.2] - 2026-12-11

### Changed
- **阶段性正文与工具调用合并为同一视觉分组（对齐 Codex CLI）**：`components/chat-window/chat-render-plans.ts` 中只有该轮最终回答独立成条，其余中间 commentary 一律并入紧随其后的工具折叠组；`ProcessDetailsGroup` 新增 `commentary` 插槽，在折叠摘要上方渲染带 `•` 圆点的正文段落，并且不再重复模型标题行。原来"一段正文 + 一个工具组"被拆成两个视觉块的问题随之消失。

### Fixed
- **ESC 停止任务防误触**：`components/ChatInput.tsx` 的 Escape 停止改为两段式确认。第一次按下只在 2.5 秒内"预备停止"，第二次按下才真正中止；超时、任务结束或离开运行态会自动解除预备状态。既消除了误按即中断的风险，也保留了键盘快捷键。

## [1.42.1] - 2026-12-11

### Upgraded
- **Pi Agent / Pi Durable SDK `1.9.0` → `1.9.1`**：全部 10 个 `@earendil-works/*` 运行时依赖同步升级；`check-sdk-baseline` 校验通过，Durable Sidecar 健康上报 `durableVersion: 1.9.1`。

### Fixed
- **阶段性正文不再被折叠（对齐 Codex CLI 输出）**：`components/chat-window/chat-render-plans.ts` 的 `shouldKeepIntermediatePublicRun()` 恒为真，所有公开 commentary 一律外露；中间步骤采用 `•` 圆点排版并隐藏重复模型标题行（`MessageView` 新增 `hideRepeatedHeader`），仅思考块与工具调用进入 `ProcessDetailsGroup` 折叠。
- **修复「1 条注释」残留与引用未发送**：`components/NativeQuoteAnnotations.tsx` 此前仅挂载旧 `window.__PI_ENH_*` 全局桥，而 `ChatInput` 已迁移到 `registerNativeAnnotationBridge`，导致注释计数恒为 0、`prepareNativeAnnotationSubmission()` 恒返回 `null`。现已注册原生桥并同步派发提交状态事件，纯注释与「文字+注释」消息在空闲与排队发送下均能正确带出并在成功后清空。
- **修复已提交消息幽灵「发送待确认」**：带已上传文件附件（`composerRecovery.files`）的排队消息在服务端回 `committed` 后仍被 `certifyDeliveredPromptCapacity` 与 `piOriginalMatchesMessage` 硬性判否，因而降级为 `uncertain` 并永久滞留。新增只读 `verifyCommittedSubmissionOriginal()`，在不改动容量槽位核算的前提下，经服务端 JSONL 落盘核验后安全释放备份，并接入事件流与轮询两条路径。
- **排队消息编辑后原位回插**：新增 `lib/composer-queue-client.ts` 的 `rememberQueueEditSlot()` / `applyQueueEditReinsert()`。召回单条排队消息时记录其在所属执行类（steer / follow-up）中的槽位、前后邻居与是否为队尾（仅存不透明 token 与文本预览，不存图片）；重新入队后通过既有原子 `reorder_queued_message` RPC 移回原邻居之前。队尾项无需 reorder（入队即复原位）；邻居消失或新 token 有歧义时安全放弃，绝不猜测位置。

### Removed
- **清理部署目录遗留的陈旧测试资产**：归档 93 个已退役的 `tests/*.pw.*` 规范与 7 个引用 `playwright` 的陈旧 `.test.mjs`（`components/NativeTurnDuration.test.mjs`、`lib/urgent-*.test.mjs`），并修正 `hooks/useAgentSession.task897.test.mjs`、`lib/urgent-cross-session.test.mjs` 使其对齐 v1.42.0 重构后的真实所有者。`pw-tier` 对账门禁恢复 9/9。

## [1.42.0] - 2026-12-11

### Changed & Removed
- **Phase 4 彻底清零全部 13 个 `lib/native-*-engine.ts` 与 `lib/native-chat-view/`（净删 17 个文件、7,713 行代码；v1.38.0 → v1.42.0 四阶段累计净删 79 个文件、25,000+ 行）**：
  - **设置/维护与 `lib/native-chat-view/` 清零**：将 `checkPiAgentUpdate` / `getPiAgentUpdateState` 抽入 `lib/pi-agent-update.ts`，归档日期/路径辅助抽入 `lib/settings-archive-helpers.ts`，Subagent 调度远端状态抽入 `lib/subagent-dispatch-state.ts`，插件注册目录与偏好控制收敛至 `lib/enhancement-preferences-store.ts`；彻底删除 `lib/native-chat-view/`（5 文件）、`lib/native-chat-view-engine.ts`、`lib/native-settings-panels-engine.ts` 与 `lib/native-plugin-registry-engine.ts`。
  - **批量删除、项目状态与基础存储/通知收口**：将纯多选/Shift 区间选/持久化批删状态机收敛至 `lib/session-batch-store.ts`，项目状态聚合与 `getPendingAskUserRequests` 收敛至 `lib/project-status-store.ts`，`safeSetLocalStorage` 与通知/Toast 适配收敛至 `lib/native-storage.ts`；彻底删除 `lib/native-batch-delete-engine.ts`、`lib/native-project-status-engine.ts` 与 `lib/native-core-ui-engine.ts`。
  - **7 个侧边栏大引擎拆解为纯 `lib/sidebar/*` 模块**：将剩余 7 个侧边栏引擎剥离旧 DOM 扫描/行补丁死代码并拆分为 `lib/sidebar/{archive-idb,archive-pin-state,session-model-cache,session-groups,session-actions,session-helpers,session-metadata}.ts`（7,187 行 → 5,005 行），由 `lib/sidebar-decorations-store.ts` 直连消费；全部 13 个 `lib/native-*-engine.ts` 清零，同步更新 `package.json` 与 `scripts/qa/manifest.json` 测试清单。

## [1.41.0] - 2026-12-10

### Changed & Removed
- **Phase 3 双轨清债终极清零（删除 `lib/enhancements-runtime/`、`PiWebEnhancementsRuntime` 与 `window.fetch` 全局猴补）**：
  - **彻底消灭 `window.fetch` 全局猴补与增强运行时引导壳**：新增 `lib/native-api-cache.ts`（显式封装 `/api/models/enabled`、`/api/auth/providers`、`invalidateModelsCache()` 与 `clearSessionCache()`）、`lib/uuid-route-self-heal.ts` 与轻量 `components/NativeClientBootstrap.tsx`（48 行），替换 `app/page.tsx` 中的 `<PiWebEnhancementsRuntime>`；全面摘除 `HEAD /api/enhancement-state` 探针、`window.__PI_WEB_ENHANCEMENTS_LOADED__` 与生产代码中一切 `window.fetch =` 全局劫持，浏览器内 `window.fetch` 恢复原生 `[native code]`。
  - **迁移剩余生产 `__PI_ENH_*` 桥接调用**：迁移 `processAgentEvent.ts`、`useSessionTreeActions.ts`、`useSessionModelsAndTools.ts`、`AppShell.tsx`、`CodexArchivedPanel.tsx`、`EnhancementsSettingsTab.tsx`、`QuoteSelectionToolbar.tsx`、`NativeQuoteAnnotations.tsx`、`settings-tab-prefetch.ts`、`session-sync-client.ts` 直连原生模块，并清理保留的 13 个 `lib/native-*-engine.ts` 中的死全局安装桩。
  - **删除退役目录、零引用引擎与孤立旧测试**：整目录删除 `lib/enhancements-runtime/`、删除 `components/PiWebEnhancementsRuntime.tsx`、`lib/enhancement-state-bootstrap.ts`、4 个零引用旧引擎（`native-session-cache-engine.ts`、`native-history-order-engine.ts`、`native-composer-workflow-engine.ts`、`native-session-search-engine.ts`）、`enhancements/lazy-assets.js` 及 21 个孤立旧测试，就地迁移 20 个行为守卫测试至纯原生模块并同步精简 `package.json` 测试脚本与 `scripts/qa/manifest.json`。

## [1.40.0] - 2026-12-10

### Changed & Removed
- **Phase 2 核心桥接全面原生化（删除 21 个旧文件，净删 3,013 行代码）**：
  - **Settings UI 全面原生 React 化**：新增 `EnhancementsSettingsTab`、`PiArchivedSessionsTab`、`UsageDashboardTab` 三个原生 React 设置标签页直连原生 Store 与 `/api/usage/ledger`，彻底移除 `IsolatedSettingsHost`、`enhancements/pi-usage-panel.js`、`usage-panel-*.js` 静态资产、`native-settings-ui-engine.ts` 与 `native-enhancements-panel-helpers.ts`。
  - **Plugin Registry & Sidebar 数据层原生化**：新增 `lib/enhancement-preferences-store.ts`、`lib/sidebar-decorations-store.ts`、`lib/project-status-store.ts` 与对应 `hooks/useSidebarDecorations` / `hooks/useProjectStatus`，迁移 `SessionSidebar`、`SessionSearch`、`SessionModelLabel`、`SessionRowMenu`、`FileViewer`、`AppShell`、`QuoteSelectionToolbar` 直连原生数据源，删除 673 行 `lib/enhancement-sidebar-bridge.ts`。
  - **Composer / Minimap / Excel / Runtime 收口**：新增 `lib/optional-assets.ts` 按需加载 `xlsx-engine`（绝不打入首屏 bundle），迁移 `ExcelSheetPreview`、`ChatInput`、`NativeComposerModeControls`、`ChatMinimap`、`session-row-menu-actions` 与删除未封存检查直连原生逻辑；删除 `settings-bridge.ts`、`registry-and-sidebar.ts`、`composer-and-chat.ts`、`optional-assets.ts` 与 `native-quick-actions-engine.ts`，`lib/enhancements-runtime/` 仅保留 `core-lifecycle.ts` 与 `session-and-cache.ts`。
## [1.39.0] - 2026-12-10

### Removed & Improved
- **Phase 1 双轨清债与减重（净删 36 个文件、净删 6,492 行代码）**：
  - **旧增强占位与构建脚手架彻底退场**：删除已退役的 `enhancements/modules/01..08.js`、`enhancements/agent-web-enhancements.js`、`public/agent-web-enhancements.js`、`public/agent-web-enhancement-loader.js`、`freeze-budget.json`、旧构建/冻结脚本及 13 个孤立单测；收敛为轻量 `scripts/build-static-assets.cjs`（仅保留图标雪碧图、设置目录生成及 `xlsx-engine`/`usage-panel` 构建哈希）与极简 `enhancements/modules/manifest.json`。
  - **消除启动/强刷 404 隐患**：移除 `lib/native-app-maintenance.ts`、`lib/native-settings-panels-engine.ts`、`public/offline.html`、`public/clean-cache.html` 对已删 `/agent-web-enhancements.js` 与 `/agent-web-enhancement-loader.js` 的预抓和探测请求。
  - **旧图片编辑器退场与 Composer/Chat 死监听器清理**：删除 `enhancements/assets/image-editor.js`（1,822 行）与旧构建产物，历史图片与标注 100% 收口至原生 `NativeReadonlyImageGallery` + `NativeImageAnnotationEditor`；移除 `lib/enhancements-runtime/composer-and-chat.ts` 中 `initChatObserver`、`initSidebarObserverController` 两个冗余 `MutationObserver`、400ms 秒表轮询、`ALL_SYNC_STEPS` 死 DOM 扫描及无用 `window.__PI_ENH_*` 死桩，并将 `.markdown-body ol` 规则迁入 `app/composer.css`。
  - **内核注册表/生命周期/UI 引擎精简**：删除 `registry-and-sidebar.ts`、`core-lifecycle.ts`、`native-core-ui-engine.ts`、`index.ts` 中已被原生接管的旧通知扫描、全局 Escape 监听、死内核健康状态与 1500ms 更新定时器，确保 `settings-bridge.ts` 直接读取原生插件目录。
## [1.38.0] - 2026-12-10

### Added & Improved
- **AMP Thread Handoff（会话一键无缝交接）**：新增 `lib/thread-handoff.ts`、`POST /api/sessions/[id]/handoff`、`SessionHandoffModal` 及 `/handoff` 斜杠命令，支持从当前分支提炼结构化上下文交接包创建新会话，保留来源回链并兼容一键自动发送。
- **AMP 轻量只读会话分享（`/share` + `/share/[token]`）**：新增 `lib/session-share-store.ts`、`app/api/share/*`、`app/share/[token]/page.tsx` 与 `SharedSessionView`，创建时自动脱敏 API Key / Token / Cookie / 私钥等凭据，免登录只读阅览、支持有效期（24h/7d/永久）与主动撤销。
- **AMP Live Portals（运行端口自动探测 + 画布内嵌预览）**：新增 `lib/portal-detector.ts`、`POST /api/portals/probe`（严格限制仅探测回环与 RFC1918 私网防 SSRF，800ms 超时）与 `PortalPreviewBar`，自动将回环地址重写为访问主机名并在画布或新标签打开预览。
- **AMP / PR 级 Diff 行级批注审查**：升级 `GitMultiDiffModal` 与 `lib/diff-annotations.ts`，支持代码行悬停/点击添加、编辑、删除批注（兼容中文 IME），一键组装文件路径+行号+代码片段+意见回流聊天。
- **发送键/停止键全状态恒定尺寸与商业化美化**：统一锁定 `28px × 28px` 正圆与 `15px × 15px` `ComposerSendArrowIcon`，删除 `--continue` 图标缩小覆写与按下缩放跳变，精调深浅主题对比度与微交互。
- **首页防 BFCache / 跨标签版本同步**：为 `/`、`/login`、`/share/*` 补齐 `no-store` 响应头，新增 `lib/runtime-version-sync.ts` 与 `VersionStaleBanner` 跨标签及 `pageshow` 校验版本过期提醒。
- **过程卡片 `technical-` 紧凑态与扩展告警降噪**：过程组内隐藏重复模型头与中间单步 tokens 胶囊；修复 `nas-command-guard` 对 `https?://` URL 误拦截并移除 `ctx.ui.notify` 错误弹窗；新增 `lib/notice-classifier.ts` 降噪扩展内部运行态告警。
## [1.37.9] - 2026-12-10

### Improved
- **精修侧边栏未读完成态蓝点尺寸与去晕视觉（`app/globals.css`、`components/session-sidebar/SessionSidebarPrimitives.tsx`）**：
  - 将 `.pi-unread-session-dot` 从 `8px` 精调为 `6px × 6px` 实心纯蓝圆点（浅色主题 `#2563eb`、深色主题 `#3b82f6`），与旁侧元信息文字字高比例更加协调；
  - 彻底移除 `.pi-unread-session-indicator` 半透明圆形底衬（`background: transparent`）及 `box-shadow` 淡蓝外晕，项目下拉未读圆点同步保持 `6px` 纯色无晕风格。

## [1.37.8] - 2026-12-10

### Fixed & Improved
- **上游异常重试期间禁止自动发出队列后续消息（`lib/rpc/rpc-command-handler.ts`、`components/ChatInput.tsx`）**：
  - 服务端新增 `ensureQueueRetryErrorGuard` 拦截重试期与最近错误态的 `followUpQueue.drain()`（允许手动点击「引导」移入 `steeringQueue`）；前端在 `retryInfo` 激活时对 `Enter` 与 `Ctrl/Cmd+Enter` 统一入队，不再误发送或提前 drain。
- **根治撤回编辑幽灵重复任务与消除队列编辑/删除/发送零跳动（`lib/queue-recall-client.ts`、`hooks/useComposerQueueBridge.ts`、`components/ComposerQueue.tsx`、`components/ChatInput.tsx`、`components/chat-input/ChatInputLazyControls.tsx`、`app/composer.css`）**：
  - 新增会话级有界撤回/删除墓碑（`markQueueIdentityRecalled` / `isQueueIdentityRecalled`），防止撤回（含带图消息）期间因 SSE 快照先到或草稿持久化受限导致已撤回项复活；
  - 挂载时预加载 `ComposerQueue` chunk、保持 `pending → backup → authoritative` 统一 React `key`、固定队列行高 `35px` 并使用 `preventScroll: true` 聚焦，消除视觉抖动。
- **去掉输入框排队占位词并找回自动撑高 4–5 行与锁定常亮白色短横（`components/ChatInput.tsx`、`components/chat-input/chat-input-helpers.tsx`、`app/composer.css`）**：
  - 移除流式排队状态下的“立即引导 / 排队后续消息... (排队 N)”占位提示词；
  - 对自动撑高上限使用 `Math.ceil` 避免 4–5 行亚像素触发提前滚动，并修复 `.chat-composer-height-locked .chat-composer-resizer-line` 缺失 `opacity: 1` 导致失焦隐藏的问题。
- **修复浏览器标签页 Favicon 动态状态失效与重做侧边栏未读蓝点样式（`lib/tab-favicon.ts`、`hooks/useTabFavicon.ts`、`lib/tab-status.ts`、`components/SessionSidebar.tsx`、`components/session-sidebar/SessionSidebarPrimitives.tsx`、`app/globals.css`）**：
  - 为 7 态 SVG Favicon 补充显式尺寸、先设 `type`/`sizes` 再设 `href`、引入 `MutationObserver` 防止 Next.js metadata 覆写并支持 Safari Canvas PNG 回退；拆分 `mountTabFavicon` 与会话订阅 effect，补齐 `catalog` 与 `piSelection` 同步；
  - 去掉双圈靶心，改为 8px 饱满亮蓝实心圆点（浅色 `#2f80ed` / 深色 `#3b82f6`）搭配柔和微光与克制半透明底衬。
- **Token 生成速度改为整轮加权平均并支持多步骤运行中实时可见（`lib/native-model-speed.ts`、`lib/session-context.ts`、`lib/types.ts`、`hooks/use-agent-session/processAgentEvent.ts`、`hooks/use-agent-session/session-types-and-utils.ts`、`components/chat-window/useChatWindowSwarmAndStats.ts`、`components/ChatWindow.tsx`、`components/MessageView.tsx`）**：
  - 整轮按 `∑有效输出 tokens ÷ ∑有效模型生成耗时` 计算加权平均速度并剔除工具执行/重试耗时；
  - 运行流式与多工具执行期间在消息头或底部状态栏实时展示累计加权速度，完成后定格为整轮加权平均速度。

## [1.37.7] - 2026-12-10

### Fixed & Improved
- **订阅服务列表中已登录项保留展示并标注「已登录」（`components/models-config/AddProviderPicker.tsx`）**：
  - 移除 `AddProviderPicker` 对已登录 OAuth 订阅服务的隐藏过滤，已登录订阅保留在列表原位并展示绿色「已登录」状态徽标，点击可直接进入该订阅详情。
- **输入框顶部高度调节横条支持悬停与触摸自动显现并恢复两档配色（`components/ChatInput.tsx`、`app/composer.css`）**：
  - 鼠标悬停输入框、聚焦或触摸输入框时自动平滑显示顶部调节横条；未固定高度时呈柔和灰色，高度固定（锁定）后呈纯净白色（浅色主题高对比主色），一眼可辨。
- **修复多代理协作（`SwarmPanel`）弹窗打开后按 `ESC` 无法关闭（`components/SwarmPanel.tsx`）**：
  - 打开非内联 `SwarmPanel` 时通过 `focusModalPanel` 接管焦点，并改用 capture 阶段 `listenForStackedDialogEscape` 优先处理 `Escape`（依次关闭二级确认/预览框，再关闭主弹窗），避免被后台聊天框拦截或误停任务。
- **修复 `/swarm` 与 `/Swarm` 斜杠指令失效问题（`lib/swarm-command.ts`、`lib/rpc/rpc-command-handler.ts`、`components/chat-input/chat-input-helpers.tsx`、`components/chat-window/useChatWindowSwarmAndStats.ts`）**：
  - 前后端指令匹配与斜杠菜单回车提交均支持大小写不敏感（如 `/Swarm`、`/SWARM`）；
  - 纯 `/swarm` 立即打开多代理协作面板并展开新建区；流式运行、空白新会话或 Codex 模式下执行 `/swarm <目标>` 直接调用 `/api/swarm` 创建启动并自动弹出协作面板，不再滞留队列无反应。

## [1.37.6] - 2026-12-10

### Improved
- **排队消息改为按身份增量同步与本地图片无缝承接，杜绝新消息入队导致已有队列图片闪烁重载（`hooks/useComposerQueueBridge.ts`、`components/ComposerQueue.tsx`）**：
  - 在 `useComposerQueueBridge` 中为 `signature` 变化过渡期增加基于唯一 `token` / `requestId` 的会话级只读图片保持（`resolveStableRowImages`），不再在新增队列消息瞬间把已有旧项的图片清空重挂；
  - 队列详情读取改为严格增量模式：已有项直接命中 `detailCache` 零重复请求；本端刚发出的带图消息在服务端确认入队且 `imageCount` 一致时，直接以本地已知图片写入 `detailCache`，避免二次下载同一张图片；
  - 打通 `pending → backup → authoritative entry` 三阶段的稳定 `requestId` 身份键，防止同一条消息入队确认过程中因 React `key` 变更导致 DOM 与缩略图卸载重建，同时保留写操作对权威 `signature` 的严格校验边界。

## [1.37.5] - 2026-12-10

### Improved
- **输入框图片添加进度改为灰蒙版 + 白色圆环闭环动效（`components/chat-input/ChatInputBanners.tsx`、`components/chat-input/runChatInputFileOps.ts`、`components/ChatInput.tsx`、`app/composer.css`）**：
  - 移除添加图片时输入框上方突兀的“图片处理中…”文字横幅，改为在图片加入瞬间立刻展示缩略图，并覆盖去饱和度灰暗半透明蒙版与居中白色 SVG 进度圆环；
  - 随图片解码/压缩实时推进圆环进度，处理完成后圆环顺时针走完最后一段形成完整闭环，再平滑淡出蒙版并还原图片正常原色（不阻塞发送）；
- **优化输入框图片小图标视觉状态区分（`components/chat-input/ChatInputComposerActionsBar.tsx`、`app/composer.css`）**：
  - 为图片附件按钮新增 `data-has-images` 状态（含正在加载与已附加图片）：深色主题下有图片时呈现纯白 `#ffffff`、无图片时呈现柔和灰色 `rgba(255, 255, 255, 0.46)`，浅色主题同步保持高对比与柔和灰区分。

## [1.37.4] - 2026-12-10

### Fixed & Hardened
- **修复 `OmpCapabilitiesSection` 在不完整/Mock API 响应下导致的设置弹窗崩溃（`components/settings/OmpCapabilitiesSection.tsx`、`components/SettingsPanel.test.mjs`）**：
  - 新增并导出 `isRedactedOmpFeaturesConfig()` 运行时结构体守卫，校验 `/api/omp-features` 返回的 `magicKeywords`、`gitSplitCommit`、`resilience`（含 `fallbackChains`、`credentialPools`）、`hashlineEdit`、`subagentSchema`、`ttsr`（含 `customRules` 数组）、`watchdog`、`stagedEdits`、`virtualUris` 字段完整性，彻底杜绝遇到 `{ config: {} }` 等空对象或异常响应时渲染崩溃并卸载整个 `<SettingsPanel>`（同步修复 `settings-shortcut-focus.pw.mjs` 失败）。
- **消除 `ChatInput` 粘贴与撤销异步 `rAF` 光标覆盖竞态（`components/chat-input/runChatInputPaste.ts`、`components/chat-input/useChatInputUndoAndEffects.ts`、`components/ChatInput.tsx`）**：
  - 当 `execCommand("insertText")` 已同步更新 DOM 值时直接同步校准光标位置；当走受控 `setValue` 回退或 `Ctrl+Z` / `Ctrl+Y` 撤销重做时，通过 `pendingSelectionRef` + `useLayoutEffect` 在 React 同帧 commit 后立即恢复光标与高度，不再挂起跨越动画帧的延迟 `requestAnimationFrame`，彻底消除连续输入或自动化填充时的内容错乱（根治 `native-composer-rich-paste.pw.mjs` 偶发超时）。
- **根治 Nightly Playwright 全量 Tier-2 不可移植路径与稳定性缺陷，并新增永久静态门禁（12 个 `tests/*.pw.mjs`、`scripts/run-pw-tier.mjs`、`scripts/run-pw-tier.test.mjs`）**：
  - 消除所有硬编码容器路径（`/workspace/agent-web-plus/...`）、不可写或不存在的宿主机目录（`/workspace/work/...` 与个人主目录绝对路径）以及未创建的仓库 `tmp/` 与越界 `../qa`、`../acceptance` 目录写入，统一改为 `os.tmpdir()`、工程根路径与环境变量覆盖，并在结束后自动清理临时目录；同时在 `tests/interaction-resize.pw.mjs` 重载后增加手柄就绪与双帧布局稳定等待；
  - 在 `scripts/run-pw-tier.mjs` 的 `validateManifest()` 中新增 `validatePortableSpecPaths()` 静态校验（随 `npm run test:pw:check-manifest` 在 `CI Gate` 与 `Nightly Playwright Regression` 双工作流强拦截），从源头杜绝后续提交引入不可移植测试路径。

## [1.37.3] - 2026-12-10

### Fixed & Improved
- **补齐全部内置 Provider 官方/统一风格矢量 Logo 并修复暗浅色对比度缺陷（`public/provider-icons.svg`、`components/ProviderIcon.tsx`、`lib/model-brand.ts`、`components/ModelLogo.tsx`）**：
  - 在 `provider-icons.svg` 与 `ProviderIcon` 中补齐 `Google AI Ultra plan`（Google 官方彩色图标）、`Meta`（Meta 官方填充徽标）、`Baseten`（LobeHub MIT 矢量标记）、`Radius` 与 `TypeSafe`（同风格几何单色矢量标记），并补充 `azure`、`qwen-token-plan*` 4 项变体的映射与大小写兜底查询；
  - 将 `kimi` 符号中的硬编码 `fill="#fff"` 改为 `fill="currentColor"`，并让 `ProviderIcon` 始终设置 `fill="currentColor"` 以修复 `AWS`、`Cerebras`、`Kimi` 在暗黑或浅色主题下发黑/发白失真的问题，同时同步更新 `ModelLogo` 与 `model-brand` 映射。
- **精修 Provider 选择弹窗、详情头部与中文文案统一性（`components/models-config/AddProviderPicker.tsx`、`components/models-config/ProviderAuthDetails.tsx`）**：
  - 将 `Google AI Ultra plan` 卡片副标题收敛为单行等宽数字 `Official · 2026-12-09–2027-01-09`（禁用换行，避免尾部 `09` 孤立折行），支持按 Provider ID 搜索 OAuth 服务，并统一 10px 卡片圆角；
  - 在 OAuth / API Key 详情顶部补充 18px Provider 图标与分类徽标，中文化 OAuth 粘贴提示、设备码超时与 API Key 输入说明，并将保存按钮样式统一为 30px / 9px 圆角。

## [1.37.2] - 2026-12-10

### Improved
- **为 `Google AI Ultra plan` 卡片补充官方通道与试点周期小字英文说明（`components/models-config/AddProviderPicker.tsx`）**：
  - 在「设置 → 模型 → + 添加」订阅服务卡片中，为 `google-ai-ultra` 将副标题由通用 `OAuth` 细化为 `Official OAuth · 2026-12-09–2027-01-09`，悬停提示完整英文说明 `Official Google AI Ultra OAuth channel (30-day pilot: 2026-12-09 – 2027-01-09)`；并合入 `v1.37.1` OAuth / API Key 登录后状态与模型列表自动刷新修复，作为完整正式 Release 推送。

## [1.37.1] - 2026-12-10

### Fixed
- **修复「设置 → 模型」OAuth / API Key 连接成功后未自动刷新状态的问题（`lib/native-session-cache-engine.ts`、`lib/settings-tab-prefetch.ts`、`components/ModelsConfig.tsx`、`components/models-config/ModelsProviderDropdown.tsx`、`app/api/auth/login/[provider]/route.ts`、`app/api/auth/logout/[provider]/route.ts`、`app/api/auth/api-key/[provider]/route.ts`）**：
  - `handleModelsFastCacheGet` 现在识别 `cache: "no-store"` / `"reload"`，绕过过期的内存与 `localStorage` 快照及请求合并队列，拉取最新数据并原地回写缓存；同步在非 `GET` 的 `/api/auth/{login,logout,api-key}`、`/api/models-config`、`/api/models/refresh` 请求时主动清空快速缓存；
  - `settings-tab-prefetch` 失效时联动清理前端模型快速缓存，并在 `bypassCache: true` 时显式附带 `{ cache: "no-store" }`；
  - `ModelsConfig.refreshAuthProviders` 在刷新 Provider 登录态时同步失效 `/api/auth/providers` 与 `/api/models/enabled` 并触发 `enabledModels.refresh()`，使「连接成功。」后立即更新顶部状态指示与下方可用模型开关列表；
  - `ModelsProviderDropdown` 从 `+ 添加` 选中未连接 Provider 时立即显示完整名称与图标（不再显示空占位文本）；
  - 服务端 OAuth `login/[provider]` 在推送 SSE `{ type: "success" }` 前确保 `loginOptions.flush()` 落盘并同步清理 `invalidateModelRuntimeCache()` 与 `invalidateAuthProvidersCache()`。

## [1.37.0] - 2026-12-10

### Added & Improved
- **当前会话内 `Ctrl+F`（`⌘F`）即时搜索与长历史定位（`components/chat-window/ChatSessionFindBar.tsx`、`lib/chat-session-find.ts`、`components/ChatWindow.tsx`、`lib/session-search.ts`、`app/api/sessions/search/route.ts`）**：
  - 在对话画布内按下 `Ctrl+F`（macOS `⌘F`）或从移动端顶栏更多菜单点击「搜索当前会话」，直接弹出轻量级悬浮搜索条，实时统计匹配总条数并支持 `Enter` / `Shift+Enter` / `F3` / 上下箭头逐条跳转与 `Esc` 关闭；
  - 将跨会话侧栏搜索快捷键规范调整为 `Ctrl+Shift+F`（仅当焦点在侧栏内部或空会话欢迎页时 `Ctrl+F` 仍唤起侧栏搜索），不与会话内查找冲突；
  - 基于浏览器原生 CSS Custom Highlight API（`::highlight(awp-find-match)` / `::highlight(awp-find-active)`）实现零 DOM 破坏的多段文本高亮，并通过 `GET /api/sessions/search?sessionId=...` 自动检索尚未拉取的更早历史回合，按需自动分页加载定位并滚动聚焦。
- **全站滚动条粗细统一与聊天滚动条右侧贴边优化（`app/globals.css`、`app/settings.css`、`app/enhancements.css`、`components/ChatMinimap.tsx`、`components/ChatMinimap.module.css`）**：
  - 定义统一全局滚动条尺度 `--ow-scrollbar-size: 8px`（配合 `1.5px` 透明内嵌边框形成视觉 5px 极细圆角滑块；触控端为 `6px` / `1px`），统一对话区、侧栏会话列表、设置面板、模型/Provider 下拉、右栏 Minimap 预览与上下文菜单的滚动条粗细；
  - 将桌面端 `ChatMinimap` 改造为贴近右上边缘的绝对定位悬浮停靠层（`right: 10px`），解除原 flex 占位对聊天主滚动条的向内挤压，使聊天滚动条贴齐容器最右侧并与左侧悬浮 Minimap 导轨流畅协作。

## [1.36.0] - 2026-12-10

### Improved & Polished
- **商业化界面视觉与字体排版系统升级（借鉴 Open WebUI 交互与细节工艺）**：
  - 随包内置离线可用 SIL OFL 1.1 **Inter Variable**（`public/fonts/InterVariable-*.woff2`）并通过 `next/font/local` 首屏预加载，建立 `--font-sans` 标准栈（`Inter` + Apple/Windows/CJK 清晰回退序列），在 `html, body` 开启 `font-optical-sizing: auto`、`font-feature-settings: "cv02", "cv03", "cv04", "cv11"` 与 `text-rendering: optimizeLegibility`；
  - 将项目切换器触发器、模型筛选框及各类数量徽标从 `var(--font-mono)` 切换为 `--font-sans` + `tabular-nums`，`var(--font-mono)` 回归代码、模型 ID、路径与快捷键专用。
- **侧栏项目文件夹切换器改用精致眼睛图标并精修菜单结构（`components/session-sidebar/SessionSidebarProjectDropdown.tsx`、`SessionSidebar.tsx`、`SessionSidebarWorktreeSwitcher.tsx`、`app/sidebar-menu.css`）**：
  - 将项目下拉菜单中宽大占位的 `"隐藏"` / `"恢复"` 文字按钮替换为轻量化 14px 闭眼 / 睁眼 SVG 图标按钮，保留完整 `aria-label` 与 `title` 悬停提示；桌面端默认低存在感并在行悬停/聚焦时浮现，移动端保留清晰触控热区；
  - 项目切换器触发器补充文件夹前缀图标与旋转 chevron，行间去除硬割线改为圆角悬停胶囊与平滑过渡，同步统一 Worktree 切换器弹层风格。
- **修复 Chromium / Windows 原生箭头滚动条问题并统一按钮、下拉与浮层菜单质感（`app/globals.css`、`app/settings.css`、`app/composer.css`、`app/enhancements.css`、`components/ComposerQueue.css`、`components/ModelSelector.tsx`）**：
  - 将干扰 `::-webkit-scrollbar` 渲染的 `scrollbar-width: thin` 收敛至 `@supports not selector(::-webkit-scrollbar)`，确保 Chromium 下设置弹窗、Provider 下拉、模型列表、思考档位与上下文菜单全链路呈现透明轨道 + 6px 圆角极细滚动条，并为列表右侧留白避免计数徽标被遮挡；
  - 统一 `.custom-models-tool-btn` 与 `.config-button-small` 的 30px 高度、9px 圆角、边框与按压微反馈，同步优化 `.pi-enh-menu`、`.thinking-selector-menu`、`.chat-composer-card`、`.config-entity-picker-*` 与 `.enabled-models-*` 的圆角、内高光阴影、聚焦环与交互过渡。

## [1.35.1] - 2026-12-10

### Fixed & Improved
- **模型下拉菜单与状态横幅直接展示全部「失配条目」明细（`components/enabled-models-helpers.ts`、`components/models-config/ModelsProviderDropdown.tsx`、`components/EnabledModelsSection.tsx`、`app/settings.css`）**：
  - 在「模型」顶部的 Provider 下拉选择器末尾新增「失配条目」区块，直接列出每一条匹配不到模型的 `enabledModels` 模式（如 `cliproxyapi/...`、`nas_gateway/*`）：对应 Provider 仍存在时可直接点击跳转，已缺失 Provider 时明确标注「已缺失」；同时在各 Provider 行及详情面板显示失配角标/明细；
  - 顶部状态条的 `N 条失配` 徽标支持点击原地展开/收起失配模式芯片列表，无需再翻查 `settings.json`。
- **修复远程 NAS / 手动粘贴 OAuth 登录时隐藏授权链接与 Google 条款提示的问题（`app/api/auth/login/[provider]/route.ts`、`components/models-config/ProviderAuthDetails.tsx`）**：
  - OAuth 登录 SSE 路由新增 `event.type === "info"` 转发分支，前端 `OAuthDetail` 在收到 `info` 与 `prompt_request`（如 `/login google-ai-ultra` 的远程回调粘贴提示）时，保留之前下发的 `authUrl` 重开链接以及 Google Unpaid Services 条款提示与链接，避免浏览器拦截弹窗后找不到入口。

## [1.35.0] - 2026-12-10

### Added & Improved
- **全面吸收集成 oh-my-pi (OMP) 8 项核心智能体能力（兼容 MIT 开源协议，归档于 `THIRD_PARTY_NOTICES.md`）**：
  - **1. 语境魔法词单轮推理变速（`lib/magic-keywords.ts`、`lib/markdown-prose.ts`、`lib/rpc/rpc-command-handler.ts`）**：自动识别正文（屏蔽代码块/行内代码/HTML 注释/路径）中的 `ultrathink`（当轮切至最高推理深度）、`chillax`（切至轻量快速思考）与 `orchestrate`（自动并行协同提示），回合结束自动恢复原始思考档位；
  - **2. 顶栏 Git 依赖拓扑智能拆单（`lib/git-commit-split.ts`、`lib/git-delivery.ts`、`app/api/git/deliver/route.ts`、`components/GitDeliveryPanel.tsx`）**：新增「智能拆单」与按拓扑依赖序批量原子提交，依据核心逻辑 → UI → 测试 → 配置 → 文档层次归组，自动归并锁文件并拦截循环依赖；
  - **3. 多 Key 凭据池轮转与跨模型 Fallback 链（`lib/credential-pool.ts`、`lib/retry-fallback-chains.ts`、`lib/resilience-extension.ts`、`lib/rpc-manager/AgentSessionWrapper.ts`）**：基于 `before_provider_headers` 实现同厂商多 Key 会话亲和保活 + 失败退避轮转，遇限或异常时按通配/精确 Fallback 链自动降级并在冷却到期后切回主模型；
  - **4. 纯 Node TS Hashline 行哈希乐观锁编辑（`lib/hashline-core.ts`、`lib/hashline-edit-extension.ts`）**：注入 `[PATH#TAG]`、`N#HH:内容` 与 `PUT`/`CUT`/`@reg`/`REM`/`MV` 语法的 `hashline_edit` 工具（设置内可开关），在文件被外部修改时直接校验拒绝静默覆盖；
  - **5. 子代理与 Swarm 输出 Schema 强校验（`lib/output-schema-validator.ts`、`lib/subagent-extension.ts`、`lib/subagent-runtime.ts`、`lib/swarm-*`）**：支持 JTD 与 JSON Schema 结构化输出校验（零 `eval`），支持失败自动修复重试并将已校验的 `structuredOutput` 自动传给下游 Swarm 节点；
  - **6. TTSR 流式正则中断纠偏引擎（`lib/ttsr-rules.ts`、`lib/ttsr-extension.ts`）**：ReDoS 防护正则流式扫描 + 工具调用前拦截，支持单会话单次触发防死循环并持久化至分支条目；内置密钥泄露、Odoo 生产库危险 SQL 与破坏性 Shell 三大企业级守卫；
  - **7. Side-Channel Watchdog 异构旁路监督（`lib/watchdog-emission-guard.ts`、`lib/watchdog-runtime.ts`、`lib/watchdog-extension.ts`）**：支持 `pi` / `codex` 只读旁路复核与 `/watchdog on|off|status` 指令，通过 `AdvisorEmissionGuard` 去重、分级与限流后精准注入关注点；
  - **8. 暂存预览确认流（`lib/staged-edit-store.ts`、`lib/staged-edit-extension.ts`、`app/api/staged-edits/route.ts`、`components/StagedEditCard.tsx`）**：开启 `/staged on` 后拦截写工具先展示 Diff 预览卡，人工点击「确认落盘 / 拒绝」且二次校验磁盘哈希乐观锁，无重复双写风险；
  - **9. 统一虚拟 URI 协议与集中能力开关面板（`lib/conflict-uri.ts`、`lib/virtual-uri-router.ts`、`lib/virtual-uri-extension.ts`、`lib/omp-features-config.ts`、`app/api/omp-features/route.ts`、`components/settings/OmpCapabilitiesSection.tsx`）**：通过标准 `read`/`write` 接入 `conflict://`（支持 `@ours`/`@theirs`/`@base`）与 `agent://`，并在「设置 -> 常规」提供即点即存的能力配置区。

## [1.34.0] - 2026-12-10

### Upgraded & Changed
- **Pi Agent 与 Pi Durable 核心运行时全面升级至 `1.9.0`（`package.json`、`package-lock.json`、`README.md`）**：
  - 将全部 10 个 `@earendil-works/*` 运行时依赖（`chord`、`pi-agent-core`、`pi-ai`、`pi-codemode`、`pi-coding-agent`、`pi-durable`、`pi-mcp`、`pi-schema`、`pi-telemetry`、`pi-tui`）由 `1.8.0` 升级至 `1.9.0`；
  - 继承上游 Pi Agent `v1.9.0` 能力升级：支持 `/login google-ai-ultra`（Google AI Ultra 订阅登录，提供 Gemini 4 Hydrogen / Neon / Carbon 与 Gemini 3.5 Flash-Lite）、Codemode `api()` 按需检索与精简系统提示词、模型 `label`/`rank` 分级排序与 llama.cpp 模型列表发现优化，以及 MCP stdio 子进程回收与 OAuth 回调容错等稳定性修复；
  - 同步升级 `@earendil-works/pi-durable` 至 `1.9.0`，保持 Durable Sidecar（`bin/awp-durable-worker.mjs`）与 Web 主服务接口兼容并验证构建与运行时契约；
  - 适配 Pi SDK `1.9.0` Codemode 扩展新契约（`lib/builtin-extensions.ts` 补充 `on`/`getActiveTools` stub、`lib/codemode-settings.ts` 同步 `CODEMODE_INLINE_BUDGET_DEFAULT = 0` 并对齐相关集成测试）。
- **合入并正式发布 `v1.33.1` 全项审计修复**：
  - 汇总 `v1.33.1` 中的 `AgentsConfig`/`EnabledModelsSection`/`ModelsConfig` 自动保存并发竞态修复、多主题 `--ow-menu-selected` 与主按钮悬停对比度修复、下拉菜单动态防裁剪及自动收起、移动端触控热区、全局 `Escape` 隔离、ESLint 修复与自动化测试契约对齐，统一打包发布为 `v1.34.0`。

## [1.33.1] - 2026-12-10

### Fixed
- **修复多轮配置竞态、失步与状态回弹 Bug（`components/AgentsConfig.tsx`、`components/EnabledModelsSection.tsx`、`components/ModelsConfig.tsx`）**：
  - 修复 `AgentsConfig` 删除子代理时因待处理防抖编辑尚未清理导致已删项回弹的竞态，补充 `mountedRef`/`savedTimerRef` 卸载清理、下拉开关与待保存编辑区状态同步，以及 `maxConcurrent` 输入框本地受控态和失焦/回车 `[1, 32]` 边界钳制；
  - 将 `EnabledModelsSection` 队列由单槽升级为去重 FIFO 队列并补齐卸载保护；为 `ModelsConfig` 快照落盘增加 `savingRef` + `queuedSnapshotRef` 串行队列及离散编辑同步引用更新，消除快速连点或重排时的写覆盖；
- **修复多主题菜单对比度、操作收起、矮屏裁剪、移动端触控热区与 Esc/Lint 问题（`app/globals.css`、`app/settings.css`、`components/ConfigEntityPicker.tsx`、`components/models-config/ModelsProviderDropdown.tsx`、`components/ModelSelector.tsx`、`components/NativeTurnDuration.tsx`、`components/CodexUpgradeControl.tsx`、`components/AccountPermissionsModal.tsx`、`components/settings/TagsSettingsPanel.tsx`、`components/McpConfig.tsx`）**：
  - 在全部 6 套主题中新增并统一 `--ow-menu-selected` 选中背景令牌，修复浅色主题下激活下拉项与菜单底色完全重合的问题；使 `ModelsProviderDropdown` 改用标准悬浮菜单背景/阴影令牌；修复 `.config-entity-picker-action.is-primary` 悬停/聚焦态被透明度样式覆盖导致主按钮文字对比度异常的问题；
  - 点击 `.config-entity-picker-actions`（如 `+ 添加技能` 等操作项）时自动收起已打开的下拉菜单；为 `ConfigEntityPicker` 与 `ModelsProviderDropdown` 增加基于当前面板及视口下界的动态 `menuMaxHeight` 约束，避免矮屏（如 `1280x540`）溢出裁剪；
  - 在 `NativeTurnDuration` 粗指针/触摸设备上恢复 `>= 32px` 触控热区高度并消除硬编码 `#fbbf24` 色彩；统一 `ModelSelector`、`ModelsProviderDropdown` 等浮层组件的 `isComposing` 守卫与 capture 阶段 `Escape` 隔离；修复 `ModelSelector` 的 ESLint `react/no-children-prop` 报错并为 `Add MCP` 补充 `aria-current="page"`；
- **修复遗留失败单测及 Playwright CI 环境假设（`components/McpAddServer.test.mjs`、`lib/execution-engines/codex-delete.test.mjs`、`tests/staged-prompt-menu.pw.mjs`、`e2e/tab-storage-retry.mjs`、`e2e/server-stage-fallback.mjs`、`components/ConfigEntityPicker.test.mjs`、`components/AgentsConfig.autosave.test.mjs`、`components/EnabledModelsSection.test.mjs`）**：
  - 修正与当前代码契约失配的旧测试断言及 `/usr/bin/chromium` 硬编码依赖，补充并同步自动保存串行队列与下拉收起回归测试。

## [1.33.0] - 2026-12-09

### Changed & Improved
- **7 大设置与权限二级面板全端统一升级为「顶部紧凑下拉选择器 + 全宽详情区」（`components/ConfigEntityPicker.tsx`、`app/globals.css`、`app/settings.css`）**：
  - 在「模型」、「子代理」、「技能」、「插件」、「MCP」、「账号管理」及「权限组」全部 7 个主从面板移除占用横向空间的 240px 中间嵌套次级侧栏（`.config-sidebar` / `.account-wb-list-pane`），桌面端、平板窄窗及手机端统一保持两层清爽架构与自适应详情区空间；
  - 新建可复用 `ConfigEntityPicker` / `ConfigEntityOption` 控件（严格延续 `13px/8px` 同心圆角、capture 阶段 `Escape` 仅关闭自身菜单、点击开关事件隔离、且严禁对菜单内搜索框自动聚焦以避免移动端误弹输入法键盘）；
  - 「技能（`SkillsConfig`）」、「插件（`PluginsConfig`）」与「子代理（`AgentsConfig`）」顶部下拉菜单内置手动筛选、作用域分组总开关与行内即时启停开关（点击行内开关不关闭菜单，支持连续切换多个条目）；「账号管理（`UsersTab`）」与「权限组（`GroupsTab`）」顶部下拉内置搜索筛选、角色/成员计数摘要与行内新增入口。
- **精简 `ModelsConfig` 顶部 `EnabledModelsBanner` 状态条（`components/EnabledModelsSection.tsx`、`app/settings.css`）**：
  - 将原先包含冗长路径的提示横幅压缩为 32px 单行紧凑胶囊条（悬浮提示保留完整配置文件路径），配合统一顶部 Provider 下拉条显著提升首屏模型开关可视行数。

## [1.32.15] - 2026-12-09

### Fixed & Improved
- **子代理页面模型编辑彻底清理陈旧 `subagentOverrides` 并支持全局设置即时自动保存（`app/api/subagents/profiles/route.ts`、`components/AgentsConfig.tsx`、`components/ExecutionEngineSettings.tsx`、`components/BrowserTabSettings.tsx`、`components/ModelsConfig.tsx`）**：
  - `PUT / DELETE /api/subagents/profiles` 保存或删除子代理档案时自动清理同名残留 `subagentOverrides` 记录，确保在「设置 → 子代理」页面手动设置的模型与思考深度始终生效不被旧配置遮蔽；
  - `AgentsConfig` 编辑已有子代理时，切换模型、思考等级、工具集、资源开关、继承上下文、后台运行选项即时自动保存，文本与步数字段失焦/防抖自动保存（支持串行防乱序与 `✓ 已自动保存` 轻提示），且非新建/报错状态下自动隐藏底部冗余主保存按钮；
  - 同步优化「执行引擎」（切换默认执行引擎下拉即时自动保存并隐藏未改动的旧版保存按钮）、「浏览器标签页」（预设组合与「自动」配色按钮即时保存，无未保存草稿时隐藏保存按钮）及「模型」（模型重排、多选删除、推理/视觉/API/兼容开关切换自动落盘）的设置自动保存体验。

## [1.32.14] - 2026-12-08

### Fixed
- **彻底消除新登录/无本地缓存场景下增强运行时接管前的侧边栏分组短暂闪回问题（`components/SessionSidebar.tsx`、`lib/native-registry-helpers-engine.ts`）**：
  - `SessionSidebar` 在首屏客户端渲染阶段若尚未写入 `__PI_ENH_PINNED_MANIFEST__` / `__PI_ENH_BOOTSTRAP_ARCHIVED_IDS__`，同步注入服务端 SSR 下发的 `pinnedSessionIds` 与 `archivedSessionIds`；
  - `readStoredSessionIds` 在读取归档列表时，若本地 IndexedDB 尚未生成权威快照（`!rawArchive.exists`），兜底读取 `__PI_ENH_BOOTSTRAP_ARCHIVED_IDS__`，待 IDB 快照或异步清单一就绪即切换为客户端权威状态，确保 `Pinned`/`Recents` 分组与归档过滤在首帧（`t≈200ms`）至运行时接管全过程保持零闪回、零行数跳变、零位移。

## [1.32.13] - 2026-12-08

### Added & Improved
- **实现左侧栏置顶（`Pinned` / `Recents`）与归档状态服务端 SSR 首屏直出，彻底消除刷新后先闪现未分组列表再重排的问题（`app/page.tsx`、`lib/sidebar-bootstrap.ts`、`lib/enhancement-sidebar-bridge.ts`、`components/SessionSidebar.tsx`、`components/session-sidebar/useSessionSidebarListLayout.ts`）**：
  - `app/page.tsx` 在服务端直读当前成员或全局 `models.json` 中的 `pinnedSessions` 与 `archivedSessions` 持久化清单并随 `SidebarBootstrap` 下发首屏 HTML；
  - 新增 `extractBootstrapPinArchiveIds`、`applyBootstrapSessionPinArchive` 与 `computeBootstrapSessionLayout`，在扩展运行时接管前使用与客户端一致的分组排序和像素坐标算法（`Pinned` 表头 `28px`、`Recents` 表头 `34px`），使登录和刷新首帧直接呈现分组后位置且运行时接管零位移。
- **自动折叠多步工具调用中的常规摸索播报，突出关键节点与最终结论（`components/chat-window/chat-render-plans.ts`）**：
  - 新增 `shouldKeepIntermediatePublicRun`，将包含工具调用/思考块的探索回合中简短的常规探测与试探性旁白自动归并进可展开的 `<ProcessDetailsGroup>` 折叠条（展开后仍按时序完整可查），而卡住/WAF/403/失败/报错/超时/权限受阻、`ask_user` 确认、超长结构化输出与最终结论继续在主对话流外显。

## [1.32.12] - 2026-12-08

### Fixed & Improved
- **实现会话删除「秒删」体验并加速后端父路径索引（`lib/session-reader.ts`、`lib/session-delete.ts`、`lib/session-row-menu-actions.ts`、`components/SessionRowMenu.tsx`、`components/SessionSidebar.tsx`、`lib/native-session-navigation-engine.ts`）**：
  - 修复二次确认删除会话后菜单停留在 `正在删除…` 等待服务端封存落盘才移除列表行的延迟问题：二次确认后立即关闭右键菜单、在侧边栏零延迟隐藏目标会话及关联子会话并在后台完成封存校验与删盘；若后端失败或部分未确认，自动撤销乐观隐藏恢复列表显示并提示真实状态。
  - `lib/session-reader.ts` 维护基于文件路径键的 `parentSessionPath` 内存索引，并在 `lib/session-delete.ts` 重挂子会话目录扫描阶段优先复用缓存判断跳过无关文件磁盘读取，显著缩短大量会话目录的删除耗时。
- **统一全站菜单与弹窗圆角规范（`app/globals.css`、`app/settings.css`、`app/enhancements.css`、`components/ComposerQueue.css`、`components/DirectoryPicker.tsx`、`components/GitMultiDiffModal.tsx`、`components/SavedPromptMenu.tsx`、`components/CodexUpgradeControl.tsx`、`components/models-config/AddProviderPicker.tsx`、`components/chat-input/ChatInputPopovers.tsx`、`components/chat-input/ChatInputMediaHelpers.tsx`、`components/chat-window/ExtensionPanels.tsx`、`components/chat-window/PendingSessionRecoveryCard.tsx`、`components/NativeImageAnnotationEditor.tsx`）**：
  - 在 `app/globals.css` 定义 `--ow-radius-menu: 13px`、`--ow-radius-menu-item: 8px`、`--ow-radius-modal: 16px`，将安全权限菜单、模型供应商下拉、标签 Popover/取色浮层、保留消息浮层、队列图片预览、补全菜单项统一为 `13px / 8px` 同心圆角；将工作区目录选择器、多文件 Diff 审查弹窗、供应商选择器、Codex 升级弹窗、视频预览、扩展交互弹窗、图片标注确认框、项目信任弹窗、待核实提交卡片等弹窗表面统一为 `16px` 圆角。
- **统一设置开关即时自动保存并消除冗余手动保存按钮（`components/EnabledModelsSection.tsx`、`components/models-config/CustomProviderModelsSection.tsx`、`components/ModelsConfig.tsx`、`components/settings/NotificationsSettingsPanel.tsx`、`components/ExecutionEngineSettings.tsx`、`components/HttpProxyForm.tsx`、`app/settings.css`）**：
  - 修复模型配置等面板切换可用开关时右下角仍常驻独立「保存 / 已保存」按钮造成交互误导的问题：开关切换后在头部就地展示轻量化 `✓ 已自动保存` 状态提示，且仅当 `models.json` 存在未落盘文本/结构变更时才显示底部保存按钮。
  - 将同一自动保存语义推广到其余切换类控件：飞书通知总开关（已配置或已填写凭据时）及 7 项事件复选框勾选即自动调用 `/api/notifications/feishu` 持久化并在失败时回滚；执行引擎旧版默认连接开关与 HTTP 代理开关（已有有效地址时）在切换开启或关闭时均立即自动保存。
- **修复超长单回合首屏截断后页脚 Token 用量统计不可点击问题（`lib/types.ts`、`lib/session-context.ts`、`lib/native-turn-usage.ts`、`components/chat-window/useChatWindowSwarmAndStats.ts`、`components/ChatWindow.tsx`、`components/MessageView.tsx`、`components/NativeTurnUsage.tsx`）**：
  - 当单轮对话工具调用超过 `tail=50` 窗口、起始 `user` 消息被截断时，`buildSessionContext` 基于完整活动分支计算精确的 `turnUsages` 与 `turnDurations` 并随上下文仅返回可见消息的聚合指标；前端在不覆盖流式未完结当前回合的前提下按 `entryId` 自动补齐，恢复完整多步回合用量胶囊与回合明细卡片。
  - 新增 `buildSingleStepTurnUsage` 兜底构造器：对于确实缺少多步回合边界但拥有合法单步 `usage` 的助手消息，`MessageView` 渲染可点击触发器并以「单步用量明细」卡片展示输入/输出/缓存与参考费用，彻底消除无法点击的纯文本死态。
- **取消模型选择器筛选框自动聚焦（`components/ModelSelector.tsx`）**：
  - 移除当可选模型数量较多（`> 8`）时搜索输入框上的 `autoFocus={!isMobile}` 属性，避免折叠屏、平板、横屏手机或浏览器桌面视图因视口超过 `640px` 而误判为桌面端并在点击模型切换时自动拉起搜索与系统软键盘；搜索框仍保持可见，需要检索时手动点击即可输入筛选。

## [1.32.11] - 2026-12-08

### Fixed
- **按端口与协议隔离登录态 Cookie 并兼容旧 Cookie 自动迁移（`lib/web-auth.ts`、`lib/web-users.ts`、`proxy.ts`、`app/api/web-auth/route.ts`、`app/api/web-users/route.ts`、`app/page.tsx`）**：
  - 修复同一 LAN 主机多实例（如 `10.0.0.2:30140` / `30141` / `30142`）及 HTTPS 反向代理（如 `30441` / `30442`）共用同名 `pi_web_session` Cookie 导致跨端口互相覆盖及 `Secure` Cookie 互锁覆盖、进而频繁弹出登录页的问题；改为按访问端口与协议自动区分 Cookie 名称（如 `pi_web_session_30140`、`pi_web_session_s30441`，支持 `PI_WEB_SESSION_COOKIE_NAME` 覆写），同时保持 `http://localhost` 兼容性。
  - 登录校验优先读取作用域匹配 Cookie，并兼容旧 `pi_web_session` 自动向当前端口/协议 Cookie 平滑迁移；登出仅清理当前实例 Cookie 与属于当前实例的旧 Cookie，避免误伤同主机其他实例登录态；`resolveRequestWebUser` 优先采信有效会话 Cookie，避免过期 Basic 头反向覆盖会话。
- **消除浏览器后台轮询触发原生 Basic Auth 弹窗及后续 429 风暴（`lib/web-auth.ts`、`proxy.ts`、`app/api/events/multiplex/route.ts`、`app/api/durable/route.ts`、`app/api/swarm/**`、`app/api/notifications/feishu/route.ts`）**：
  - 统一通过 `shouldSendBasicAuthChallenge` / `buildUnauthorizedHeaders` 对浏览器 `fetch` / XHR / SSE 请求省略 `WWW-Authenticate: Basic` 响应头，避免会话失效时频繁弹出浏览器原生登录弹窗与触发全局限流，同时完整保留 `curl` 等非浏览器 CLI 的 Basic Auth 质询兼容性。

## [1.32.10] - 2026-12-08

### Changed & Fixed
- **统一全站前端 Token `K / M / B / T` 单位换算（`lib/format-tokens.ts`、`lib/session-usage.ts`、`components/SessionUsageSummary.tsx`、`components/app-shell/AppShellTopBar.tsx`、`components/chat-input/chat-input-helpers.tsx`、`components/SwarmPanel.tsx`、`components/swarm-panel/SwarmWorkerAndDiffCards.tsx`、`components/message/message-view-helpers.tsx`、`lib/native-chat-view/chat-metrics-runtime.ts`、`lib/transcript-notices.ts`、`lib/native-settings-ui-engine.ts`、`enhancements/pi-usage-panel.js`）**：
  - 新增 `formatCompactTokens` / `formatExactTokens` 工具，对消息页脚、回合用量明细、顶栏上下文与 Token 统计/悬浮提示、Swarm 团队与 Worker 卡片、压缩省流提示、通知与用量统计面板全面支持 `K / M / B / T` 紧凑单位显示，同时在悬浮 `title` 中保留千分位精确数值。
- **合并消息底部重复 Token 统计并重排页脚布局（`components/MessageView.tsx`、`components/NativeTurnDuration.tsx`）**：
  - 启用 `turn-usage-total` 时合并消除左侧冗余 `in / out / cache R` 文本，仅保留唯一统一紧凑胶囊（如 `2.76M tokens · $0.2654 · 35步`）；页脚左侧依次排布「Token 胶囊 · 耗时 · 复制 · 回滚代码快照」，右侧自动贴齐消息时间，单行齐整且窄屏平滑折行。
- **「回合用量明细」弹窗升级为重点突出的精简圆角卡片（`components/NativeTurnUsage.tsx`、`components/NativeTurnUsage.css`、`components/NativeTurnDuration.tsx`）**：
  - 采用 `16px` 圆角高对比卡片，顶部紧凑展示标题 + 模型徽标 + 步数/工具胶囊；核心区以 3 枚圆角 KPI 块高亮「总计 Tokens」「费用」「缓存命中」，下方双列展示核心读写构成并隐藏 `0` 项噪音；「最终单步」与「DeepSeek 参考折算」收拢为默认折叠的 `更多明细` 展开块。

## [1.32.9] - 2026-12-08

### Fixed
- **修复单条归档因 2 秒共享配置缓存未失效误报「归档状态未能确认」的 P1 缺陷（`lib/shared-models-config-fetch.ts`、`lib/native-archive-idb-engine.ts`、`lib/native-archive-idb-engine.test.mjs`）**：
  - 当 `ttlMs <= 0` 时在 `fetchSharedModelsConfig` 中同时跳过 `state.entries` 与 `state.inFlight` 复用；在 `postArchiveOperations` 完成/失败后调用 `invalidateSharedModelsConfigCache()` 失效 `/api/models-config` 与 `/api/user-ui-state` 缓存，并在 `readArchiveServerSnapshot({ bypassCache: true })`（用于写后校验与待确认重试）中显式绕过 TTL 缓存，确保单条归档后立即确认服务端状态。
- **完善直达已删会话 URL（`?session=<deletedSid>`）的 `410 session_deleted` 自动清理边界（`components/SessionSidebar.tsx`、`components/AppShell.tsx`）**：
  - `SessionSidebar` 的 Pi 与 Codex URL 恢复链路在 `?lookup=1&restore=1` 返回 `410` 时不再弹出「会话恢复失败，请刷新后重试。」，而是立即触发 `onSessionDeleted` 清理遗留本地/IndexedDB 记录；`AppShell.handleSessionDeleted` 同步清理未挂载 `selectedSession` 时地址栏仍保留的 `?session=` 参数。

## [1.32.8] - 2026-12-08

### Fixed
- **彻底修复已删除会话以「待核实的提交 / 未生成服务端会话」复活的 P0 生命周期缺陷（`lib/prompt-submissions.ts`、`lib/session-deletion-audit.ts`、`lib/session-catalog-client.ts`、`hooks/usePendingSubmissionRecovery.ts`、`hooks/useAppShellSessionLists.ts`、`components/AppShellSidebar.tsx`、`components/PendingSessionRecoveryCard.tsx`、`app/api/sessions/[id]/route.ts`、`app/api/sessions/batch-delete/route.ts`、`app/api/agent/[id]/route.ts` 等）**：
  - 修复 `reconcileObservedPromptSubmission` 与 `usePendingSubmissionRecovery` 验证会话落盘后未及时释放 `agent-web-prompt-submissions-v1` IndexedDB 记录的问题。
  - 删除与批量删除接口统一返回级联删除后的完整 `deletedSessionIds` 并清理 `state/prompt-deliveries-v1/<sha256(sid)>`，配合服务端删除 tombstone（`410 { code: "session_deleted" }`）与 `BroadcastChannel("agent-web:prompt-submissions-v1")` 跨标签同步，阻断多标签/平板/重连后的本地僵尸恢复。
  - 修复 `AppShellSidebar` 中 Codex 会话列表未绑定 `onSessionDeleted`、纯黑主题下恢复卡片文案对比度不足及容器滚动边界问题。
- **修复聊天流、后台压缩竞态与草稿完整性缺陷（`lib/rpc/AgentSessionWrapper.ts`、`lib/rpc/rpc-command-handler.ts`、`hooks/useAgentSession.ts`、`hooks/useSessionReconciliation.ts`、`components/NativeLiveStopwatch.tsx`、`components/composer/ComposerQueue.tsx`、`lib/draft-store.ts` 等）**：
  - 在 `prompt`/`bash`/`compact`/`fork`/`clone` 前等待 `abortBackgroundCompaction()` 完成，避免后台压缩并发冲突。
  - 修复 `NativeLiveStopwatch` 在 `59.5s–59.99s` 区间四舍五入显示 `1分60秒`、`ComposerQueue` 菜单文案误作「关闭排队」及草稿保存丢失 `#session` 引用的问题，并在拖放附件时遵守粘贴附件开关设置。
- **修复侧边栏分类过滤、搜索高亮、移动端触控与设置/协作面板交互问题（`hooks/useSessionSidebarListLayout.ts`、`components/SessionSidebar.tsx`、`components/SessionRowMenu.tsx`、`lib/native-ui/codex-engine.ts`、`hooks/useViewportHeight.ts`、`components/SettingsPanel.tsx`、`components/PluginsConfig.tsx`、`components/ModelsConfig.tsx`、`components/SwarmPanel.tsx`、`components/GitDeliveryPanel.tsx`、`components/TerminalPanel.tsx` 等）**：
  - 修复 `recent` 列表标签过滤与更多菜单状态、Pi 会话右键菜单与批量模式冲突、搜索定位真实 `blockIndex` 计算及浅色主题高亮对比度。
  - 完善移动端/平板端软键盘视口适配（`html[data-keyboard-open]`）、待核实移除与批量复选框触控热区（`>=36px`）、设置面板默认 fail-closed ACL 与插件/技能缓存双向失效、`Escape` 键与异步繁忙锁统一，以及终端/回滚面板错误边界和状态恢复。

## [1.32.7] - 2026-12-08

### Added
- **插件管理支持“推荐扩展 (`LLM Wiki`)”一键安装与启用（`lib/api-types.ts`、`lib/recommended-plugins.ts`、`app/api/plugins/route.ts`、`components/PluginsConfig.tsx`、`app/settings.css`、`lib/i18n/messages/{zh-CN,en,zh-TW}.ts`）**：
  - `/api/plugins` 返回 `recommended` 列表，自动检测 `packages` 中是否已安装/禁用 `@zosmaai/pi-llm-wiki`，并优先扫描 `local-packages/pi-llm-wiki*`（按自然数字版本号降序选用最新本地包）；未检测到本地包时回退 `npm:@zosmaai/pi-llm-wiki`。
  - 在 `computePluginsFingerprint` 中纳入 `local-packages` 目录指纹，确保本地包变更后实时刷新插件状态。
  - 在「设置 → 插件 → 添加插件」底部提供精简的「推荐扩展」单行列表，按状态展示「一键安装」「启用」「查看」与版本/本地包徽标。
  - 补充 `lib/recommended-plugins.test.mjs` 单测覆盖本地包数字序优先级、npm 回退、已安装与禁用状态识别。

## [1.32.6] - 2026-12-07

### Fixed
- **彻底修复模型发现与目录填充丢失图片输入及能力参数问题（`lib/model-discovery.ts`、`components/models-config-helpers.ts`、`components/ModelsConfig.tsx`、`components/models-config/ModelDetail.tsx`）**：
  - `parseDiscoveredModels` 新增多格式能力解析（`modalities.input`、`input_modalities`、`architecture.input_modalities`/`modality`、`supports_images`/`supports_vision`/`capabilities.vision`、`context_length`/对象型 `context_window: { default, supported }`、`max_output_tokens`/`limit`、`reasoning`/`supports_reasoning`/`only_reasoning` 与 `reasoning_supported_efforts`/`supported_reasoning_levels` → `compat.supportsReasoningEffort`），并支持两遍扫描解析 `paid_variant_of` / `base_model` 父模型继承；对未返回能力字段的极简列表保持无额外键向后兼容。
  - 新增 `discoveredModelToEntry` 并在 `ModelsConfig.addDiscoveredModels` 中使用，自动保留发现模型的多模态输入、上下文窗口、最大输出与推理能力配置，不再落盘成默认纯文本条目触发“图片可能无法发送”。
  - 修复 `fillEmptyModelFields`：当目录预设包含 `"image"` 而现有配置仅含 `["text"]` 时，点击「从目录填充」也会合并补全 `"image"` 能力。
- **补充单测（`lib/model-discovery.test.mjs`、`components/ModelsConfig.test.mjs`）**：
  - 覆盖 `workbuddy2api`（含 `paid_variant_of` 继承）、OpenRouter/vLLM 多模态与推理字段解析，以及目录填充从 `["text"]` 升级为 `["text", "image"]` 场景。

## [1.32.5] - 2026-12-07

### Added & Fixed
- **泄露进正文的 `<thinking>`/`<think>` 思考段落自动折叠归位（`lib/inline-thinking.ts`、`lib/message-display.ts`、`lib/enhancement-chat-bridge.ts`、`components/chat-window/chat-render-plans.ts`、`components/MessageView.tsx`、`lib/rpc/rpc-command-handler.ts`）**：
  - 新增线性扫描器 `splitInlineThinkingText` 与 `expandInlineThinkingBlocks`，自动识别助手公开 `text` 块中混入的 `<thinking>...</thinking>` 和 `<think>...</think>` 段落（含流式输出中的未闭合前导思考段），保留代码块与行内反引号中的字面标签不被误拆，并将提取出的思考内容归入进程分组折叠为「思考记录」。
  - `AssistantMessageView` 使用 `${entryId ?? "stream"}-${originalIndex}-${subIndex}` 隔离同源拆分块的 React Key 与耗时计时缓存，确保复制消息、`get_last_assistant_text` 与最终回答摘要只包含干净的公开正文，同时同步过滤仅含空格（`" "`）的占位思考块。
- **上下文回传思考泄露清洗扩展（`lib/thinking-leak-sanitizer.ts`、`lib/rpc-manager.ts`、`lib/subagent-runtime.ts`）**：
  - 新增内置隐藏扩展 `agent-web-thinking-leak-sanitizer`，在 `context` 钩子阶段仅对存在正文泄露标签的助手历史消息做原地重归类，将 `<thinking>`/`<think>` 转回带 `thinkingSignature` 的结构化 `thinking` 块并清除空白占位块，干净会话零改写以保持提示词缓存，切断多轮工具调用中的上下文模仿链。

## [1.32.4] - 2026-12-07

### Changed & Fixed
- **移除高上下文黄色提醒横幅，改为静默可靠的后台自动压缩（`components/ChatInput.tsx`、`components/chat-input/ChatInputBanners.tsx`、`app/composer.css`、`lib/idle-compaction.ts`、`lib/rpc/rpc-types.ts`、`lib/rpc/rpc-command-handler.ts`、`lib/rpc-manager/AgentSessionWrapper.ts`、`lib/rpc/rpc-session-queries.ts`、`app/api/agent/[id]/route.ts`、`hooks/use-agent-session/processAgentEvent.ts`）**：
  - 移除输入框上方“上下文偏高（…）· 建议压缩上下文 [压缩上下文] ×”黄色提醒横幅及相关样式，保留手动 `/compact` 指令能力。
  - 新增 `READ_ONLY_ACTIVITY_EXEMPT_COMMANDS`（`get_state`、`get_session_stats`、`get_last_assistant_text`、`get_tools`、`get_commands`、`get_argument_completions`、`get_queue_actions`、`get_queued_message`、`get_queue_handoff_candidates`），避免只读状态/元数据查询不断重置 `lastActivityAt` 而饿死空闲压缩计时器。
  - 将空闲压缩默认闲置阈值从 `5 分钟` 收敛为 `2 分钟`、轮询间隔从 `60 秒` 收敛为 `30 秒`，同百分比压力时优先压缩 Token 更高的会话；并让后台压缩全程静默执行（屏蔽 `compaction_start`/`auto_compaction_start` 弹窗与状态锁、`isForegroundRunning()` / `get_state.isCompacting` 不点亮前台运行态、仅在静默完成时发出 `compaction_end` + `background: true` 刷新上下文计数而不弹出结果横幅或错误条）。
- **运行中计时器移至输出内容下方左对齐（`components/ChatWindow.tsx`、`components/MessageView.tsx`、`components/message/UserMessageView.tsx`、`components/NativeLiveStopwatch.tsx`）**：
  - 将 `⏱️ 运行中 ...` 从用户气泡下方及消息右对齐脚注中移除，统一固定渲染在消息流底部 `[data-pi-native-agent-status="true"]` 行左侧（`justifyContent: flex-start`、`tabular-nums`），随输出内容增长持续紧贴并对齐最新输出左下角，同时保留 `data-pi-native-live-timer-owner="true"` 防止旧版增强脚手架重复注入。

## [1.32.3] - 2026-12-07

### Fixed
- **全量功能按键、二次确认与交互防抖专项修复（`hooks/useInlineConfirm.ts`、`app/settings.css`、`lib/native-settings-panels-engine.ts`、`components/CodexArchivedPanel.tsx`、`components/settings/TagsSettingsPanel.tsx`、`components/AgentsConfig.tsx`、`components/models-config/ProviderAuthDetails.tsx`、`components/account-permissions/{UsersTab,GroupsTab}.tsx`、`components/settings/UsersSettingsPanel.tsx`、`components/ComposerQueue.tsx`、`components/chat-input/NativeComposerModeControls.tsx`、`components/ThinkingSelector.tsx`、`components/SavedPromptMenu.tsx`、`components/SessionRowMenu.tsx`、`components/FileExplorer.tsx`）**：
  - 新增统一非阻塞原地二次确认 Hook `useInlineConfirm`（`4500ms` 自动复位、捕获阶段外部点击复位、捕获阶段 `Escape` 取消确认而不关闭上层设置弹窗或中止生成），并在 `app/settings.css` 补全 `.config-button-danger.is-confirming` 实心红色高亮样式。
  - 移除 `AgentsConfig` 删除子代理的阻塞式 `window.confirm()`，并与 `TagsSettingsPanel`、`ProviderAuthDetails`（OAuth / API Key 断开连接）、`UsersTab`、`GroupsTab`、`UsersSettingsPanel` 统一改为“点击变红确认 → 再点执行 → 执行期显示删除/移除中”。
  - 修复原生已归档面板（`lib/native-settings-panels-engine.ts`）校验失败早退导致按钮卡死「正在删除...」、搜索/重绘重复绑定 `panel` 点击监听泄漏，以及单条/批量/按日期清理按钮的互斥、外部点击与 `Escape` 复位；拆分 `CodexArchivedPanel` 还原与删除的独立忙碌态。
  - 为 `ComposerQueue` 删除队列项、`NativeComposerModeControls` 删除目标（补防连点 `deletingGoalRef`）、`SessionRowMenu` 删除标签（补 `4500ms` 自动复位与「正在删除…」态）与 `FileExplorer` 放弃文件更改补全 `Escape` 拦截与外部点击自动取消，避免误中止正在运行的 AI 回复；同步增强 `ThinkingSelector` 与 `SavedPromptMenu` 弹出层的 `Escape`/外部点击隔离。

## [1.32.2] - 2026-12-07

### Fixed
- **修复会话右键菜单「删除会话」首次点红后二次点击无响应问题（`components/SessionRowMenu.tsx`、`components/SessionRowMenu.test.mjs`、`tests/ui-acceptance-81.pw.mjs`）**：
  - 移除会随浏览器连击 `event.detail` 递增（`500ms` 内每次点击重置计时、`detail` 累积至 `2/3/4...`）而吞掉正常二次确认点击的 `event.detail > 1` 拦截，保留键盘 `event.repeat` 防抖。
  - 将误触双击防抖窗口 `deleteArmedAt` 由偏长的 `800ms` 收敛至 `DELETE_CONFIRM_MIN_ARM_MS = 180`（仅过滤硬件抖动/瞬时双击），首次点红后的正常确认点击可立即触发删除。
  - 新增 `deletingKind` 状态：异步删除执行期间保持红色高亮并显示「正在删除…」，防止点击确认后按钮瞬间闪回灰色默认文案造成“没点上”错觉。

## [1.32.1] - 2026-12-07

### Fixed
- **补全本地保留会话事件通道门禁，彻底消除最后一处 `/api/agent/[id]/events?format=batch` 404 噪声（`hooks/use-agent-session/useAgentLeaseAndVisibility.ts`）**：
  - 在 `useAgentLeaseAndVisibility` 的可见性重连与租约续期 Effect 依赖和入口补齐 `sessionPending` 守卫，点击尚未落盘的「待核实的提交」会话时不再触发后台事件长轮询或 `/events?format=batch` 探测。
- **扩展 Codex 通知监控未连接/不可达模式静默范围（`lib/codex-attention-monitor.ts`）**：
  - 将中英文断线、未配置与网络不可达特征纳入预期断开过滤，避免未接入 Codex Bridge 时周期性输出冗余警告。

## [1.32.0] - 2026-12-07

### Fixed & Optimized
- **彻底清零「待核实的提交」本地会话点击产生的 404 请求噪音（`hooks/useAgentSession.ts`、`hooks/use-agent-session/useAgentLeaseAndVisibility.ts`、`components/AppShell.tsx`、`components/ChatWindow.tsx`）**：
  - 点击尚未落盘（`submissionPending && !path`）的本地保留会话时，跳过 `/api/sessions/[id]`、`hydrateSelectedSession`、`/api/agent/[id]/lease`、`<DurableStatusBanner>`（`/api/durable`）、`useWebCards` 与 `<SessionUploadRecords>` 的无意义请求，实现 0 个 HTTP 404 静默切入恢复面板。
- **修复全量单测套件全部 15 个历史失败用例（`app/api/agent/new/route.test.mjs`、`lib/new-session-start.test.mjs`、`components/AgentSessionPanel.test.mjs`、`components/CheckpointRollbackModal.test.mjs`、`components/SettingsPanel.test.mjs`）**：
  - 修复多行 `import` 正则剥离与权限/工具白名单 Mock，以及重构后组件源码断言漂移，全量 `npm test` 3,070+ 用例恢复 100% 通过。
- **首屏 JS/CSS 体积深度瘦身（`lib/swarm-list-lite.ts`、`components/app-shell/useUnifiedTasksSync.ts`、`app/layout.tsx`、`components/SettingsPanel.tsx`、`components/AccountPermissionsModal.tsx`、`components/ProjectTrustDialog.tsx`、`app/enhancements.css`）**：
  - 首屏任务同步切换至轻量 `lib/swarm-list-lite.ts`，避免将 2,384 行的 `swarm-panel-state.ts` 打包进主外壳首屏 chunk，并移除切换会话时对 `/api/swarm` 的重复请求。
  - 将 `app/settings.css`（99 KB）从根布局 `app/layout.tsx` 拆分为设置与授权弹窗动态懒加载 CSS；并清理 `app/enhancements.css` 中已废弃无引用的 134 组死样式规则（-31 KB），大幅削减首屏 CSS 下载与解析耗时。
- **前端渲染隔离与后台轮询退避优化（`components/AppShell.tsx`、`components/app-shell/AppShellSidebar.tsx`、`components/app-shell/AppShellTopBar.tsx`、`components/app-shell/AppShellChatWindowArea.tsx`、`hooks/use-agent-session/usePendingSubmissionRecovery.ts`、`components/NewSessionBrandHeader.tsx`）**：
  - 为主外壳三大区域包装 `React.memo` 并将对应 `ctx` 回调聚合对象以 `useMemo` 稳定引用，避免输入或弹窗状态变化触发兄弟面板全树重渲染。
  - 将 `usePendingSubmissionRecovery` 的 3 个独立 8s `setInterval` 合并为单个页面可见性感知的指数退避调度器（`8s → 24s → 60s`）；`NewSessionBrandHeader` 的 30s Codex 状态轮询亦新增 `visibilityState === "visible"` 门禁。
- **服务端内存 TTL 自动回收、Codex 升级缓存磁盘清理与日志降噪（`lib/session-reader.ts`、`lib/runtime-disk-hygiene.ts`、`lib/idle-compaction.ts`、`connectors/codex-bridge/bridge/clients/codex/runtime_control_daemon.py`、`lib/codex-attention-monitor.ts`、`lib/http-dispatcher.ts`）**：
  - 为 `SessionManager` LRU 缓存增加 `15 分钟`空闲 TTL 驱逐与 5 分钟 `.unref()` 后台清扫定时器（同步清理过期会话列表缓存），抑制长时间运行后的 Node RSS 增长。
  - 新增 `pruneCodexAutoUpdateDir` 与 `runtime_control_daemon.py` 升级后自动修剪机制，保留最新 2 个版本并清理超过 24 小时的 `.tmp`/`.part` 残留（同时通过 `idle-compaction.ts` 每 6 小时定期巡检，并保持保护软链目标）。
  - 为 Codex 通知监控增加 45 秒冷启动宽限并静默未连接/断线期预期错误；在未配置 HTTP 代理时改为原生 `undici.Agent`，消除启动日志中的 `UNDICI-EHPA` 刷屏告警。

## [1.31.10] - 2026-12-07

### Fixed & Improved
- **彻底解决侧边栏遗留「待核实的提交」会话无法点击、无法删除的问题（`lib/prompt-submissions.ts`、`components/PendingDiscardButton.tsx`、`components/SessionSidebar.tsx`、`components/SavedPromptMenu.tsx`、`components/chat-window/PendingSessionRecoveryCard.tsx`、`components/AppShell.tsx`）**：
  - 新增显式人工移除能力 `discardPromptSubmission` 与 `discardPromptSubmissionsForSession`：无论 Pi 还是 Codex（含缺失 `clientAttemptId` 的旧版异常记录），确认移除后均会立即从内存、IndexedDB（`agent-web-prompt-submissions-v1`）与 `sessionStorage` 兜底副本中彻底清除，且刷新后不会再被服务端快照复活；同时保持自动回执核对 `releasePromptSubmission` 原有安全护栏不变。
  - 在「待核实的提交」行右侧提供极简两步原地确认移除按钮（`.is-confirming`「确认移除」，支持点外重置、`Escape` 仅取消确认与 4.5s 自动复位，零弹窗干扰），并在 `SavedPromptMenu` 每条「已保留消息」旁同步补充「移除 / 确认移除」按钮。
  - 解除非 `new:` 草稿阶段的 `submissionPending` 会话行点击限制（保留右键磁盘菜单屏蔽契约与零 404 悬停预取）：点击「待核实的提交」后直接在主视图展示极简 `PendingSessionRecoveryCard`，可展开原文、一键复制、核对回执状态、下载保留图片，或直接移除该记录并回到正常新建会话状态。

## [1.31.9] - 2026-12-07

### Fixed & Improved
- **消除窄屏「账号与密码」改密表单底部空白间距（`app/settings.css`、`tests/settings-change-password.pw.mjs`）**：
  - 将 `.settings-password-status-slot` 基础规则由 `flex: 1 1 180px` 调整为 `flex: 1 1 auto`，并在 `@container settings-main (max-width: 580px)` 与 `@media (max-width: 720px)` 竖向堆叠断点中显式设为 `flex: 0 0 auto` 且 `:empty` 隐藏，彻底消除空提示状态下纵向 `flex-basis: 180px` 造成的空白高度。
  - 在 `tests/settings-change-password.pw.mjs` 增加折叠屏与手机端「确认新密码输入框底部到更新密码按钮顶部间距 `<= 40px`」回归断言。

## [1.31.8] - 2026-12-07

### Fixed & Improved
- **支持直接在「设置 › 常规」修改登录密码，并打通环境变量主管理员 `Pi Admin (@pi)` 改密持久化（`lib/web-users.ts`、`app/api/web-users/route.ts`、`components/settings/ChangePasswordForm.tsx`、`components/SettingsPanel.tsx`）**：
  - 在 `设置 › 常规` 新增极简「账号与密码」卡片，集中展示当前登录身份徽章、修改登录密码表单（三项带显隐开关输入框、前端校验及行内状态提示）与「退出登录」按钮；保留所有端宽自适应（宽屏 3 列、窄屏/折叠屏/手机端自动单列堆叠）。
  - 新增 `changeLegacyAdminPassword` 与 `legacyAdminPasswordHash` 持久化覆盖：当主管理员 `@pi` 修改密码后，立即以 scrypt 哈希保存新密码、拒收旧的 `PI_WEB_PASSWORD`、使旧 `v1` Cookie 全部失效，并为当前浏览器自动签发平滑续期的 `v2` Cookie（同时同步升级 `/api/health?detail=1`、`/api/durable`、`/api/notifications/feishu` 鉴权）。
  - 收口重复与损坏入口：移除 `UsersSettingsPanel` 中的重复改密卡片，让「我的账户与权限」弹窗统一复用 `ChangePasswordForm` 与对齐后的 `update_personal_rules` / `change_password` 动作，覆盖主管理员、子管理员与普通成员全角色。

## [1.31.7] - 2026-12-07

### Fixed & Improved
- **设置 › 模型窄屏供应商切换优化为紧凑下拉菜单（`components/models-config/ModelsProviderDropdown.tsx`、`components/ModelsConfig.tsx`、`app/settings.css`）**：
  - 在窄屏、折叠屏与竖屏容器（`@container config-panel (max-width: 580px)`）下，将原本占用上方大面积纵向高度的供应商平铺列表自动收起为单行紧凑下拉切换栏（展示当前供应商图标、名称、模型后代标识、`已启用/总数` 角标与独立「添加」按钮），将上方纵向占用由 ~280px 压减至 ~50px，为下方的参数配置与「可用模型」开关列表腾出最大浏览操作空间。
  - 宽屏与桌面视图（`> 580px`）保持原有的双栏布局与树状导航不变；下拉菜单支持点击外部自动收起与 `Escape` 精准关闭（不误关外层设置面板），并同步适配深色/浅色主题。
  - 补充 `components/ModelsConfig.test.mjs` 与 `tests/v131-2-custom-provider-models.pw.mjs` 桌面/折叠屏/手机端多视口自动化回归测试。

## [1.31.6] - 2026-12-07

### Fixed & Improved
- **新增应用级中文异常兜底边界与静态分片更新自动自愈（`app/error.tsx`、`lib/chunk-load-recovery.ts`）**：
  - 针对浏览器长期打开跨版本部署页切换视图时可能触发未捕获 `ChunkLoadError` 并落入英文 `"This page couldn't load"` 死胡同的问题，新增 `lib/chunk-load-recovery.ts`（带 15 秒冷却防死循环的 `shouldAutoReloadForChunkError` 与嵌套错误识别 `isChunkLoadError`）与极简中文 `app/error.tsx` 边界，检测到分片失效时自动刷新加载新版，其余异常提供「重试 / 刷新页面」恢复入口。
- **全面优化 Pi 会话删除耗时与客户端刷新去重（`app/api/sessions/[id]/route.ts`、`lib/native-session-navigation-engine.ts`、`lib/session-delete.ts`、`bin/usage-guard/pi-usage-seal-worker.cjs`、`bin/usage-guard/generate-usage-ledger.js`、`lib/native-registry-helpers-engine.ts`、`components/SessionRowMenu.tsx`）**：
  - 客户端删除前置校验：当 `GET /api/sessions/[id]?lookup=1&usageGuard=...` 返回 `running: false` 且 `usageDeleteGuard >= 1` 时直接放行，跳过全量 `GET /api/sessions?engine=pi&force=1` 与 `tail=1` 解析；`running === true` 时精准拦截。
  - 服务端删除规划：`executeDeleteSessions` 复用增量目录缓存代替强制全量重建（未索引文件仍由 `prepareSessionDelete` 兜底识别），并将子会话归属与 surviving-child `parentSession` 头扫描改为 16 并发读取。
  - 用量封存 Worker 极速通道：`pi-usage-seal-worker.cjs` 为已封存且文件未变更会话新增 Fast Path A（直接校验 `stat`/`sha256` 跳过 80MB+ 状态解析与 90MB 重写），为新会话/追加会话新增 `patchLedgerForSessions` 增量账本补丁（仅重算受影响会话分桶并在异常时回退全量重建）。
  - 删除成功后移除重复的全量列表刷新与冗余 `onRefresh()` 调用。
- **HTTP 局域网 `randomUUID` 细节加固（`lib/prompt-submissions.ts`、`components/MermaidBlock.tsx`）**：将仅残留的 `"randomUUID" in crypto` 判断收口为 `typeof crypto.randomUUID === "function"`。

## [1.31.5] - 2026-12-07

### Fixed & Improved
- **全面修复 HTTP 局域网非安全上下文（`!window.isSecureContext`）下的加密与剪贴板崩溃（`hooks/use-agent-session/session-types-and-utils.ts`、`hooks/use-agent-session/useSessionTreeActions.ts`、`hooks/use-agent-session/runSessionSend.ts`、`lib/prompt-submissions.ts`、`hooks/use-agent-session/runBuiltinSlashCommand.ts`、`components/ExcelSheetPreview.tsx`）**：
  - 新增并统一使用 `createClientUuid()`（按 `crypto.randomUUID` → `crypto.getRandomValues` RFC 4122 v4 → 随机时间戳回退），彻底修复通过局域网 HTTP 地址访问时点击消息分支「新会话」（Fork）以及新建会话发送前按停止保存草稿触发 `crypto.randomUUID is not a function` 未捕获异常的问题；`runSessionSend.ts` 同步采用内联兼容实现，兼容测试沙箱环境。
  - 将 `lib/prompt-submissions.ts` 中 `reconcileDurableHandoff` 依赖仅 HTTPS 可用的 `crypto.subtle.digest` 替换为仓库内置纯 JS `fast-sha256`，保证在 HTTP 局域网环境下也能一致生成 256 位内容指纹并正常对账恢复状态。
  - 将 `/copy` 内置指令（`runBuiltinSlashCommand.ts`）与表格预览「复制数据」（`ExcelSheetPreview.tsx`）由裸 `navigator.clipboard.writeText` 迁移至带 `execCommand("copy")` 自动回退的 `@/lib/clipboard` `copyText()`。
- **修复启动前停止被误判为「发送结果待确认」与错误弹窗问题（`lib/native-session-cache-engine.ts`、`lib/agent-client.ts`、`hooks/use-agent-session/runSessionSend.ts`、`hooks/useAgentSession.ts`）**：
  - 为 `prepareStopRuntimeForPromptImpl` 在真正发出网络请求前被用户停止或重载保护失败标记显式语义（`preDispatchStop` / `preDispatchRejected`），由 `sendAgentCommand` 转为明确拒收（`prompt_rejected`, `accepted: false`），不再误走 `readPromptReceipt` 不确定恢复兜底或弹出红色错误卡片；发送区与排队发送链路在主动停止后改为温和 info 提示、自动退回输入框并立即恢复空闲状态。
- **无障碍与自动化回归（`components/chat-input/ChatInputBanners.tsx`、`lib/http-lan-compat.test.mjs`）**：
  - 为输入框图片附件缩略图移除按钮补充 `aria-label="移除图片"` 与 `title="移除图片"`，并新增覆盖无 `crypto.randomUUID`/`crypto.subtle`/`navigator.clipboard` 与启动前停止分类的回归单测。

## [1.31.4] - 2026-12-07

### Fixed & Improved
- **根治新会话复用 `new:initial:...` 草稿键误报阻断发送（`lib/draft-store.ts`、`components/chat-input/chatInputImperativeOps.ts`）**：
  - 修复静态复用键 `new:initial:<cwd>` 在多次刷新、跨标签或 `rekeyDraft` 后因 IndexedDB 残留记录版本/内容差异或用户关闭 `composer-draft-cache`、携带仅内存 `inline-text` 文件/预览 URL、在迁移期间继续输入而永久标记 `blocked` 并中止发送的缺陷；新增 `toDurableRecoveryDraft` 过滤仅内存字段，对无已提交恢复操作（`operations.length === 0`）的临时新会话键自动完成版本对账与重试，并在浏览器 `storage_unavailable` 场景安全回退至内存与 legacy 迁移。
- **消除「草稿迁移未确认」三连叠加弹窗与停止按钮假死（`hooks/use-agent-session/runSessionSend.ts`、`hooks/useAgentSession.ts`、`hooks/use-agent-session/useSessionModelsAndTools.ts`）**：
  - 修复 `beforeDispatch` 先弹橙色警告再抛出同一异常被 `catch` 二次红错上报，随后又对未切换成功的 `sid` 调用 `restoreRejectedIdentity` 触发第三张「草稿恢复尚未确认」弹窗的级联放大缺陷；改由单一清晰提示退回原文并释放未发出本地记录，同时同步清除 `preparationRef` 与新会话未发出场景下的 `agentRunning` 状态，彻底消除输入框卡在「立即引导 / 排队」与红色停止按钮的问题。
  - 将后台自动恢复持久思考深度的 `handleThinkingLevelChange` 标记为 `silent`，并屏蔽 `handleAbort` 的 `AbortError` 噪音弹窗与卸载竞态提示。
- **通知去重合并、紧凑化 `NoticeShelf` 与防遮挡视口限高（`hooks/use-agent-session/session-types-and-utils.ts`、`hooks/use-agent-session/useNoticeQueueController.ts`、`components/NoticeShelf.tsx`、`components/ChatWindow.tsx`）**：
  - 在 `noticeReducer` 中对相同提示文案就地去重合并（递增 `×N` 计数并保留更高严重级别）并将同时可见上限由 5 条收紧为 3 条、收敛警告/操作提示驻留时长（8s / 15s）。
  - 重构 `NoticeShelf` 卡片为紧凑风格，移除重复的右上角文字复制按钮与默认铺开的「复制问题信息」大按钮墙，将排障操作与「查看处理方式」统一收纳至错误/可恢复通知的折叠区域；同步为浮动通知容器增加高度上限，防止在折叠屏或手机端遮挡底部输入框。
- **单元与多视口 Playwright 回归（`tests/v131-4-draft-migration-and-notices.test.mjs`、`tests/v131-4-draft-migration-and-notices.pw.mjs`、`scripts/pw-tier-manifest.json`）**：补充真实 IndexedDB 重建对账、关闭草稿缓存迁移/恢复、预发送回滚、`noticeReducer` 去重及 `1280×800` / `760×844` / `390×844` 零遮挡浏览器验收，并同步 `pw-tier-manifest.json`（83 项）。

## [1.31.3] - 2026-12-06

### Fixed & Improved
- **桌面端底部输入框与消息内容区严格对齐（`components/ChatInput.tsx`、`components/ChatWindow.tsx`、`components/ComposerQueue.css`、`app/composer.css`）**：取消桌面端 `+ 96px` 越界加宽，同步消费包含 minimap 导览轨道与经典滚动条槽位在内的 `columnEndInset` 与 `16px` 水平内边距，使消息气泡与底部输入框（含上方队列与新会话上下文胶囊）左右边缘在桌面端像素级对齐。
- **修复暗黑单色主题 `提交` 按钮白底白字 + 新增顶栏 Git 交付显隐开关（`components/GitDeliveryPanel.tsx`、`lib/topbar-git-state.ts`、`components/app-shell/useAppShellLayoutAndPanels.ts`、`components/app-shell/AppShellTopBar.tsx`、`components/app-shell/AppShellModals.tsx`、`components/SettingsPanel.tsx`）**：将 3 处 `background: var(--accent)` 按钮前景色由硬编码 `#fff` 修正为 `var(--accent-contrast)` 并提亮下拉箭头；同时在「设置 › 常规」新增默认关闭的「顶栏显示 Git 交付（分支 / Diff / 提交）」开关（`agent-web:topbar-git:visible`），保持默认顶栏清爽并保留侧边栏 Git 与 Swarm Diff 审阅能力。
- **模型友好显示名 SSR 首屏注水消除刷新闪烁（`lib/models-cache.ts`、`lib/model-names-bootstrap.ts`、`lib/sidebar-bootstrap.ts`、`app/page.tsx`、`hooks/use-agent-session/useSessionModelsAndTools.ts`、`components/chat-input/useChatInputUndoAndEffects.ts`）**：通过 `readBootstrapModelNames` 在 `app/page.tsx` SSR 首屏阶段直读 `models.json` 与暖缓存并通过 `ShellBootSnapshot.initialModelNames` 透传给会话 Hook，结合客户端 `pi-awp-model-names-v1` 与 `provider:modelId` 键拆分回退，使消息头与底部模型选择器首帧即显示友好名称（如 `Deepseek-V4.1-Flash (x0.00)`），告别刷新瞬间闪烁原始 slug。
- **免费模型回合摘要去噪 & 测试同步（`components/NativeTurnUsage.tsx`、`tests/v131-3-chat-polish.test.mjs`、`tests/v131-3-chat-polish.pw.mjs`、`tests/v130-16-*`、`tests/v130-18-*`、`tests/v130-20-*`、`tests/v130-9-*`）**：0 费用回合不再展示 `$0.0000` 尾缀，补充单测与 Playwright 视觉/对比度回归测试并同步 `pw-tier-manifest.json`（82 项）。

## [1.31.2] - 2026-12-06

### Changed & Improved
- **设置 › 模型自定义 Provider 交互收口与右侧开关列表统一（`components/ModelsConfig.tsx`、`components/models-config/ProviderDetail.tsx`、`components/models-config/CustomProviderModelsSection.tsx`、`components/models-config/ModelDetail.tsx`、`app/settings.css`）**：左侧导航树对自定义 Provider（如 `workbuddy2api`）统一收口为单级 Provider 节点，不再将全部子模型与多选/排序操作条直接铺在侧栏下方；点击自定义 Provider 后在右侧呈现紧凑连接配置表单与对齐内置/API Key Provider 视觉一致的「可用模型」列表（含 `已启用 X/Y`、全部开启/关闭、按筛选范围开关、关键词过滤、导入模型、`+ 模型`、`A–Z` 排序、多选批量删除、拖拽与 `Alt+↑/↓` 调序、未保存提示以及逐模型独立开关）；点击模型行进入 `ModelDetail` 参数详情并支持顶部 `← {provider}` 一键返回，同时保持左侧对应 Provider 节点高亮。
- **多语言、单测与 Playwright 多视口回归同步（`lib/i18n/messages/{zh-CN,zh-TW,en}.ts`、`components/ModelsConfig.test.mjs`、`components/EnabledModelsSection.test.mjs`、`tests/v131-2-custom-provider-models.pw.mjs`）**：补齐三语提示文案与 `buildCustomModelRows` 纯函数单测，并新增覆盖 `1280×800`（深/浅色）与 `390×844` 移动端的 Playwright 核心交互验收用例。

## [1.31.1] - 2026-12-06

### Changed & Improved
- **会话标签视觉重构：字节跳动 Semi Design `square-light` 极简扁平风格（`app/globals.css`、`app/enhancements.css`、`app/settings.css`）**：彻底移除 v1.30.19 起使用的多层级渐变、亮白内描边、`::before` 反光条、`backdrop-filter` 模糊投影及冗余圆点；侧边栏会话标签、顶部搜索标签筛选条及「设置 → 标签」预览统一收敛为 `3px` 小方角、无边框、`15%` 轻柔同色底与清晰浅/深对比文字（深色采用柔和粉彩高可读字色，浅色保持清晰深墨字色），同时保留标签选择浮层内的清晰色块标识与多标签 `+N` 紧凑计数。
- **视觉与契约回归同步（`tests/v130-19-liquid-glass-tags.test.mjs`、`tests/v130-19-liquid-glass-tags.pw.mjs`）**：同步切换契约与多主题 Playwright 断言至 `3px` 无框无点扁平规范并复核暗/亮双主题渲染表现。

## [1.31.0] - 2026-12-06

### Changed & Improved
- **顶栏三入口合并为统一「任务与协作」及真实状态对账（`lib/unified-tasks.ts`、`components/app-shell/useUnifiedTasksSync.ts`、`components/app-shell/UnifiedTasksPopover.tsx`、`components/app-shell/AppShellToolbar.tsx`、`components/app-shell/AppShellTopBar.tsx`、`components/app-shell/topbar-overflow.ts`、`components/app-shell/topbar-popover-geometry.ts`）**：将原先分散在顶栏的 `Agents`（Pi 子会话）、`子Agent`（Codex 原生子智能体）与 `协作`（Swarm）收口为单一动态入口「任务与协作」，点击展开统一浮层，默认将进行中/待拍板/待审阅任务置顶并把历史任务折叠至最近 5 条（支持按需展开全部与直达 `+ 发起并行协作` / Codex 任务树 / 协作看板）；采用 `reconcileSubagentStatus`、实时运行会话集合、Codex 父运行态/归档态与 Swarm `waitingDecisionWorkers`/`unmergedWorkers` 严格对账，顶栏徽章仅统计真正活跃、待拍板与待合入数，无活跃任务时保持轻量图标态并在窄屏自动收入 `⋮` 溢出菜单；同步保持事件驱动与按需拉取（零空闲 `setInterval` 轮询）。
- **SwarmPanel 极简默认创建态与 100% 全能力可折叠保留（`components/SwarmPanel.tsx`、`components/swarm-panel-state.ts`、`app/swarm.css`）**：新建协作默认呈三步极简表单（① 一句话目标 ② 并行调研只读 / 开发并验收 / 多方案对比三策略卡片 ③ Git Worktree 隔离开关），原有 `chain` 模板、自动规划、并发度、引擎切换、`Durable`、自动续跑、角色模型及逐成员 DAG 编排等全部高级能力完整收纳至按需懒渲染的 `▸ 高级参数与自定义编排` 折叠区；运行看板重点突出成员进度、请示拍板与纠偏，`Shared Message Board` 默认折叠为 `▸ 内部协同日志 (N)` 且含 Worktree 变更的任务可一键直达 `Git 交付 / Diff 审阅`。
- **子会话平滑返回主对话导航（`components/ChatWindow.tsx`、`components/CodexSubagentsPanel.tsx`、`components/AgentSessionPanel.tsx`、`components/AppShell.tsx`、`app/globals.css`）**：切入 Pi 子会话查看细节时顶部呈现粘性 `← 返回主对话` 面包屑栏（含父会话标题、实时/对账状态及运行中快捷中止按钮），桌面与 390px 手机均无需再去顶栏深层翻找；Codex 子智能体面板与 Swarm 看板补齐 `← 任务列表` 返回跳转，并修复历史状态残留与未知状态显示问题。
- **测试矩阵与多视口浏览器验收（`lib/unified-tasks.test.mjs`、`tests/v131-0-unified-tasks-and-swarm.test.mjs`、`tests/v131-0-unified-tasks-and-swarm.pw.mjs`、`components/SwarmPanel.test.mjs`、`tests/v130-18-topbar-unification.pw.mjs`）**：新增统一任务对账单测、组件契约与覆盖 `1280x800`、`760x844`、`390x844` 三视口的 Playwright 视觉/交互回归，并同步更新 `scripts/pw-tier-manifest.json`（80 项：`tier1` 22 / `tier2` 58 / `tier3` 0）。

## [1.30.20] - 2026-12-06

### Fixed & Improved
- **顶栏动态优先级溢出收纳与 Antigravity 风格 `⋮` 三点下拉菜单（`components/app-shell/topbar-overflow.ts`、`components/app-shell/TopbarOverflowMenu.tsx`、`components/app-shell/AppShellTopBar.tsx`、`components/app-shell/AppShellToolbar.tsx`、`components/app-shell/useAppShellLayoutAndPanels.ts`、`components/GitDeliveryPanel.tsx`、`app/globals.css`）**：彻底移除顶栏横向溢出隐形滚屏裁切（`.ag-topbar-bar { overflow: hidden }`），改以 `ResizeObserver` 实时测算可用宽度并按优先级自动将放不下的功能收口至右侧 Antigravity 风格竖排三点 `⋮` 下拉菜单（桌面宽松视口下全量展示、窄屏/折叠屏/打开右侧面板或手机端自动收起为 `⋮` 菜单），菜单支持按动作组与面板 `›` 组分组、状态徽章展示（分支、Agent 数、权限模式、上下文占比）、直接触发统一顶栏浮层，并彻底消除手机端横条遮挡顶部状态栏的体验问题。
- **单测与多视口浏览器验收（`components/app-shell/topbar-overflow.test.mjs`、`tests/v130-20-topbar-overflow-menu.test.mjs`、`tests/v130-20-topbar-overflow-menu.pw.mjs`）**：新增溢出优先级算法与定位单测、顶栏三点菜单契约测试及覆盖折叠屏 `760x844`（含拉宽回弹至 `1440px` 自动展开）与手机 `390x844` 的 Playwright 实测，并同步更新 `scripts/pw-tier-manifest.json`（79 项：`tier1` 21 / `tier2` 58 / `tier3` 0）。

## [1.30.19] - 2026-12-06

### Fixed & Improved
- **会话标签内敛液态玻璃视觉升级（`app/globals.css`、`app/enhancements.css`、`app/settings.css`、`components/session-sidebar/SessionSidebarItemHelpers.tsx`、`components/SessionSearch.tsx`、`lib/native-session-search-engine.ts`、`components/settings/TagsSettingsPanel.tsx`、`components/NativeSessionTagsPopover.tsx`）**：将原先 4px 直角偏暗浑浊的标签徽章与筛选胶囊统一重构为与 Google Antigravity 黑曜石风格融为一体的内敛液态玻璃胶囊（`9999px` 圆润轮廓、`blur(12px) saturate(135%)`、上下弯月面折射渐变与细微顶部高光丝带 `::before`、柔化珍珠质感色点与低饱和染色文字，并补齐浅色主题清透晶玻对应配色）。
- **单测与浏览器视觉验收（`tests/v130-19-liquid-glass-tags.test.mjs`、`tests/v130-19-liquid-glass-tags.pw.mjs`）**：新增 3 项契约/SSR 单测与覆盖深/浅双主题侧边栏标签、筛选栏、设置标签表格及零重叠行高的浏览器实测，并同步更新 `scripts/pw-tier-manifest.json`（78 项：`tier1` 20 / `tier2` 58 / `tier3` 0）。

## [1.30.18] - 2026-12-06

### Fixed & Improved
- **顶栏全部下拉菜单与浮层统一规范（`components/app-shell/topbar-popover-geometry.ts`、`components/app-shell/useAppShellLayoutAndPanels.ts`、`components/app-shell/AppShellTopBar.tsx`、`components/app-shell/AppShellToolbar.tsx`、`app/globals.css`）**：将顶栏所有弹出层（`Agents`、`Codex 子Agent`、`分支`、`协作 Swarm`、`快照回滚`、`🛡 安全权限`、`Git 交付`、`🐛 调试`、`上下文 / Token`）统一收口为 `document.body` Portal 下滑的 Antigravity 悬浮卡片（`#17171b` `--ow-menu-bg`、`14px` 圆角、统一边框投影与 `.pi-native-menu-motion`），由单一互斥协调器控制并全面支持点外点击关闭、`Escape` 收起、桌面两档宽就近锚定（列表 `320-400px` / 协作调试信息 `720-860px`）以及折叠屏/手机端视口自适应防裁切。
- **协作与快照从抽屉/模态框收口为顶栏下拉卡片（`components/SwarmPanel.tsx`、`app/swarm.css`、`components/CheckpointRollbackModal.tsx`、`app/checkpoint-ui.css`）**：取消 `SwarmPanel` 侧滑全高黑底遮罩与 `CheckpointRollbackModal` 全屏居中黑框，改以平滑顶栏下拉浮层呈现且不遮挡或隐藏底部输入框，同时保留快照危险回滚前防误触机制与原 `E2E` 测试契约。
- **去除会话统计斜向扫光遮罩与补全关闭交互（`components/app-shell/AppShellStyles.tsx`、`components/AgentSessionPanel.tsx`、`components/CodexSubagentsPanel.tsx`、`components/DebugPanel.tsx`、`components/BranchNavigator.tsx`、`components/ToolSafetyModeMenu.tsx`、`components/GitDeliveryPanel.tsx`）**：删除 `.session-info-popover::after` 导致斜向亮暗分界的 `session-info-light-wash` 动画与背景色覆盖，全系列面板补齐统一顶部标题栏与右上角 `×` 关闭按钮，并将 `GitDeliveryPanel` 从易被横滚裁切的 `position: absolute` 升级为顶栏 Portal 菜单。
- **单测与多视口浏览器验收（`components/app-shell/topbar-popover-geometry.test.mjs`、`tests/v130-18-topbar-unification.test.mjs`、`tests/v130-18-topbar-unification.pw.mjs`）**：新增 3 项几何算法单测、4 项顶栏统一架构契约测试与覆盖 `1280x800`、`760x844`（折叠屏分屏）及 `390x844`（手机）视口的浏览器互斥/对齐/动效实测，并同步更新 `scripts/pw-tier-manifest.json`（77 项：`tier1` 19 / `tier2` 58 / `tier3` 0）。

## [1.30.17] - 2026-12-06

### Fixed & Improved
- **纯白单色品牌标识与 Antigravity 深黑曜石输入框配色（`components/PiWebBrand.tsx`、`lib/branding.ts`、`lib/tab-favicon.ts`、`app/icon.svg`、`public/icons/*`、`public/offline.html`、`app/globals.css`、`app/composer.css`、`components/ComposerQueue.css`）**：将蓝紫渐变图标统一替换为纯白单色镂空设计（浅色主题保持高对比度深色）；深色模式 `--chat-composer-bg` 由 `#363636` 调整为贴近 Antigravity 输入框的 `#16161a`，并修复 `html.dark` 对 `black` 主题输入框的误覆盖。
- **新会话居中英雄区与贴底输入框布局（`components/ChatWindow.tsx`、`components/NewSessionBrandHeader.tsx`）**：将新建会话品牌标志与版本信息居中呈现于画布上方开阔区域，将输入框稳定锚定在页面底部并附带简洁工作区/引擎上下文胶囊，消除大面积底部悬空。
- **Durable 功能收纳至 `+` 菜单并加固移动端/分屏浮层防溢出（`components/NativeComposerAddMenu.tsx`、`components/chat-input/NativeComposerModeControls.tsx`、`components/chat-input/ChatInputDurableControl.tsx`、`components/chat-input/useDurableComposerControls.ts`、`components/ModelSelector.tsx`、`components/chat-input/ChatInputPopovers.tsx`、`components/app-shell/useAppShellLayoutAndPanels.ts`）**：默认不在输入栏常驻 `🛡 Durable` 按钮，统一收纳入 `+` 菜单的“持久化模式”与“Sidecar 状态”条目（开启持久模式时仍显示激活胶囊提示）；将 `Pi Durable Sidecar 状态` 弹窗重构为 `createPortal` 视口边界自适应定位并添加关闭按钮，同步修复窄分屏下 `ModelSelector` 右侧挤压、顶栏横向溢出及斜杠菜单网格自适应。
- **单测与 Playwright 全景回归（`tests/v130-17-layout-and-popovers.test.mjs`、`tests/v130-17-layout-and-popovers.pw.mjs`）**：新增 4 项单测及覆盖 `1280x800`、`760x844`（含侧边栏分屏）与 `390x844` 手机视口的浏览器验收，同步更新 `scripts/pw-tier-manifest.json`（76 项：`tier1` 18 / `tier2` 58 / `tier3` 0）与 `docs/testing/pw-inventory.md`。
## [1.30.16] - 2026-12-06

### Fixed & Improved
- **右侧会话导航自适应收缩、队列避让优先与内部滚动（`components/ChatMinimap.tsx`、`components/ChatMinimap.module.css`）**：对话轮次较少时右侧导航栏不再僵硬拉伸铺满全屏高度，而是仅按已加载节点实际所需高度收缩并圆角收尾；最大底部严格限定在输入框上方，且当输入框上方出现排队队列时优先为队列让路、进一步向上退让留白；轮次过多超出可用高度时，支持通过鼠标滚轮与触屏竖向拖动顺畅上下滚动浏览。
- **输入框加宽对齐与“继续”图标化精简（`components/ChatInput.tsx`、`app/composer.css`、`components/ComposerQueue.css`）**：移除输入框外层对右侧迷你栏的冗余 `36px` 额外内缩、改为更紧凑对称的左右留白并放宽桌面端最大宽度（同步对齐上方队列容器），带来接近 Antigravity 的舒展输入空间；去掉空闲恢复按钮上的“继续”两字，改为 `24×24px` 极简圆形向上箭头图标，点击仍保持原有一键发送“继续”功能。
- **修复子 Agent 面板陈旧“运行中”误显示 Bug（`lib/subagent-session-snapshot.ts`、`lib/session-list.ts`、`lib/subagent-runtime.ts`、`lib/rpc/rpc-session-queries.ts`、`app/api/sessions/[id]/route.ts`）**：历史子会话若因进程重启或异常中断未写入终态 `agent-web:subagent-result`、磁盘残留 `status: "running"` / `"queued"`，现在会在会话列表汇总、RPC 会话读取、子 Agent 详情查询与单会话接口统一与内存活跃运行态对账，无活跃执行实例时自动纠正为 `interrupted`（“已中断”）而非永久卡在“运行中”。
- **单测与浏览器回归（`tests/v130-16-ui-and-subagent-fixes.test.mjs`、`tests/v130-16-minimap-composer.pw.mjs`）**：新增 4 项单元/契约测试及 Playwright 全流程浏览器验收（覆盖短对话导航贴合收缩、队列避让优先级、滚轮与 CDP 触摸滚动、宽输入框点击无字继续按钮发送及子 Agent 状态纠偏），并同步更新 `scripts/pw-tier-manifest.json`（75 项：`tier1` 17 / `tier2` 58 / `tier3` 0）与 `docs/testing/pw-inventory.md`。

## [1.30.15] - 2026-12-06

### Added & Improved
- **各家模型/供应商独立品牌小图标系统（`lib/model-brand.ts`、`components/ModelLogo.tsx`）**：将底栏输入框（`components/chat-input/ChatInputLazyControls.tsx`）、模型选择器触发按钮/分组头部/下拉列表选项（`components/ModelSelector.tsx`）、设置页自定义供应商与模型列表（`components/ModelsConfig.tsx`）及助手回复模型头部（`components/MessageView.tsx`）中原先通用的芯片占位图标替换为按模型家族与供应商自动匹配的品牌矢量小图标（支持 Gemini 四色星芒、Claude 星爆、OpenAI/GPT/Codex 花结、DeepSeek、Qwen、GLM/Z.AI、Kimi、MiniMax、Grok/xAI、Mistral、Meta Llama、Xiaomi MiMo 等 29+ 品牌及未选模型的极简线框星标）。
- **中转网关模型名优先解析（`resolveModelBrand` / `resolveProviderGroupBrand`）**：支持对 `sub2api`、`sub2api_cpa`、OpenRouter 等代理网关下的 `gpt-6.1-sol`、`gemini-3.8-flash-high` 等模型优先按真实模型家族识别品牌，避免全部回退成单调占位符；并在所有内联渐变/裁剪定义中使用 `React.useId()`，消除 DOM ID 冲突并修复 Kimi 图标在浅色主题下的可见性。
- **单测与 Playwright 浏览器验收（`lib/model-brand.test.mjs`、`tests/v130-15-model-logos.pw.mjs`）**：新增品牌解析规则与 SSR 渲染单测、桌面（`1280x800` 深色）/移动端（`390x844` 浅色）交互切换与全图标尺寸浏览器测试，并同步 `scripts/pw-tier-manifest.json`（74 项：`tier1` 16 / `tier2` 58 / `tier3` 0）与 `docs/testing/pw-inventory.md`。

## [1.30.14] - 2026-12-06

### Fixed & Improved
- **插件开关变更与 React 视图事件同步修复（`lib/enhancements-runtime/registry-and-sidebar.ts`、`lib/enhancements-runtime/index.test.mjs`）**：修复 `onSettingsChange` 仅派发单数事件名 `pi-enh-settings-change` 而 React 订阅方监听 `pi-enh-settings-changed` 的命名不一致缺陷；在 `onPluginStateChanged` 切换 `task-tool-auto-collapse`、`compaction-auto-collapse`、`model-generation-speed` 时同步派发 `pi-enh-process-collapse-change`、`pi:compaction-preferences-change`、`pi:native-model-speed-change` 并调用 `syncAllTaskToolAutoCollapse()`，确保禁用后重新开启可即时生效（解决 `test:e2e:v113` Gate 5 重新开启折叠回归），并在 `lib/enhancements-runtime/index.test.mjs` 新增事件回归测试。
- **隐藏项目读取/保存失败提示与重试接线恢复（`components/SessionSidebar.tsx`、`components/session-sidebar/SessionSidebarProjectDropdown.tsx`、`components/session-sidebar/useSessionSidebarHiddenProjects.ts`）**：补回 v1.26.0 模块拆分时遗漏的 `hiddenProjectsError` 传入与 `refreshHiddenProjects` 导出，在项目下拉面板恢复展示 `[role="alert"]` 失败告警与重试按钮，修复 `tests/hidden-projects-browser.pw.mjs` 回归失败。
- **Tier 2 Playwright 全量 58 项回归清零（`tests/file-engine-context.pw.mjs`、`tests/prompt-stop-admission-browser.pw.mjs`、`tests/native-turn-duration-popover.pw.mjs`、`tests/workgroup-sidebar-component.pw.mjs`）**：
  - `tests/file-engine-context.pw.mjs` 补充处理 `/api/web-users` 与 `/api/git/deliver` 全局端点并将引擎上下文断言精确限定在文件/Git 上下文接口。
  - `tests/prompt-stop-admission-browser.pw.mjs` 同步 `hooks/use-agent-session/runSessionSend.ts` 拆分与 `draftStore` 映射，消除浏览器评测夹具 `ReferenceError: draftStore is not defined`。
  - 将误置于 `components/NativeTurnDuration.test.mjs`（会被无 Chromium 的 `npm test` glob 捕获）的真实浏览器测试迁移为 `tests/native-turn-duration-popover.pw.mjs` 并纳入 `scripts/pw-tier-manifest.json`（73 项：`tier1` 15 / `tier2` 58 / `tier3` 0）；并为 `tests/workgroup-sidebar-component.pw.mjs` 点击切换会话补充 `page.waitForFunction` 异步预取对齐等待，消除高并发下竞态偶发失败。
- **无头单测 vs Playwright 静态边界门禁（`scripts/run-pw-tier.mjs`、`scripts/run-pw-tier.test.mjs`）**：新增 `isHeadlessUnitTestScriptName`、`detectPlaywrightDependency`、`validateNoBrowserSpecsInUnitScripts`，接入 `validateManifest` 与 `npm run test:pw:check-manifest`，在 CI 无 Chromium 阶段静态拦截任何混入 `npm test`、`test:stability`、`test:contracts`、`test:v*`（含 glob 模式）的 Playwright/`*.pw.*` 用例并配套 7 项单元测试。

## [1.30.13] - 2026-12-05

### Visual & UI Polish (Google Antigravity Inset-Sheet Theme)
- **Google Antigravity Obsidian Inset-Sheet Architecture (`app/globals.css`, `components/AppShell.tsx`, `components/app-shell/AppShellSidebar.tsx`, `components/app-shell/AppShellTopBar.tsx`, `components/app-shell/AppShellChatWindowArea.tsx`, `components/SessionSidebar.tsx`)**:
  - Introduced two-tier surface layering matching Google Antigravity: graphite outer shell (`#111114` dark / `#f3f4f6` light) framing a deep obsidian rounded conversation canvas (`#070708` dark / `#ffffff` light, `12px` radius, `8px` gutter, `1px` inset hairline rim) and seamless borderless topbar.
  - Harmonized split right-hand file/terminal drawer on wide desktops to sit as a companion rounded inset sheet when open while resetting cleanly when closed.
  - Upgraded sidebar session rows to floating pill items (`border-radius: 9px`, `6px` horizontal inset, `#1f1f24` active pill + crisp rim), softened sidebar header dividers, and polished project switcher triggers.
  - Refined Markdown typography (`-0.015em` heading tracking), `#141418` rimmed inline code chips, flat hairline dividers, `10px` rounded tables and fenced code blocks, while keeping the `.chat-composer-card` input box, white monochrome primary accent, and focus-ring suppression strictly intact.

## [1.30.12] - 2026-12-05

### Performance & Regression Fixes
- **Server `/api/auth/providers` Startup Warmup, Fingerprinted SWR Cache & O(M) Listing (`lib/auth-providers-cache.ts`, `lib/model-runtime.ts`, `lib/provider-listing-runtime.ts`, `app/api/auth/providers/route.ts`, `app/api/models-config/route.ts`, `instrumentation-node.ts`)**:
  - Replaced O(P × M) provider model counting with a single O(M) `Map` pass.
  - Added disk-fingerprinted 5m fresh / 15m SWR cache + singleflight coalescing for `/api/auth/providers`, wired automatic invalidation into `invalidateModelRuntimeCache()` / `PUT /api/models-config`, and scheduled non-blocking background server warmup after Node startup.
- **Settings `Models` Tab Prefetch & Cache Coherence (`lib/settings-tab-prefetch.ts`, `components/EnabledModelsSection.tsx`, `components/SettingsPanel.tsx`, `components/SettingsSectionMeta.tsx`, `components/ModelsConfig.tsx`, `components/PluginsConfig.tsx`, `components/SkillsConfig.tsx`, `lib/web-user-client.ts`)**:
  - Included `/api/models/enabled` in `prefetchModelsTabData(cwd)` and switched Settings open prewarm to `requestAnimationFrame`.
  - Cleared `settings-tab-prefetch` in `finally` blocks of all Settings mutations and inside `resetWebUserCapabilitiesCache()` / logout.
- **Audit Regression Fixes (`hooks/useAgentSession.ts`, `components/chat-input/chat-input-helpers.tsx`)**:
  - Seeded `setSessionWireBaseline` and `markSessionResidentFresh` inside `loadSession`'s `skipHistory` path so switching back to a previously opened huge session stays a fast resident/delta hit instead of falling back to `force=1&sync=1`.
  - Tracked `configuredMaxRows` and empty `heightCss` in `resizeChatInputTextarea` cache so composer max-row changes take effect immediately.

## [1.30.11] - 2026-12-05

### Frontend & API Performance (Wave 2)
- **Typing Style Recalc & Layout Thrash Elimination (`components/chat-input/chat-input-helpers.tsx`, `app/globals.css`, `app/enhancements.css`)**:
  - Added a self-contained single-line fast path + computed style cache in `resizeChatInputTextarea` to skip destructive `"auto"` height resets and `getComputedStyle` reflows during normal typing.
  - Replaced global `body:has([data-pi-thinking-control] div[style*="position"])` and unscoped `body:has` / `html:has` rules with scoped `.chat-content:has(...)` / `[data-pi-native-session-scroll="true"]` selectors, and isolated `[data-pi-native-message-column]`, message entries, and sidebar scroll subtrees with CSS `contain: style`.
- **Session Switch Prefetch Fix, Event Dedupe & Cold-Boot Singleflight (`hooks/useAgentSession.ts`, `hooks/use-agent-session/processAgentEvent.ts`, `lib/session-history-pool.ts`, `app/api/sessions/[id]/route.ts`)**:
  - Fixed `isJustPrefetched` check when `dataRef` was already hydrated from resident cache and raised prefetch wait ceiling to `1500ms`.
  - Skipped redundant initial-`connected` `refreshPromptInbox` and `setWebCardsRevision` refetches while preserving reconnect refreshes.
  - Added reference-counted singleflight coalescing in `SessionHistoryPool.querySessionDetailResult` plus a bounded 409 retry in `GET /api/sessions/[id]`.
- **Settings Tab Data Prefetch & Boot Deferral (`lib/settings-tab-prefetch.ts`, `components/SettingsSectionMeta.tsx`, `components/app-shell/AppShellDynamicPanels.tsx`, `components/SettingsPanel.tsx`, `components/ModelsConfig.tsx`, `components/PluginsConfig.tsx`, `components/SkillsConfig.tsx`, `lib/skills-service.ts`, `components/NewSessionBrandHeader.tsx`, `components/GitDeliveryPanel.tsx`, `lib/session-preload.ts`)**:
  - Added 30s in-memory JSON prefetch & mutation invalidation for Models/Plugins/Skills Settings tabs, extended `skills-service.ts` cache to 5m fresh / 15m SWR, prewarmed heavy Settings chunks & data when opening Settings, deferred F5 secondary update/git-deliver/speculative catalog preloads past initial page idle, and removed unnecessary `force=1` from background preloads.

## [1.30.10] - 2026-12-05

### Frontend & API Performance
- **Idle CPU & 1s Poll Storm Fix (`lib/native-plugin-registry-engine.ts`, `lib/native-session-cache-engine.ts`, `lib/native-project-status-engine.ts`, `lib/enhancements-runtime/registry-and-sidebar.ts`, `components/SessionSidebar.tsx`, `lib/native-chat-view/agent-update-and-media.ts`, `hooks/use-agent-session/useAgentLeaseAndVisibility.ts`)**:
  - Added coherent in-memory config and `isPluginEnabled` lookup caching + `Map` indices to `createPluginRegistryController`, eliminating ~530k redundant synchronous `localStorage.getItem` calls during 3.2s idle/render cycles.
  - Filtered passive `extension_ui_request` status/widget events (`setStatus`, `setWidget`, `notify`) out of `requestProjectStatusRefresh` / priority preloads, added an 800ms refresh cooldown, removed the duplicate `agent-web-project-status` window listener, added `waitingSessions` shallow equality & `localStorage.setItem` JSON dedupe, fast-exited `tickLiveDuration` when idle/hidden, and cleaned up the leaked `online` listener.
- **Session Switch `409 Conflict` & Duplicate Fetch Elimination (`components/chat-window/useChatWindowSwarmAndStats.ts`, `lib/session-view-prefetch.ts`, `hooks/useAgentSession.ts`, `hooks/use-agent-session/useSessionReconciliation.ts`)**:
  - Gated eager `agent:<sid>` swarm SSE subscription until session history loads (or session is running) to avoid premature live wrapper creation during disk reads, coalesced mount loads with in-flight `waitForInFlightSessionPrefetch`, and skipped initial empty-to-hydrated catalog reloads.
- **Typing Recalc, Virtual Scroll & DOM Scan Optimization (`lib/enhancement-chat-bridge.ts`, `app/enhancements.css`, `components/ChatWindow.tsx`, `components/chat-window/ProcessDetailsGroup.tsx`, `components/chat-window/useChatWindowScrollAndHistory.ts`, `lib/native-chat-view/dom-mutation-classifier.ts`, `lib/enhancements-runtime/composer-and-chat.ts`)**:
  - Guarded legacy `:has(~ ...)` process-collapse CSS selectors behind `html:not([data-pi-native-process-collapse="true"])`, memoized `ChatWindow`, `SessionSidebar`, `SessionItem`, and `buildChatRenderPlanState`, added lazy `renderChildren` + `React.memo` on `ProcessDetailsGroup`, set `overscanPx: 600`, switched to a persistent incremental `ResizeObserver`, skipped full-document `span` scans in native message columns, and debounced virtual-scroll DOM swaps.
- **F5 Boot & Modal/Plugins Caching (`app/page.tsx`, `lib/sidebar-bootstrap.ts`, `components/AppShell.tsx`, `components/ExecutionEngineSwitcher.tsx`, `components/NewSessionBrandHeader.tsx`, `app/api/plugins/route.ts`, `lib/model-runtime.ts`, `components/SettingsShortcuts.tsx`)**:
  - Deduplicated `decorations` serialization in SSR HTML, pre-hydrated 6 local boot fields via `shellBoot`, cached/idle-deferred update checks and watermark syncs, added stat-fingerprinted SWR cache + POST invalidation on `/api/plugins`, extended `lib/model-runtime.ts` cache to 10m + SWR, and prewarmed Settings/Account modal chunks.

## [1.30.9] - 2026-12-05

### Visual & Theme Polish
- **Monochrome White Primary Accent (`app/globals.css`, `app/enhancements.css`, `components/*`, `lib/*`)**:
  - Replaced the global blue primary accent (`--accent`) with crisp Open WebUI monochrome white (`#f4f4f5` / `#ffffff`, paired with dark ink `--accent-contrast: #111111` / `#0a0a0a`) in dark & pure-black themes, and high-contrast charcoal (`#18181b`) in light mode.
  - Updated active plugin/extension status dots, "Loaded / 已加载" status labels, running/uploaded indicators, timer badges, usage panel inline highlights, and primary action contrast pairs across settings, files, diff, and chat views while keeping `.chat-composer-card` and user color-picker swatches unchanged.

## [1.30.8] - 2026-12-05

### UI Polish
- **Focus Outline Suppression (`app/globals.css`, `app/settings.css`, `app/checkpoint-ui.css`, `app/ask-user.css`, `app/sidebar-files.css`, `app/sidebar-menu.css`, `app/swarm.css`, `app/enhancements.css`, `components/ToolSafetyModeMenu.tsx`)**:
  - Removed thick browser/custom focus outlines (`outline: auto` / `outline: 2px solid ...`) left around top-bar triggers (`快照`, `协作`, `终端`, `安全`, `设置`), modal controls, sidebar buttons, switches, and menu items after mouse clicks or closing modals/popovers.
  - Preserved `.chat-composer-card` (`app/composer.css`, `components/ChatInput.tsx`) and non-focus selection/drop states untouched.

## [1.30.7] - 2026-12-05

### UI & Safety Controls
- **Icon-Only Safety Trigger & Approval Mode Popover (`components/ToolSafetyModeMenu.tsx`, `components/app-shell/AppShellToolbar.tsx`, `components/app-shell/app-shell-helpers.ts`, `components/app-shell/useAppShellFileAndTrustOps.ts`, `app/globals.css`)**:
  - Replaced the top-bar inline text-cycling button with a compact `28×28` icon-only SVG trigger whose semantic glyph reflects the active mode (Hand for `只读模式`, Shield+Terminal for `帮我批准`, orange Warning Shield for `完全访问权限`).
  - Added a portaled Open WebUI / ChatGPT-style floating approval menu (`应如何批准 Agent 操作？`) showing clear Chinese titles, one-line descriptions, checkmark state, orange highlight when `完全访问权限` is active, and direct mode switching with Escape/outside-click/arrow-key navigation.

## [1.30.6] - 2026-12-05

### Interaction & UX Improvements
- **Move Session Multi-Select to Context Menu & Contextual Bar (`components/SessionSidebar.tsx`, `components/SessionRowMenu.tsx`, `app/globals.css`)**:
  - Removed the redundant permanent batch-select button from the sidebar header toolbar, leaving a cleaner 3-button header (`+`, Search, List Mode).
  - Added **多选** (`data-action="multi-select"`) to the single-session right-click context menu and **退出多选** (`data-action="exit-multi-select"`) to the batch-mode context menu, paired with a contextual `.ow-batch-toolbar` bar (`已选 N 项` + `全选`/`取消全选` + `退出`) and `Esc` exit support when multi-select is active.
- **Direct `Shift + Click` Continuous Range Multi-Select (`lib/session-row-menu-actions.ts`, `components/session-sidebar/useSessionSidebarListLayout.ts`, `components/SessionSidebar.tsx`)**:
  - Holding `Shift` and clicking any other session while viewing an active session now automatically enters multi-select mode and selects the entire contiguous visible range (downward or upward) without flashing browser text selection.

## [1.30.5] - 2026-12-05

### Bug Fixes & Interaction Integrity
- **Restore Sidebar Batch-Selection Mode (`lib/enhancements-runtime/composer-and-chat.ts`)**:
  - Exported the missing `__PI_ENH_IS_SESSION_BATCH_MODE__`, `__PI_ENH_IS_SESSION_BATCH_BUSY__`, and `__PI_ENH_GET_SELECTED_BATCH_SESSION_IDS__` runtime bridge getters plus fallback `agent-web:session-batch-change` notification, unblocking the sidebar "批量选择会话" toggle and batch-delete completion checks.
- **Prevent Settings & Account Workbench Mid-Open Remount (`components/app-shell/AppShellModals.tsx`)**:
  - Standardized `SettingsPanelHost` and `AccountPermissionsModalHost` on a single preloaded module reference so async chunk preloading never swaps React component types or snaps active tabs back to `General`.
- **Top-Bar Alignment, Unclipped Brand Label & Open WebUI Polish (`components/BranchNavigator.tsx`, `app/globals.css`, `AppShellTopBar.tsx`, `AppShellToolbar.tsx`, `app/settings.css`, `app/swarm.css`, `app/checkpoint-ui.css`)**:
  - Centered inline `BranchNavigator` wrapper (`alignItems: "center"`), cleared inline hover JS overrides fighting `.ow-topbar-btn`, compacted sidebar action buttons to `26px` with `2px` spacing so `Pi Agent` displays unclipped, converted residual blue sliders/radios/badges (`is-held`, `Swarm`, `Checkpoints`, `Settings`, batch checkboxes) to Open WebUI monochrome tokens, and refined scrollbars across modal panes.

## [1.30.4] - 2026-12-05

### UI & Visual Design
- **Open WebUI Monochrome Footer Avatar & Global Palette (`app/globals.css`)**:
  - Updated `.sidebar-footer-avatar` to an 80% compact `27px` circle (`11.5px` bold letter) with crisp monochrome white fill and dark contrasting glyph (`--ow-cta-bg` / `--ow-cta-fg`) aligned with `.account-avatar.is-admin`.
  - Refined Dark/Light surface hierarchy to Open WebUI matte graphite (`#171717` sidebar, `#212121` chat canvas, `#2f2f2f` user bubble, hairline borders) while explicitly pinning pre-change tokens inside `.chat-composer-card` so the composer input box remains visually untouched.
- **Ghost Top Bar, Floating Menus, Tactile Clicks & Full-Page Polish**:
  - Converted desktop top-bar and sidebar-header action buttons (`AppShellTopBar`, `AppShellToolbar`, `SessionSidebar`, `SessionSidebarItemHelpers`) into rounded ghost pills with monochrome active states and crisp `:active` press feedback.
  - Polished floating menus/popovers (`.sidebar-menu`, `.pi-native-session-menu`, `ModelSelector`, `SessionSidebarProjectDropdown`, `BranchNavigator`, `.session-info-popover`, `GitDeliveryPanel` drawer), user message bubble (`UserMessageView`), minimap active indicator (`ChatMinimap`), terminal header (`.terminal-panel`), login card (`.web-login-shell`), Settings sub-panels (`app/settings.css`), Swarm drawer (`app/swarm.css`), Checkpoint dialog (`app/checkpoint-ui.css`), and AskUser card (`app/ask-user.css`).

## [1.30.3] - 2026-12-05

### Performance
- **SSR User Capabilities Boot (`app/page.tsx`, `lib/sidebar-bootstrap.ts`, `lib/web-user-client.ts`, `hooks/useWebUserCapabilities.ts`)**:
  - Injected authenticated `webUserBoot` into `AppShell` via `WebUserCapabilitiesProvider` after session validation, enabling `WebUserFooterBadge` to paint in SSR/first paint and removing the startup `/api/web-users?scope=self` waterfall blocking badge and `/api/git/deliver` readiness.
- **Eliminate Boot `/api/enhancement-state` Storm (`components/SessionSidebar.tsx`, `lib/native-session-decorations.ts`, `lib/native-settings-panels-engine.ts`)**:
  - Coalesced enhancement DOM `rerenderSessions()` calls onto `requestAnimationFrame` and gated `/api/enhancement-state` reloads behind explicit `pi-enh-durable-state-mutated` events or manual refreshes instead of re-fetching the 59KB journal 5 times during startup.
- **Zero-Sidebar-Rerender Modal Hosts & Sync Preload (`lib/modal-open-controllers.ts`, `components/app-shell/AppShellDynamicPanels.tsx`, `components/app-shell/AppShellModals.tsx`, `components/WebUserFooterBadge.tsx`, `components/AccountPermissionsModal.tsx`)**:
  - Isolated `accountModalOpen` and `settingsSection` into `useSyncExternalStore` controllers so opening Account Permissions or Settings never triggers synchronous re-renders across `AppShell` or 180+ `SessionSidebar` rows.
  - Resolved preloaded modal components directly (bypassing extra `next/dynamic` async mount hops) and added hover/focus coalesced prefetching for `/api/web-users` and `/api/models`.

## [1.30.2] - 2026-12-05

### Performance
- **Page Refresh (`F5`) & SSR Bootstrap Fast-Path (`app/page.tsx`, `components/AppShell.tsx`, `components/app-shell/useAppShellExecutionEngine.ts`, `components/SessionSidebar.tsx`)**:
  - Enabled multi-user-safe SSR `SidebarBootstrap` delivery (cookie-verified, member-scoped session filtering and per-member enhancement state isolation) together with `executionEngineBoot`, allowing Pi-default startup to mount `<SessionSidebar>` immediately without blocking on sequential `/api/execution-engines` -> `/api/execution-engines/connections` waterfalls.
  - Skipped redundant `/api/enhancement-state` and 750ms-delayed `/api/sessions?engine=pi&force=1` background rescans when SSR `bootstrap` already holds complete metadata.
  - Stopped eager boot-time `/api/models/enabled` + `/api/auth/providers` preloading (`lib/enhancements-runtime/index.ts`) and eliminated 6× parallel `/api/models-config` / `/api/user-ui-state` storms via `lib/shared-models-config-fetch.ts`.
- **Instant Account Workbench Opening (`app/api/web-users/route.ts`, `lib/web-user-client.ts`, `lib/admin-skills-catalog.ts`, `lib/skills-service.ts`, `components/WebUserFooterBadge.tsx`, `components/AccountPermissionsModal.tsx`)**:
  - Split lightweight capability checks onto `GET /api/web-users?scope=self` (skipping admin user/group lists, `getAllowedFileRoots()`, and `SKILL.md` scanning on page load).
  - Added `statSync`-invalidated in-memory caching for `lib/web-users.ts`, `lib/web-session-owners.ts`, `lib/models-config-store.ts`, `lib/enhancement-state-store.cjs` (`getSharedStateStore`), and 30s TTL caching for `lib/admin-skills-catalog.ts`, `lib/skills-service.ts`, `lib/session-reader.ts` (`listSessionSummaries` + relation memoization), `lib/file-access.ts`, and `lib/model-runtime.ts`.
  - Preloaded the `AccountPermissionsModal` chunk on hover/focus/idle and added 60s client SWR caching, parallel `/api/models` loading, and elimination of redundant `/api/skills` calls.
- **Global Settings Lock Contention Fix (`lib/global-settings-file.ts`, `app/api/tools/settings/route.ts`)**:
  - Added in-process serialization queue, in-flight read coalescing, and 250ms stat-validated read caching for `settings.json`, plus single-pass reading in `/api/tools/settings`, eliminating multi-second `proper-lockfile` backoff stalls when opening Settings.

## [1.30.1] - 2026-12-05

### Changed & Polished
- **Open WebUI Achromatic Design System & Settings Surface Overhaul (`app/globals.css`, `app/settings.css`, `components/AccountPermissionsModal.tsx`, `components/account-permissions/`)**:
  - Introduced semantic theme-aware surface/border/input tokens (`--ow-*`) across all 6 themes (Light / Dark / Black / Mist / Rose / Pine), modeled after Open WebUI's neutral gray hierarchy (`#121212` / `#171717` / `#1e1e1e` / `#222222`) and crisp high-contrast monochrome CTAs (`#f5f5f5` on `#0d0d0d` in dark; `#171717` on `#ffffff` in light).
  - Fixed unstyled `.settings-input` controls across all forms (`input`, `select`, `textarea`) with clean hairline borders, focus rings, and padding.
  - Refined General Settings modal (`SettingsPanel`), cards, switches, segmented controls, theme selector rings, built-in tool chips, and LSP policy cards with matching Open WebUI depth and spacing.
  - Prevented right-edge header button clipping in `AccountPermissionsModal` on laptop viewports (`1280px` / `<=1040px`) by tightening rail/list tracks, condensing subtab pill labels, adding Lucide-style navigation icons, and keeping 3-state permission inheritance visually calm (`跟随权限组`) vs semantic overrides (`强制开通`/`强制禁用`).

## [1.30.0] - 2026-12-04

### Added & Changed
- **Account & Permissions Desktop Workbench Redesign (`components/AccountPermissionsModal.tsx`, `components/account-permissions/`, `lib/skill-presets.ts`)**:
  - Upgraded the account management modal to a spacious 3-pane desktop workbench (`左栏一级导航 + 独立对象清单 + 右侧二级分区标签 + 固定底部保存栏`) with graceful mobile responsive collapse.
  - Replaced flattened permission editing with explicit **3-state permission inheritance (`跟随权限组` / `强制开通` / `强制禁用`)**, preserving sparse overrides in `user.permissions` so updates to permission groups automatically cascade to members.
  - Replaced the 24-item skill checkbox truncation with `SkillsCardPicker`, displaying the full `/api/skills` catalog alongside Open WebUI preset rule descriptions, real-time search, category/inheritance filters, and collapsible manual ID entry.
- **LSP Smart Auto-Policy & Single-Server Circuit Breaker (`lib/lsp-auto-policy.ts`, `app/api/lsp-policy/route.ts`, `components/settings/LspPolicySection.tsx`, `scripts/sync-lsp-extension-policy.mjs`)**:
  - Fixed global `enabled=false` auto-policy toggle to bypass into manual `settings.json` mode (`policy_bypassed`) rather than disabling all LSP hooks.
  - Added per-server `stopServer()` / `shutdownServer()` circuit breaking in `pi-lsp-extension` so a single failing language server no longer shuts down healthy sibling servers in mixed repositories.
  - Expanded custom Odoo addon layout detection (`myaddons`, `odoo_addons`, depth-2/3 manifest scan), stabilized workspace fingerprints, added 7-day TTL / config-fingerprint auto-recovery, cached `commandExists` lookups (60s TTL), and unified `lsp-auto-policy-bridge.ts` via a thin dynamic `jiti` loader.

## [1.29.1] - 2026-12-04

### Added & Improved
- **Open WebUI Email Login & Bcrypt Hash Compatibility (`lib/web-users.ts`)**: Expanded username validation to accept standard email login identifiers alongside short usernames, added pure-JS `bcryptjs` (`$2a$` / `$2b$` / `$2y$`) verification alongside native `scrypt`, and added structured `odooBinding` metadata plus idempotent `upsertImportedWebUser()` support.
- **Account & Permissions UI Odoo Binding Display (`components/account-permissions/`)**: Rendered structured Odoo login and UID badges in both user administration and "My Account" views while keeping credential hashes excluded from client responses.
- **P0 Multi-User Runtime Isolation (`lib/web-user-prompt-context.ts`, `lib/rpc-manager.ts`, `lib/startup-preferences.ts`)**:
  - Prevented `member` session startups from mutating shared global `settings.json` default model/thinking preferences.
  - Enforced per-member `allowedSkills` filtering directly in SDK `resourceLoaderOptions.skillsOverride`.
  - Injected per-user identity boundaries, `personalPromptRules`, and strictly scoped markdown knowledge (`public`, authorized `dept:*`, and current user `personal/<user>`) at session startup.

## [1.29.0] - 2026-12-04

### Changed
- **Pi Agent 与 Pi Durable 底座全系升级至 1.8.0**
  - 升级 `@earendil-works/pi-coding-agent`、`@earendil-works/pi-agent-core`、`@earendil-works/pi-ai`、`@earendil-works/pi-tui`、`@earendil-works/pi-durable` 等全部 10 个 `@earendil-works/*` 依赖至 `1.8.0`，兼容并受益于无状态 MCP 2026-07-28、`pi.appendUsage()`、更低的技能内存占用与 Prompt 并发排队增强。
  - 修复 [AgentSessionWrapper.ts](lib/rpc-manager/AgentSessionWrapper.ts) 的 `persistBashOnlySession()` 以适配 Pi SDK `1.8.0` `SessionManager.create()` 惰性创建会话目录特性。

### Added
- **LSP 智能场景启停与错误自学习熔断系统**
  - 新增 [lib/lsp-auto-policy.ts](lib/lsp-auto-policy.ts)、`/api/lsp-policy` 与管理端懒加载设置卡片 [LspPolicySection.tsx](components/settings/LspPolicySection.tsx)，并同步接入测试实例内置 `pi-lsp-extension` 运行时：
  - 按工作区自动判定启停规则：无 `odoo-ls` 的 Odoo 项目自动关闭 Pyright/BasedPyright/Ty 并保留 Ruff；配备 `odools.toml` + `odoo-ls` 时仅启用 `odoo-ls`；文档/Wiki/运维配置目录与顶层汇总父目录自动关闭；只读会话与纯 `read` 操作不再拉起 LSP；强类型代码工程仅在语言服务器可执行文件可用时按 `agent_end` 启用。
  - 运行期自学习熔断（持久化于 `<agentDir>/lsp-auto-policy.json`）：缺二进制 1 次即停、崩溃/超时连续 2 次停用、动态框架高频未解析误报噪音自动学习关闭，支持在「设置 -> 常规 -> LSP 智能启停与错误自学习」随时切换「智能判断 / 强制开启 / 强制关闭」或一键重新允许。

## [1.28.1] - 2026-12-04

### Fixed
- **普通成员按生效能力隐藏/跳过受限后台请求（零 403 控制台污染）**
  - 在 [lib/web-user-client.ts](lib/web-user-client.ts) 透传并归一化服务端 `effectivePermissions.permissions`，新增 `canUseWebFeature(...)` 判定辅助函数。
  - 在 [SessionSidebar.tsx](components/SessionSidebar.tsx)、[GitDeliveryPanel.tsx](components/GitDeliveryPanel.tsx)、[useAppShellFileAndTrustOps.ts](components/app-shell/useAppShellFileAndTrustOps.ts)、[FileExplorer.tsx](components/FileExplorer.tsx) 与 [FileViewer.tsx](components/FileViewer.tsx) 中，当登录成员 `allowGit: false` 时跳过 `/api/worktrees`、`/api/git/deliver` 与 `/api/git/status` 请求并隐藏 Git 交付栏；在 [AppShellToolbar.tsx](components/app-shell/AppShellToolbar.tsx) 按 `allowTerminal` 隐藏终端入口，在 [useChatInputUndoAndEffects.ts](components/chat-input/useChatInputUndoAndEffects.ts) 按 `allowSkillsView` 跳过 `/api/skills` 轮询。

## [1.28.0] - 2026-12-04

### Added
- **独立「账户与权限管理」控制台与四层权限组执行闭环**
  - 点击左下角账户卡片（[WebUserFooterBadge.tsx](components/WebUserFooterBadge.tsx)）直接打开专属懒加载弹窗 [AccountPermissionsModal.tsx](components/AccountPermissionsModal.tsx)（管理员含「账号管理 / 权限组与岗位 / 我的账户」3 标签，普通成员直达个人权限详情、个人工作规则与改密/退出页）。
  - 新增 [lib/web-permissions.ts](lib/web-permissions.ts) 并扩展 [lib/web-users.ts](lib/web-users.ts) 与 `/api/web-users`：引入与 Open WebUI 隔离方案对齐的四层知识范围（`公司公共` / `岗位（销售·采购·生产·财务）` / `个人规则与偏好` / `系统管理`）、5 套一键预设岗位组、模型/技能/目录白名单及 6 项执行能力开关（终端、文件写/上传、Git、技能查看、个人规则、AI 写操作工具）。
  - 在 `proxy.ts`、`app/api/models/route.ts`、`app/api/skills/route.ts`、`app/api/agent/new/route.ts` 与 `app/api/agent/[id]/route.ts` 中对成员实施真实服务端校验与工具降权限制。

## [1.27.3] - 2026-12-04

### Changed
- **侧边栏底部栏极简改版与焦点粗框消除**
  - 重构 [WebUserFooterBadge.tsx](components/WebUserFooterBadge.tsx)、[SettingsShortcuts.tsx](components/SettingsShortcuts.tsx) 与 [AppShellSidebar.tsx](components/app-shell/AppShellSidebar.tsx)：合并为单行无边框底栏，左侧显示圆形头像 + 用户名与简洁角色副标题，右侧仅保留单个「设置」齿轮按钮，移除「已归档 / 增强插件 / Usage」等底栏多余快捷按钮、角色盾牌徽章及底栏退出图标（退出登录仍保留在设置页内）。
  - 在 `app/globals.css` 与 `app/enhancements.css` 中统一移除底栏用户按钮、设置齿轮按钮及快捷按钮点击/聚焦时的外圈粗边框。

## [1.27.2] - 2026-12-04

### Fixed
- **对齐已归档设置面板 `ArchivedPanelDeps` 回调映射**
  - `lib/native-settings-ui-engine.ts` 与 `lib/enhancements-runtime/settings-bridge.ts`：对齐 `getArchivedPanelDeps()` 返回字段名与 `ArchivedPanelDeps` 契约（`getArchivedPanelSearchQuery`/`setArchivedPanelSearchQuery`、`getSelectedArchivedIds`、`getLastCheckedArchivedIndex`/`setLastCheckedArchivedIndex`、`getArchivedDateCutoffValue`/`setArchivedDateCutoffValue`、`getArchiveFenceCapabilities`），并包装延迟绑定回调，彻底消除切换「已归档」设置页签时的挂载异常。

## [1.27.1] - 2026-12-04

### Fixed
- **普通成员真实浏览器端零控制台报错完善与已归档设置面板修复**
  - `lib/native-chat-view/agent-update-and-media.ts`：在受限普通成员模式下跳过管理员独占的 `/api/pi-update?cachedOnly=1` 与上游更新探测，消除成员打开设置时的 `403` 控制台告警。
  - `lib/native-archive-state-engine.ts`：在空归档快照初始同步时为普通成员跳过全局 `/pi-archived-manifest.json` 探测，避免成员首屏触发 `404` 报错或读取全局归档列表。
  - `lib/enhancements-runtime/settings-bridge.ts` 与 `lib/native-settings-ui-engine.ts`：补齐已归档面板（`archived`）挂载所需的完整依赖映射与兼容兜底，修复切换至「已归档」标签时报错 `deps.getArchivedPanelDeps is not a function` 的问题。

## [1.27.0] - 2026-12-04

### Security & Multi-User
- **每用户隔离界面状态存储与零 `403` 角色门控前端**
  - 新增 `lib/member-ui-state.ts` 与 `/api/user-ui-state`（`GET`/`PUT`）：普通成员（`member`）的归档、置顶、标签、颜色、已读水位线与快捷入口独立保存于 `<agentDir>/web-user-state/<username>/ui-state.json`，严禁写入或返回 `providers` 等管理员凭据。
  - `/api/archive-operations`、`/api/archive-intent-fence`、`/api/hidden-projects` 与 `/api/enhancement-state*` 按验证身份自动隔离成员命名空间，确保双用户及管理员状态互不污染。
  - 新增 `lib/web-user-client.ts` 与 `hooks/useWebUserCapabilities.ts` 共享去重客户端角色解析；`SettingsPanel`、`HttpProxyForm`、`NewSessionBrandHeader`、`useAppShellFileAndTrustOps` 及 7 大增强/缓存引擎全面实现按角色门控与路由，使成员浏览首页及系统设置实现浏览器控制台 **0 条 `403` / 4xx / 5xx** 告警，同时严格保持所有管理员接口对 `member` 的 `403` 后端拒绝策略。

### Changed
- **高体量核心文件持续模块化重构（3 大文件合计净降 `5,710` 行）**
  - `components/ModelsConfig.tsx`（`2,686 -> 733` 行）拆分为 `components/models-config/` 下 7 个高内聚子模块。
  - `lib/native-chat-view-engine.ts`（`2,660 -> 194` 行）拆分为 `lib/native-chat-view/` 下 5 个核心运行时模块与薄门面。
  - `components/ChatInput.tsx`（`2,835 -> 1,544` 行）新增 6 个独立 Hook 与视图子模块至 `components/chat-input/`，完整保留全部受控所有权与 AST 契约测试。

### Verification
- `npm run test:v127`、`npm run test:v126`、`npm test`、`npm run test:contracts`、`npm run check:version`、`npm run check:enhancements-freeze`、`npm run check:publication`、`tsc --noEmit`、构建预算与 Playwright 门禁全部通过；Synology `30140` 实测 `admin` / `member` 双角色零控制台错误验证通过。

## [1.26.0] - 2026-12-04

### Changed
- **模块解体与轻量化架构治理（`-4,560+` 历史兼容脚本行 + 3 大核心单体拆分）**
  - 彻底清理 `enhancements/` 下 6 个零引用历史 patch 脚本；将 `lib/rpc-manager.ts`（`2,926 -> 792` 行）拆分为 `session-lifecycle-state.ts` 与 `AgentSessionWrapper.ts`。
  - 将 `hooks/useAgentSession.ts`（`3,879 -> 2,082` 行）拆分为 13 个职责聚焦的控制器与辅助模块（`hooks/use-agent-session/`）。
  - 将 `components/SessionSidebar.tsx`（`3,405 -> 1,955` 行）拆分为 11 个 Hook 与列表/下拉子组件（`components/session-sidebar/`）。

### Security & Multi-User
- **多用户权限隔离与自助账密生命周期加固**
  - 新增密码版本声明（`pv`）至 HMAC-SHA256 `v2` Cookie 载荷，管理员重置密码或用户自助改密后旧会话凭据即时失效（`401`）；`/api/web-users` 新增自助 `change_password` 动作并在设置面板提供「修改我的密码」卡片。
  - 新增 `lib/web-route-policy.ts` 与 `lib/web-access-guards.ts`，在 `proxy.ts` 同步执行 `member` 角色路由白名单（默认拒绝 `/api/models-config*`、`/api/http-proxy`、`/api/agent/debug`、`/api/learning`、`/api/swarm*`、全局配置写接口等管理端点）与会话/终端归属拦截（`403`）。
  - 补全 `terminal/*`、`agent/*`、`events/multiplex`（含每用户隔离的 `running` 状态过滤与 `swarm:*` 拦截）、`sessions/[id]/*`、`batch-delete/jobs*`、`file-index` 与 `open-in-explorer` 的后端纵深鉴权；侧栏底部新增 `<WebUserFooterBadge />` 显示当前身份/角色及快捷退出入口。

### Verification
- `npm run test:v126`、`npm run test:v113`..`test:v125`、`npm test`、`npm run test:contracts`、`npm run check:version`、`npm run check:enhancements-freeze`、`tsc --noEmit` 与生产构建/Playwright 门禁通过。

## [1.25.0] - 2026-12-04

### Added
- **轻量多用户账号体系与目录/会话隔离**
  - 新增 `lib/web-users.ts` 与 `lib/web-session-owners.ts`：基于原生 JSON 存储与 `scrypt` 加盐口令哈希、HMAC-SHA256 `v2` 签名会话令牌，完全兼容现有单口令 `PI_WEB_PASSWORD` 作为主管理员兜底。
  - 新增 `admin` / `member` 角色与目录白名单（`allowedRoots`、`defaultCwd`），在 `proxy.ts`、`/api/web-auth`、`/api/web-users`、`/api/files`、`/api/cwd/*`、`/api/git/*`、`/api/worktrees`、`/api/terminal`、`/api/sessions*` 与 `/api/agent/*` 全链路执行目录越权拦截与会话归属隔离。
  - 登录页 `/login` 在启用多用户后自动显示账号输入框；系统设置新增「账号与隔离」面板，支持管理员新增/编辑/启停/删除成员并配置目录白名单。
- **交互式 Artifacts 实时渲染画布**
  - 新增 `lib/artifact-preview.ts`、`components/HtmlArtifactBlock.tsx` 与 `components/ArtifactCanvasDrawer.tsx`（按需懒加载，`0` 增量首屏 Bundle），支持 HTML 独立代码块沙箱预览（`iframe sandbox="allow-scripts"`，不含 `allow-same-origin`）。
  - 统一打通 HTML / SVG / Mermaid 三类产物的「画布展开」，在右侧大屏画布支持「预览 / 分栏 / 源码」模式切换、桌面/手机视口切换、重跑脚本、一键保存至工作区 `output/` 目录与 Esc 关闭。

### Verification
- `npm run test:v125` 全套轻量多用户与 Artifacts 契约测试通过，`npm test` 全量零失败，`tsc --noEmit` 与生产构建零告警通过。

## [1.24.0] - 2026-12-04

### 新增与优化
- **顶栏常驻 Git 交付胶囊与多文件聚合 Diff 审阅视图（`components/GitDeliveryPanel.tsx`、`components/GitMultiDiffModal.tsx`、`app/api/git/diff-bundle/route.ts`、`lib/git-delivery.ts`、`components/app-shell/AppShellTopBar.tsx`、`components/FileExplorer.tsx`）**：
  - 在桌面顶栏右侧接入常驻 `GitDeliveryPanel`（`variant="topbar"`）胶囊，实时呈现当前分支、`↑N`/`↓M`、`PR #N` 链接、未提交变更计数与智能主动作快捷按钮，并放开本地 Codex 工作区直达提交/推送/PR 闭环；
  - 新增 `GET /api/git/diff-bundle` 与 `GitMultiDiffModal` 多文件聚合审阅弹窗，支持一键切换“工作区变更”与“分支相对基线全部改动”、左侧文件大纲跳转、路径筛选、全展开/折叠、一键生成“让 AI 审阅变更”提示词并内置交付抽屉闭环。
- **全库 `npm test` 测试债务彻底清零（`app/api/`、`components/`、`hooks/`、`lib/`、`scripts/qa/manifest.json`）**：
  - 修复并对齐 `app/api/engine-context.test.mjs`、`app/api/sessions/[id]/lookup.test.mjs`、`lib/native-event-batch.test.mjs`、`lib/session-hydration-race.test.mjs`、`lib/mcp-host.integration.test.mjs`、`components/AppShell.{engine-context,workspace-recovery,file-viewer-state}.test.mjs`、`components/SessionSidebar.{file-search,indicator}.test.mjs` 及 3 项 Prompt 发送持久性钩子测试；
  - 退役 `hooks/useAgentSession.test.mjs`、`lib/rpc-manager.test.mjs` 与 `lib/session-search-cache.test.mjs` 三个已由原生测试完全替代的 1.4.x 历史文件，清空 `scripts/qa/manifest.json` 中的 `legacy-drift` 套件，使全库 `npm test` 达到 100% 全绿。
- **`FileViewer` 与 `SwarmPanel` 模块化轻量化拆分**：
  - `components/FileViewer.tsx`（`2,887` → `1,192` 行）拆出 `components/file-viewer/{viewer-shared,DiffViewSection,MediaAndDocViewers}.tsx`，并保持原有 Diff 审阅工具函数对外重导出兼容；
  - `components/SwarmPanel.tsx`（`3,155` → `2,558` 行）拆出 `components/swarm-panel/SwarmWorkerAndDiffCards.tsx`。

## [1.23.0] - 2026-12-03

### 新增与优化
- **单线程代码审阅与 Git Commit / Push / PR 一体化闭环（借鉴 `t3code` MIT 设计并原生安全实现：`lib/git-delivery-logic.ts`、`lib/git-delivery.ts`、`app/api/git/deliver/route.ts`、`components/GitDeliveryPanel.tsx`、`components/FileExplorer.tsx`）**：
  - 在右侧“变更”面板顶部新增 `GitDeliveryPanel`，实时展示当前分支、上游 `↑N`/`↓M` 领先落后计数、PR 状态链接（`PR #N`），并提供 T3 风格智能主动作按钮与可展开提交抽屉；
  - 支持基于变更文件状态自动生成中文/规范化提交摘要（`suggest`）、自定义提交说明正文、`stageAll`、一键提交（`commit`）、提交并推送（`commit_push`）、推送创建 PR（`create_pr`）、提交/推送/创建 PR 全闭环（`commit_push_pr`）、拉取更新（`pull`）、自动派生特性分支（`createFeatureBranch`），并内置 `expectedBranch` 防错枝校验、Detached HEAD 保护与 `execFileAsync("git"|"gh")` 无 Shell 注入防线。
- **三大高复杂度单文件模块化轻量化拆分（`hooks/useAgentSession.ts`、`components/SessionSidebar.tsx`、`components/ChatInput.tsx`）**：
  - `hooks/useAgentSession.ts`（`4,987` → `3,867` 行）拆出 `hooks/use-agent-session/{session-types-and-utils,processAgentEvent,runBuiltinSlashCommand,runSessionSend}.ts`；
  - `components/SessionSidebar.tsx`（`4,215` → `~3,400` 行）拆出 `components/session-sidebar/{SessionSidebarPrimitives,SessionSidebarWorktreeSwitcher,SessionSidebarExplorerSection}.tsx`；
  - `components/ChatInput.tsx`（`3,605` → `2,823` 行）拆出 `components/chat-input/{runChatInputFileOps,runChatInputPaste,useChatInputCompletions}.ts`。
- **测试债务清理与拆分契约对齐**：
  - 清理 116 个无引用/已失效的旧版 `*.test.mjs` 测试债务；
  - 对齐 `components/ProjectTrustDialog.test.mjs`（`15/15`）与 `lib/project-trust.test.mjs`（`26/26`）的模块化源码引用断言，并新增 `GitDeliveryPanel.test.mjs` 与 `git-delivery*` 后端/API 测试套件。

## [1.22.0] - 2026-12-03

### 新增与优化
- **legacy 增强 IIFE 模块全面退役与原生 TypeScript 运行时收敛（`lib/enhancements-runtime/*`、`enhancements/modules/01..08*.js`、`enhancements/modules/manifest.json`）**：将 8 个 legacy `.js` 增强模块正式退役为空注释 stub，运行时能力统一由 `lib/enhancements-runtime/*.ts` 原生 TypeScript 模块承载；主包压缩体积降为 `0 bytes`（`enhancementAsset: null`），同步完成全部 26 项发布防叠层所有权契约与 `live-stopwatch` Chromium 回归验证。
- **核心巨型模块系统化拆分（`lib/swarm-orchestrator.ts`、`components/MessageView.tsx`、`components/ChatWindow.tsx`、`components/AppShell.tsx`）**：
  - `lib/swarm-orchestrator.ts`（`2,383` → `521` 行）拆分为 `lib/swarm/{swarm-dag,swarm-dynamic-control,swarm-recovery,swarm-worker-runner}.ts`；
  - `components/MessageView.tsx`（`2,996` → `612` 行）拆分为 `components/message/{message-view-helpers,DiffRenderers,ToolAndExecutionBlocks,UserMessageView}.tsx`；
  - `components/ChatWindow.tsx`（`3,688` → `1,077` 行）拆分为 `components/chat-window/{ProcessDetailsGroup,ExtensionPanels,ChatWindowOverlays,QuoteSelectionToolbar,useChatWindowScrollAndHistory,useChatWindowSwarmAndStats,chat-render-plans}`；
  - `components/AppShell.tsx`（`2,466` → `< 1,000` 行）拆分为 `components/app-shell/{useAppShellLayoutAndPanels,useAppShellSessionLists,useAppShellExecutionEngine,useAppShellFileAndTrustOps}.ts`，保留核心导航链路、单 `<FileViewer>` 挂载点与页面标题唯一所有权。
- **Playwright 与 QA 测试矩阵收敛（`scripts/pw-tier-manifest.json`）**：清理 93 个已退役 `tier3` Playwright 用例与 12 个孤立 QA 脚本，保留 `72` 个高价值用例（`tier1: 15`, `tier2: 57`, `tier3: 0`）。
- **构建与部署链路修复（`app/api/sessions/[id]/export/route.ts`、`scripts/deploy-synology-instance.sh`）**：通过 `/* webpackIgnore: true */` 消除导出路由的 webpack `Critical dependency` 构建告警（生产构建 0 warnings）；部署脚本新增 `git -c safe.directory` 与纯 Python `.git/HEAD`（含 worktree `packed-refs`）兜底解析，修正群晖主机无系统 `git` 时 `.awp-deploy-meta.json` 的提交溯源元数据。

## [1.21.0] - 2026-12-03

### 新增与优化
- **消除 `enhancement-state-store.read()` 磁盘互斥锁写入放大（`lib/agent-state-mutex.cjs`、`lib/enhancement-state-store.cjs`）**：`withAgentStateReadLockSync()` 改为零写盘乐观 seqlock 检查（仅只读 `lstatSync(.agent-state-mutex)` 并在读前/读后双重校验外部排他锁，仍对真实持锁写者与死锁严格 fail-closed 抛出 `LOCK_BUSY` / `LOCK_STALE_REQUIRES_RECOVERY`），配合 `store.read()` 的 `journal.jsonl`/`current.json` 前后 `stat` 签名一致性重试，彻底消除 SSR 首屏、侧边栏与模型读取时的盘锁元数据写入。
- **Swarm 接入 Codex 引擎执行器与服务重启自动断点续跑（`lib/swarm-types.ts`、`lib/swarm-board-store.ts`、`lib/swarm-worker-executors.ts`、`lib/swarm-orchestrator.ts`、`instrumentation-node.ts`、`components/SwarmPanel.tsx`）**：支持在看板级与单 Worker 级选择 `Pi` / `Codex` 引擎混编执行（经 `CodexRuntime` + `prompt-delivery` 投递并支持 `steer`/`abort`/`[need_decision]`）；服务启动唤醒 Durable Sidecar 后通过 `autoResumeInterruptedBoards()` 自动从断点续跑未完成看板，并内置单看板 `autoResume: false` 开关、`maxAutoResumes = 3` 防崩溃循环上限及 `PI_WEB_SWARM_AUTO_RESUME` 环境变量开关。
- **标准化带防回退与零写盘验证的 Synology 发布脚本（`scripts/deploy-synology-instance.sh`）**：内置 SemVer 防降级校验、备份包 `gzip -t` 验证、`.awp-deploy-meta.json` 部署溯源、`--recreate-web` 容器重建支持、Docker 健康检查等待与 5 秒实时 `/proc/<pid>/io` + 状态目录零抖动校验。

## [1.20.1] - 2026-12-03

### 修复与降写优化
- **消除 `pi-completion-review-store` 只读轮询的硬盘锁写盘（`lib/pi-completion-review-store.ts`、`lib/pi-completion-review-store.test.mjs`）**：`ensureInitialized()` 已初始化时直接走无锁只读快速路径，不再每次创建/删除 `state/.agent-state-mutex`；`snapshot()` 移除会话子目录的 `withAgentStateReadLockSync` 磁盘锁，改用基于 `ino:size:mtimeMs:ctimeMs` 签名的有界内存缓存（上限 4,096）+ 并发原子写瞬态（`ENOENT`/`.tmp`）3 次有界重试，同时保留写入路径完整锁保护。
- **闲置压缩计费/额度与认证失败 6 小时退避冷却（`lib/idle-compaction.ts`、`lib/idle-compaction.test.mjs`）**：新增 `isNonTransientBillingOrAuthError` 与 `DEFAULT_IDLE_COMPACTION_AUTH_BACKOFF_MS`，遇到额度耗尽或认证失败后暂停跨会话周期重试与日志刷屏，避免后台空转。
- **扩展 `test:v120` 与 `awp-v120-gate` 回归覆盖**：将上述回归测试纳入 `test:v120`，并将 `e2e/awp-v120-gate.mjs` 版本校验改为动态读取 `package.json`。

## [1.20.0] - 2026-12-03

### 新增与整合
- **Extension Web Cards（ADR 0008）、`tui` 扩展绑定模式与 Esc 按键隔离（`#1865`、`#1870`）**：新增 `lib/web-plugins.ts`、`lib/web-card-shell.ts`、`app/api/web-plugins/route.ts`、`components/PluginToolCard.tsx` 与 `examples/pi-ask-user`，兼容 AWP 原生 `ask_user` 与飞书回调并在失败时回退面板；扩展统一以 `EXTENSION_MODE = "tui"` 绑定并拦截等待期间误按 `Esc` 中断运行。
- **移动端终端与扩展自定义面板附加键（`#1858`）**：引入 `lib/terminal-extra-keys.ts` 与 `components/TerminalExtraKeys.tsx`，同步 `lib/terminal-input.ts` 控制序列与粘贴净化逻辑。
- **工作区文件管理（`mkdir`/`move`/`delete`）、拖拽 `@` 引用与定位打开文件管理器（`#1838`、`#1867`、`#1881`）**：扩展 `app/api/files/[...path]/route.ts` 与 `FileExplorer.tsx` 交互菜单/行内编辑/删除确认，标签页自动重定位或移除，加强 Windows 流路径校验。
- **Git 路径/Diff 修复、Pi 会话悬停预取、最近 3 文件标签页常驻与音频/Prism 辅助优化（`#1852`、`#1853`、`#1860`、`#1861`）**：引入 `lib/git-environment.ts`、`lib/session-view-prefetch.ts`，保留 `MAX_KEPT_FILE_TABS = 3`。
- **合入上游第 1 批核心稳定性、认证与交互修复（`#1822`–`#1884`）**，并保持 `enhancements/modules/` 冻结预算 `<= 1,769` 行。

## [1.19.0] - 2026-12-03

### 新增与重构
- **Swarm 协同闭环与预算护栏（`lib/swarm-planner.ts`、`lib/swarm-orchestrator.ts`、`components/SwarmPanel.tsx`、`app/api/durable/route.ts`）**：接入可信工作区 `AGENTS.md`/Skills 加载、Planner `45s` 超时回退、`800ms` 节流进度、面板实时会话跳转/快照回滚交互、`maxTotalCostUsd`/`maxTotalTokens` 预算校验，以及 `GET /api/durable?includeEntries=1`。
- **Durable Swarm 原生工具与 SQLite 用量汇总（`lib/swarm-durable-tools-core.mjs`、`bin/awp-durable-worker.mjs`、`lib/tool-safety-policy.ts`）**：为 Durable Worker 注入 `awp-swarm-tools`（将 `swarm_read_board`/`swarm_post_message` 纳入只读白名单），并将看板状态变更与用量汇总回写 Swarm 编排器。
- **整合上游 `agent-web` 精选功能（PlantUML、模型批量删除、Slash 参数补全、跨会话 `#` 引用）**：整合 PlantUML 按需渲染块（`#1741`）、模型管理批量多选删除（`#1831`）、`get_argument_completions` 参数补全链路（`#1829`），以及 `#` 跨会话搜索/拖拽/展开引用系统（`#1801`+`#1825`+`#1837`）。
- **核心编排拆分与增强层瘦身（`lib/swarm-usage.ts`、`lib/swarm-worker-executors.ts`、`lib/swarm-git-ops.ts`、`enhancements/modules/`）**：将 `lib/swarm-orchestrator.ts`（`5,434` 行）拆分为独立模块（主文件降至 `2,320` 行以内）；清理增强模块未用空壳并将 `freeze-budget.json` 预算收紧至 `1,769` 行。

## [1.18.0] - 2026-12-02

### 修复与架构收尾
- **飞书双向回调 Fail-Closed 安全加固、加密解密与自建应用卡片闭环（`lib/feishu-webhook-notifier.ts`、`lib/feishu-callback-handler.ts`、`lib/rpc/rpc-extension-ui.ts`、`app/api/notifications/feishu/route.ts`、`components/settings/NotificationsSettingsPanel.tsx`）**：未配置回调校验 Token 时 `POST /api/notifications/feishu/callback` 强制返回 `503`（fail-closed）；新增 `Encrypt Key` AES-256-CBC 加密负载解密与 `X-Lark-Signature` 验签；支持飞书企业自建应用 `deliveryMode: "app"` 卡片直发与更新，打通实时 `ask_user`（`extension_ui_request`）卡片推送与回调回答提交闭环。
- **Legacy `enhancements/modules` 深度瘦身至 `1,777` 行与引擎化竞态修复（`enhancements/modules/0*.js`、`lib/native-plugin-registry-engine.ts`、`lib/native-plugin-registry-catalog.json`、`lib/native-settings-ui-engine.ts`、`components/AppShell.tsx`）**：抽离 76 插件静态目录与 `native-plugin-registry-engine`，将 `enhancements/modules/*.js` 由 `3,493` 行收敛至 `1,777` 行（净减 `1,716` 行）；修复 `AppShell` Pi 回落早退遗漏 `initialCwdEngineRef`、增强模块面板 `quickActionsDraftConfig` 与 `moduleSettings` 空引用、以及 `setupSessionOdooAddonsAutoRefresh` 引擎就绪竞态。
- **全库 Playwright 分级清单 `100%` 全绿门禁与 Sidecar/Swarm 稳定性加固（`scripts/pw-tier-manifest.json`、`scripts/run-pw-tier.mjs`、`.github/workflows/nightly-playwright.yml`、`lib/durable-worker-client.ts`、`lib/swarm-orchestrator.test.mjs`）**：修复隔离服务器/路径/CSS Module/接口协议测试漂移并真实分级 `tier1`（15）/ `tier2`（57）/ `tier3`（93），实现 Nightly 分片 `100%` 全绿且增加 POSIX 进程组超时清理；将 `DEFAULT_START_TIMEOUT_MS` 放宽至 `15_000ms` 并用确定性 Barrier 替换 `swarm-orchestrator` 固定睡眠竞争。

## [1.17.0] - 2026-12-02

### 新增与改进
- **Durable 版本显示、飞书交互式卡片与双向回调闭环（`lib/durable-update.ts`、`app/api/durable-update/route.ts`、`lib/feishu-webhook-notifier.ts`、`lib/feishu-callback-handler.ts`、`app/api/notifications/feishu/route.ts`、`app/api/notifications/feishu/callback/route.ts`、`lib/codex-attention-notifications.ts`、`components/NewSessionBrandHeader.tsx`、`components/settings/NotificationsSettingsPanel.tsx`）**：首页品牌栏展示 `pi-durable` 当前安装/Sidecar 运行版本及最新版本跳转提示；设置-通知面板支持 `interactive` 交互式卡片与 HMAC-SHA256 防重放单次操作令牌，覆盖 Durable 完成/失败、Swarm 拍板与 Codex 待关注通知，并在回调接口直接完成 Swarm/Codex/`ask_user` 双向决策响应。
- **Swarm 按角色指派模型、三方冲突解决与单 Worker 重跑（`lib/swarm-orchestrator.ts`、`lib/swarm-board-store.ts`、`lib/swarm-planner.ts`、`app/api/swarm/[id]/route.ts`、`components/SwarmPanel.tsx`）**：支持按 `coordinator/scout/worker/reviewer/verifier` 角色配置模型，支持三方合并冲突预览与手工/选取解决（含符号链接越权 fail-closed 拦截），以及独立重跑单个失败或完成 Worker（可选级联重置下游）。
- **核心架构模块拆解与历史增强层深度收敛（`lib/rpc/*`、`components/app-shell/*`、`components/chat-input/*`、`lib/native-*-engine.ts`）**：新增 `lib/native-model-metadata-engine.ts` 与 `lib/native-quick-actions-engine.ts`（共 13 套懒加载原生 TS 引擎），并将 `enhancements/modules/*.js` 从 `12,402` 行深度收敛至 `3,493` 行（`<3,500` 目标），收紧 `enhancements/modules/freeze-budget.json`（`baselineVersion: "1.17.0"`）。
- **165 项 Playwright 机器清单治理与 Nightly 分片工作流（`scripts/pw-tier-manifest.json`、`scripts/run-pw-tier.mjs`、`docs/testing/pw-inventory.md`、`.github/workflows/nightly-playwright.yml`、`e2e/awp-v117-gate.mjs`）**：对全部 165 项 `tests/*.pw.*` 建立唯一数据源清单与 `test:pw:check-manifest` 漂移/覆盖率门禁，统一 Tier-1/Tier-2/Tier-3 分片执行器并接入每日定时 Nightly 回归流水线与 `v1.17.0` 端到端门禁。

## [1.16.1] - 2026-12-02

### 修复与加固
- **修复 CI 契约测试集路径与浏览器依赖拆分（`package.json`、`.github/workflows/ci.yml`、`docs/ci/ci.yml.example`）**：移除 `test:contracts` 中误带入的绝对路径前缀并全部收敛为仓库相对路径；将依赖 Chromium 的 `enhancements/tests/image-editor-save.test.cjs` 与 `tests/model-speed-inline.test.mjs` 拆分为 `test:contracts:browser` 移入已安装 Playwright 的 `playwright-e2e` 作业，确保 `Static Checks & Unit Tests (Node 22/24)` 与全流程 `CI Gate` 门禁严格通过。

## [1.16.0] - 2026-12-01

### 新增与改进
- **模型目录官方单价一键刷新与 `LOCK_BUSY` 并发保护（`lib/builtin-model-pricing.ts`、`app/api/models-config/catalog/route.ts`、`components/ModelsConfig.tsx`、`components/MessageView.tsx`）**：新增在线刷新上游官方模型目录及本地单价缓存回落策略，在「设置 → 模型」提供「刷新官方单价」操作；同步完善左下方 `NativeTurnUsage` 内联用量触发按钮交互并保持写锁竞争自适应退避。
- **Pi Durable 排队/运行/历史明细全链路治理与交接锁死信自净（`bin/awp-durable-worker.mjs`、`app/api/durable/route.ts`、`components/ChatWindow.tsx`、`lib/rpc-manager.ts`、`lib/session-handoff.ts`）**：修复 Durable 运行态面板缺失 `queue` / `recentRuns` 历史明细的问题并支持按需查看最近任务记录；在交接锁读写与唤醒队列中自动识别并清理已终结/过期会话遗留的未确认唤醒锁，避免孤儿锁定阻塞后续交接。
- **Swarm 多代理协同聚合视图与安全合并（`lib/swarm-orchestrator.ts`、`lib/swarm-board-store.ts`、`app/api/swarm/route.ts`、`components/SwarmPanel.tsx`）**：新增团队成员工作区变更聚合（aggregated diff）、跨成员文件冲突角标提示、单文件补丁展开预览（patch preview）、基于工作区状态与验证状态的单 Worker 安全合并（merge），以及聚合 Token / 费用消耗汇总展示。
- **Legacy `enhancements/modules` 大幅瘦身与原生 TS 引擎接管（`lib/native-settings-panels-engine.ts`、`lib/native-sidebar-metadata-engine.ts`、`lib/native-archive-state-engine.ts`、`lib/native-history-order-engine.ts`、`lib/native-session-cache-engine.ts`）**：从 `enhancements/modules/{02,03,08}` 抽取 5 套按需懒加载原生 TypeScript 引擎及完备单测，将历史增强模块总行数从 `18,954` 行锐减至 `12,403` 行（净减 `6,551` 行），同步收紧 `enhancements/modules/freeze-budget.json` 至 `12,403` 行。
- **v1.16.0 契约门禁与 CI 同步（`e2e/awp-v116-gate.mjs`、`package.json`、`.github/workflows/ci.yml`）**：对齐历史测试契约、新增 `test:v116` / `test:contracts` / `test:e2e:v116` 并纳入 GitHub Actions `CI Gate` 全链路门禁。

## [1.15.0] - 2026-12-01

### 新增与改进
- **Pi Durable 持久化前端一键开关与按需面板（`lib/durable-mode-preference.ts`、`components/ChatInput.tsx`、`components/ChatWindow.tsx`）**：在输入栏新增 Pi Durable 模式切换按钮并按会话持久化偏好到 `localStorage`，支持按需弹出运行状态与热重载气泡面板，彻底保持空载零 `/api/durable` 轮询。
- **左下方单轮 Token/费用文本直达明细与内置官方模型单价继承（`lib/builtin-model-pricing.ts`、`app/api/models-config/catalog/route.ts`、`components/MessageView.tsx`、`components/NativeTurnUsage.tsx`、`components/ModelsConfig.tsx`）**：将 `250 in · 698 out · ...` 设为可点击触发按钮直接展开 `NativeTurnUsage` 用量明细浮层；新增离线内置单价查询（`?builtin=1`，完整保留 `>272K` 等阶梯费率）与模型配置「套用官方单价」一键回填。
- **前端 Legacy 增强脚本系统性退役为原生 React/TypeScript 模块**：将 `08` 维护/插件设置面板辅助（`lib/native-app-maintenance.ts`、`lib/native-enhancements-panel-helpers.ts`）、`02` 用户消息防闪现/装饰同步安全引擎/标签选择器（`lib/native-user-message-reconcile.ts`、`lib/native-session-decorations.ts`、`components/NativeSessionTagsPopover.tsx`）、`03` 会话增量锚点同步/终态校准与跨端广播同步（`lib/native-session-sync-helpers.ts`、`lib/native-terminal-reconcile.ts`）抽取为按需动态加载的原生 TS/React 模块并配齐单元测试；同步收紧 `enhancements/modules/freeze-budget.json`（总行数由 `22,604` 降至 `18,953` 行）。

### 修复与加固
- **修复 `lib/rpc-manager.ts`、`lib/durable-extension-bridge.mjs` 与 `lib/rpc-manager-shutdown.test.mjs`**：修复 `sessionManager?.getCwd?.()` 可选链防护、排除 `-runner` / `-worker` 辅助脚本触发扩展热加载导致的 `ENOENT` 报错，并修复停机测试假对象缺失 `sessionManager` 导致的 7 例历史失败。

## [1.14.2] - 2026-12-01

### 修复与加固
- **模型配置保存锁短暂竞争自适应重试（`app/api/models-config/route.ts`、`lib/models-config-authority.test.mjs`）**：为 `PUT /api/models-config` 增加仅针对 `LOCK_BUSY` 的有界异步退避重试（`20ms` 间隔、上限 `600ms`），在不放宽底层同步读写严格 `fail-closed` 契约的前提下，消除多请求或后台水印同步与状态锁短暂重叠触发的偶发 HTTP `503`。持续持锁或损坏锁仍保持保守 `503 + Retry-After: 1`。

## [1.14.1] - 2026-12-01

### 新增与修复
- **高上下文与 Gemini Tier 1 TPM 主动降载保护（`lib/usage-limit-recovery.ts`、`lib/rpc-manager.ts`、`lib/idle-compaction.ts`、`lib/context-compaction-threshold.ts`、`components/ChatInput.tsx`、`components/ChatWindow.tsx`）**：识别输入 Token 每分钟限流（如 `GenerateContentPaidTierInputTokensPerModelPerMinute`）与 `retryDelay`，增加自适应冷却缓冲，并在达到高上下文水位时于自动续跑前先触发 `compact` 降载后再续接任务；后台闲置压缩支持 `minContextTokens`（默认 `350K`）；前端输入栏高上下文时显示可关闭警告横幅与一键「压缩上下文」按钮。
- **非 root 与 GitHub Actions CI 兼容性修复（`bin/odoo-addon-lock.py`、`lib/odoo-lan-client.ts`、`lib/local-codex-supervisor.ts`、`e2e/awp-v114-gate.mjs`、`scripts/qa/run.py`）**：消除 `/root/.pi/agent` 硬编码与未保护的 `PermissionError`，统一通过 `PI_CODING_AGENT_DIR` / `PI_AGENT_DIR` / `os.homedir()` / `Path.home()` 解析运行目录；为 `serve-http` 与 `qa/run.py` 失败分片补充隔离环境变量与完整错误摘要输出。
- **包含已合入的运行态同步与界面交互修复**：修复 429 恢复续跑后前端运行态不同步、输入栏「继续」按钮居中、模型名称下伸部裁切以及流式输出期间向上滚轮阅读跳回底部的问题。

## [1.14.0] - 2026-11-30

### 新增与改进
- 通用协作锁 `resource_lock` 与 Odoo LAN 插件锁全面引入租约 TTL（默认 15 分钟）、活动回合 60s 自动心跳续租、闲置 120s 自动解锁与过期自动回收晋升排队会话（`lib/collaboration-store.ts`、`bin/odoo-addon-lock.py`）
- `bin/odoo-addon-lock.py` 新增零依赖 `serve-http`（Bearer 鉴权）与 `shared-dir` 免 SSH 局域网协作通道，彻底消除容器重启丢失 `/root/.ssh` 导致的锁通道瘫痪
- 新增 `POST /api/collaboration`（`reap_expired` / `force_release`）及 `设置 -> 协作接力` 面板两步内联安全强制释放、剩余租约时长与会话 `运行中 / 已空闲` 标记
- `lib/worktree.ts` 与 `/api/worktrees` 新增 `gitAvailable` 与 `unavailableReason`（`git-not-installed` / `not-git-repo`）诊断，完善 Git Worktree 并行开发 + 短租约部署指南

## [1.13.1] - 2026-11-30

### Fixed & Hardened
- **T1 Non-Git Rollback Data Integrity (`lib/workspace-snapshot.ts`)**: Built pre-rollback `affectedPaths`, bypassed 10 MiB skip cap for required affected paths, verified every affected path's blob before mutation, and compensated with `preRollbackRef` on mid-restore errors.
- **T2 Uncertain Sidecar Delivery Dedup (`bin/awp-durable-worker.mjs`, `lib/durable-worker-client.ts`, `lib/durable-run-journal.ts`, `lib/durable-command.ts`, `lib/rpc-manager.ts`)**: Added `GET /submissions/status`, strict `deliveryState` classification (`not_sent` / `rejected` / `unknown`), persistent `submissionOwnership`, and fail-safe reconciliation blocking duplicate local Pi execution on uncertain delivery.
- **T3 Cross-Process Worker Lock Takeover (`bin/awp-durable-worker.mjs`)**: Added atomic directory reclaim mutex, monotonic fencing `epoch`, `assertOwnership()`, and exact owner matching on `release()`.
- **T4 Strict Read-Only Tool Policy (`lib/tool-safety-policy-core.mjs`, `bin/awp-durable-worker.mjs`, `app/api/tools/safety-policy/route.ts`)**: Default-blocked unknown/MCP tools and file-writing shell flags in `read_only`, enforced fail-closed mtime-reloaded policy across both Pi RPC and Durable Sidecar `ToolTask.beforeTool`, and clarified Codex native sandbox scope.
- **T5 & V1 Swarm Artifact Verification & Offline Resume (`lib/swarm-orchestrator.ts`, `lib/swarm-board-store.ts`, `components/SwarmPanel.tsx`)**: Recorded git `artifact` (`baseSha`/`headSha`/`changedFiles`), ran verifiers in isolated temp integration worktrees containing upstream artifacts, separated `unverified` from objective `passed`, invalidated stale SHAs, and recovered offline-settled Durable requests without duplicate submission.
- **V2 Workspace Concurrency Guard (`lib/workspace-activity.ts`, `lib/session-tree-rewind.ts`, `lib/rpc-manager.ts`)**: Serialized/blocked rollback while another Pi session, Swarm shared worker, or Durable task is writing in the same canonical workspace without blocking independent workspaces.
- **T6 CI & Release Gate Hardening (`.github/workflows/ci.yml`, `scripts/qa/run.py`, `scripts/generate-quality-report.mjs`, `scripts/publish-release.py`)**: Added executable CI workflows with independent Chromium installs, environment-aware QA fingerprints + `--no-resume`, external `QUALITY-REPORT.json`, and strict release-gate verification on `publish-release.py`.

## [1.13.0] - 2026-11-30

### Changed & Migrated
- **Deep initial-bundle splitting & dynamic i18n (`lib/i18n/registry.ts`, `components/MarkdownRenderer.tsx`, `components/CodeBlock.tsx`, `lib/swarm-list-lite.ts`)**: Lazy-loaded `en`/`zh-TW` dictionaries, `MarkdownRenderer` (`react-markdown` + remark/rehype plugins), and detached `MermaidBlock`/`swarm-panel-state` from initial chunks.
- **Migrated legacy hot-path enhancement modules `04`–`07` into React (`components/NativeQuoteAnnotations.tsx`, `lib/native-sidebar-watermarks.ts`, `lib/native-composer-enhancements.ts`, `hooks/useChatViewEnhancements.ts`)**: Eliminated dual composer DOM patches, streaming `chat-text` DOM scans, and the 800ms idle `mainSyncIntervalId` polling timer, shrinking `enhancements/modules/*.js` by `10,521` lines (`33,125 -> 22,604`).

### Added
- **Main-thread Long-Task/FPS benchmark & enhancements line-freeze gate (`scripts/bench-v113-perf.mjs`, `scripts/check-enhancements-freeze.cjs`, `enhancements/modules/freeze-budget.json`)**: Wired into `npm run bench:v113`, `npm run check:enhancements-freeze`, `prepack`, and `npm run test:e2e:v113`.

## [1.12.0] - 2026-11-30

### Added
- **Frontend lazy highlighting & zero idle polling (`components/LazyCodeHighlighter.tsx`, `components/DurableStatusBanner.tsx`, `scripts/bench-v112-perf.mjs`)**: Split `PrismAsyncLight`, `MermaidBlock`, and `SvgCodeBlock` out of initial bundle chunks; removed idle polling from `DurableStatusBanner` with Chinese status badges (`独立侧车`, `扩展 N 工具`, `按需延迟 M`); added `npm run bench:v112`.
- **Prompt context cache, incremental snapshots & Swarm tool telemetry (`lib/durable-parity-bridge.mjs`, `lib/workspace-snapshot.ts`, `lib/swarm-orchestrator.ts`)**: Added bounded mtime+TTL LRU cache to `loadDurablePromptContext`, incremental `mtimeMs`/`size`/`knownBlobs` skipping to `captureWorkspaceSnapshot`, and throttled `toolSlots`/`nestedTools` progress updates in `runDurableWorker`.
- **Interactive tool safety gate (`lib/tool-safety-policy.ts`, `app/api/tools/safety-policy/route.ts`, `lib/rpc-manager.ts`, `components/AppShell.tsx`)**: Added persisted/cached `auto` / `confirm_destructive` / `read_only` policies enforced via Pi SDK `tool_call` hooks (fail-closed without interactive UI) with top-bar quick toggle.
- **Multi-file Git Review Center (`lib/git-hunk.ts`, `app/api/git/file-action/route.ts`, `components/FileExplorer.tsx`, `components/FileViewer.tsx`)**: Added `审阅全部`, per-file `暂存`/`取消暂存`/`放弃` (with confirm), and Diff toolbar `上一变更`/`下一变更` navigation.
- **v1.12.0 Playwright E2E gate & CI wiring (`e2e/awp-v112-gate.mjs`, `docs/ci/ci.yml.example`)**: Added `npm run test:v112`, `npm run bench:v112`, and `npm run test:e2e:v112`.

## [1.11.0] - 2026-11-29

### Added
- Custom headless Pi extension tool bridge (`lib/durable-extension-bridge.mjs`) and deferred MCP loading via `@earendil-works/pi-durable/tool-search` (`tool_search`).
- Native Swarm worker collaboration tools (`swarm_read_board`, `swarm_post_message`, `swarm_spawn_worker`) and optional step-level Durable Sidecar execution backend (`/swarm --durable`, UI toggle).
- Content-addressed lightweight workspace snapshots for non-Git directories (`lib/workspace-snapshot.ts`) integrated with atomic checkpoint rollback and undo.
- Diff inline code review comments with agent prompt dispatch and Hunk-level Accept/Reject (`lib/git-hunk.ts`, `POST /api/git/hunk`, `components/FileViewer.tsx`).
- Separate Docker Compose Sidecar container support (`PI_WEB_DURABLE_EXTERNAL=1`, container PID-1 lock recovery, `deployment/docker-compose.sidecar.example.yml`) for zero-interruption Web restarts.
- Automated CI workflow (`docs/ci/ci.yml.example`) and Playwright `v1.11.0` E2E gate (`npm run test:e2e:v111`).

## [1.10.0] - 2026-11-29

### Added
- **Durable Sidecar full capability parity (`lib/durable-parity-bridge.mjs`, `bin/awp-durable-worker.mjs`)**: Loaded global/project `AGENTS.md` / `CLAUDE.md` / `APPEND_SYSTEM.md`, Skills (`loadSkills` + `formatSkillsForPrompt`), and global/trusted-project MCP tools (HTTP/SSE + Stdio via `@earendil-works/pi-mcp` with fail-closed `replay: "unsafe"`) directly into the independent Sidecar registry, with `GET /capabilities`, `POST /reload-capabilities`, and `/durable status` / `/durable reload` summaries.
- **Swarm read-only Auto-DAG decomposition & restart persistence/resume (`lib/swarm-planner.ts`, `lib/swarm-orchestrator.ts`, `app/api/swarm/plan/route.ts`, `components/SwarmPanel.tsx`)**: Added read-only workspace scout + LLM DAG planner (with validated DAG checks and heuristic fallback), `planning`/`interrupted` persistent states with startup recovery (`recoverInterruptedBoards()` in `instrumentation-node.ts`), checkpoint-preserving `resumeSwarm()` and `/swarm resume`, plus UI preview & one-click resume banner.
- **Atomic Workspace + Conversation Tree checkpoint rollback & top-bar Terminal button (`lib/session-tree-rewind.ts`, `lib/git-checkpoint.ts`, `app/api/sessions/[id]/checkpoints/route.ts`, `components/CheckpointRollbackModal.tsx`, `components/AppShell.tsx`)**: Embedded sanitized `AWP-Leaf-Entry-Id` / `AWP-User-Entry-Id` trailers on checkpoints, added fail-safe atomic rollback + undo compensation (reverts files cleanly if conversation rewind fails), and added an explicit `[data-terminal-trigger="true"]` Terminal toggle button in the top bar.

## [1.9.0] - 2026-11-29

### Added
- **Durable Sidecar full execution takeover (`bin/awp-durable-worker.mjs`, `lib/durable-event-bridge.ts`)**: Connected `ModelRuntime.create()` for real provider/credential loading and `POST /reload-models`, added session context seeding (`seedEntries`/`seedWatermarkId` -> `baselineEntryId`), `GET /conversations/state` and `GET /conversations/stream` SSE projection, idempotent `awp-durable-sync` JSONL mirroring, zero double-run takeover in `lib/rpc-manager.ts`, and automatic startup Sidecar wake in `instrumentation-node.ts`.
- **Swarm role presets, reusable Chains & `need_decision` checkpoints (`lib/swarm-presets.ts`, `lib/swarm-presets-server.ts`, `lib/swarm-orchestrator.ts`)**: Added builtin role presets (`scout`, `researcher`, `worker`, `verifier`) merged with `lib/subagents.ts` profiles, builtin & `.pi/chains/*.chain.{md,json}` templates (`feature`, `audit`, `parallel-fix`, `/swarm --chain <name>`), `waiting_decision` pause/resume with `POST /api/swarm/[id]` (`action: "resolve_decision"`), plus `SwarmPanel` Chain/role selectors and decision cards.
- **Slash UX & parent session continuity (`components/ChatInput.tsx`, `components/ChatWindow.tsx`, `components/AppShell.tsx`, `components/SwarmPanel.tsx`)**: Registered `/durable` and `/swarm` slash commands with trilingual descriptions, opened `SwarmPanel` directly on bare `/swarm` and `swarm_panel_open`, added `"idle"` sync indicator, blank-page session auto-creation, and dormant parent session auto-wake with model fallback.
- **Unified multiplex real-time transport (`app/api/events/multiplex/route.ts`, `lib/client-event-mux.ts`)**: Added `terminal:<id>` channel hub with offset deduplication and batch-polling fallback, and migrated `hooks/useAgentSession.ts` and `components/TerminalPanel.tsx` onto `/api/events/multiplex` with `agent:<sessionId>` pending extension UI snapshot replay.

### Changed
- **Enhancement core slimming & React DOM isolation (`enhancements/build-agent-web-enhancements.cjs`, `enhancements/lazy-assets.js`, `enhancements/modules/01..08`)**: Split the monolithic enhancement bundle into a lightweight core (`<= 160 KB` gzip) plus SHA-256 SRI lazy chunks (`settings-panel`, `secondary-ui`), tightened `scripts/check-client-budget.cjs` `enhancementGzipBytes` limit from `600000` to `220000`, and excluded React-owned panels/modals/overlays from enhancement MutationObservers and DOM sync sweeps.

## [1.8.0] - 2026-11-29

### Added
- **Independent Pi Durable Sidecar Worker (`bin/awp-durable-worker.mjs`)**: Added out-of-process durable runtime powered by `@earendil-works/pi-durable@1.7.0` + `openNodeSqliteStorage` (SQLite WAL), single-writer atomic PID locking, `0o600` Unix Domain Socket / loopback HTTP + Bearer IPC, `Harness.open` + `harness.resume()` crash recovery, `requestId` idempotent submissions, and graceful fallback to `journal-rpc` via `lib/durable-worker-client.ts` and `app/api/durable/route.ts`.
- **Native `/swarm` multi-agent orchestration engine**: Added isomorphic contract types (`lib/swarm-types.ts`), atomic `0o600` board persistence & `globalThis` event bus (`lib/swarm-board-store.ts`), `/swarm` slash-command parser & dispatcher (`lib/swarm-command.ts`), DAG + Git Worktree isolation + objective Shell Gate (with max 1 auto-repair and separated `status`/`outcome`) + checkpoint-protected merge orchestrator (`lib/swarm-orchestrator.ts`), REST APIs (`app/api/swarm/route.ts`, `app/api/swarm/[id]/route.ts`), and `swarm:<id>` real-time multiplex SSE streaming.
- **Lazy-loaded Swarm Collaboration Board (`components/SwarmPanel.tsx`)**: Added trilingual (`zh-CN`/`zh-TW`/`en`) responsive Swarm drawer (`components/swarm-panel-state.ts`, `components/swarm-messages.ts`, `app/swarm.css`) reusing `/api/events/multiplex?channels=swarm:<id>` with Fleet worker cards, inline mid-flight steering, `@mention` shared message board, and checkpoint-protected Worktree diff merge.
- **Automatic Git Checkpoint one-click rollback UI & Durable status banner**: Added lazy-loaded `components/CheckpointRollbackModal.tsx` (turn targeting, two-step confirmation with `pre-rollback` safety backup, one-click undo rollback) and `components/DurableStatusBanner.tsx` (`components/checkpoint-messages.ts`, `app/checkpoint-ui.css`), wired with equal-height top-bar controls and per-turn quick rollback triggers while keeping initial client bundle overhead minimal.

## [1.7.5] - 2026-11-29

### Added
- **Unified SSE event multiplexing & sequence replay**: Added bounded ring-buffer sequence replay (`lib/event-sequence-buffer.ts`, `maxItems=1000`, `maxBytes=8 MiB` with gap detection), `GET /api/events/multiplex` (`browser-title`, `running`, `agent:<sessionId>` over one stream with `Last-Event-ID`/`afterSeq`, unified heartbeats, 50ms delta coalescing, backpressure, and graceful shutdown), plus client multiplexer (`lib/client-event-mux.ts`) with cross-tab `BroadcastChannel` leader election and seamless fallback in `lib/browser-title-subscription.ts`.
- **Large diff chunking & streaming stability**: Added `lib/large-diff-chunks.ts` and wired incremental chunked expansion + `React.memo` boundaries in `components/MessageView.tsx`, along with async resize scroll-anchor compensation in `lib/chat-virtual-window.ts` and `components/ChatWindow.tsx`.
- **Upstream `agent-web v0.20.0` parity & DebugPanel telemetry UI**: Ported `lib/codemode-workers.ts`, `lib/startup-issues.ts`, `lib/deferred-provider-models.ts`, `lib/stream-token-rate.ts`, and `lib/agent-strip-lock.ts`; optimized `components/ModelsConfig.tsx` with `useDeferredValue` + O(1) selection lookup; added localized (`en`/`zh-CN`/`zh-TW`) server telemetry cards (Event Loop latency/jank, RSS/Heap memory, temp storage cleanup) to `components/DebugPanel.tsx`.
- **`/durable` long-running journal foundation & architecture ADR**: Added atomic cross-restart run journal (`lib/durable-run-journal.ts`) with fail-closed tool replay safety and 3-in-5m continuation circuit breaker, `/durable` slash command parser (`lib/durable-command.ts`) wired into `lib/rpc-manager.ts`, and ADR `docs/adr/001-pi-durable-and-swarm-architecture.md`.

### Changed
- **Initial client bundle & enhancement layer slimming**: Converted non-initial panels, drawers, and dialogs in `components/AppShell.tsx` and `components/ChatWindow.tsx` to `next/dynamic(..., { ssr: false })`, reducing `initialNextGzipBytes` by >80 KB (`<= 650 KB` with >100 KB budget headroom), and completed round-2 dead-code removal across `enhancements/modules/01..08` (`enhancementGzipBytes < 275 KB`).

### Fixed
- **Historical test drift cleared to zero**: Resolved all historical drift failures across `hooks/useAgentSession.test.mjs`, `lib/rpc-manager.test.mjs`, `components/AppShell.mobile-toolbar.test.mjs`, and all 63 `enhancements/tests/*.test.cjs` suites (0 skips), while fixing 5 real regressions in `enhancements/modules/02..04` (native Settings Esc yield, initial durable state single-consume, `payload.data` running-state unwrap, search highlight entity escaping, and `new:` draft session-model guard).

## [1.7.4] - 2026-11-29

### Added
- **Streaming Markdown incremental blocks & idle syntax highlighting**: Ported O(N) streaming block splitting (`lib/markdown-blocks.ts`), unclosed code-fence fast path, and 2,000-char budgeted reverse-order idle syntax highlighting (`lib/highlight-queue.ts`) into `components/MarkdownBody.tsx`.
- **Idle incremental tail reads**: Ported serialized idle extension message tail-append (`lib/idle-message-read.ts`) into `hooks/useAgentSession.ts` while preserving Codex engine isolation, prompt delivery receipts, `!bash` ordering, and `/clone` leaf fidelity.
- **Zero-dependency React chat virtual windowing**: Added `lib/chat-virtual-window.ts` integrated into `components/ChatWindow.tsx` to window transcripts above 40 expanded entries with height-preserving spacers, off-screen user anchors for `ChatMinimap`, and `useLayoutEffect` scroll-anchor compensation without inflating the client bundle budget.
- **Server-side 50ms SSE delta coalescing**: Coalesced high-frequency `message_update` `text_delta` / `thinking_delta` chunks per `(eventType, contentIndex)` window in `lib/agent-event-stream.ts`, flushing immediately before any boundary event while preserving ordering and 512KB/16MB backpressure dropping.
- **Event-loop jank telemetry & safe temp cleanup**: Added `lib/runtime-telemetry.ts` (`perf_hooks.monitorEventLoopDelay` with timer fallback, memory stats, and bounded 7-day TTL temp/cache cleaner protecting `.jsonl` and session data), wired into `instrumentation-node.ts`, auth-protected `GET /api/health?detail=1`, and `lib/debug-snapshot.ts` without exposing host paths.
- **Unattended usage-limit auto-resume & idle pre-compaction**: Added `lib/usage-limit-recovery.ts` (429/usage-limit explicit reset window persistence, `commandId` idempotency, 3-attempt circuit breaker, 24h expiry, manual Stop/new prompt cancellation, `PI_WEB_AUTO_RESUME_LIMIT=0` toggle) and `lib/idle-compaction.ts` (low-peak background pre-compaction for idle persisted Pi sessions >=75% context with activity abort, cooldown, and `PI_WEB_IDLE_COMPACTION=0` toggle).
- **Hidden Git checkpoints & reversible rollback**: Added `lib/git-checkpoint.ts` (temporary `GIT_INDEX_FILE` capture under `refs/awp/checkpoints/<session>/<seq>-<turn>` with zero `HEAD`/branch/index pollution, per-repo lock, retention cap, `PI_WEB_AUTO_CHECKPOINT=0` toggle, and `pre-rollback` backup) plus `GET/POST /api/sessions/[id]/checkpoints` and non-blocking turn-end capture in `lib/rpc-manager.ts`.

### Changed
- **Enhancements MutationObserver throttling & bundle slimming**: Added streaming-aware trailing-edge throttling (`rAF + >=120ms`), pure `characterData`/attribute filtering, end-of-stream convergence, and sidebar status-dot noise filtering in `enhancements/modules/07-kernel-scheduler-and-observers.js`; retired dead legacy DOM paths across modules 02-08, reducing the enhancement bundle by ~2,179 lines (~98.8 KB raw / ~17.2 KB minified gzip).

## [1.7.3] - 2026-11-28

### Added
- **Health check endpoint**: Added `GET /api/health` returning minimal public liveness JSON (`ok`, `status`, `version`, `uptimeSeconds`) plus auth-protected `GET /api/health?detail=1` reporting writable agent storage checks, SDK versions, and active session/terminal counts without leaking host paths.
- **Version sync & quality gates**: Added `scripts/check-version-sync.cjs` (`npm run check:version`), `npm run typecheck`, unit tests for `/api/health` and version sync, and `docs/ci/ci.yml.example`.
- **3-viewport layout regression script**: Added `e2e/responsive-alignment.mjs` asserting zero horizontal overflow and sibling button height/baseline alignment across `375x812`, `768x1024`, and `1440x900`.
- **Governance & Docker distribution templates**: Added `CHANGELOG.md`, `CONTRIBUTING.md`, `SECURITY.md`, `docs/AWP_MATURITY_ROADMAP.md`, and generic `deployment/docker/Dockerfile` + `docker-compose.example.yml`.

### Fixed
- **ESLint exclusion scope**: Updated `eslint.config.mjs` to exclude generated bundles and vendored PDF/font assets so targeted and repository lint checks complete predictably.
- **Built-in Tools chips & topbar button alignment**: Converted Settings › General `.settings-builtin-tools` from a wrapping segmented capsule into clean uniform-height rounded chips (`min-height: 28px`) to eliminate mobile wrap borders and desktop trailing empty borders; aligned `renderMainFileToggle` height (`100%`) with sibling topbar controls.

### Removed
- Cleaned up 8 unreferenced legacy `public/.stage-*-assets` directories.

## [1.7.2] - 2026-11-28

### Added
- **Upstream `agent-web` v0.20.0 parity batch**: Ported global HTTP proxy settings UI (`/api/http-proxy`), built-in tools granularity toggles (`builtinTools` in `/api/tools/settings`), Pi 1.6.1+ transcript notices toggles (`/api/notices` and inline notice rendering), and the lazy-loaded read-only `DebugPanel` (`/api/agent/debug` with isolated `components/debug-messages.ts` i18n bundle).

## [1.7.1] - 2026-11-28

### Added
- Ported initial upstream `agent-web` v0.20.0 improvements and AWP compatibility polish on the `1.7.x` baseline.

## [1.7.0] - 2026-11-28

### Changed
- Upgraded `@earendil-works/pi-ai`, `@earendil-works/pi-agent-core`, `@earendil-works/pi-coding-agent`, and `@earendil-works/pi-tui` to `1.7.0`.
- Aligned AWP application version baseline to `1.7.0` and fixed Windows desktop Codex bridge `projectKey` listing metadata.
