import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(root, rel), "utf8");

test("v1.53.51 backend fast-path caches: skills-service skips extension boot, auth/model-runtime extend SWR, lsp/codex cache binary versions", () => {
  const skillsSrc = read("lib/skills-service.ts");
  assert.match(skillsSrc, /noExtensions:\s*true/);
  assert.match(skillsSrc, /noPromptTemplates:\s*true/);
  assert.match(skillsSrc, /noThemes:\s*true/);
  assert.match(skillsSrc, /noContextFiles:\s*true/);
  assert.match(skillsSrc, /export async function warmSkillsForCwds/);

  const authCacheSrc = read("lib/auth-providers-cache.ts");
  assert.match(authCacheSrc, /AUTH_PROVIDERS_SWR_WINDOW_MS\s*=\s*24\s*\*\s*60\s*\*\s*60\s*\*\s*1000/);

  const modelRuntimeSrc = read("lib/model-runtime.ts");
  assert.match(modelRuntimeSrc, /MODEL_RUNTIME_SWR_WINDOW_MS\s*=\s*24\s*\*\s*60\s*\*\s*60\s*\*\s*1000/);

  const lspSrc = read("lib/lsp-toolchain.ts");
  assert.match(lspSrc, /BIN_VER_CACHE_SYMBOL/);
  assert.match(lspSrc, /delete globalBag\[BIN_VER_CACHE_SYMBOL\]/);

  const codexUpdaterSrc = read("lib/execution-engines/codex-cli-updater.ts");
  assert.match(codexUpdaterSrc, /BIN_VERSION_CACHE_KEY/);
  assert.match(codexUpdaterSrc, /LATEST_INFLIGHT_KEY/);
  assert.match(codexUpdaterSrc, /export function invalidateCodexCliVersionCache/);

  const instSrc = read("instrumentation-node.ts");
  assert.match(instSrc, /await warmSkillsForCwds\(candidateCwds,\s*4\)/);
  assert.match(instSrc, /void warmAuthProvidersCache\(\)\.catch/);
  assert.match(instSrc, /getLspToolchainStatus\(\)/);
});

test("v1.53.51 SwarmBoardStore listBoards caches per-file summaries by (mtimeMs, size) and invalidates on write/delete/external edit", async () => {
  const { createSwarmBoardStore } = await import("../lib/swarm-board-store.ts");
  const boardsDir = mkdtempSync(path.join(tmpdir(), "awp-swarm-perf-"));
  try {
    const store = createSwarmBoardStore({ boardsDir });
    const created = store.createBoard({
      title: "Perf Board",
      goal: "Verify stat-keyed summary cache",
      parentSessionId: "sess-1",
      workers: [
        { name: "alpha", task: "Audit modal chunks" },
        { name: "beta", task: "Audit API caches", needs: ["alpha"] },
      ],
    });

    const first = store.listBoards({ parentSessionId: "sess-1" });
    assert.equal(first.length, 1);
    assert.equal(first[0].id, created.id);
    assert.equal(first[0].workerCount, 2);

    // Mutating returned summary object must never corrupt internal cache
    first[0].title = "CORRUPTED_BY_CALLER";
    first[0].workingWorkers = 999;

    const second = store.listBoards({ parentSessionId: "sess-1" });
    assert.equal(second[0].title, "Perf Board");
    assert.equal(second[0].workingWorkers, 0);

    // Store mutation updates cached summary immediately
    store.updateWorker(created.id, "alpha", { status: "working" });
    const afterUpdate = store.listBoards({ parentSessionId: "sess-1" });
    assert.equal(afterUpdate[0].workingWorkers, 1);

    // External disk edit invalidates stat key automatically
    const boardFile = path.join(boardsDir, `${created.id}.json`);
    const diskJson = JSON.parse(readFileSync(boardFile, "utf8"));
    diskJson.board.title = "Edited Externally On Disk";
    writeFileSync(boardFile, `${JSON.stringify(diskJson, null, 2)}\n`, "utf8");

    const afterExternal = store.listBoards({ parentSessionId: "sess-1" });
    assert.equal(afterExternal[0].title, "Edited Externally On Disk");

    // Deletion evicts summary cache cleanly
    assert.equal(store.deleteBoard(created.id), true);
    assert.equal(store.listBoards().length, 0);
  } finally {
    rmSync(boardsDir, { recursive: true, force: true });
  }
});

test("v1.53.51 modal-data-prefetch & settings-tab-prefetch provide synchronous Frame-0 SWR readers and invalidation", async () => {
  const modalPrefetch = await import("../lib/modal-data-prefetch.ts");
  const tabPrefetch = await import("../lib/settings-tab-prefetch.ts");

  modalPrefetch.resetModalDataPrefetchForTests();
  tabPrefetch.resetSettingsTabPrefetchForTests();

  const sampleBundle = {
    cwd: "/workspace/work",
    scope: "working",
    branch: "main",
    baseRef: "origin/main",
    aheadOfDefaultCount: 0,
    totalFiles: 1,
    totalAdditions: 4,
    totalDeletions: 1,
    truncated: false,
    files: [],
  };
  modalPrefetch.writeCachedGitDiffBundle("/workspace/work", "working", sampleBundle);
  assert.deepEqual(modalPrefetch.readCachedGitDiffBundle("/workspace/work", "working"), sampleBundle);
  modalPrefetch.invalidateGitDiffBundleCache("/workspace/work");
  assert.equal(modalPrefetch.readCachedGitDiffBundle("/workspace/work", "working"), null);

  modalPrefetch.writeCachedSessionCheckpointsRaw("sid-1", {
    ok: true,
    status: 200,
    data: { isGitRepo: true, checkpoints: [] },
  });
  assert.equal(modalPrefetch.readCachedSessionCheckpointsRaw("sid-1")?.status, 200);
  modalPrefetch.invalidateSessionCheckpointsCache("sid-1");
  assert.equal(modalPrefetch.readCachedSessionCheckpointsRaw("sid-1"), null);

  modalPrefetch.writeCachedSessionHandoffPreview("sid-1", "", {
    preview: { sourceSessionId: "sid-1" },
    handoffPrompt: "Continue work",
  });
  assert.equal(modalPrefetch.readCachedSessionHandoffPreview("sid-1", "")?.handoffPrompt, "Continue work");
  modalPrefetch.invalidateSessionHandoffCache("sid-1");
  assert.equal(modalPrefetch.readCachedSessionHandoffPreview("sid-1", ""), null);

  const browseUrl = modalPrefetch.buildDirectoryBrowseUrl("/workspace", "pi", null);
  modalPrefetch.writeCachedDirectoryBrowse(browseUrl, { path: "/workspace", directories: [] });
  assert.equal(modalPrefetch.readCachedDirectoryBrowse("/workspace", "pi", null)?.path, "/workspace");
  modalPrefetch.invalidateDirectoryBrowseCache();
  assert.equal(modalPrefetch.readCachedDirectoryBrowse("/workspace", "pi", null), null);

  tabPrefetch.writeCachedSettingsJson("/api/collaboration", { resources: [], capabilities: {} });
  assert.ok(tabPrefetch.readCachedSettingsJson("/api/collaboration"));
  tabPrefetch.resetSettingsTabPrefetchForTests();
});

test("v1.53.51 lazy GitMultiDiffModal split, 0-frame resolved modal hosts, memoized DiffCodeStream, and O(N) ModelSelector indexing hold", () => {
  const modalsSrc = read("components/app-shell/AppShellModals.tsx");
  const dynSrc = read("components/app-shell/AppShellDynamicPanels.tsx");
  const topbarSrc = read("components/app-shell/AppShellTopBar.tsx");
  const toolbarSrc = read("components/app-shell/AppShellToolbar.tsx");
  const diffSrc = read("components/GitMultiDiffModal.tsx");
  const diffCss = read("components/GitMultiDiffModal.module.css");
  const modelSelSrc = read("components/ModelSelector.tsx");
  const shortcutsSrc = read("components/SettingsShortcuts.tsx");
  const sectionMetaSrc = read("components/SettingsSectionMeta.tsx");

  // GitMultiDiffModal is lazy-loaded via AppShellDynamicPanels with stable createFastDynamicComponent (0-frame warm mount + 0 cold-to-warm remount)
  assert.doesNotMatch(modalsSrc, /import\s*\{\s*GitMultiDiffModal\s*\}\s*from\s*"\.\.\/GitMultiDiffModal"/);
  assert.match(dynSrc, /export function createFastDynamicComponent/);
  assert.match(dynSrc, /export function preloadGitMultiDiffModal/);
  assert.match(dynSrc, /export const GitMultiDiffModal = createFastDynamicComponent/);
  assert.match(dynSrc, /export const SettingsPanel = createFastDynamicComponent/);
  assert.match(dynSrc, /export const AccountPermissionsModal = createFastDynamicComponent/);
  assert.match(dynSrc, /export const CheckpointRollbackModal = createFastDynamicComponent/);
  assert.match(dynSrc, /export const UnifiedTasksPopover = createFastDynamicComponent/);
  assert.doesNotMatch(modalsSrc, /getResolvedSettingsPanel\(\)\s*\?\?/);
  assert.doesNotMatch(topbarSrc, /getResolvedUnifiedTasksPopover\(\)\s*\?\?/);

  // Hover/focus & idle preloading wired on Topbar, SettingsShortcuts & SettingsSectionMeta
  assert.match(toolbarSrc, /preloadCheckpointRollbackModal/);
  assert.match(toolbarSrc, /prefetchSessionCheckpoints/);
  assert.match(toolbarSrc, /preloadUnifiedTasksPopover/);
  assert.match(shortcutsSrc, /preloadSettingsSection\(target,\s*cwd,\s*allowDataPrefetch,\s*isMember\)/);
  assert.match(shortcutsSrc, /requestIdleCallback\(warmModals/);
  assert.match(sectionMetaSrc, /export function getResolvedSettingsSection/);
  assert.match(sectionMetaSrc, /prefetchExecutionEngineTabData/);
  assert.match(sectionMetaSrc, /prefetchMcpTabData/);

  // DiffCodeStream memoization + content-visibility on fileCard
  assert.match(diffSrc, /const DiffCodeStream = memo\(function DiffCodeStream/);
  assert.match(diffCss, /\.fileCard\s*\{[\s\S]*?content-visibility:\s*auto/);

  // ModelSelector O(N) search indexing & quota lock Map
  assert.match(modelSelSrc, /sortedIndexedOptions/);
  assert.match(modelSelSrc, /quotaLocksByKey/);
  assert.match(modelSelSrc, /PRE_SORTED_OPTION_ARRAYS/);
  assert.match(modelSelSrc, /groupAndSortModelOptions\(filteredOptions\)/);
});
