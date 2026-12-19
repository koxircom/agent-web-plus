import assert from "node:assert/strict";
import test from "node:test";
import { newSessionCwdOf } from "./new-session-context.ts";

test("newSessionCwdOf falls back to projectRoot when active worktree cwd is missing (#1875)", () => {
  const removed = "/work/app-worktrees/gone";
  assert.equal(newSessionCwdOf(removed, removed, "/work/app"), "/work/app");
  assert.equal(newSessionCwdOf("/work/app-worktrees/live", removed, "/work/app"), "/work/app-worktrees/live");
  assert.equal(newSessionCwdOf(removed, null, "/work/app"), removed);
  assert.equal(newSessionCwdOf(removed, removed, undefined), removed);
  assert.equal(newSessionCwdOf(null, removed, "/work/app"), null);
});
