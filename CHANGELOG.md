# Changelog

All notable changes to Agent Web Plus (AWP) are documented in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and Semantic Versioning.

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
  - Filtered passive `extension_ui_request` status/widget events (`setStatus`, `setWidget`, `notify`) out of `requestProjectStatusRefresh` / priority preloads, added an 800ms refresh cooldown, removed the duplicate `pi-web-project-status` window listener, added `waitingSessions` shallow equality & `localStorage.setItem` JSON dedupe, fast-exited `tickLiveDuration` when idle/hidden, and cleaned up the leaked `online` listener.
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
  - Exported the missing `__PI_ENH_IS_SESSION_BATCH_MODE__`, `__PI_ENH_IS_SESSION_BATCH_BUSY__`, and `__PI_ENH_GET_SELECTED_BATCH_SESSION_IDS__` runtime bridge getters plus fallback `pi-web:session-batch-change` notification, unblocking the sidebar "批量选择会话" toggle and batch-delete completion checks.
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
- **整合上游 `pi-web` 精选功能（PlantUML、模型批量删除、Slash 参数补全、跨会话 `#` 引用）**：整合 PlantUML 按需渲染块（`#1741`）、模型管理批量多选删除（`#1831`）、`get_argument_completions` 参数补全链路（`#1829`），以及 `#` 跨会话搜索/拖拽/展开引用系统（`#1801`+`#1825`+`#1837`）。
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
