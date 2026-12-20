import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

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

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});

const { SharedSessionView } = await jiti.import("../components/SharedSessionView.tsx");
const { createSessionShare, revokeSessionShare } = await jiti.import("../lib/session-share-store.ts");
const shareCollectionRoute = await jiti.import("../app/api/share/route.ts");
const shareTokenRoute = await jiti.import("../app/api/share/[token]/route.ts");
const handoffRoute = await jiti.import("../app/api/sessions/[id]/handoff/route.ts");

test("share API routes enforce auth/ACL, sanitize snapshots, and return 404 after revocation", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "awp-share-api-"));
  const sessionsDir = join(dir, "sessions", "proj");
  const oldAgentDir = process.env.PI_CODING_AGENT_DIR;
  const oldPassword = process.env.PI_WEB_PASSWORD;
  process.env.PI_CODING_AGENT_DIR = dir;
  delete process.env.PI_WEB_PASSWORD;

  await (await import("node:fs/promises")).mkdir(sessionsDir, { recursive: true });
  const sessionId = "11111111-1111-4111-8111-111111111111";
  const sessionFile = join(sessionsDir, `2026-12-10T10-00-00-000Z_${sessionId}.jsonl`);
  await writeFile(
    sessionFile,
    [
      JSON.stringify({ type: "session", version: 3, id: sessionId, timestamp: "2026-12-10T10:00:00.000Z", cwd: dir }),
      JSON.stringify({ type: "message", id: "u1", parentId: null, timestamp: "2026-12-10T10:00:01.000Z", message: { role: "user", content: "测试分享 API，密钥 sk-1234567890abcdef123456" } }),
      JSON.stringify({ type: "message", id: "a1", parentId: "u1", timestamp: "2026-12-10T10:00:02.000Z", message: { role: "assistant", provider: "workbuddy2api", model: "deepseek-v4.1-flash", content: [{ type: "text", text: "已完成分析。" }] } }),
    ].join("\n") + "\n",
    "utf8",
  );

  t.after(async () => {
    if (oldAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = oldAgentDir;
    if (oldPassword === undefined) delete process.env.PI_WEB_PASSWORD;
    else process.env.PI_WEB_PASSWORD = oldPassword;
    await rm(dir, { recursive: true, force: true });
  });

  // POST /api/share
  const createRes = await shareCollectionRoute.POST(
    new Request("http://10.0.0.2:30140/api/share", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId, expiresIn: "24h" }),
    }),
  );
  assert.equal(createRes.status, 201);
  const createdBody = await createRes.json();
  assert.equal(createdBody.ok, true);
  assert.ok(createdBody.share?.token);
  assert.equal(createdBody.urlPath, `/share/${createdBody.share.token}`);

  // GET /api/share?sessionId=...
  const listRes = await shareCollectionRoute.GET(
    new Request(`http://10.0.0.2:30140/api/share?sessionId=${sessionId}`),
  );
  assert.equal(listRes.status, 200);
  const listBody = await listRes.json();
  assert.equal(listBody.shares.length, 1);

  // GET /api/share/[token] returns sanitized snapshot
  const getRes = await shareTokenRoute.GET(
    new Request(`http://10.0.0.2:30140/api/share/${createdBody.share.token}`),
    { params: Promise.resolve({ token: createdBody.share.token }) },
  );
  assert.equal(getRes.status, 200);
  const getBody = await getRes.json();
  assert.equal(getBody.ok, true);
  assert.doesNotMatch(JSON.stringify(getBody.share), /sk-1234567890abcdef/);
  assert.ok(getBody.share.redactedCount >= 1);

  // DELETE /api/share/[token] revokes, subsequent GET returns 404
  const delRes = await shareTokenRoute.DELETE(
    new Request(`http://10.0.0.2:30140/api/share/${createdBody.share.token}`, { method: "DELETE" }),
    { params: Promise.resolve({ token: createdBody.share.token }) },
  );
  assert.equal(delRes.status, 200);

  const afterRevokeRes = await shareTokenRoute.GET(
    new Request(`http://10.0.0.2:30140/api/share/${createdBody.share.token}`),
    { params: Promise.resolve({ token: createdBody.share.token }) },
  );
  assert.equal(afterRevokeRes.status, 404);

  // GET /api/sessions/[id]/handoff returns structured preview without mutating
  const handoffGetRes = await handoffRoute.GET(
    new Request(`http://10.0.0.2:30140/api/sessions/${sessionId}/handoff?focus=next`),
    { params: Promise.resolve({ id: sessionId }) },
  );
  assert.equal(handoffGetRes.status, 200);
  const handoffGetBody = await handoffGetRes.json();
  assert.equal(handoffGetBody.ok, true);
  assert.match(handoffGetBody.handoffPrompt, /## 新聚焦方向\nnext/);
  assert.doesNotMatch(handoffGetBody.handoffPrompt, /sk-1234567890abcdef/);
});

test("SharedSessionView renders read-only snapshot badges, sanitized badge, thinking/tool details, and zero write forms", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "awp-share-ui-"));
  const oldAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(async () => {
    if (oldAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = oldAgentDir;
    await rm(dir, { recursive: true, force: true });
  });

  const snap = createSessionShare({
    sessionId: "sess-ui-1",
    title: "UI 只读分享验证",
    cwd: "/workspace/demo",
    entries: [
      {
        type: "message",
        id: "u1",
        parentId: null,
        timestamp: "2026-12-10T10:00:00.000Z",
        message: { role: "user", content: "检查 TOKEN=top_secret_val_1234" },
      },
      {
        type: "message",
        id: "a1",
        parentId: "u1",
        timestamp: "2026-12-10T10:00:01.000Z",
        message: {
          role: "assistant",
          provider: "workbuddy2api",
          model: "deepseek-v4.1-flash",
          content: [
            { type: "thinking", thinking: "分析步骤" },
            { type: "toolCall", toolCallId: "t1", toolName: "read", input: { path: "README.md" } },
            { type: "text", text: "这是最终只读结论。" },
          ],
        },
      },
    ],
    leafId: "a1",
    expiresIn: "7d",
  });

  const html = renderToStaticMarkup(React.createElement(SharedSessionView, { snapshot: snap }));
  assert.match(html, /data-shared-session-view="true"/);
  assert.match(html, /data-share-readonly-badge="true"/);
  assert.match(html, /只读快照/);
  assert.match(html, /data-share-sanitized-badge="true"/);
  assert.match(html, /已脱敏/);
  assert.match(html, /工具调用摘要/);
  assert.match(html, /这是最终只读结论/);
  assert.doesNotMatch(html, /top_secret_val_1234/);
  assert.doesNotMatch(html, /<textarea|<form/);
  revokeSessionShare(snap.token);
});

test("HTTP LAN !isSecureContext safety & minimalist UI wiring contracts hold across owned files", async () => {
  const clientFiles = [
    "../components/SessionHandoffModal.tsx",
    "../components/SharedSessionView.tsx",
    "../components/SessionRowMenu.tsx",
    "../components/SessionSidebar.tsx",
    "../components/app-shell/AppShellToolbar.tsx",
    "../components/chat-window/useChatWindowSwarmAndStats.ts",
    "../components/ChatInput.tsx",
  ];

  for (const rel of clientFiles) {
    const src = await readFile(new URL(rel, import.meta.url), "utf8");
    assert.doesNotMatch(src, /navigator\.clipboard\.(?:writeText|readText)/, `${rel} must use copyText fallback instead of direct navigator.clipboard`);
    assert.doesNotMatch(src, /crypto\.subtle/, `${rel} must not use crypto.subtle on HTTP LAN`);
    // Ensure no unguarded crypto.randomUUID calls
    const lines = src.split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      if (lines[i].includes("crypto.randomUUID")) {
        assert.match(lines[i], /typeof crypto\.randomUUID === "function"/, `${rel}:${i + 1} must guard crypto.randomUUID`);
      }
    }
  }

  const rowMenuSrc = await readFile(new URL("../components/SessionRowMenu.tsx", import.meta.url), "utf8");
  assert.match(rowMenuSrc, /交接新会话/);
  assert.match(rowMenuSrc, /分享只读链接/);

  const chatInputSrc = await readFile(new URL("../components/ChatInput.tsx", import.meta.url), "utf8");
  assert.match(chatInputSrc, /name: "handoff"/);
  assert.match(chatInputSrc, /name: "share"/);

  const toolbarSrc = await readFile(new URL("../components/app-shell/AppShellToolbar.tsx", import.meta.url), "utf8");
  assert.match(toolbarSrc, /"data-handoff-trigger": "true"/);
  assert.match(toolbarSrc, /data-handoff-source-link="true"/);

  const sidebarSrc = await readFile(new URL("../components/SessionSidebar.tsx", import.meta.url), "utf8");
  assert.match(sidebarSrc, /dynamic\([\s\S]*?import\("\.\/SessionHandoffModal"\)[\s\S]*?\{ ssr: false \}/);
  assert.match(sidebarSrc, /dynamic\([\s\S]*?import\("\.\/SharedSessionView"\)[\s\S]*?\{ ssr: false \}/);
});

test("SharedSessionView collapses consecutive silent process steps into one compact processGroup", () => {
  const html = renderToStaticMarkup(React.createElement(SharedSessionView, {
    snapshot: {
      token: "share-proc-group-test",
      sessionId: "s-proc-1",
      title: "多步骤压缩测试",
      cwd: "/workspace/demo",
      model: { provider: "workbuddy2api", modelId: "deepseek-v4.1-flash" },
      createdAt: "2026-12-12T10:00:00.000Z",
      expiresAt: null,
      expiresIn: "never",
      revokedAt: null,
      createdBy: null,
      redactedCount: 0,
      stats: { userMessages: 1, assistantMessages: 3, toolCalls: 2 },
      messages: [
        { id: "u1", role: "user", text: "请检查日志" },
        { id: "a1", role: "assistant", text: "", thinking: "step1", toolCalls: [{ id: "tc1", name: "bash", inputSummary: "ls" }] },
        { id: "a2", role: "assistant", text: "", thinking: "step2", toolCalls: [{ id: "tc2", name: "read", inputSummary: "log" }] },
        { id: "a3", role: "assistant", text: "检查完毕，一切正常。" },
      ],
    },
  }));
  assert.match(html, /执行过程 · 2 步 · 工具调用摘要（2 项）/);
  assert.match(html, /检查完毕，一切正常。/);
});
