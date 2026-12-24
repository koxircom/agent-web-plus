import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const {
  SWARM_WORK_TAB_ID,
  SUBAGENTS_WORK_TAB_ID,
  isWorkPanelTabId,
  nextActiveTabAfterClose,
  workPanelKindOfTab,
  workPanelTabId,
} = await createJiti(import.meta.url).import("./live-work-tabs.ts");

test("identifies right-panel live work tabs", () => {
  assert.equal(workPanelTabId("swarm"), SWARM_WORK_TAB_ID);
  assert.equal(workPanelTabId("subagents"), SUBAGENTS_WORK_TAB_ID);
  assert.equal(isWorkPanelTabId(SWARM_WORK_TAB_ID), true);
  assert.equal(isWorkPanelTabId(SUBAGENTS_WORK_TAB_ID), true);
  assert.equal(isWorkPanelTabId("file:pi:abc:/tmp/a.ts"), false);
  assert.equal(workPanelKindOfTab(SWARM_WORK_TAB_ID), "swarm");
  assert.equal(workPanelKindOfTab(SUBAGENTS_WORK_TAB_ID), "subagents");
  assert.equal(workPanelKindOfTab("file:x"), null);
});

test("selects the next open tab after closing a work tab", () => {
  const next = nextActiveTabAfterClose({
    closingId: SWARM_WORK_TAB_ID,
    fileTabIds: ["file:a"],
    terminalTabIds: ["term:a"],
    workTabIds: [SWARM_WORK_TAB_ID, SUBAGENTS_WORK_TAB_ID],
  });
  assert.equal(next, SUBAGENTS_WORK_TAB_ID);
  assert.equal(nextActiveTabAfterClose({
    closingId: SUBAGENTS_WORK_TAB_ID,
    fileTabIds: ["file:a"],
    terminalTabIds: ["term:a"],
    workTabIds: [SUBAGENTS_WORK_TAB_ID],
  }), "term:a");
  assert.equal(nextActiveTabAfterClose({
    closingId: "file:a",
    fileTabIds: ["file:a"],
    terminalTabIds: [],
    workTabIds: [],
  }), null);
});
