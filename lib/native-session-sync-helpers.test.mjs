import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  summarizeStringForSignature,
  getLastMessageContentSignature,
  hasSessionDataChanged,
  buildSessionSyncAnchors,
  buildEnhancementSyncUrl,
  findValidatedSessionSyncAnchor,
  reconcileEnhancementSyncPayload,
} = await jiti.import("./native-session-sync-helpers.ts");

test("hasSessionDataChanged guards empty overwrite and detects content/revision diffs", () => {
  assert.equal(
    hasSessionDataChanged(
      { context: { messages: [{ role: "user", content: "hi" }] } },
      { context: { messages: [] } },
    ),
    false,
  );
  assert.equal(
    hasSessionDataChanged(
      { snapshotRevision: "rev-1", context: { messages: [] } },
      { snapshotRevision: "rev-2", context: { messages: [] } },
    ),
    true,
  );
  assert.equal(
    hasSessionDataChanged(
      {
        context: {
          entryIds: ["e1"],
          messages: [{ id: "m1", role: "assistant", content: [{ type: "text", text: "abc" }] }],
        },
      },
      {
        context: {
          entryIds: ["e1"],
          messages: [{ id: "m1", role: "assistant", content: [{ type: "text", text: "abcd" }] }],
        },
      },
    ),
    true,
  );
  assert.ok(summarizeStringForSignature("hello").startsWith("5:"));
  assert.ok(
    getLastMessageContentSignature({
      content: [{ type: "toolCall", id: "t1", name: "bash", arguments: { cmd: "ls" } }],
    }).startsWith("tc:t1:bash:"),
  );
});

test("buildSessionSyncAnchors, buildEnhancementSyncUrl, and reconcileEnhancementSyncPayload handle delta & unchanged", () => {
  const m1 = { role: "user", content: "q1" };
  const m2 = { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "a1" }] };
  const baseData = {
    sessionId: "s1",
    snapshotRevision: "rev-2",
    context: {
      entryIds: ["e1", "e2"],
      messages: [m1, m2],
    },
  };
  const anchors = buildSessionSyncAnchors(baseData);
  assert.equal(anchors.length, 2);
  assert.equal(anchors[0].id, "e2");
  assert.equal(anchors[0].isLatest, true);

  const syncUrl = buildEnhancementSyncUrl(
    "/api/sessions/s1?tail=100&baseRevision=old",
    "rev-2",
    anchors,
  );
  assert.match(syncUrl, /sync=1/);
  assert.match(syncUrl, /baseRevision=rev-2/);
  assert.match(syncUrl, /anchors=/);

  const unchanged = reconcileEnhancementSyncPayload(baseData, {
    protocol: 1,
    mode: "unchanged",
    revision: "rev-2",
  });
  assert.equal(unchanged.action, "unchanged");

  const delta = reconcileEnhancementSyncPayload(baseData, {
    protocol: 1,
    mode: "delta",
    baseRevision: "rev-2",
    revision: "rev-3",
    anchor: anchors[0],
    dropCount: 0,
    keepCount: 2,
    tailMessages: [{ role: "user", content: "q2" }],
    data: {
      sessionId: "s1",
      context: { entryIds: ["e1", "e2", "e3"], messages: [] },
    },
  });
  assert.equal(delta.action, "delta");
  assert.equal(delta.data.snapshotRevision, "rev-3");
  assert.equal(delta.data.context.messages.length, 3);

  const badAnchor = findValidatedSessionSyncAnchor(baseData, {
    anchor: { ...anchors[0], fingerprint: "bad" },
  });
  assert.equal(badAnchor, -1);

  const invalidDelta = reconcileEnhancementSyncPayload(baseData, {
    protocol: 1,
    mode: "delta",
    baseRevision: "rev-2",
    revision: "rev-3",
    dropCount: 0,
    keepCount: 2,
    tailMessages: [{ role: "user", content: "q2" }],
    data: {
      sessionId: "s1",
      context: { entryIds: ["e1", "WRONG", "e3"], messages: [] },
    },
  });
  assert.equal(invalidDelta.action, "invalid_delta");
});
