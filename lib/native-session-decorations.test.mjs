import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  applyDecorationOperations,
  isValidDurablePostResponse,
  sanitizeOperationForServer,
  installNativeDecorationsBridge,
} = await jiti.import("./native-session-decorations.ts");

test("applyDecorationOperations merges tag creates with remote name conflicts and remaps session tags", () => {
  const baseConfig = {
    sessionTagsDefinitions: [{ id: "remote-1", name: "Bug", color: "#ef4444" }],
    sessionTagMappings: {},
    sessionColors: {},
  };
  const ops = [
    {
      opId: "op-1",
      type: "tag_create",
      timestamp: 100,
      tag: { id: "local-1", name: "bug", color: "#3b82f6" },
    },
    {
      opId: "op-2",
      type: "session_tag_add",
      timestamp: 101,
      sessionId: "s-1",
      tagId: "local-1",
    },
  ];
  const result = applyDecorationOperations(baseConfig, ops, new Set(["blue"]));
  assert.equal(result.hasTagChanges, true);
  assert.equal(result.hasColorChanges, false);
  assert.equal(result.tagIdRemap.get("local-1"), "remote-1");
  assert.equal(result.updatedConfig.sessionTagsDefinitions.length, 1);
  assert.deepEqual(result.updatedConfig.sessionTagMappings["s-1"], ["remote-1"]);
});

test("sanitizeOperationForServer and isValidDurablePostResponse validate strict contracts", () => {
  const sanitized = sanitizeOperationForServer({
    opId: "op-x",
    type: "preferences_snapshot",
    timestamp: 123,
    clientId: "c1",
    values: { "pi-enh-settings-v1": "{}", secretKey: "drop-me" },
  });
  assert.deepEqual(sanitized.values, { "pi-enh-settings-v1": "{}" });

  assert.equal(
    isValidDurablePostResponse(
      {
        ok: true,
        storageVersion: 1,
        revision: 4,
        state: {
          sessionTagsDefinitions: [],
          sessionTagMappings: {},
          sessionColors: {},
          enhancementSettingsByClient: {},
        },
        acknowledgedOpIds: ["op-x"],
      },
      ["op-x"],
    ),
    true,
  );
  assert.equal(isValidDurablePostResponse({ ok: true }, ["op-x"]), false);

  const prevWindow = globalThis.window;
  const dispatched = [];
  globalThis.window = { dispatchEvent: (e) => dispatched.push(e.type) };
  try {
    installNativeDecorationsBridge();
    assert.ok(globalThis.window.__PI_ENH_NATIVE_DECORATIONS__);
    assert.deepEqual(dispatched, ["pi-enh-native-decorations-ready"]);
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});
