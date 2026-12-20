import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  getSubagentDispatchOriginSessionId,
  syncSubagentDispatchRemoteState,
  commitSubagentDispatchRemoteState,
} = await jiti.import("./subagent-dispatch-state.ts");

test("getSubagentDispatchOriginSessionId extracts valid UUIDs only", () => {
  assert.equal(getSubagentDispatchOriginSessionId(() => "not-a-uuid"), "");
  assert.equal(
    getSubagentDispatchOriginSessionId(() => "11111111-1111-4111-8111-111111111111"),
    "11111111-1111-4111-8111-111111111111",
  );
});

test("syncSubagentDispatchRemoteState and commitSubagentDispatchRemoteState update module state and validate ack", async () => {
  let enabled = true;
  const requests = [];
  const deps = {
    clientId: "subagent-dispatch",
    prefKey: "pi-enh-module-subagent-dispatch",
    originSessionKey: "pi-enh-subagent-origin-session",
    resumeTokenKey: "pi-enh-subagent-resume-token",
    moduleId: "subagent-dispatch",
    getCurrentSessionId: () => "11111111-1111-4111-8111-111111111111",
    isModuleEnabled: () => enabled,
    setModuleEnabled: (_id, next) => {
      enabled = next;
    },
    generateDecorationOpUuid: () => "op-123",
    getDurableStateBaseUrl: () => "/api",
    getDurableStateInstanceParam: () => "30141",
    fetchSubagentJson: async (url, opts) => {
      requests.push({ url, opts });
      if (!opts?.method) {
        return {
          ok: true,
          revision: 4,
          state: {
            enhancementSettingsByClient: {
              "subagent-dispatch": { "pi-enh-module-subagent-dispatch": "false" },
            },
          },
        };
      }
      const body = JSON.parse(String(opts.body));
      const op = body.operations[0];
      return {
        ok: true,
        revision: 5,
        acknowledgedOpIds: [op.opId],
        state: {
          enhancementSettingsByClient: {
            "subagent-dispatch": op.values,
          },
        },
      };
    },
  };

  assert.equal(await syncSubagentDispatchRemoteState(deps), true);
  assert.equal(enabled, false);

  assert.equal(await commitSubagentDispatchRemoteState(true, deps), true);
  assert.equal(enabled, true);
  assert.equal(requests.length, 2);

  await assert.rejects(
    () =>
      commitSubagentDispatchRemoteState(false, {
        ...deps,
        fetchSubagentJson: async () => ({ ok: true, revision: 6, acknowledgedOpIds: [] }),
      }),
    /服务端未确认写入/,
  );
});
