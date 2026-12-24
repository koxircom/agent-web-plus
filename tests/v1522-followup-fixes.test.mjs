import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createHash, randomUUID } from "node:crypto";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  tsconfigPaths: true,
  alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
});

test("Task 1A: Session info popover shows only the Token section and no longer renders the More info details", () => {
  const src = fs.readFileSync(path.resolve("components/app-shell/AppShellTopBar.tsx"), "utf8");
  assert.doesNotMatch(src, /session-info-more/);
  assert.doesNotMatch(src, /更多信息/);
  assert.doesNotMatch(src, /<details[\s\S]*?<\/details>/);
  assert.doesNotMatch(src, /sessionRows|projectRows|messageRows|sessionInfoSection|projectInfoSection|copyButton/);
  assert.match(src, /translate\("session\.tokens"\)/);
  assert.match(src, /\.\.\.tokenRows,\s*\.\.\.extraTokenRows/);
  assert.doesNotMatch(src, /listStyle:\s*"disclosure-closed"/);
});

test("Task 2: recoverInterruptedPiPromptsOnBoot recovers dead/legacy accepted followUp & preserves live/non-queue receipts", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-v1522-boot-rec-"));
  const oldAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  const key = Symbol.for("pi-web:durable-prompt-delivery-v1");
  delete globalThis[key];
  t.after(() => {
    if (oldAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = oldAgentDir;
    delete globalThis[key];
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const pd = await jiti.import("../lib/prompt-delivery.ts");
  const sidFollow = "sess-v1522-followup";
  const sidLive = "sess-v1522-live";
  const sidLegacy = "sess-v1522-legacy";
  const ridFollow = randomUUID();
  const ridPlain = randomUUID();
  const ridLive = randomUUID();
  const ridLegacy = randomUUID();
  const img = { data: "aGVsbG8=", mimeType: "image/png" };

  // 1. Dead-owner accepted followUp (simulated via direct file from previous epoch)
  await pd.runPromptDelivery(sidFollow, ridFollow, { type: "prompt", message: "follow text", images: [img], streamingBehavior: "followUp" }, async () => null);
  await pd.runPromptDelivery(sidFollow, ridPlain, { type: "prompt", message: "plain prompt" }, async () => null);
  const hashFollow = createHash("sha256").update(sidFollow).digest("hex");
  const fileFollow = path.join(dir, "state", "prompt-deliveries-v1", hashFollow, `${createHash("sha256").update(ridFollow).digest("hex")}.json`);
  const parsedFollow = JSON.parse(fs.readFileSync(fileFollow, "utf8"));
  parsedFollow.runtimeOwner = { epoch: "old-dead-epoch", pid: 999999, hostname: "old-container" };
  fs.writeFileSync(fileFollow, JSON.stringify(parsedFollow));

  // 2. Current live-epoch accepted followUp (must NOT be recovered)
  await pd.runPromptDelivery(sidLive, ridLive, { type: "prompt", message: "live follow", streamingBehavior: "followUp" }, async () => null);

  // 3. Legacy unowned accepted followUp (no runtimeOwner field, like 35ac58670f04...)
  await pd.runPromptDelivery(sidLegacy, ridLegacy, { type: "prompt", message: "legacy follow", images: [img], streamingBehavior: "followUp" }, async () => null);
  const hashLegacy = createHash("sha256").update(sidLegacy).digest("hex");
  const fileLegacy = path.join(dir, "state", "prompt-deliveries-v1", hashLegacy, `${createHash("sha256").update(ridLegacy).digest("hex")}.json`);
  const parsedLegacy = JSON.parse(fs.readFileSync(fileLegacy, "utf8"));
  delete parsedLegacy.runtimeOwner;
  fs.writeFileSync(fileLegacy, JSON.stringify(parsedLegacy));

  const res = pd.recoverInterruptedPiPromptsOnBoot({
    sessions: [{ id: sidFollow }, { id: sidLive }, { id: sidLegacy }],
    includeLegacyUnowned: true,
    isActive: () => false,
    isOwnerAlive: () => false,
  });

  assert.equal(res.recoveredCount, 2);
  assert.deepEqual(res.recoveredSessions.sort(), [sidFollow, sidLegacy].sort());
  assert.deepEqual(pd.getPromptReceipt(sidFollow, ridFollow), { status: "recalled", reason: "runtime_exit" });
  assert.deepEqual(pd.getPromptReceipt(sidLegacy, ridLegacy), { status: "recalled", reason: "runtime_exit" });
  assert.equal(pd.getPromptReceipt(sidFollow, ridPlain).status, "accepted");
  assert.equal(pd.getPromptReceipt(sidLive, ridLive).status, "accepted");

  const [pendingFollow] = pd.getUncommittedPromptSubmissions(sidFollow).filter((x) => x.requestId === ridFollow);
  assert.equal(pendingFollow.status, "recalled");
  assert.equal(pendingFollow.recoveryReason, "runtime_exit");
  assert.equal(pendingFollow.message, "follow text");
  assert.deepEqual(pendingFollow.images, [img]);
});

test("Task 2: queueBackupPresentation and ComposerQueue surface runtime_exit recovery instead of fake promote button", async () => {
  const { queueBackupPresentation } = await jiti.import("../lib/queue-backup-presentation.ts");
  assert.equal(queueBackupPresentation("recalled", "runtime_exit").label, "重启未发出");
  assert.equal(queueBackupPresentation("recalled").label, "已撤回");
  const cq = fs.readFileSync(path.resolve("components/ComposerQueue.tsx"), "utf8");
  assert.match(cq, /isRecoverableBackupRow/);
  assert.match(cq, /queueBackupPresentation\(entry\.backup\.status,\s*entry\.backup\.recoveryReason\)/);
  assert.match(cq, /className="pi-enh-queue-undo"/);
});

test("Task 4: MessageView routes model logo through QuotaAwareModelLogo for exhausted gray state", () => {
  const mv = fs.readFileSync(path.resolve("components/MessageView.tsx"), "utf8");
  const qa = fs.readFileSync(path.resolve("components/QuotaAwareModelLogo.tsx"), "utf8");
  const ml = fs.readFileSync(path.resolve("components/ModelLogo.tsx"), "utf8");
  assert.match(mv, /<QuotaAwareModelLogo\s+provider=\{message\.provider\}\s+modelId=\{message\.model\}/);
  assert.match(qa, /useModelQuotaLocks/);
  assert.match(qa, /exhausted=\{exhausted\}/);
  assert.match(ml, /grayscale\(1\)/);
});

test("Task 5.1: /api/models/quota-status enforces 401 when auth is enabled and no user cookie is present", async (t) => {
  const oldPw = process.env.PI_WEB_PASSWORD;
  process.env.PI_WEB_PASSWORD = "unit-test-only-password";
  t.after(() => {
    if (oldPw === undefined) delete process.env.PI_WEB_PASSWORD;
    else process.env.PI_WEB_PASSWORD = oldPw;
  });
  const { GET } = await jiti.import("../app/api/models/quota-status/route.ts");
  const req = new Request("http://127.0.0.1:30140/api/models/quota-status", {
    headers: { host: "127.0.0.1:30140" },
  });
  const res = await GET(req);
  assert.equal(res.status, 401);
});

test("LocalPathActions & local-file-links use white wireframe SVGs, map Explorer SMB path accurately, and copy file content", async () => {
  const lp = await jiti.import("../lib/local-path-launcher.ts");
  // Explorer path mapping
  assert.equal(
    lp.localPathExplorerTarget("/workspace/work/awp-v1522-followup-and-bugfix-20261220.md", "30141"),
    "\\\\10.0.0.2\\docker2\\pi-agent\\workspace\\work\\awp-v1522-followup-and-bugfix-20261220.md",
  );
  assert.equal(
    lp.localPathExplorerTarget("/workspace/work/test.md", "30140"),
    "\\\\10.0.0.2\\docker2\\pi-agent-awp-test\\workspace\\work\\test.md",
  );
  assert.equal(
    lp.localPathExplorerTarget("/volume5/docker2/pi-agent/workspace/work/a.md"),
    "\\\\10.0.0.2\\docker2\\pi-agent\\workspace\\work\\a.md",
  );
  assert.equal(
    lp.localPathExplorerTarget("D:\\Pi\\work\\a.md"),
    "D:\\Pi\\work\\a.md",
  );

  // No color emojis remain in either path-action renderer
  const compSrc = fs.readFileSync(path.resolve("components/LocalPathActions.tsx"), "utf8");
  const lflSrc = fs.readFileSync(path.resolve("lib/native-chat-view/local-file-links.ts"), "utf8");
  for (const s of [compSrc, lflSrc]) {
    assert.doesNotMatch(s, /[👁📂📋⏳]/);
    assert.match(s, /localPathExplorerTarget/);
    assert.match(s, /copyLocalFileContent/);
  }
  assert.match(lp.localPathSvgMarkup("view"), /<svg[^>]*stroke="currentColor"/);
  assert.match(lp.localPathSvgMarkup("open"), /<svg[^>]*stroke="currentColor"/);
  assert.match(lp.localPathSvgMarkup("copy"), /<svg[^>]*stroke="currentColor"/);

  // Copy reads actual text file body (never the path)
  const origNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  let copied = null;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { clipboard: { writeText: async (t) => { copied = t; } } },
  });
  try {
    const res = await lp.copyLocalFileContent("/workspace/work/demo.md", {
      fetchFn: async (url) => {
        assert.match(String(url), /\/api\/files\/workspace\/work\/demo\.md\?type=download/);
        return new Response("# real file body", { status: 200, headers: { "content-type": "text/markdown; charset=utf-8" } });
      },
    });
    assert.equal(res.ok, true);
    assert.equal(res.kind, "text");
    assert.equal(copied, "# real file body");
    assert.notEqual(copied, "/workspace/work/demo.md");
  } finally {
    if (origNav) Object.defineProperty(globalThis, "navigator", origNav);
    else delete globalThis.navigator;
  }
});

test("ACP P0/P1: detectAcpPrematureBackgroundTurnEnd guards premature background end_turn without stalling normal replies", async () => {
  const { detectAcpPrematureBackgroundTurnEnd, ACP_SYNC_EXECUTION_GUIDANCE } = await jiti.import("../lib/execution-engines/acp-turn-guard.ts");
  assert.match(ACP_SYNC_EXECUTION_GUIDANCE, /end_turn/);

  // Empty tool result + pending text (exact 213cc37c Turn 0/Turn 1 pattern)
  const r1 = detectAcpPrematureBackgroundTurnEnd([
    { role: "user", content: [{ type: "text", text: "build it" }] },
    { role: "toolResult", content: [] },
    { role: "assistant", content: [{ type: "text", text: "正在 pi-agent-awp-test 内执行 v1.52.2 生产构建……完成后我将继续部署。" }] },
  ]);
  assert.equal(r1.premature, true);
  assert.equal(r1.reason, "empty_tool_result_with_pending_text");

  // Explicit background text even without empty tool result
  const r2 = detectAcpPrematureBackgroundTurnEnd([
    { role: "assistant", content: [{ type: "text", text: "Command moved to the background, running in the background." }] },
  ]);
  assert.equal(r2.premature, true);
  assert.equal(r2.reason, "background_command_text");

  // Normal completed reply must NOT be held
  const r3 = detectAcpPrematureBackgroundTurnEnd([
    { role: "toolResult", content: [{ type: "text", text: "HEALTH_OK" }] },
    { role: "assistant", content: [{ type: "text", text: "构建成功，验证通过，已完成双端部署。" }] },
  ]);
  assert.equal(r3.premature, false);
});

test("ACP P1: acp-engine preserves silent_retire error stopReason, checks step error after start idx, and guards followUp dequeue", () => {
  const eng = fs.readFileSync(path.resolve("lib/execution-engines/acp-engine.ts"), "utf8");
  const hist = fs.readFileSync(path.resolve("lib/execution-engines/acp-history-usage.ts"), "utf8");
  assert.doesNotMatch(eng, /raced\.outcome\.kind === "error" \? "end_turn" : "end_turn"/);
  assert.match(eng, /raced\.outcome\.kind === "error" \? "error" : "end_turn"/);
  assert.match(eng, /readAcpConversationDbLastStepError\(homeDirForSpeed, this\.rawSessionId, this\.activeTurnStartDbIdx\)/);
  assert.match(eng, /detectAcpPrematureBackgroundTurnEnd\(this\.assembler\.messages, userEntryIndex\)/);
  assert.match(hist, /afterStepIdx\?: number/);
  assert.match(hist, /Number\(row\.idx\) <= afterStepIdx/);
});
