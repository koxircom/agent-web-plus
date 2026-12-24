# Playwright Spec Inventory (`tests/*.pw.*`)

Total classified specs: **130**

| Tier | Name | Count | Execution Mode | Notes |
| :--- | :--- | ---: | :--- | :--- |
| Tier 1 | Core CI (`npm run test:pw:core`) | 27 | Self-contained (< 90s) | Runs in CI `playwright-e2e` job; zero external server/LLM dependencies |
| Tier 2 | On-Demand Feature / Regression | 103 | Nightly shards / local dev server | Requires running app server or feature-specific fixtures |
| Tier 3 | Legacy / Historical Acceptance | 0 | Retired | Retired in v1.22.0 (0 legacy specs remaining) |

## Tier 1 — Core CI (`npm run test:pw:core`)

| Spec | Runner | Coverage |
| :--- | :--- | :--- |
| `ask-user-delivery.pw.mjs` | `test` | ask_user delivery contract & deduplication |
| `at-mention-plugins.pw.mjs` | `direct` | @ mention plugin completion filtering |
| `codex-single-archive-focused.pw.cjs` | `direct` | Single Codex session archive row state |
| `composer-file-paste.pw.mjs` | `test` | Composer file paste normalization & limits |
| `composer-image-paste.pw.mjs` | `direct` | Composer image paste handling |
| `menu-motion.pw.mjs` | `direct` | Menu motion geometry & reduced-motion transition |
| `models-settings-layout.pw.mjs` | `test` | Models settings layout structure |
| `native-composer-format-owner.pw.mjs` | `direct` | Native composer formatting ownership |
| `native-composer-image-dialog.pw.mjs` | `test` | Native composer image preview dialog |
| `native-image-editor-render.pw.mjs` | `test` | Native image editor rendering |
| `native-model-menu-owner.pw.mjs` | `direct` | Native model selector menu ownership |
| `pending-session-recovery.pw.mjs` | `test` | Pending submission sidebar click, recovery card copy, two-click inline removal across IDB and reload |
| `pricing-cache.pw.mjs` | `test` | Model pricing cache lookup & TTL |
| `session-spinner-motion.pw.cjs` | `direct` | Session spinner animation ownership |
| `settings-change-password.pw.mjs` | `test` | Settings General account-security change password validation, eye toggle, and responsive multi-viewport layout |
| `suggestion-submission.pw.mjs` | `test` | Suggestion pill submission flow |
| `ui-acceptance-81.pw.mjs` | `test` | Native message alignment acceptance |
| `v130-15-model-logos.pw.mjs` | `test` | Per-vendor model brand logos in lazy composer, portal dropdown, and mobile viewports |
| `v130-16-minimap-composer.pw.mjs` | `test` | Compact minimap sizing, queue priority avoidance, wheel/touch rail scroll, wide composer, icon-only continue, and subagent status reconciliation |
| `v130-17-layout-and-popovers.pw.mjs` | `test` | Pure-white brand logo, bottom obsidian dark composer, Durable folded in add menu, and clamped popovers |
| `v130-18-topbar-unification.pw.mjs` | `test` | Unified topbar popovers (Swarm, Checkpoints, Agents, Branches, Safety, Git, Debug, SessionStats) chrome, exclusivity, and viewport bounds |
| `v130-19-liquid-glass-tags.pw.mjs` | `test` | Restrained Liquid Glass tag pills across sidebar, filter bar, settings table, dark and light themes |
| `v130-20-topbar-overflow-menu.pw.mjs` | `test` | Dynamic priority-based topbar overflow into Antigravity 3-dot vertical menu across foldable, narrow desktop, and mobile viewports |
| `v131-0-unified-tasks-and-swarm.pw.mjs` | `test` | Unified Tasks & Collab popover, truthful badge reconciliation, minimal/advanced Swarm create, collapsed collab log, and Pi subagent sticky return bar |
| `v131-2-custom-provider-models.pw.mjs` | `test` | Custom provider single-level sidebar rows with right-pane Available Models switches, search filter, ModelDetail back navigation, and multi-select |
| `v131-3-chat-polish.pw.mjs` | `test` | Desktop composer flush alignment with message column, zero-flash SSR model names, hidden zero-cost pill, and topbar Git button contrast + settings toggle |
| `v131-4-draft-migration-and-notices.pw.mjs` | `test` | Real Chromium IndexedDB draft migration reconciliation on reused initial keys and compact deduplicated NoticeShelf across viewports |

## Tier 2 — On-Demand Feature / Regression

| Spec | Runner | Classification Note |
| :--- | :--- | :--- |
| `ask-user-dismiss.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `ask-user-latency.pw.mjs` | `direct` | On-demand feature/regression acceptance with isolated local fixture |
| `batch-delete-cancel.pw.mjs` | `direct` | Feature/regression browser acceptance with isolated local fixture |
| `browser-tab-section.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `browser-tab-title.pw.mjs` | `direct` | Feature/regression browser acceptance with isolated local fixture |
| `codex-archived-panel.pw.mjs` | `test` | Codex browser regression with isolated local fixture |
| `codex-ask-user.pw.mjs` | `test` | Requires local app server / HTTP harness |
| `codex-attention.pw.mjs` | `test` | Requires local app server / HTTP harness |
| `codex-bulk-delete-progress.pw.mjs` | `test` | Codex browser regression with isolated local fixture |
| `codex-capability-boundaries.pw.mjs` | `direct` | Codex browser regression with isolated local fixture |
| `codex-first-model.pw.mjs` | `direct` | Codex browser regression with isolated local fixture |
| `codex-menu-capabilities.pw.mjs` | `test` | Codex browser regression with isolated local fixture |
| `codex-metadata-sync.pw.mjs` | `direct` | Codex browser regression with isolated local fixture |
| `codex-pin-source-owner.pw.mjs` | `direct` | Codex browser regression with isolated local fixture |
| `codex-pricing.pw.mjs` | `test` | Codex browser regression with isolated local fixture |
| `codex-status-loading.pw.mjs` | `direct` | Codex browser regression with isolated local fixture |
| `codex-subagents-panel.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `codex-user-message-fork.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `codex-worktree-flow.pw.mjs` | `direct` | Codex browser regression with isolated local fixture |
| `compiled-math.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `composer-annotation-badge.pw.mjs` | `direct` | Feature/regression browser acceptance with isolated local fixture |
| `composer-image-owner-race.pw.mjs` | `test` | Requires local app server / HTTP harness |
| `composer-mode-feedback.pw.mjs` | `direct` | Feature/regression browser acceptance with isolated local fixture |
| `composer-session-height.pw.mjs` | `direct` | Feature/regression browser acceptance with isolated local fixture |
| `directory-picker-hover.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `enhancement-idle.pw.mjs` | `direct` | Feature/regression browser acceptance with isolated local fixture |
| `enhancement-settings-simplify.pw.mjs` | `direct` | Feature/regression browser acceptance with isolated local fixture |
| `file-engine-context.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `file-engine-page.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `file-explorer-visibility.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `file-viewer-actions.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `file-viewer-image-preview.pw.mjs` | `test` | Requires local app server / HTTP harness |
| `file-viewer-media-retry.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `hidden-projects-browser.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `history-image-add-flow.pw.mjs` | `test` | Requires local app server / HTTP harness |
| `history-image-native-ownership.pw.mjs` | `test` | Requires local app server / HTTP harness |
| `history-navigation.pw.mjs` | `direct` | Feature/regression browser acceptance with isolated local fixture |
| `image-editor-export.pw.mjs` | `test` | Requires local app server / HTTP harness |
| `interaction-read-stability.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `interaction-resize.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `latest-turn-refresh.pw.mjs` | `direct` | Feature/regression browser acceptance with isolated local fixture |
| `learning-settings-page.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `markdown-lazy.pw.mjs` | `direct` | Feature/regression browser acceptance with isolated local fixture |
| `minimap-drag-stability.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `mobile-navigation.pw.mjs` | `direct` | Feature/regression browser acceptance with isolated local fixture |
| `mobile-prompt-scroll.pw.mjs` | `direct` | Feature/regression browser acceptance with isolated local fixture |
| `model-thinking-switch.pw.mjs` | `direct` | Feature/regression browser acceptance with isolated local fixture |
| `native-composer-add-menu-component.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `native-composer-add-menu.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `native-composer-image-editor.pw.mjs` | `test` | Requires local app server / HTTP harness |
| `native-composer-image-flow.pw.mjs` | `test` | Requires local app server / HTTP harness |
| `native-composer-mode-sync.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `native-composer-rich-paste.pw.mjs` | `direct` | Requires full feature workspace fixture |
| `native-disabled-mode-notice.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `native-image-annotation-editor.pw.mjs` | `test` | Requires local app server / HTTP harness |
| `native-stop-feedback.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `native-turn-duration-popover.pw.mjs` | `test` | NativeTurnDuration detail popover mouse, keyboard, and touch layout |
| `native-turn-usage-message.pw.mjs` | `test` | Requires local app server / HTTP harness |
| `native-turn-usage-ui.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `native-user-image-alignment.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `new-session-admission.pw.mjs` | `direct` | Feature/regression browser acceptance with isolated local fixture |
| `new-session-flash.diagnostic.pw.mjs` | `direct` | On-demand feature/regression acceptance with isolated local fixture |
| `odoo-lan-waiting-badge.pw.mjs` | `test` | Feature/regression browser acceptance with isolated local fixture |
| `performance-replay.pw.mjs` | `direct` | On-demand feature/regression acceptance with isolated local fixture |
| `process-duration-inline.pw.mjs` | `test` | Requires local app server / HTTP harness |
| `project-status-browser.pw.mjs` | `direct` | Feature/regression browser acceptance with isolated local fixture |
| `prompt-cross-client-recall.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `prompt-delivery-surface.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `prompt-durability.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `prompt-stop-admission-browser.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `qa-v15162.pw.mjs` | `direct` | On-demand feature/regression acceptance with isolated local fixture |
| `queue-drag-sort.pw.mjs` | `test` | Feature/regression browser acceptance with isolated local fixture |
| `queue-edit-identity.pw.mjs` | `direct` | Feature/regression browser acceptance with isolated local fixture |
| `queue-native-token-binding.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `queue-recall-recovery.pw.mjs` | `direct` | Feature/regression browser acceptance with isolated local fixture |
| `queue-receipt-recovery.pw.mjs` | `direct` | Feature/regression browser acceptance with isolated local fixture |
| `queue-resize-e2e-current.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `queue-resize-sort-recall-current.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `saved-prompt-top-display.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `send-arrow-style.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `session-batch-touch-focused.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `session-freshness.pw.mjs` | `direct` | Feature/regression browser acceptance with isolated local fixture |
| `session-resilience.pw.mjs` | `direct` | Feature/regression browser acceptance with isolated local fixture |
| `session-row-actions.pw.mjs` | `direct` | Feature/regression browser acceptance with isolated local fixture |
| `session-search-stale.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `settings-native-migration.pw.cjs` | `test` | Feature/regression browser acceptance with isolated local fixture |
| `settings-shortcut-focus.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `shared-queue-delivery.pw.mjs` | `direct` | Feature/regression browser acceptance with isolated local fixture |
| `sidebar-decoration-owner.pw.mjs` | `direct` | Feature/regression browser acceptance with isolated local fixture |
| `sidebar-engine-status.pw.mjs` | `direct` | Feature/regression browser acceptance with isolated local fixture |
| `sidebar-header-layout.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `sidebar-many-tags.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `sidebar-request.pw.mjs` | `direct` | Feature/regression browser acceptance with isolated local fixture |
| `sidebar-running-error-markers.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `sidebar-status-recovery.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `staged-prompt-menu.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `svg-code-preview.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `title-naming-feedback.pw.mjs` | `test` | Requires local app server / HTTP harness |
| `turn-number-page.pw.mjs` | `direct` | Feature/regression browser acceptance with isolated local fixture |
| `turn-number.pw.mjs` | `direct` | Feature/regression browser acceptance with isolated local fixture |
| `usage-prefetch-page.pw.mjs` | `direct` | Feature/regression browser acceptance with isolated local fixture |
| `user-message-identity.pw.mjs` | `direct` | Requires local app server / HTTP harness |
| `workgroup-sidebar-component.pw.mjs` | `direct` | Requires local app server / HTTP harness |

## Tier 3 — Legacy / Historical Acceptance

| Spec | Runner | Classification Note |
| :--- | :--- | :--- |
