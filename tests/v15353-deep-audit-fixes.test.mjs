import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { createDurableMcpBridge } from "../lib/durable-parity-bridge.mjs";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });

test("1. Multi-user RBAC & Windows/POSIX allowedRoots guards block member Codex/remote-ACP bypass", async () => {
  const { isCwdAllowedForUser } = jiti("../lib/web-users.ts");
  const { resolveMemberSafeHomeCwd } = jiti("../lib/codex-workspace-access.ts");

  const memberUser = {
    id: "u_member_1",
    username: "alice",
    displayName: "Alice",
    role: "member",
    allowedRoots: ["/workspace/alice-proj", "C:/workspace/alice-win"],
    defaultCwd: "/workspace/alice-proj",
    department: "",
    externalAccount: "",
    groupIds: [],
    allowedModels: [],
    allowedSkills: [],
    knowledgeScopes: [],
    permissions: {},
    personalPromptRules: "",
    effectivePermissions: {
      allowedRoots: ["/workspace/alice-proj", "C:/workspace/alice-win"],
      allowedModels: [],
      allowedSkills: [],
      permissions: {},
      knowledgeScopes: [],
    },
    disabled: false,
    createdAt: "2027-01-01T00:00:00Z",
    updatedAt: "2027-01-01T00:00:00Z",
  };

  assert.equal(isCwdAllowedForUser("/workspace/alice-proj/src/index.ts", memberUser), true);
  assert.equal(isCwdAllowedForUser("/workspace/admin-secret", memberUser), false);
  assert.equal(isCwdAllowedForUser("/root", memberUser), false);
  assert.equal(isCwdAllowedForUser("C:\\workspace\\alice-win\\sub", memberUser), true);
  assert.equal(isCwdAllowedForUser("C:\\Users\\Administrator\\Desktop", memberUser), false);
  assert.equal(
    resolveMemberSafeHomeCwd(memberUser, ["/root/admin-codex", "/workspace/alice-proj"]),
    "/workspace/alice-proj",
  );
});

test("2. Web route policy permits POST /api/usage/ledger for member sealing and blocks /api/provider-usage/query", () => {
  const { isMemberAllowedApiRoute } = jiti("../lib/web-route-policy.ts");
  assert.equal(isMemberAllowedApiRoute("/api/usage/ledger", "GET"), true);
  assert.equal(isMemberAllowedApiRoute("/api/usage/ledger", "POST"), true);
  assert.equal(isMemberAllowedApiRoute("/api/usage/pricing", "GET"), true);
  assert.equal(isMemberAllowedApiRoute("/api/provider-usage/query", "GET"), false);
  assert.equal(isMemberAllowedApiRoute("/api/provider-usage/query", "POST"), false);
});

test("3. filterUsageLedgerForMember strips unowned admin sessions/buckets/ACP totals and passes PiUsageLedger.validate", async () => {
  const { filterUsageLedgerForMember } = jiti("../lib/usage-ledger-access.ts");
  const ledgerCore = jiti("../bin/usage-guard/usage-ledger-core.js");

  const memberUser = {
    id: "u_member_2",
    username: "bob",
    displayName: "Bob",
    role: "member",
    allowedRoots: ["/workspace/bob"],
    defaultCwd: "/workspace/bob",
    department: "",
    externalAccount: "",
    groupIds: [],
    allowedModels: [],
    allowedSkills: [],
    knowledgeScopes: [],
    permissions: {},
    personalPromptRules: "",
    effectivePermissions: {
      allowedRoots: ["/workspace/bob"],
      allowedModels: [],
      allowedSkills: [],
      permissions: {},
      knowledgeScopes: [],
    },
    disabled: false,
    createdAt: "2027-01-01T00:00:00Z",
    updatedAt: "2027-01-01T00:00:00Z",
  };

  const rawLedger = {
    version: 2,
    snapshotId: "snap-test",
    generatedAt: "2027-01-01T08:00:00.000Z",
    sessions: {
      "sess-bob": {
        cwd: "/workspace/bob",
        name: "Bob allowed session",
        ingestion: { source: "nas", complete: true, lastEntryId: "l1", size: 100, pendingToolCalls: 0, pendingSubagentCalls: 0 },
      },
      "sess-admin": {
        cwd: "/workspace/admin-only",
        name: "Top secret admin session",
        ingestion: { source: "nas", complete: true, lastEntryId: "l2", size: 200, pendingToolCalls: 0, pendingSubagentCalls: 0 },
      },
    },
    buckets: [
      {
        engine: "pi",
        sessionId: "sess-bob",
        day: "2027-01-01",
        role: "main",
        provider: "workbuddy",
        model: "deepseek-v4.1-flash",
        inputTokens: 100,
        outputTokens: 50,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 150,
        messageCount: 1,
        calls: 1,
        records: 1,
        costNano: 1000,
        unpricedTokens: 0,
        missingUsage: 0,
      },
      {
        engine: "pi",
        sessionId: "sess-admin",
        day: "2027-01-01",
        role: "main",
        provider: "workbuddy",
        model: "deepseek-v4.1-flash",
        inputTokens: 9000,
        outputTokens: 1000,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 10000,
        messageCount: 5,
        calls: 5,
        records: 5,
        costNano: 99000,
        unpricedTokens: 0,
        missingUsage: 0,
      },
    ],
    totals: {
      inputTokens: 9100,
      outputTokens: 1050,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 10150,
      messageCount: 6,
      calls: 6,
      records: 6,
      costNano: 100000,
      unpricedTokens: 0,
      missingUsage: 0,
    },
    acpUsage: { totalTokens: 55555 },
    engineStatus: { pi: { status: "ready" }, acp: { status: "ready" } },
  };

  const filtered = await filterUsageLedgerForMember(rawLedger, memberUser);
  assert.deepEqual(Object.keys(filtered.sessions), ["sess-bob"]);
  assert.equal(filtered.buckets.length, 1);
  assert.equal(filtered.buckets[0].sessionId, "sess-bob");
  assert.equal(filtered.acpUsage, undefined);
  assert.equal(filtered.engineStatus.acp, undefined);
  assert.equal(filtered.totals.totalTokens, 150);
  // Must pass strict PiUsageLedger.validate without throwing Snapshot mismatch
  const validated = ledgerCore.validate(filtered);
  assert.equal(validated.totalTokens, 150);
});

test("4. SSE streams renew session liveness leases periodically so open tabs never expire after 90s", () => {
  const multiplexSrc = fs.readFileSync(new URL("../app/api/events/multiplex/route.ts", import.meta.url), "utf8");
  const streamSrc = fs.readFileSync(new URL("../lib/agent-event-stream.ts", import.meta.url), "utf8");
  assert.match(multiplexSrc, /lease\.renew\(\)/, "multiplex attachAgentChannel must renew liveness lease");
  assert.match(streamSrc, /lease\.renew\(\)/, "createAgentEventStream heartbeat must renew liveness lease");
});

test("5. UsageDashboardTab & pi-usage-panel model filter both include <option value='all'>全部模型</option>", () => {
  const tabSrc = fs.readFileSync(new URL("../components/settings/UsageDashboardTab.tsx", import.meta.url), "utf8");
  const panelSrc = fs.readFileSync(new URL("../enhancements/pi-usage-panel.js", import.meta.url), "utf8");
  assert.match(tabSrc, /<option value="all">全部模型<\/option>/);
  assert.match(panelSrc, /<option value="all"[^']*全部模型<\/option>/);
});

test("6. Durable MCP bridge probes servers in parallel and caches failing server cooldown until forced reload", async (t) => {
  let failAttempts = 0;
  const deadServer = http.createServer((_req, res) => {
    failAttempts += 1;
    res.writeHead(503, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Service unavailable" }));
  });
  await new Promise((resolve) => deadServer.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => deadServer.close(() => resolve())));
  const deadPort = deadServer.address().port;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-mcp-cooldown-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  fs.writeFileSync(
    path.join(tmpDir, "mcp.json"),
    JSON.stringify({
      mcpServers: {
        brokenOauth: {
          type: "http",
          url: `http://127.0.0.1:${deadPort}/mcp`,
        },
      },
    }),
    "utf8",
  );

  const bridge = createDurableMcpBridge({ agentDir: tmpDir, failureCooldownMs: 60_000 });
  t.after(() => bridge.close());

  await bridge.reload();
  assert.equal(failAttempts, 1);

  // Second non-forced reload within 60s hits cooldown circuit breaker immediately (0 extra HTTP attempts!)
  await bridge.reload();
  assert.equal(failAttempts, 1);

  // Explicit force reload bypasses cooldown and re-probes
  await bridge.reload({ force: true });
  assert.equal(failAttempts, 2);
});

test("7. Bounded client caches cap growth and mobile sidebar close button is wired", async () => {
  const admittedMod = jiti("../lib/prompt-handoff/vendor/admitted-submissions.ts");
  for (let i = 0; i < 270; i += 1) {
    admittedMod.noteListedSubmissions(`queue-${i}`, [`id-${i}`]);
  }
  assert.equal(await admittedMod.listedSubmissions("queue-0", 5), undefined, "oldest entry beyond 256 cap evicted");
  const latestSet = await admittedMod.listedSubmissions("queue-269", 5);
  assert.equal(latestSet?.has("id-269"), true);

  const handoffSrc = fs.readFileSync(new URL("../components/SessionHandoffModal.tsx", import.meta.url), "utf8");
  const plantSrc = fs.readFileSync(new URL("../components/PlantUmlBlock.tsx", import.meta.url), "utf8");
  const linksSrc = fs.readFileSync(new URL("../lib/native-chat-view/local-file-links.ts", import.meta.url), "utf8");
  const sidebarSrc = fs.readFileSync(new URL("../components/SessionSidebar.tsx", import.meta.url), "utf8");
  assert.match(handoffSrc, /MAX_HANDOFF_SOURCE_MEMORY = 128/);
  assert.match(plantSrc, /MAX_APPROVED_PLANTUML_SOURCES = 128/);
  assert.match(linksSrc, /MAX_SESSION_MD_IMG_CACHE = 64/);
  assert.match(sidebarSrc, /data-sidebar-mobile-close="true"/);
});
