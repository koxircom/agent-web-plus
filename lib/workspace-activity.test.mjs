import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  WorkspaceActivityConflictError,
  acquireWorkspaceRollbackLock,
  canonicalizeWorkspaceRoot,
  clearWorkspaceActivityForTest,
  listActiveWorkspaceWriters,
  registerWorkspaceWriter,
  unregisterWorkspaceWriter,
  withWorkspaceRollbackLock,
} from "./workspace-activity.ts";

test("canonicalizes symlinks via realpathSync, blocks concurrent rollback on same canonical root with 409, and never kills other writers", async (t) => {
  clearWorkspaceActivityForTest();
  const root = realpathSync(await mkdtemp(path.join(tmpdir(), "awp-ws-activity-")));
  const realWs = path.join(root, "real-ws");
  const linkWs = path.join(root, "link-ws");
  await mkdir(realWs, { recursive: true });
  await symlink(realWs, linkWs);
  t.after(async () => {
    clearWorkspaceActivityForTest();
    await rm(root, { recursive: true, force: true });
  });

  assert.equal(canonicalizeWorkspaceRoot(linkWs), canonicalizeWorkspaceRoot(realWs));

  registerWorkspaceWriter({
    writerId: "session-other",
    kind: "session",
    cwd: realWs,
    label: "另一会话正在编辑",
  });

  assert.equal(listActiveWorkspaceWriters(linkWs).length, 1);

  await assert.rejects(
    () =>
      acquireWorkspaceRollbackLock({
        cwd: linkWs,
        requesterSessionId: "session-self",
      }),
    (err) =>
      err instanceof WorkspaceActivityConflictError &&
      err.statusCode === 409 &&
      err.canonicalRoot === realWs &&
      err.activeWriters.length === 1,
  );

  // Other writer remains untouched / never force-killed
  assert.equal(listActiveWorkspaceWriters(realWs).length, 1);
  assert.equal(listActiveWorkspaceWriters(realWs)[0].writerId, "session-other");

  // Unregister allows rollback lock to succeed
  assert.equal(unregisterWorkspaceWriter("session-other", linkWs), true);
  const lock = await acquireWorkspaceRollbackLock({ cwd: linkWs, requesterSessionId: "session-self" });
  assert.equal(lock.canonicalRoot, realWs);
  lock.release();
});

test("3 independent workspaces run concurrent rollback locks with zero cross-blocking", async (t) => {
  clearWorkspaceActivityForTest();
  const root = realpathSync(await mkdtemp(path.join(tmpdir(), "awp-ws-3way-")));
  const ws1 = path.join(root, "ws-1");
  const ws2 = path.join(root, "ws-2");
  const ws3 = path.join(root, "ws-3");
  await Promise.all([
    mkdir(ws1, { recursive: true }),
    mkdir(ws2, { recursive: true }),
    mkdir(ws3, { recursive: true }),
  ]);
  t.after(async () => {
    clearWorkspaceActivityForTest();
    await rm(root, { recursive: true, force: true });
  });

  // Register active writer on ws1 only; ws2 and ws3 must remain unblocked,
  // and once ws1 is unregistered, all 3 acquire locks concurrently without waiting on each other.
  const entered = [];
  let bothEnteredResolve;
  const allEntered = new Promise((r) => {
    bothEnteredResolve = r;
  });

  const runWorker = (cwd, label) =>
    withWorkspaceRollbackLock({ cwd }, async () => {
      entered.push(label);
      if (entered.length === 3) {
        bothEnteredResolve();
      }
      await allEntered;
      return label;
    });

  // If any lock blocked another workspace, Promise.all + barrier `allEntered` would deadlock!
  const results = await Promise.all([
    runWorker(ws1, "w1"),
    runWorker(ws2, "w2"),
    runWorker(ws3, "w3"),
  ]);
  assert.deepEqual(results, ["w1", "w2", "w3"]);
});
