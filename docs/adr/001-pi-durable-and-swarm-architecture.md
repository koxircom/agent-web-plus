# ADR 001：Pi Durable 持久化长任务底座与 AWP 原生 `/swarm` 协作架构

- **状态**：v1.7.5 已落地底座（`/durable` 契约 + 原子 Run 日志 + 熔断续跑）；v1.8.x 规划落地独立 Sidecar Worker 与原生 `/swarm` 协作面板
- **日期**：2026-11-29
- **适用基线**：Agent Web Plus (`v1.7.5`) / `@earendil-works/pi-*` `1.7.0` / Node.js `>=22.19.0`
- **关联实现**：
  - `lib/durable-run-journal.ts`（`lib/durable-run-journal.test.mjs`）
  - `lib/durable-command.ts`（`lib/durable-command.test.mjs`）
  - 复用积木：`lib/atomic-file.ts`、`lib/git-checkpoint.ts`、`lib/worktree.ts`、`lib/subagent-runtime.ts`、`lib/subagents.ts`、`lib/collaboration-store.ts`、`lib/collaboration-runtime.ts`、`lib/workgroup-handoff-coordinator.ts`、`lib/workgroup-report-store.ts`

---

## 1. 背景与决策动因

AWP 在长期自托管运行中面临两类核心演进诉求：

1. **跨重启的长任务韧性（Durable Execution）**：当执行跨小时重构、全量构建或长链路巡检时，Web 服务重启、容器更新或空闲回收会中断正在运行的 `AgentSession`。若缺乏持久化 Run 日志与幂等续跑契约，重启后要么任务无声丢失，要么盲目重放造成文件重复改写、命令重复执行或无限崩溃循环。
2. **多 Agent 并行协作（Swarm Orchestration）**：AWP 已具备 Git Worktree 隔离（`lib/worktree.ts`）、后台子代理调度（`lib/subagent-runtime.ts`）、协作资源锁（`lib/collaboration-store.ts`）和工作组可靠回报（`lib/workgroup-report-store.ts`），但缺少面向用户的统一 `/swarm` 入口、共享消息/任务板以及带自动化门禁的并行编排视图。

在动手集成之前，我们于 2026-11-29 对 npm 与 GitHub 上游生态进行了只读实测探测，以真实版本、依赖树和类型定义为依据作出架构决策。

---

## 2. 上游生态实测核验（2026-11-29）

### 2.1 `@earendil-works/pi-durable` 与 SQLite 存储后端核验

| 包名 | 实测最新版本 | 依赖与运行环境 | 与 AWP Pi `1.7.0` 基线兼容性 | 结论 |
| --- | --- | --- | --- | --- |
| `@earendil-works/pi-durable` | **`1.7.0`** | `@earendil-works/chord@1.7.0`、`pi-ai@1.7.0`、`pi-schema@1.7.0`、`pi-codemode@1.7.0`、`pi-telemetry@1.7.0`、`diff@8.0.4`、`@silvia-odwyer/photon@0.3.3`；无 `peerDependencies`；`node >=22.19.0` | **同版本完全对齐**；不依赖 `pi-coding-agent` 或 `pi-agent-core` | 纳入 v1.8.x 独立 Sidecar Worker 选型（注意官方标注 `Experimental`） |
| `@earendil-works/pi-session-backend-sqlite-node` | **`0.99.2`**（停止于 2026-09-30） | `@earendil-works/pi-ai@^0.99.2`、`@earendil-works/pi-agent-core@^0.99.2`；`node >=22.19.0` | **不兼容 Pi `1.7.0`**（强制拉入 0.99.x 旧版核心，与 `1.7.0` 会话类型冲突） | **放弃引入**；在 Pi `1.7.0` 中已被 `@earendil-works/pi-durable/storage/sqlite/node` 取代 |

#### `@earendil-works/pi-durable@1.7.0` 核心 API 与行为实测摘要

直接检视 `pi-durable-1.7.0.tgz` 的 `package.json`、`README.md` 与 `dist/*.d.ts` 后确认：

1. **内置多后端存储导出**（无需额外安装旧版 sqlite-node 包）：
   - `@earendil-works/pi-durable/storage/sqlite/node`：`openNodeSqliteStorage(path, options?)`，基于 Node 内置 `node:sqlite`，默认 WAL + `synchronous = NORMAL`，适合长周期生产任务。
   - `@earendil-works/pi-durable/storage/jsonl/node`：`openNodeJsonlStorage(dir, ctx, { fsync?, readOnly? })`，官方明确提示其将完整历史常驻内存，不建议用于长寿命 Agent。
   - 另有 `storage/memory`、`storage/indexeddb`、`storage/sqlite/cloudflare`、`storage/store`。
2. **核心运行时原语**：
   - `Harness.open(storage, { models, registry, settings, telemetry, identity }, context)` 与 `harness.resume()`：重启打开存储后自动恢复挂起任务；支持 `{ readOnly: true }` 只读投影，禁止写操作并抛出 `ReadOnlySession`。
   - `root.submit({ type: "input", content, requestId, whenBusy: "steer" | "followUp" | "reject" }, context)`：按 `requestId` 保证提交幂等，重复提交返回原 `Submission`。
   - `defineTool({ name, parameters, replay: "safe" | "unsafe", execute })` 与 `ToolTaskCheckpoint`（`phase: "call" | "execute" | "parked"`）：执行前先持久化工具意图与 `replay` 标记，崩溃恢复时严禁盲目重放 `replay: "unsafe"` 工具。
   - `defineTask` / `defineDoc` / `defineSignal` / `Child Tasks`（`ownership: { kind: "task", taskId }`、`policy: "allSettled" | "failFast" | "any"`）与 `harness.watchTaskGraph(context)` 实时任务图观察器。
   - 默认重启上限 `DEFAULT_RESTART_LIMIT = 5`。

---

### 2.2 Pi Agent Swarm 开源项目实测对比

| 项目 / 包名 | 仓库与包版本 | 活跃度与社区指标 | 核心架构特征 | 对 AWP 的借鉴与取舍 |
| --- | --- | --- | --- | --- |
| `tintinweb/pi-subagents` | npm `@tintinweb/pi-subagents@0.26.3`（MIT） | ★1,507 / 366 forks；最新提交 `3ebbb5ff`（2026-11-27）；`pi >=1.1.0` | 最成熟的 Pi 子代理与动态工作流扩展：支持并行执行、Fleet 总览视图、嵌套子代理、中途 steer、无头模式等待后台子代理回报 | **高参考价值**：借鉴其 Fleet 状态视图、嵌套子代理生命周期收口与中途 steer 交互 |
| `monotykamary/pi-messenger-swarm` | npm `pi-messenger-swarm@0.26.11`（MIT） | ★44 / 8 forks；最新提交 `90d94ab4`（2026-11-18）；已适配 `pi 1.5.0` | 无重型守护进程：本地轻量 HTTP Harness 服务 + 序列化文件状态（`.pi/messenger/`）、共享频道（`#memory` / session channel）、任务 `create/claim/progress/done`、按角色派生子代理 | **高参考价值**：借鉴其「序列化单写者任务板 + 频道消息板」低门槛模型 |
| `@pify/swarm` (`pifydev/swarm`) | npm `@pify/swarm@0.16.1`（MIT） | ★0；最新提交 `e3bad2e1`（2026-11-03）；已适配 `pi 1.5.0` | 工程抽象最精炼：`swarm_run`（1–12 项并发扇出）、DAG `needs` 依赖与 `on_upstream_failure` 级联跳过、`isolation: "worktree"`、`mailbox`（`swarm_post`/`swarm_inbox`）、Shell 门禁 `gate` + `gateExpect` + `gateRepairs` 自动修复循环、status 与 outcome 分离及压缩定型报告 | **最高架构借鉴价值**：DAG + Worktree 隔离 + 命令门禁修复闭环 + status/outcome 分离可直接映射到 AWP 原生底座 |
| `knoopx/pi-swarm` | GitHub `knoopx/pi-swarm` | ★5 / 0 forks；最新提交 `0bf35563`（2026-02-09，停滞 9+ 个月） | 独立 Web UI + 单 WebSocket (`/ws`) 协议、1–10 并发滑块、Jujutsu (`jj`) 工作区隔离、Spec 细化流程与 Diff/Merge 视图 | **不直接采用**：强绑定 `jj` 与 `Bun` 且已停更；仅参考其 Web 侧并发滑块与 Diff/Merge 验收体验 |
| `gjczone/pi-swarm` | GitHub 返回 `404 Not Found` | 不可用（2026-11-29 实测该账号下无此公开仓库） | 无可核验源码 | **排除** |

> 补充生态观察：同期活跃的 `tmustier/pi-agent-teams`（★111，最新推送 2026-11-27）与 `ifiokjr/monopi`（★163，最新推送 2026-11-27）均收敛于「Git Worktree 隔离 + 共享任务/消息板 + 轻量协同调度」范式，进一步印证了该路线的成熟度。

**Swarm 选型结论**：不将外部第三方 Swarm 插件作为黑盒强依赖接入 AWP 主链路（避免重复造两套子代理/权限/鉴权/SSE 设施），而是**复用 AWP 已验证的 Worktree + Subagent + Collaboration/Workgroup 基础设施**，吸收 `@pify/swarm`、`pi-messenger-swarm` 与 `tintinweb/pi-subagents` 的关键设计构建 **AWP 原生 `/swarm` 协作面板**。

---

## 3. 架构决策一：`@earendil-works/pi-durable` 独立 Sidecar Worker 与 `/durable` 双轨路由

### 3.1 为何必须独立 Sidecar Worker 进程（严禁塞入 Next.js 同进程）

1. **单写者存储所有权约束**：`@earendil-works/pi-durable` 的 `CachedStorage`、`Session` 与 SQLite WAL 明确要求同一存储只能由单一写者进程持有（*"one process owns a Storage"*）。Next.js 在开发态 HMR、多 Route Worker、或构建/重启切换窗口中无法保证全局唯一写者，强行内嵌会导致写锁争抢、缓存视图陈旧甚至提交拒绝。
2. **故障隔离与重启生存性**：`/durable` 的核心价值是在 Web 服务重启、前端发布或路由异常时仍保持长任务存活与有序恢复。此外，`@earendil-works/pi-durable` 仍标注为 `Experimental`，若运行在 Next.js 同进程内，其内部任务调度异常、QuickJS Codemode 沙箱或原生图像处理库（`@silvia-odwyer/photon`）的崩溃会直接拖垮整个 Web 控制台。
3. **事件循环与包体积保护**：`openNodeSqliteStorage` 使用 Node 内置 `node:sqlite` 的 `DatabaseSync` 同步事务提交，且 `pi-durable` 依赖 `@earendil-works/chord`、`@silvia-odwyer/photon` 与确定性重放引擎。将其隔离到独立 Sidecar 进程可彻底保护 Next.js 主事件循环延迟（Event Loop Lag）以及 AWP 的构建与首屏预算。
4. **运行时范式解耦**：`@earendil-works/pi-durable` 并非 `@earendil-works/pi-coding-agent` 的外壳，而是独立的 `Harness` / `Conversation` / `Task` 引擎。保留 Next.js 内的 `pi-coding-agent` RPC 轨道服务日常低延迟交互（完整兼容 MCP、扩展 UI、Codex 引擎），同时将持久化重任务通过双轨路由交由 Sidecar Worker，是零破坏性演进的唯一合理边界。

### 3.2 `/durable` 双轨路由架构

```mermaid
flowchart LR
  UI["AWP 浏览器输入栏 (/durable ...)"] --> API["Next.js RPC 路由 (lib/rpc-manager.ts)"]
  API --> Parser["统一命令解析器 (lib/durable-command.ts)"]
  Parser -->|普通消息| StdTrack["Track A: 标准 Pi/Codex RPC 轨道"]
  Parser -->|"/durable status / resume / cancel"| Journal["原子 Run 日志 (lib/durable-run-journal.ts)"]
  Parser -->|"/durable 任务 [journal-rpc]"| TrackA["v1.7.5 轨道: 自动 Checkpoint + 原子日志 + 限流续跑"]
  Parser -->|"/durable 任务 [pi-durable-worker]"| TrackB["v1.8.x 轨道: 独立 Sidecar Worker (IPC / Unix Socket)"]
  TrackA --> Journal
  TrackA --> GitCP["自动快照 (lib/git-checkpoint.ts)"]
  TrackB --> Harness["@earendil-works/pi-durable@1.7.0 Harness"]
  Harness --> Sqlite["Node SQLite 存储 (openNodeSqliteStorage)"]
  API -. "只读投影 (readOnly: true)" .-> Sqlite
```

### 3.3 v1.7.5 已落地底座与安全契约

v1.7.5 在不新增重型依赖、不修改 `package.json` 锁定的前提下，先落地稳定契约与安全跨重启续跑底座：

1. **原子 Run 日志（`lib/durable-run-journal.ts`）**：
   - 持久化路径：`<agent-dir>/state/durable-run-journal.json`（借助 `lib/atomic-file.ts` 的 `writePrivateFileAtomicSync`，先写临时文件 `0o600` + `flush: true` 再原子 `renameSync`）。
   - 记录字段：`runId`、`sessionId`、`turnId`、`mode: "durable" | "standard"`、`status`、`startedAt`、`updatedAt`、`inFlightTools`（含 `toolCallId`、`toolName`、`replaySafety`）、`restartChainCount`、`continuationTimestamps`、`ownerInstanceId`、`userStopRequested`、`awaitingUserInput`。
   - **防死循环熔断**（参考 T3 Code `RestartContinuation.ts`）：5 分钟滑动窗口内最多允许自动续跑 **3 次**；第 4 次触发 `circuit_open` 熔断，停止自动续跑，等待人工排查后通过 `/durable resume`（重置窗口）或 `/durable cancel` 处置。
   - **副作用工具防盲目重放**（参考 Pi Durable `replay: "safe" | "unsafe"`）：
     - Fail-closed 分类：仅纯只读白名单工具标记为 `safe`，Shell/写入/编辑/Git/网络/子代理/MCP 与未分类工具一律标记为 `unsafe`/`unknown`。
     - **严禁盲目重放任何有副作用的工具**（`allowBlindToolReplay: false`）。
     - 中断恢复时生成的 `CONTINUE_PROMPT` 显式列出中断瞬间仍在执行的所有非幂等工具（`toolName` + `callId`），要求模型先检查工作区与进程状态，无法确认时必须报告不确定性而非重复执行。
     - `standard` 模式遇到有副作用未结算工具时默认进入 `manual_review`，禁止静默自动续跑；人工停止（`abort`）、`/durable cancel`、`/durable dismiss` 或等待人工输入状态均阻断自动续跑。
2. **统一斜杠命令入口（`lib/durable-command.ts`）**：
   - 纯同构模块（零 `node:fs` 依赖），统一解析 `/durable <任务>`、`/durable status [--verbose]`、`/durable resume [补充说明]`、`/durable cancel [--dismiss] [原因]`、`/durable help`。
   - 通过 `DurableExecutionOptions` 预留 `worker.backend`（`"journal-rpc" | "pi-durable-worker"`）、`worker.storage`（`"json-journal" | "sqlite-node" | "jsonl-node"`）、`worker.requestId`（映射到 Pi Durable 幂等 `requestId`）、`worker.readOnlyProjection` 与 `worker.workerEndpoint`（经环境变量 `PI_WEB_DURABLE_BACKEND` / `PI_WEB_DURABLE_WORKER_ENDPOINT` 启用，严禁硬编码私有地址）。

### 3.4 v1.8.x Sidecar Worker 演进步骤

1. 新增独立启动入口 `bin/awp-durable-worker.mjs`（由容器/系统进程管理器独立保活，与 Next.js 进程解耦）。
2. Sidecar 内调用 `openNodeSqliteStorage("<data-dir>/durable/sessions.sqlite")` 与 `Harness.open(storage, { models, registry }, context)`，启动时调用 `harness.resume()` 自动恢复未完成任务。
3. Sidecar 暴露受限本地 IPC（Unix Domain Socket 或仅本机回环令牌鉴权端点）：`POST /submissions`（带 `requestId`）、`POST /abort`、`GET /task-graph`、`GET /events`（接入 AWP `/api/events/multiplex` 多路复用通道）。
4. Next.js 仅作为控制面与只读观察者（或通过 IPC 订阅），对 `lib/durable-command.ts` 切换 `backend: "pi-durable-worker"` 即可实现无感升级。

---

## 4. 架构决策二：AWP 原生 `/swarm` 协作面板落地蓝图

### 4.1 复用现有 AWP 积木映射

AWP 已经拥有多代理协作的 80% 底层能力，原生 `/swarm` 必须直接复用，绝不另起炉灶：

| Swarm 核心能力 | AWP 现有可复用模块 | 复用方式 |
| --- | --- | --- |
| 独立写隔离工作区 | `lib/worktree.ts`（`resolveProject`、`addWorktree`、`listWorktrees`、`removeWorktree`） | 为每个写任务 Worker 分配独立 Git Worktree 分支，读/审任务共享主目录（只读） |
| Worker 生命周期与中途纠偏 | `lib/subagent-runtime.ts`、`lib/subagents.ts`、`lib/rpc-manager.ts`（`steerSubagent`、`abortSubagent`） | 复用子代理模型路由、超时控制、并发队列与 `steer`/`abort` 能力 |
| 跨会话资源锁与唤醒 | `lib/collaboration-store.ts`、`lib/collaboration-runtime.ts` | 防止多 Worker 误写共享产物或冲突构建目录 |
| 任务派发与可靠交付回报 | `lib/workgroup-handoff-coordinator.ts`、`lib/workgroup-handoff-store.ts`、`lib/workgroup-report-store.ts` | 复用 CAS 状态机与防伪回报凭证，区分运行完成（`status`）与业务验收结果（`outcome`） |
| 实时状态推送 | v1.7.5 多路复用 SSE（`/api/events/multiplex`） | 将所有 Swarm Worker 状态与消息板更新收敛到单条 SSE，避免突破 HTTP/1.1 同源 6 连接上限 |
| 自动安全回滚点 | `lib/git-checkpoint.ts` | 在 Worker 合并前或每轮结束时生成轻量快照引用 |

### 4.2 原生 `/swarm` 数据与协同拓扑

```mermaid
flowchart TD
  Coord["协调者会话 (/swarm 指令与拆解)"] --> Board["共享消息/任务板 (lib/swarm-board-store.ts)"]
  Coord --> Sched["DAG 调度器 (并发上限 1-6 + needs 依赖)"]
  Sched --> W1["Worker 1 (Worktree A + Subagent)"]
  Sched --> W2["Worker 2 (Worktree B + Subagent)"]
  Sched --> W3["Verifier (只读共享目录 + Gate 检查)"]
  W1 --> Gate1["Worktree 内命令门禁 (typecheck/test)"]
  W2 --> Gate2["Worktree 内命令门禁 (typecheck/test)"]
  Gate1 --> Board
  Gate2 --> Board
  W3 --> Board
  Board --> Mux["多路复用 SSE (/api/events/multiplex)"]
  Mux --> Panel["AWP Swarm 协作面板 (桌面右抽屉 / 移动底抽屉)"]
```

### 4.3 最小可行版本（MVP）三阶段拆分

#### Phase 1（MVP-1：基础扇出 + 共享消息板 + 只读 Fleet 面板）
- **后端**：
  - 新增 `lib/swarm-board-store.ts`（基于 `writePrivateFileAtomicSync` 的序列化文件存储，存储路径 `<agent-dir>/state/swarm-boards/<swarmId>.json`），提供：
    - 角色名册（`waiting` / `working` / `done` / `failed` / `aborted`）
    - 单调递增 `seq` 共享消息板（支持 `@worker` 定向唤醒与 `@all` 广播）
    - 任务卡状态机（`pending` -> `claimed` -> `running` -> `done | blocked | failed`）
  - 新增 `/swarm <目标>`、`/swarm status`、`/swarm stop` 命令解析，支持 1–6 个独立子任务并行扇出（默认写任务走 `lib/worktree.ts`，读任务共享工作区）。
- **前端**：
  - 借鉴 `tintinweb/pi-subagents` Fleet 视图，在 AWP 右侧抽屉（桌面）与底部折叠面板（移动/平板，满足 `375x812` / `768x1024` / `1440x900` 三端对齐门禁）展示 Worker 卡片、运行状态、消息板时间线及「中途 Steer / 停止」按钮。
  - 所有实时事件通过 `/api/events/multiplex?channels=swarm:<id>` 订阅，零新增独立 SSE 连接。

#### Phase 2（MVP-2：DAG 依赖 + 命令门禁自动修复 + 合并验收）
- 吸收 `@pify/swarm` 最核心的可靠性模式：
  - **DAG `needs` 依赖图**：支持子任务声明前置依赖及 `onUpstreamFailure: "continue" | "skip"` 级联跳过。
  - **客观门禁（Shell Gate）**：每个 Worker 完成后在其独立 Worktree 内异步执行校验命令（如 `npm run typecheck` / 聚焦单测），支持 `gateExpect` 输出断言；失败时自动携带失败摘要触发最多 1 次定向修复（`gateRepairs: 1`），严禁无休止重试。
  - **Status 与 Outcome 分离**：门禁失败覆盖子代理自报的成功结论，并在面板中明确区分 `done`、`blocked`、`failed`、`skipped`。
  - **可控合入流程**：参考 `knoopx/pi-swarm` 的 Diff/Merge 体验，提供按 Worktree 导出 Patch / Diff 审查与一键合入目标分支，合并前调用 `lib/git-checkpoint.ts` 保留回滚点。

#### Phase 3（MVP-3：Durable Swarm 融合）
- 将 Swarm 协调器迁入第 3 节定义的 `@earendil-works/pi-durable` 独立 Sidecar Worker：
  - 每个 Worker 对应一个 `ownership: { kind: "task", taskId }` 子任务与子会话；
  - 用 `harness.watchTaskGraph()` 直接驱动前端 Swarm 面板；
  - 实现真正跨服务重启、跨小时不丢状态的 Durable Swarm。

---

## 5. 约束、非目标与验证门禁

1. **安全与脱敏边界**：所有日志、文档、端点配置均不得硬编码私网 IP、个人主目录或密钥；每次提交必须通过 `python3 scripts/check-publication.py --root .`（0 findings）。
2. **明确非目标**：
   - 不引入 `@earendil-works/pi-session-backend-sqlite-node@0.99.2`（与 Pi `1.7.0` 冲突）；
   - 不强制依赖 `jj`（Jujutsu）或 `Bun`，保持 Node `>=22.19.0` + Git Worktree 原生栈；
   - 不破坏标准非 `/durable` 单会话路径与首屏包体积预算。
3. **回归验证门禁**：
   - `npm run typecheck`（0 errors）
   - `node --experimental-strip-types --test lib/durable-run-journal.test.mjs lib/durable-command.test.mjs`（全绿）
   - `python3 scripts/check-publication.py --root .`（0 findings）
