import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const cssStubPath = fileURLToPath(new URL("./checkpoint-messages.ts", import.meta.url));

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
  alias: {
    "../app/checkpoint-ui.css": cssStubPath,
    "@/app/checkpoint-ui.css": cssStubPath,
  },
});

const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n.tsx");
const {
  CHECKPOINT_MESSAGES,
  createCheckpointTranslator,
  resolveCheckpointLocale,
} = await jiti.import("./checkpoint-messages.ts");
const {
  CheckpointRollbackModal,
  CheckpointRollbackModalView,
  extractCheckpointSequenceNumber,
  fetchSessionCheckpoints,
  findTargetTurnCheckpointIndex,
  formatCheckpointRelativeTime,
  isPreRollbackCheckpoint,
  parseCheckpointRestoreResponse,
  parseCheckpointsListResponse,
  postSessionCheckpointRestore,
} = await jiti.import("./CheckpointRollbackModal.tsx");

const h = React.createElement;
const modalSource = await readFile(new URL("./CheckpointRollbackModal.tsx", import.meta.url), "utf8");
const cssSource = await readFile(new URL("../app/checkpoint-ui.css", import.meta.url), "utf8");

function renderModal(props, locale = "zh-CN") {
  return renderToStaticMarkup(
    h(
      I18nProvider,
      { initialLocale: locale },
      h(CheckpointRollbackModalView, {
        listState: { status: "loaded", isGitRepo: true, checkpoints: [] },
        targetTurnId: null,
        isSessionRunning: false,
        confirmTarget: null,
        restoring: false,
        undoing: false,
        refreshing: false,
        actionError: null,
        lastRestore: null,
        nowMs: Date.parse("2026-11-29T06:00:00.000Z"),
        onRefresh() {},
        onClose() {},
        onSelectRollback() {},
        onCancelConfirm() {},
        onConfirmRollback() {},
        onUndoRollback() {},
        ...props,
      }),
    ),
  );
}

const SAMPLE_CHECKPOINTS = [
  {
    id: "000003-turn-3",
    ref: "refs/awp/checkpoints/sess-1/000003-turn-3",
    turnId: "turn-3",
    createdAt: "2026-11-29T05:57:00.000Z",
    summary: "修复响应式布局溢出",
    changedFilesCount: 3,
  },
  {
    id: "000002-turn-2",
    ref: "refs/awp/checkpoints/sess-1/000002-turn-2",
    turnId: "turn-2",
    createdAt: "2026-11-29T05:00:00.000Z",
    summary: "新增自动快照回滚弹窗",
    changedFilesCount: 5,
  },
  {
    id: "000001-pre-rollback-1",
    ref: "refs/awp/checkpoints/sess-1/000001-pre-rollback-1",
    turnId: "pre-rollback-1",
    createdAt: "2026-11-28T05:00:00.000Z",
    summary: "回滚前自动备份",
    changedFilesCount: 0,
  },
];

test("checkpoint-messages keeps 100% key parity across zh-CN, zh-TW, and en", () => {
  const zhCnKeys = Object.keys(CHECKPOINT_MESSAGES["zh-CN"]).sort();
  const zhTwKeys = Object.keys(CHECKPOINT_MESSAGES["zh-TW"]).sort();
  const enKeys = Object.keys(CHECKPOINT_MESSAGES.en).sort();
  assert.deepEqual(zhTwKeys, zhCnKeys);
  assert.deepEqual(enKeys, zhCnKeys);
  assert.equal(resolveCheckpointLocale("zh-Hans"), "zh-CN");
  assert.equal(resolveCheckpointLocale("zh-HK"), "zh-TW");
  assert.equal(resolveCheckpointLocale("fr-FR"), "en");

  // Ensure zh-CN has zero accidental English UI phrases outside intentional technical names (Git / Esc).
  for (const [key, value] of Object.entries(CHECKPOINT_MESSAGES["zh-CN"])) {
    const cleaned = value.replace(/\{[a-zA-Z0-9_]+\}/g, "").replace(/\b(Git|Pi|Esc)\b/g, "");
    assert.doesNotMatch(cleaned, /[A-Za-z]{3,}/, `zh-CN key "${key}" contains untranslated text: ${value}`);
  }
});

test("renders accessible dialog with checkpoint list, targetTurnId highlight, and zh-CN labels", () => {
  const html = renderModal({
    listState: { status: "loaded", isGitRepo: true, checkpoints: SAMPLE_CHECKPOINTS },
    targetTurnId: "turn-2",
  });

  assert.match(html, /role="dialog"/);
  assert.match(html, /aria-modal="true"/);
  assert.match(html, /代码快照回滚/);
  assert.match(html, /当前定位回合/);
  assert.match(html, /data-target-turn-match="true"/);
  assert.match(html, /最新/);
  assert.match(html, /回滚前保护/);
  assert.match(html, /快照 #3/);
  assert.match(html, /变更 3 个文件/);
  assert.match(html, /无文件变更/);
  assert.match(html, /3 分钟前/);
  assert.match(html, /回滚到此快照/);
});

test("renders empty and non-git-repo states cleanly in zh-CN", () => {
  const emptyHtml = renderModal({
    listState: { status: "loaded", isGitRepo: true, checkpoints: [] },
  });
  assert.match(emptyHtml, /data-checkpoint-state="empty"/);
  assert.match(emptyHtml, /暂无可用自动快照/);

  const nonGitHtml = renderModal({
    listState: { status: "loaded", isGitRepo: false, checkpoints: [] },
  });
  assert.match(nonGitHtml, /data-checkpoint-state="not-git-repo"/);
  assert.match(nonGitHtml, /非 Git 仓库，未启用自动快照/);
});

test("renders two-step confirmation view with safety notice and disables confirm while session runs", () => {
  const html = renderModal({
    listState: { status: "loaded", isGitRepo: true, checkpoints: SAMPLE_CHECKPOINTS },
    confirmTarget: SAMPLE_CHECKPOINTS[1],
    isSessionRunning: true,
  });

  assert.match(html, /data-checkpoint-confirm="true"/);
  assert.match(html, /确认回滚工作区文件？/);
  assert.match(html, /回滚前将自动创建安全保护快照（可随时撤销）/);
  assert.match(html, /会话正在运行中，请先停止任务再确认回滚/);
  assert.match(html, /disabled=""[^>]*>确认回滚<\/button>/);
});

test("renders success feedback bar with one-click undo button and undone state", () => {
  const restoredHtml = renderModal({
    listState: { status: "loaded", isGitRepo: true, checkpoints: SAMPLE_CHECKPOINTS },
    lastRestore: {
      restoredRef: "refs/awp/checkpoints/sess-1/000002-turn-2",
      preRollbackRef: "refs/awp/checkpoints/sess-1/000004-pre-rollback",
      undone: false,
    },
  });
  assert.match(restoredHtml, /data-checkpoint-restored-banner="true"/);
  assert.match(restoredHtml, /已成功回滚工作区文件/);
  assert.match(restoredHtml, /撤销本次回滚/);

  const undoneHtml = renderModal({
    listState: { status: "loaded", isGitRepo: true, checkpoints: SAMPLE_CHECKPOINTS },
    lastRestore: {
      restoredRef: "refs/awp/checkpoints/sess-1/000004-pre-rollback",
      preRollbackRef: "refs/awp/checkpoints/sess-1/000005-pre-rollback",
      undone: true,
    },
  });
  assert.match(undoneHtml, /已撤销上次代码回滚/);
  assert.doesNotMatch(undoneHtml, /撤销本次回滚/);
});

test("parses GET and POST /api/sessions/[id]/checkpoints responses and helper logic accurately", () => {
  const okList = parseCheckpointsListResponse(true, 200, {
    sessionId: "sess-1",
    isGitRepo: true,
    checkpoints: SAMPLE_CHECKPOINTS,
  }, "fallback");
  assert.equal(okList.status, "loaded");
  if (okList.status === "loaded") {
    assert.equal(okList.isGitRepo, true);
    assert.equal(okList.checkpoints.length, 3);
  }

  const unsupported = parseCheckpointsListResponse(false, 501, { error: "仅支持 Pi" }, "fallback");
  assert.deepEqual(unsupported, { status: "unsupported", error: "仅支持 Pi" });

  const failedList = parseCheckpointsListResponse(false, 500, {}, "读取失败");
  assert.deepEqual(failedList, { status: "error", error: "读取失败 (HTTP 500)" });

  const okRestore = parseCheckpointRestoreResponse(true, 200, {
    ok: true,
    restoredRef: "refs/awp/checkpoints/s/000001-t1",
    preRollbackRef: "refs/awp/checkpoints/s/000002-pre-rollback",
  }, "回滚失败");
  assert.equal(okRestore.ok, true);

  const conflictRestore = parseCheckpointRestoreResponse(false, 409, {
    error: "会话正在运行中，请先停止当前任务后再回滚快照",
  }, "回滚失败");
  assert.deepEqual(conflictRestore, {
    ok: false,
    error: "会话正在运行中，请先停止当前任务后再回滚快照",
  });

  assert.equal(findTargetTurnCheckpointIndex(SAMPLE_CHECKPOINTS, "turn-2"), 1);
  assert.equal(findTargetTurnCheckpointIndex(SAMPLE_CHECKPOINTS, "turn:2"), 1);
  assert.equal(findTargetTurnCheckpointIndex(SAMPLE_CHECKPOINTS, "missing"), -1);
  assert.equal(extractCheckpointSequenceNumber(SAMPLE_CHECKPOINTS[0], 1), 3);
  assert.equal(isPreRollbackCheckpoint(SAMPLE_CHECKPOINTS[2]), true);
  assert.equal(isPreRollbackCheckpoint(SAMPLE_CHECKPOINTS[0]), false);

  const t = createCheckpointTranslator("zh-CN");
  assert.equal(
    formatCheckpointRelativeTime("2026-11-29T05:59:30.000Z", t, Date.parse("2026-11-29T06:00:00.000Z")),
    "刚刚",
  );
  assert.equal(
    formatCheckpointRelativeTime("2026-11-29T04:00:00.000Z", t, Date.parse("2026-11-29T06:00:00.000Z")),
    "2 小时前",
  );
});

test("uses Escape via stacked-dialog, strict POST { ref } payload, and uniform responsive CSS", () => {
  assert.match(modalSource, /openStackedDialog\(/);
  assert.match(modalSource, /JSON\.stringify\(\{\s*ref\s*\}\)/);
  assert.match(cssSource, /\.cp-btn\s*\{[^}]*height:\s*32px;/s);
  assert.match(cssSource, /\.cp-btn-sm\s*\{[^}]*height:\s*28px;/s);
  assert.match(cssSource, /\[data-theme="black"\]/);
  assert.match(cssSource, /@media\s*\(max-width:\s*767px\)/);
});

test("supports open=false, running-session button disabling, and trilingual zh-TW/en rendering", () => {
  const closedHtml = renderToStaticMarkup(
    h(
      I18nProvider,
      { initialLocale: "zh-CN" },
      h(CheckpointRollbackModal, { open: false, sessionId: "sess-1", onClose() {} }),
    ),
  );
  assert.equal(closedHtml, "");

  const runningListHtml = renderModal({
    listState: { status: "loaded", isGitRepo: true, checkpoints: SAMPLE_CHECKPOINTS },
    isSessionRunning: true,
  });
  assert.match(runningListHtml, /data-checkpoint-running-notice="true"/);
  assert.match(runningListHtml, /disabled=""[^>]*>回滚到此快照<\/button>/);

  const enHtml = renderModal({
    listState: { status: "loaded", isGitRepo: true, checkpoints: SAMPLE_CHECKPOINTS },
    targetTurnId: "turn-2",
  }, "en");
  assert.match(enHtml, /Code Checkpoint Rollback/);
  assert.match(enHtml, /Selected turn/);
  assert.match(enHtml, /Rollback here/);

  const twHtml = renderModal({
    listState: { status: "loaded", isGitRepo: false, checkpoints: [] },
  }, "zh-TW");
  assert.match(twHtml, /程式碼快照回滾/);
  assert.match(twHtml, /非 Git 儲存庫，未啟用自動快照/);
});

test("fetchSessionCheckpoints and postSessionCheckpointRestore send exact encoded URLs and { ref } body", async () => {
  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, init });
    if (init?.method === "POST") {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            ok: true,
            restoredRef: "refs/awp/checkpoints/sess-a/000001-t1",
            preRollbackRef: "refs/awp/checkpoints/sess-a/000002-pre-rollback",
          };
        },
      };
    }
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          sessionId: "sess a/b",
          isGitRepo: true,
          checkpoints: SAMPLE_CHECKPOINTS,
        };
      },
    };
  };

  const listed = await fetchSessionCheckpoints("sess a/b", "加载失败", { fetchImpl: mockFetch });
  assert.equal(listed.status, "loaded");
  assert.equal(calls[0].url, "/api/sessions/sess%20a%2Fb/checkpoints");
  assert.equal(calls[0].init.method, "GET");
  assert.equal(calls[0].init.cache, "no-store");

  const restored = await postSessionCheckpointRestore(
    "sess a/b",
    "refs/awp/checkpoints/sess-a/000001-t1",
    "回滚失败",
    { fetchImpl: mockFetch },
  );
  assert.equal(restored.ok, true);
  assert.equal(calls[1].url, "/api/sessions/sess%20a%2Fb/checkpoints");
  assert.equal(calls[1].init.method, "POST");
  assert.equal(calls[1].init.headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(calls[1].init.body), {
    ref: "refs/awp/checkpoints/sess-a/000001-t1",
  });
});

test("renders anchor badge, atomic/files-only mode selector, legacy hint, and atomic restore banners", async () => {
  const anchoredEntry = {
    ...SAMPLE_CHECKPOINTS[0],
    leafEntryId: "a3b4c5d6",
    userEntryId: "u3b4c5d6",
    hasConversationAnchor: true,
  };
  const legacyEntry = {
    ...SAMPLE_CHECKPOINTS[1],
    hasConversationAnchor: false,
  };

  const listHtml = renderModal({
    listState: { status: "loaded", isGitRepo: true, checkpoints: [anchoredEntry, legacyEntry] },
  });
  assert.match(listHtml, /data-checkpoint-anchor-badge="true"[^>]*>\s*含对话锚点\s*<\/span>/);

  const atomicConfirmHtml = renderModal({
    listState: { status: "loaded", isGitRepo: true, checkpoints: [anchoredEntry, legacyEntry] },
    confirmTarget: anchoredEntry,
  });
  assert.match(atomicConfirmHtml, /data-checkpoint-mode-selector="true"/);
  assert.match(atomicConfirmHtml, /原子联合回滚（恢复文件 \+ 回退对话上下文）/);
  assert.match(atomicConfirmHtml, /仅回滚工作区文件/);
  assert.match(atomicConfirmHtml, /<input[^>]*type="radio"[^>]*name="cp-rollback-mode"[^>]*checked=""[^>]*value="atomic"/);

  const legacyConfirmHtml = renderModal({
    listState: { status: "loaded", isGitRepo: true, checkpoints: [anchoredEntry, legacyEntry] },
    confirmTarget: legacyEntry,
  });
  assert.doesNotMatch(legacyConfirmHtml, /data-checkpoint-mode-selector="true"/);
  assert.match(legacyConfirmHtml, /data-checkpoint-legacy-hint="true"/);

  const atomicRestoredHtml = renderModal({
    listState: { status: "loaded", isGitRepo: true, checkpoints: [anchoredEntry] },
    lastRestore: {
      restoredRef: anchoredEntry.ref,
      preRollbackRef: "refs/awp/checkpoints/sess-1/000004-pre-rollback",
      mode: "atomic",
      conversationRewound: true,
      undone: false,
    },
  });
  assert.match(atomicRestoredHtml, /已原子联合回滚文件与对话上下文/);

  const atomicUndoneHtml = renderModal({
    listState: { status: "loaded", isGitRepo: true, checkpoints: [anchoredEntry] },
    lastRestore: {
      restoredRef: "refs/awp/checkpoints/sess-1/000004-pre-rollback",
      preRollbackRef: "refs/awp/checkpoints/sess-1/000005-pre-rollback",
      mode: "atomic",
      conversationRewound: true,
      undone: true,
    },
  });
  assert.match(atomicUndoneHtml, /已撤销回滚并还原文件与对话/);
});

test("postSessionCheckpointRestore sends mode when specified and AppShell wires atomic refresh + topbar terminal button", async () => {
  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, init });
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          ok: true,
          restoredRef: "refs/awp/checkpoints/sess-a/000001-t1",
          preRollbackRef: "refs/awp/checkpoints/sess-a/000002-pre-rollback",
          mode: "files_only",
          conversationRewound: false,
          targetEntryId: "a1",
          previousLeafEntryId: "a2",
        };
      },
    };
  };

  const res = await postSessionCheckpointRestore(
    "sess-a",
    "refs/awp/checkpoints/sess-a/000001-t1",
    "回滚失败",
    { fetchImpl: mockFetch, mode: "files_only" },
  );
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.mode, "files_only");
    assert.equal(res.conversationRewound, false);
  }
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    ref: "refs/awp/checkpoints/sess-a/000001-t1",
    mode: "files_only",
  });

  const appShellSource = (
    await Promise.all([
      readFile(new URL("./AppShell.tsx", import.meta.url), "utf8"),
      readFile(new URL("./app-shell/AppShellModals.tsx", import.meta.url), "utf8"),
      readFile(new URL("./app-shell/AppShellToolbar.tsx", import.meta.url), "utf8"),
      readFile(new URL("./app-shell/AppShellTopBar.tsx", import.meta.url), "utf8"),
    ])
  ).join("\n");
  assert.match(
    appShellSource,
    /onRestored=\{\(info[^)]*\) => \{[\s\S]*?setExplorerRefreshKey[\s\S]*?if \(info\.conversationRewound && selectedSession\)[\s\S]*?setRefreshKey[\s\S]*?setSessionRefreshKey[\s\S]*?hydrateSelectedSession\(selectedSession\.id\)/,
  );
  assert.match(
    appShellSource,
    /const renderTerminalButton = \(mobile: boolean\) => \{[\s\S]*?\(!piExecutionReady && activeExecutionEngine !== "acp"\) \|\| !activeCwd[\s\S]*?setRightPanelOpen\(false\)[\s\S]*?handleOpenTerminal\(activeCwd\)[\s\S]*?aria-pressed=\{open\}[\s\S]*?data-terminal-trigger="true"/,
  );
  assert.match(appShellSource, /activeTopPanel === "checkpoints"/);
  assert.match(appShellSource, /data-topbar-panel-trigger="checkpoints"/);
  assert.match(appShellSource, /renderCheckpointButton\b/);
  assert.match(appShellSource, /renderTerminalButton\b/);
  assert.match(modalSource, /return openStackedDialog\(document, dialogRef\.current, \(\) => \{\s*if \(busyRef\.current\) return;\s*if \(confirmTargetRef\.current\) \{\s*onCancelConfirmRef\.current\(\);\s*return;\s*\}/);
});

test("renders specific checkpoint skipReason hints when checkpoints are empty", () => {
  const parsed = parseCheckpointsListResponse(
    true,
    200,
    { isGitRepo: true, checkpoints: [], skipReason: "repo-too-large" },
    "load failed",
  );
  assert.equal(parsed.status, "loaded");
  if (parsed.status === "loaded") {
    assert.equal(parsed.skipReason, "repo-too-large");
  }

  const html = renderModal({ listState: parsed });
  assert.match(html, /data-checkpoint-skip-reason="repo-too-large"/);
  assert.match(html, /工作区文件数超过自动快照上限/);
});
