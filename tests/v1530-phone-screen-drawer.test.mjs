import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const {
  isAllowedPhoneBridgeUrl,
  normalizeBridgeBaseUrl,
  normalizePhoneActionPayload,
} = await jiti.import("../lib/phone-screen-bridge.ts");
const {
  isPhoneToolName,
  isPhoneOperatorSubagent,
  extractPhoneTouchHint,
  formatPhoneAppLabel,
} = await jiti.import("../lib/phone-screen-events.ts");
const {
  PHONE_SCREEN_WORK_TAB_ID,
  workPanelTabId,
  isWorkPanelTabId,
  workPanelKindOfTab,
} = await jiti.import("../lib/live-work-tabs.ts");

test("phone screen bridge URL allowlist restricts to loopback/LAN and strips /mcp suffix", () => {
  assert.equal(isAllowedPhoneBridgeUrl("http://127.0.0.1:30188/mcp"), true);
  assert.equal(isAllowedPhoneBridgeUrl("http://10.0.0.89:30188/mcp"), true);
  assert.equal(isAllowedPhoneBridgeUrl("http://host.docker.internal:30188"), true);
  assert.equal(isAllowedPhoneBridgeUrl("https://evil.example.com/mcp"), false);
  assert.equal(isAllowedPhoneBridgeUrl("file:///etc/passwd"), false);

  assert.equal(normalizeBridgeBaseUrl("http://127.0.0.1:30188/mcp"), "http://127.0.0.1:30188");
  assert.equal(normalizeBridgeBaseUrl("http://127.0.0.1:30188/mcp/"), "http://127.0.0.1:30188");
  assert.equal(normalizeBridgeBaseUrl("https://public.example.com/mcp"), null);
});

test("normalizePhoneActionPayload validates coordinates, keys, drag, text, and rejects invalid inputs", () => {
  assert.deepEqual(normalizePhoneActionPayload({ kind: "tap", x: 0.5, y: 0.25 }), {
    upstreamPath: "/api/tap",
    body: { x: 0.5, y: 0.25 },
  });
  const drag = normalizePhoneActionPayload({
    kind: "drag",
    startX: 0.15,
    startY: 0.6,
    endX: 0.85,
    endY: 0.6,
    moveDurationMs: 420,
  });
  assert.equal(drag.upstreamPath, "/api/drag");
  assert.equal(drag.body.endX, 0.85);

  assert.deepEqual(normalizePhoneActionPayload({ kind: "key", key: "back" }), {
    upstreamPath: "/api/key",
    body: { key: "back" },
  });
  assert.deepEqual(normalizePhoneActionPayload({ kind: "text", text: "HAZZYS 卫衣" }), {
    upstreamPath: "/api/text",
    body: { text: "HAZZYS 卫衣", mode: "auto" },
  });
  assert.deepEqual(normalizePhoneActionPayload({ kind: "dismiss_floating" }), {
    upstreamPath: "/api/dismiss-floating",
    body: { all: true },
  });

  assert.throws(() => normalizePhoneActionPayload({ kind: "tap", x: 1.5, y: 0.5 }));
  assert.throws(() => normalizePhoneActionPayload({ kind: "key", key: "rm -rf" }));
  assert.throws(() => normalizePhoneActionPayload({ kind: "shell", cmd: "whoami" }));
});

test("phone tool & subagent detection and touch hint extraction work cleanly", () => {
  assert.equal(isPhoneToolName("phone_screenshot"), true);
  assert.equal(isPhoneToolName("phone_run_action_batch"), true);
  assert.equal(isPhoneToolName("scrcpy_tap"), true);
  assert.equal(isPhoneToolName("bash"), false);
  assert.equal(isPhoneToolName("read"), false);

  assert.equal(isPhoneOperatorSubagent({ relation: { profile: "phone-operator" } }), true);
  assert.equal(isPhoneOperatorSubagent({ relation: { agentType: "phone-operator" } }), true);
  assert.equal(isPhoneOperatorSubagent({ relation: { profile: "research" } }), false);

  const tapHint = extractPhoneTouchHint("phone_tap", { x: 0.42, y: 0.68 });
  assert.equal(tapHint?.kind, "tap");
  assert.equal(tapHint?.x, 0.42);
  const dragHint = extractPhoneTouchHint("phone_drag", { startX: 0.2, startY: 0.5, endX: 0.8, endY: 0.5 });
  assert.equal(dragHint?.kind, "drag");
  assert.equal(dragHint?.endX, 0.8);

  assert.equal(formatPhoneAppLabel("com.taobao.idlefish"), "闲鱼");
  assert.equal(formatPhoneAppLabel("com.tencent.mm"), "微信");
  assert.equal(formatPhoneAppLabel("com.miui.home"), "桌面");
});

test("PHONE_SCREEN_WORK_TAB_ID integrates cleanly with right-panel live work tabs", async () => {
  assert.equal(workPanelTabId("phone"), PHONE_SCREEN_WORK_TAB_ID);
  assert.equal(isWorkPanelTabId(PHONE_SCREEN_WORK_TAB_ID), true);
  assert.equal(workPanelKindOfTab(PHONE_SCREEN_WORK_TAB_ID), "phone");

  const appShell = await readFile(new URL("../components/AppShell.tsx", import.meta.url), "utf8");
  assert.match(appShell, /PHONE_SCREEN_WORK_TAB_ID/);
  assert.match(appShell, /<PhoneScreenPanel/);
  assert.doesNotMatch(appShell, /autoOpenPhoneForRun/);
});
