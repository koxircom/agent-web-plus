import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import test from "node:test";
import ts from "typescript";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  tsconfigPaths: true,
  alias: { "server-only": new URL("../package.json", import.meta.url).pathname },
});

test("1. RuntimePackageUpgradeControl preserves 2nd-click confirmation when clicking external web-version trigger", () => {
  const headerSrc = readFileSync(new URL("../components/NewSessionBrandHeader.tsx", import.meta.url), "utf8");
  const ctrlSrc = readFileSync(new URL("../components/RuntimePackageUpgradeControl.tsx", import.meta.url), "utf8");

  assert.match(headerSrc, /data-pi-upgrade-trigger="true"[\s\S]{0,80}data-pi-upgrade-target="app"/);
  assert.match(ctrlSrc, /closest\('\[data-pi-upgrade-trigger="true"\]'\)/);
  assert.match(ctrlSrc, /if \(!triggerTarget \|\| triggerTarget === target\) return;/);
  assert.match(ctrlSrc, /if \(!confirmUpdateRef\.current\)/);
});

test("2. ComposerQueue handles pending preview deletion via deletePendingPreview instead of out-of-bounds bridge.action", () => {
  const queueSrc = readFileSync(new URL("../components/ComposerQueue.tsx", import.meta.url), "utf8");

  assert.match(queueSrc, /const deletePendingPreview = async \(requestId\?: string \| null\) =>/);
  assert.match(queueSrc, /if \(targetRow\.pending\) \{[\s\S]{0,420}void deletePendingPreview\(targetRow\.requestId\);/);
  assert.match(queueSrc, /\} else if \(targetRow\?\.pending\) \{\s*void deletePendingPreview\(targetRow\.requestId\);/);
});

test("3. ChatInput sendQueued propagates delayed onRegistered identity and failure cleanup to archivedQueuedPreviews", async () => {
  const sourceText = readFileSync(new URL("../components/ChatInput.tsx", import.meta.url), "utf8");
  const source = ts.createSourceFile("ChatInput.tsx", sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let callback;
  function visit(n) {
    if (ts.isVariableDeclaration(n) && n.name.getText(source) === "sendQueued") callback = n.initializer.arguments[0];
    ts.forEachChild(n, visit);
  }
  visit(source);
  assert.ok(callback, "sendQueued callback must exist");

  let preview = null;
  let archived = [];
  const pendingCallbacks = [];
  let currentValue = "第一条引导";
  const makeRunner = (shouldFailSecond = false) =>
    new Script(
      ts.transpileModule(callback.getText(source), { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText,
    ).runInNewContext({
      applyQueueEditReinsert: async () => false,
      lastSubmissionAtRef: { current: -Infinity },
      performance,
      pendingImagesForOwner: () => 0,
      valueRef: { get current() { return currentValue; } },
      draftKey: "sid-1",
      draftKeyRef: { current: "sid-1" },
      queuedMessages: { steering: [], followUp: [] },
      queuedSubmissionPreviewRef: { get current() { return preview; } },
      archivedQueuedPreviewsRef: { get current() { return archived; } },
      setArchivedQueuedPreviews: (updater) => {
        archived = typeof updater === "function" ? updater(archived) : updater;
      },
      setQueuedSubmissionPreview: (updater) => {
        preview = typeof updater === "function" ? updater(preview) : updater;
      },
      get value() { return currentValue; },
      attachedImages: [],
      attachedImagesRef: { current: [] },
      attachedFiles: [],
      attachedFilesRef: { current: [] },
      MAX_ATTACHED_IMAGES: 10,
      queuedSubmissionPendingRef: { current: false },
      setQueuedSubmissionPending: () => {},
      onAudioUnlock: undefined,
      onBuiltinCommand: undefined,
      onPromptWithStreamingBehavior: undefined,
      clearInput: () => {},
      onFollowUp: undefined,
      onSteer: (text, _images, onRegistered) =>
        new Promise((resolve, reject) => {
          pendingCallbacks.push({ text, onRegistered, resolve, reject, shouldFailSecond });
        }),
    });

  // Fire steer #1 (still awaiting registration when steer #2 starts)
  const run1 = makeRunner(false);
  const p1 = run1("steer");
  assert.equal(preview.text, "第一条引导");
  assert.equal(preview.identity, null);

  // Simulate user typing and sending steer #2 immediately after pending flag clears
  currentValue = "第二条引导";
  const run2 = makeRunner(false);
  const p2 = run2("steer");
  assert.equal(archived.length, 1);
  assert.equal(archived[0].text, "第一条引导");
  assert.equal(archived[0].identity, null);

  // Now steer #1 registers its identity AFTER being archived -> must update archived[0].identity!
  pendingCallbacks[0].onRegistered({ requestId: "req-archived-1", durable: true });
  pendingCallbacks[0].resolve(true);
  await p1;
  assert.deepEqual(archived[0].identity, { requestId: "req-archived-1", durable: true });

  // Now steer #3 archives steer #2, and steer #2 FAILS -> steer #2 must be purged from archived!
  currentValue = "第三条引导";
  const run3 = makeRunner(false);
  const p3 = run3("steer");
  assert.equal(archived.length, 2);
  pendingCallbacks[1].reject(new Error("network error"));
  await assert.rejects(p2, /network error/);
  assert.equal(archived.some((item) => item.text === "第二条引导"), false, "failed archived steer must be removed");

  pendingCallbacks[2].onRegistered({ requestId: "req-3", durable: true });
  pendingCallbacks[2].resolve(true);
  await p3;
});

test("4. isExpectedCodexDisconnectedError suppresses codex_connection_required / 不可达 boot noise while keeping real errors", async () => {
  const { isExpectedCodexDisconnectedError } = await jiti.import("../lib/codex-attention-monitor.ts");

  const disconnectedErr = Object.assign(new Error("Codex 执行端暂时不可达；Pi 引擎可继续使用"), {
    code: "codex_connection_required",
    status: 502,
  });
  assert.equal(isExpectedCodexDisconnectedError(disconnectedErr), true);
  assert.equal(isExpectedCodexDisconnectedError(new Error("Codex 服务暂时不可达")), true);
  assert.equal(isExpectedCodexDisconnectedError({ message: "Codex 未连接" }), true);

  const malformedErr = Object.assign(new Error("Codex 待处理状态格式异常，请稍后刷新"), {
    code: "codex_malformed_response",
    status: 502,
  });
  assert.equal(isExpectedCodexDisconnectedError(malformedErr), false);
});
