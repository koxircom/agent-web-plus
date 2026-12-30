import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { VISIBLE_STATUS_FRESHNESS_MS, HIDDEN_STATUS_FRESHNESS_MS } from "../lib/status-freshness.ts";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

test("status freshness windows stay unified across client modules", () => {
  assert.equal(VISIBLE_STATUS_FRESHNESS_MS, 30_000);
  assert.equal(HIDDEN_STATUS_FRESHNESS_MS, 12_000);
  for (const rel of [
    "hooks/useTabFavicon.ts",
    "lib/session-completion-view.ts",
    "lib/project-status-store.ts",
    "lib/native-project-status-engine.ts",
    "components/SessionSidebar.tsx",
  ]) {
    const src = read(rel);
    assert.match(src, /VISIBLE_STATUS_FRESHNESS_MS/, `${rel} must reuse VISIBLE_STATUS_FRESHNESS_MS`);
    assert.doesNotMatch(src, /STATUS_TTL_MS\s*=\s*12_?000/, `${rel} must not hardcode stale STATUS_TTL_MS=12000`);
    assert.doesNotMatch(src, /startedAt\s*>=\s*12_?000/, `${rel} must not hardcode stale 12000ms startedAt check`);
    assert.doesNotMatch(src, /event\.data\.at\s*<\s*12_?000/, `${rel} must not hardcode stale 12000ms broadcast TTL`);
    assert.doesNotMatch(src, /age\s*>=\s*12_?000/, `${rel} must not hardcode stale 12000ms age check`);
  }
});

test("running and multiplex routes start async waiting lookup before synchronous status snapshot", () => {
  for (const rel of ["app/api/agent/running/route.ts", "app/api/events/multiplex/route.ts"]) {
    const src = read(rel);
    const waitingIdx = src.indexOf("const waitingPromise = getRpcWaitingSessionsSnapshot()");
    const snapIdx = src.indexOf("const piStatusSnapshot = getRpcProjectStatusSnapshot()");
    const awaitIdx = src.indexOf("await waitingPromise");
    assert.ok(waitingIdx !== -1 && snapIdx !== -1 && awaitIdx !== -1, `${rel} missing async overlap`);
    assert.ok(waitingIdx < snapIdx && snapIdx < awaitIdx, `${rel} must overlap waiting I/O with sync snapshot`);
    assert.doesNotMatch(src, /Promise\.resolve\(getRpcProjectStatusSnapshot\(\)\)/);
  }
});

test("Pi and ACP status snapshots return runningSessionIds from the same sample", () => {
  const rpc = read("lib/rpc/rpc-session-queries.ts");
  assert.match(rpc, /return \{ \.\.\.status, completionReview, runningSessionIds: runningIds \};/);
  const acp = read("lib/execution-engines/acp-engine.ts");
  assert.match(acp, /return \{ \.\.\.getAcpProjectStatusLedger\(\)\.snapshot\(runningIds, pending\), runningSessionIds: runningIds \};/);
});
