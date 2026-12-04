import assert from "node:assert/strict";
import test from "node:test";

import { MAX_KEPT_FILE_TABS, dropDeletedFileTabs, openFileTab, retargetFileTabId, retargetFileTabs, saveFileViewerState, updateKeptFileTabIds } from "./file-tab-state.ts";

const tabA = {
  id: "file:/repo/a.ts",
  label: "a.ts",
  filePath: "/repo/a.ts",
  viewerRevision: 0,
  viewerState: {
    displayMode: "source",
    wrapLines: true,
    scrollTop: 240,
    scrollLeft: 16,
  },
};

const tabB = {
  id: "file:/repo/b.ts",
  label: "b.ts",
  filePath: "/repo/b.ts",
  viewerRevision: 0,
};

const openA = {
  fileName: "a.ts",
  filePath: "/repo/a.ts",
  tabId: "file:/repo/a.ts",
};

test("saving viewer state updates only the matching revision", () => {
  const tabs = [tabA, tabB];
  const nextState = { ...tabA.viewerState, scrollTop: 480 };
  const saved = saveFileViewerState(tabs, tabA.id, 0, nextState);

  assert.notStrictEqual(saved, tabs);
  assert.deepEqual(saved[0].viewerState, nextState);
  assert.strictEqual(saved[1], tabB);

  const stale = saveFileViewerState(saved, tabA.id, 9, tabA.viewerState);
  assert.strictEqual(stale, saved);
});

test("opening an existing tab normally preserves its state and revision", () => {
  const tabs = [tabA, tabB];
  assert.strictEqual(openFileTab(tabs, openA), tabs);
});

test("changing the source session remounts the viewer without losing its state", () => {
  const [next] = openFileTab([tabA], { ...openA, sourceSessionId: "session-2" });
  assert.equal(next.sourceSessionId, "session-2");
  assert.equal(next.viewerRevision, 1);
  assert.strictEqual(next.viewerState, tabA.viewerState);
});

test("opening from the same source session preserves the viewer revision", () => {
  const tab = { ...tabA, sourceSessionId: "session-1" };
  const tabs = [tab];
  assert.strictEqual(
    openFileTab(tabs, { ...openA, sourceSessionId: "session-1" }),
    tabs,
  );
});

test("changing source while forcing diff increments the revision once", () => {
  const [next] = openFileTab([tabA], {
    ...openA,
    sourceSessionId: "session-2",
    modeHint: "diff",
  });
  assert.equal(next.sourceSessionId, "session-2");
  assert.equal(next.viewerRevision, 1);
  assert.equal(next.viewerState.displayMode, "diff");
});

test("every explicit diff activation resets the mode and increments the revision", () => {
  const first = openFileTab([tabA, tabB], { ...openA, modeHint: "diff" });
  assert.equal(first[0].viewerRevision, 1);
  assert.deepEqual(first[0].viewerState, {
    displayMode: "diff",
    wrapLines: true,
    scrollTop: 0,
    scrollLeft: 0,
  });

  const returnedToSource = saveFileViewerState(first, tabA.id, 1, tabA.viewerState);
  const second = openFileTab(returnedToSource, { ...openA, modeHint: "diff" });
  assert.equal(second[0].viewerRevision, 2);
  assert.equal(second[0].viewerState.displayMode, "diff");
});

test("a remounted viewer ignores the previous revision's late cleanup", () => {
  const reopened = openFileTab([tabA], { ...openA, modeHint: "diff" });
  const stale = saveFileViewerState(reopened, tabA.id, 0, tabA.viewerState);
  assert.strictEqual(stale, reopened);
  assert.equal(stale[0].viewerState.displayMode, "diff");
});

test("a PDF page link remounts the viewer so the document jumps", () => {
  const [next] = openFileTab([tabA], { ...openA, page: 12 });
  assert.equal(next.page, 12);
  assert.equal(next.viewerRevision, 1);
  assert.strictEqual(next.viewerState, tabA.viewerState);
});

test("reopening the same PDF page keeps the viewer mounted", () => {
  const tabs = [{ ...tabA, page: 12 }];
  assert.strictEqual(openFileTab(tabs, { ...openA, page: 12 }), tabs);
});

test("opening another page of the same PDF increments the revision", () => {
  const [next] = openFileTab([{ ...tabA, page: 12 }], { ...openA, page: 13 });
  assert.equal(next.page, 13);
  assert.equal(next.viewerRevision, 1);
});

test("opening a PDF without a page fragment clears a previous jump", () => {
  const [next] = openFileTab([{ ...tabA, page: 12 }], openA);
  assert.equal(next.page, undefined);
  assert.equal(next.viewerRevision, 1);
});

test("line-number link opens source mode at target lines and drops lines after saving state", () => {
  const [opened] = openFileTab([tabB], {
    fileName: "b.ts",
    filePath: "/repo/b.ts",
    tabId: tabB.id,
    lines: { start: 10, end: 20 },
  });
  assert.deepEqual(opened.lines, { start: 10, end: 20 });
  assert.equal(opened.viewerState.displayMode, "source");
  assert.equal(opened.viewerRevision, 1);

  const saved = saveFileViewerState([opened], tabB.id, 1, { displayMode: "source", wrapLines: false, scrollTop: 300, scrollLeft: 0 });
  assert.equal(saved[0].lines, undefined);
});

test("updateKeptFileTabIds keeps at most MAX_KEPT_FILE_TABS in MRU order and drops closed tabs", () => {
  assert.equal(MAX_KEPT_FILE_TABS, 3);
  const tabC = { id: "file:/repo/c.ts", label: "c.ts", filePath: "/repo/c.ts", viewerRevision: 0 };
  const tabD = { id: "file:/repo/d.ts", label: "d.ts", filePath: "/repo/d.ts", viewerRevision: 0 };
  const all = [tabA, tabB, tabC, tabD];

  let kept = [];
  kept = updateKeptFileTabIds(kept, [tabA], tabA.id);
  assert.deepEqual(kept, [tabA.id]);

  kept = updateKeptFileTabIds(kept, [tabA, tabB], tabB.id);
  assert.deepEqual(kept, [tabB.id, tabA.id]);

  kept = updateKeptFileTabIds(kept, [tabA, tabB, tabC], tabC.id);
  assert.deepEqual(kept, [tabC.id, tabB.id, tabA.id]);

  kept = updateKeptFileTabIds(kept, [tabA, tabB, tabC], tabA.id);
  assert.deepEqual(kept, [tabA.id, tabC.id, tabB.id]);

  kept = updateKeptFileTabIds(kept, all, tabD.id);
  assert.deepEqual(kept, [tabD.id, tabA.id, tabC.id]);

  const sameRef = updateKeptFileTabIds(kept, all, "term:1");
  assert.strictEqual(sameRef, kept);

  kept = updateKeptFileTabIds(kept, [tabB, tabC, tabD], tabD.id);
  assert.deepEqual(kept, [tabD.id, tabC.id]);

  const otherWorkspaceTab = { id: "file:/other/x.ts", label: "x.ts", filePath: "/other/x.ts", viewerRevision: 0 };
  kept = updateKeptFileTabIds(kept, [otherWorkspaceTab], otherWorkspaceTab.id);
  assert.deepEqual(kept, [otherWorkspaceTab.id]);
});

test("tabs follow a moved file or folder and close when it is deleted", () => {
  const tabs = [
    { id: "file:/p/src/a.ts", label: "a.ts", filePath: "/p/src/a.ts", viewerRevision: 2, viewerState: tabA.viewerState },
    { id: "file:pi:legacy:/p/src-old/b.ts", label: "b.ts", filePath: "/p/src-old/b.ts", viewerRevision: 0 },
    { id: "term:1", label: "bash", viewerRevision: 0 },
  ];
  const moved = retargetFileTabs(tabs, "/p/src", "/p/app");
  assert.deepEqual(moved.map((tab) => [tab.id, tab.filePath, tab.label]), [
    ["file:/p/app/a.ts", "/p/app/a.ts", "a.ts"],
    ["file:pi:legacy:/p/src-old/b.ts", "/p/src-old/b.ts", "b.ts"],
    ["term:1", undefined, "bash"],
  ]);
  assert.equal(moved[0].viewerState, tabA.viewerState);
  assert.equal(moved[0].viewerRevision, 2);
  assert.equal(retargetFileTabs(tabs, "/q", "/r"), tabs);
  assert.equal(retargetFileTabId("file:/p/src/a.ts", "/p/src/a.ts", "/p/b.ts"), "file:/p/b.ts");
  assert.equal(retargetFileTabId("file:pi:legacy:/p/src/a.ts", "/p/src/a.ts", "/p/b.ts"), "file:pi:legacy:/p/b.ts");
  assert.equal(retargetFileTabId("term:1", "/p/src", "/p/app"), "term:1");

  assert.deepEqual(dropDeletedFileTabs(tabs, "/p/src").map((tab) => tab.id), ["file:pi:legacy:/p/src-old/b.ts", "term:1"]);
  assert.equal(dropDeletedFileTabs(tabs, "/q"), tabs);
});
