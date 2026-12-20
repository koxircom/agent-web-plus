import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
const mod = jiti("./staged-edit-store.ts");

test("staged-edit-store applies standalone edits, detects conflicts, skips disk write with waiter, and supports reject/abort", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-staged-"));
  try {
    mod.resetStagedEditStoreForTests();
    const target = path.join(dir, "app.ts");
    const initial = "export const v = 1;\n";
    fs.writeFileSync(target, initial, "utf8");

    // 1) Standalone accept applies change on disk
    const p1 = mod.createStagedEditProposal({
      sessionId: "sess-st-1",
      cwd: dir,
      toolName: "write",
      summary: "Update app.ts",
      files: [{
        path: target,
        displayPath: "app.ts",
        originalHash: mod.hashFileContent(initial),
        beforeContent: initial,
        afterContent: "export const v = 2;\n",
        unifiedDiff: mod.buildCompactUnifiedDiff("app.ts", initial, "export const v = 2;\n"),
        isNew: false,
        isDelete: false,
      }],
    });
    const r1 = await mod.acceptStagedEdit(p1.id);
    assert.equal(r1.status, "accepted");
    assert.equal(fs.readFileSync(target, "utf8"), "export const v = 2;\n");

    // 2) Active waiter settles decision without double-writing disk
    const current = "export const v = 2;\n";
    const p2 = mod.createStagedEditProposal({
      sessionId: "sess-st-1",
      cwd: dir,
      toolName: "edit",
      summary: "Edit app.ts via waiter",
      files: [{
        path: target,
        displayPath: "app.ts",
        originalHash: mod.hashFileContent(current),
        beforeContent: current,
        afterContent: "export const v = 3;\n",
        unifiedDiff: mod.buildCompactUnifiedDiff("app.ts", current, "export const v = 3;\n"),
        isNew: false,
        isDelete: false,
      }],
    });
    const waiter = mod.waitForStagedEditDecision(p2.id);
    const r2 = await mod.acceptStagedEdit(p2.id);
    const waiterRes = await waiter;
    assert.equal(r2.status, "accepted");
    assert.equal(waiterRes.status, "accepted");
    // Disk left untouched for native tool execution
    assert.equal(fs.readFileSync(target, "utf8"), current);

    // 3) External modification triggers optimistic lock conflict
    fs.writeFileSync(target, "export const v = 99;\n", "utf8");
    const p3 = mod.createStagedEditProposal({
      sessionId: "sess-st-1",
      cwd: dir,
      toolName: "write",
      summary: "Stale edit",
      files: [{
        path: target,
        displayPath: "app.ts",
        originalHash: mod.hashFileContent(current),
        beforeContent: current,
        afterContent: "export const v = 4;\n",
        unifiedDiff: "-v=2\n+v=4",
        isNew: false,
        isDelete: false,
      }],
    });
    const r3 = await mod.acceptStagedEdit(p3.id);
    assert.equal(r3.status, "conflict");

    // 4) Reject & AbortSignal
    const p4 = mod.createStagedEditProposal({
      sessionId: "sess-st-1",
      cwd: dir,
      toolName: "write",
      summary: "Rejected edit",
      files: [],
    });
    const rej = mod.rejectStagedEdit(p4.id, "不要改");
    assert.equal(rej.status, "rejected");

    const ctrl = new AbortController();
    const p5 = mod.createStagedEditProposal({
      sessionId: "sess-st-1",
      cwd: dir,
      toolName: "write",
      summary: "Aborted edit",
      files: [],
    });
    const wait5 = mod.waitForStagedEditDecision(p5.id, ctrl.signal);
    ctrl.abort();
    const abortRes = await wait5;
    assert.equal(abortRes.status, "rejected");
  } finally {
    mod.resetStagedEditStoreForTests();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
