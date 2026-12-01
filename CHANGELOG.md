# Changelog

All notable changes to Agent Web Plus (AWP) are documented in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and Semantic Versioning.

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
- **Enhancement core slimming & React DOM isolation (`enhancements/build-pi-web-enhancements.cjs`, `enhancements/lazy-assets.js`, `enhancements/modules/01..08`)**: Split the monolithic enhancement bundle into a lightweight core (`<= 160 KB` gzip) plus SHA-256 SRI lazy chunks (`settings-panel`, `secondary-ui`), tightened `scripts/check-client-budget.cjs` `enhancementGzipBytes` limit from `600000` to `220000`, and excluded React-owned panels/modals/overlays from enhancement MutationObservers and DOM sync sweeps.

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
- **Upstream `pi-web v0.20.0` parity & DebugPanel telemetry UI**: Ported `lib/codemode-workers.ts`, `lib/startup-issues.ts`, `lib/deferred-provider-models.ts`, `lib/stream-token-rate.ts`, and `lib/agent-strip-lock.ts`; optimized `components/ModelsConfig.tsx` with `useDeferredValue` + O(1) selection lookup; added localized (`en`/`zh-CN`/`zh-TW`) server telemetry cards (Event Loop latency/jank, RSS/Heap memory, temp storage cleanup) to `components/DebugPanel.tsx`.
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
- **Upstream `pi-web` v0.20.0 parity batch**: Ported global HTTP proxy settings UI (`/api/http-proxy`), built-in tools granularity toggles (`builtinTools` in `/api/tools/settings`), Pi 1.6.1+ transcript notices toggles (`/api/notices` and inline notice rendering), and the lazy-loaded read-only `DebugPanel` (`/api/agent/debug` with isolated `components/debug-messages.ts` i18n bundle).

## [1.7.1] - 2026-11-28

### Added
- Ported initial upstream `pi-web` v0.20.0 improvements and AWP compatibility polish on the `1.7.x` baseline.

## [1.7.0] - 2026-11-28

### Changed
- Upgraded `@earendil-works/pi-ai`, `@earendil-works/pi-agent-core`, `@earendil-works/pi-coding-agent`, and `@earendil-works/pi-tui` to `1.7.0`.
- Aligned AWP application version baseline to `1.7.0` and fixed Windows desktop Codex bridge `projectKey` listing metadata.
