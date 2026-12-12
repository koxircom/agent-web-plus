import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith(".module.css")) return nextLoad(url, context);
    return {
      format: "module",
      shortCircuit: true,
      source: "export default new Proxy({}, { get: (_, key) => String(key) });",
    };
  },
});

const root = process.cwd();
const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });

const {
  isSubagentActiveStatus,
  reconcileListedSubagentSessions,
  reconcileSubagentStatus,
} = await jiti.import("../lib/subagent-session-snapshot.ts");
const { computeMinimapRailMetrics, layoutNodes } = await jiti.import("../components/ChatMinimap.tsx");

test("reconcileSubagentStatus normalizes stale persisted running/queued/starting to interrupted without active runtime", () => {
  assert.equal(isSubagentActiveStatus("running"), true);
  assert.equal(isSubagentActiveStatus("queued"), true);
  assert.equal(isSubagentActiveStatus("starting"), true);
  assert.equal(isSubagentActiveStatus("completed"), false);
  assert.equal(isSubagentActiveStatus("interrupted"), false);

  assert.equal(reconcileSubagentStatus("running"), "interrupted");
  assert.equal(reconcileSubagentStatus("queued"), "interrupted");
  assert.equal(reconcileSubagentStatus("starting"), "interrupted");
  assert.equal(reconcileSubagentStatus("running", "running"), "running");
  assert.equal(reconcileSubagentStatus("queued", "queued"), "queued");
  assert.equal(reconcileSubagentStatus("completed"), "completed");
  assert.equal(reconcileSubagentStatus("failed"), "failed");
  assert.equal(reconcileSubagentStatus("aborted"), "aborted");
});

test("reconcileListedSubagentSessions keeps active runtime subagents live and converts orphaned disk running rows to interrupted", () => {
  const input = [
    {
      path: "/tmp/root.jsonl",
      id: "root-1",
      cwd: "/workspace",
      created: "2026-11-10T00:00:00.000Z",
      modified: "2026-11-10T01:00:00.000Z",
      messageCount: 10,
      firstMessage: "WireGuard setup",
    },
    {
      path: "/tmp/stale-sub.jsonl",
      id: "stale-sub",
      cwd: "/workspace",
      created: "2026-11-10T00:05:00.000Z",
      modified: "2026-11-10T00:06:00.000Z",
      messageCount: 4,
      firstMessage: "check wireguard",
      parentSessionId: "root-1",
      relation: {
        kind: "subagent",
        parentSessionId: "root-1",
        profile: "gemini-flash-scout",
        description: "检查公司 WireGuard",
        status: "running",
      },
    },
    {
      path: "/tmp/queued-live.jsonl",
      id: "queued-live",
      cwd: "/workspace",
      created: "2026-12-06T00:05:00.000Z",
      modified: "2026-12-06T00:06:00.000Z",
      messageCount: 2,
      firstMessage: "live queued",
      parentSessionId: "root-1",
      relation: {
        kind: "subagent",
        parentSessionId: "root-1",
        profile: "Explore",
        description: "Live queued subagent",
        status: "queued",
      },
    },
    {
      path: "/tmp/running-live.jsonl",
      id: "running-live",
      cwd: "/workspace",
      created: "2026-12-06T00:07:00.000Z",
      modified: "2026-12-06T00:08:00.000Z",
      messageCount: 2,
      firstMessage: "live rpc",
      parentSessionId: "root-1",
      relation: {
        kind: "subagent",
        parentSessionId: "root-1",
        profile: "Explore",
        description: "Live rpc subagent",
        status: "completed",
      },
    },
    {
      path: "/tmp/completed-sub.jsonl",
      id: "completed-sub",
      cwd: "/workspace",
      created: "2026-11-10T00:01:00.000Z",
      modified: "2026-11-10T00:02:00.000Z",
      messageCount: 4,
      firstMessage: "done",
      parentSessionId: "root-1",
      relation: {
        kind: "subagent",
        parentSessionId: "root-1",
        profile: "gemini-flash-scout",
        description: "Completed subagent",
        status: "completed",
      },
    },
  ];

  const liveRuns = new Map([["queued-live", { run: { status: "queued" } }]]);
  const output = reconcileListedSubagentSessions(input, ["running-live"], liveRuns);

  assert.equal(output[0].relation, undefined);
  assert.equal(output[1].relation.status, "interrupted");
  assert.equal(output[2].relation.status, "queued");
  assert.equal(output[3].relation.status, "running");
  assert.equal(output[4].relation.status, "completed");

  const subagentRuntimeSrc = readFileSync(path.join(root, "lib/subagent-runtime.ts"), "utf8");
  const rpcQueriesSrc = readFileSync(path.join(root, "lib/rpc/rpc-session-queries.ts"), "utf8");
  const sessionRouteSrc = readFileSync(path.join(root, "app/api/sessions/[id]/route.ts"), "utf8");
  assert.match(subagentRuntimeSrc, /reconcileSubagentStatus/);
  assert.match(rpcQueriesSrc, /reconcileSubagentStatus/);
  assert.match(sessionRouteSrc, /reconcileSubagentStatus/);
});

test("computeMinimapRailMetrics shrinks sparse rails to fit dots and enables internal scroll for dense histories", () => {
  const oneTurn = computeMinimapRailMetrics(1, 640);
  assert.equal(oneTurn.railHeight, 32);
  assert.equal(oneTurn.scrollable, false);

  const threeTurns = computeMinimapRailMetrics(3, 640);
  assert.equal(threeTurns.railHeight, 108);
  assert.equal(threeTurns.scrollable, false);
  const layout3 = layoutNodes([
    { topRatio: 0, index: 0, targetTurn: { userTurnNumber: 1, userMessage: { role: "user", content: "1" }, scrollTop: 0 } },
    { topRatio: 0, index: 1, targetTurn: { userTurnNumber: 2, userMessage: { role: "user", content: "2" }, scrollTop: 100 } },
    { topRatio: 0, index: 2, targetTurn: { userTurnNumber: 3, userMessage: { role: "user", content: "3" }, scrollTop: 200 } },
  ], threeTurns.trackHeight);
  assert.equal(Math.round(layout3.nodes[2].topRatio * threeTurns.trackHeight), 96);

  const denseTurns = computeMinimapRailMetrics(40, 480);
  assert.equal(denseTurns.railHeight, 480);
  assert.equal(denseTurns.scrollable, true);
  assert.ok(denseTurns.trackHeight > denseTurns.railHeight);

  const minimapSrc = readFileSync(path.join(root, "components/ChatMinimap.tsx"), "utf8");
  assert.match(minimapSrc, /QUEUE_CLEARANCE/);
  assert.match(minimapSrc, /COMPOSER_CLEARANCE/);
  assert.match(minimapSrc, /railScrollRef/);
  assert.match(minimapSrc, /touchScrollOnly/);
});

test("composer removes visible Continue text label while aligning composer card and stack with message column", () => {
  const chatInputSrc = readFileSync(path.join(root, "components/ChatInput.tsx"), "utf8");
  const composerCss = readFileSync(path.join(root, "app/composer.css"), "utf8");
  const queueCss = readFileSync(path.join(root, "components/ComposerQueue.css"), "utf8");

  assert.doesNotMatch(chatInputSrc, /<span className="chat-composer-send-label">继续<\/span>/);
  assert.match(chatInputSrc, /allowEmptyContinue \? "继续当前会话"/);
  assert.match(chatInputSrc, /padding: compact \? 0 : isMobile \? "0 8px 6px" : `0 \$\{16 \+ \(columnEndInset \?\? 0\)\}px 8px 16px`/);
  assert.match(chatInputSrc, /maxWidth:\s*"var\(--chat-content-max-width, 820px\)"/);
  assert.match(queueCss, /max-width:\s*var\(--chat-content-max-width, 820px\)/);
  assert.match(composerCss, /\.chat-composer-card button\.chat-composer-send\.chat-composer-send--continue\s*\{[^}]*width:\s*24px;[^}]*height:\s*24px;[^}]*border-radius:\s*50%;/);
});
