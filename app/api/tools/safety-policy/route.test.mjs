import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { createJiti } from "jiti";

const agentDir = await mkdtemp(path.join(tmpdir(), "awp-safety-route-"));
const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = agentDir;

const jiti = createJiti(import.meta.url, {
  tsconfigPaths: true,
  alias: {
    "@": process.cwd(),
    "server-only": "next/dist/compiled/server-only/empty.js",
  },
});

const {
  getToolSafetyPolicyPath,
  invalidateToolSafetyPolicyCache,
  TOOL_SAFETY_BACKEND_CAPABILITIES,
} = await jiti.import("../../../../lib/tool-safety-policy.ts");
const { GET, POST } = await jiti.import("./route.ts");

after(async () => {
  invalidateToolSafetyPolicyCache(agentDir);
  if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
  await rm(agentDir, { recursive: true, force: true });
});

function makeGetReq(headers = {}) {
  return new Request("http://127.0.0.1:30141/api/tools/safety-policy", {
    method: "GET",
    headers: { host: "127.0.0.1:30141", ...headers },
  });
}

function makePostReq(body, headers = {}) {
  const hasCt = Object.keys(headers).some((k) => k.toLowerCase() === "content-type");
  return new Request("http://127.0.0.1:30141/api/tools/safety-policy", {
    method: "POST",
    headers: {
      host: "127.0.0.1:30141",
      ...(hasCt ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

test("GET and POST /api/tools/safety-policy read, validate, persist mode, and expose backend capabilities", async () => {
  const initial = await GET(makeGetReq());
  assert.equal(initial.status, 200);
  const initialJson = await initial.json();
  assert.equal(initialJson.mode, "auto");
  assert.equal(initialJson.corrupted, false);
  assert.deepEqual(initialJson.capabilities, TOOL_SAFETY_BACKEND_CAPABILITIES);
  assert.deepEqual(initialJson.capabilities, {
    pi: "enforced",
    durable: "enforced",
    swarmSubagent: "enforced",
    codex: "native_sandbox_only",
  });

  for (const mode of ["confirm_destructive", "read_only", "auto"]) {
    const res = await POST(makePostReq({ mode }));
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.mode, mode);
    assert.ok(typeof json.updatedAt === "string");

    const reread = await GET(makeGetReq());
    const rereadJson = await reread.json();
    assert.equal(rereadJson.mode, mode);
    assert.deepEqual(rereadJson.capabilities, TOOL_SAFETY_BACKEND_CAPABILITIES);
  }
});

test("GET /api/tools/safety-policy reflects external process writes immediately and fails closed on corruption", async () => {
  const policyPath = getToolSafetyPolicyPath(agentDir);
  const child = spawnSync(
    process.execPath,
    [
      "-e",
      "const fs=require('node:fs'); fs.writeFileSync(process.argv[1], JSON.stringify({mode:'read_only', updatedAt:'2026-11-30T01:02:03.000Z'})+'\\n');",
      policyPath,
    ],
    { encoding: "utf8" },
  );
  assert.equal(child.status, 0, child.stderr);

  const externalRes = await GET(makeGetReq());
  assert.equal(externalRes.status, 200);
  const externalJson = await externalRes.json();
  assert.equal(externalJson.mode, "read_only");
  assert.equal(externalJson.corrupted, false);

  // Set back to auto then corrupt file -> must NOT relax back to auto
  await POST(makePostReq({ mode: "auto" }));
  await writeFile(policyPath, "{corrupted-json", "utf8");
  const corruptRes = await GET(makeGetReq());
  assert.equal(corruptRes.status, 200);
  const corruptJson = await corruptRes.json();
  assert.equal(corruptJson.mode, "read_only");
  assert.equal(corruptJson.corrupted, true);
  assert.deepEqual(corruptJson.capabilities, TOOL_SAFETY_BACKEND_CAPABILITIES);

  // Restore clean auto mode for subsequent tests
  await POST(makePostReq({ mode: "auto" }));
});

test("safety-policy route enforces origin/host, content-type, strict schema, and valid enum", async () => {
  const crossSiteGet = await GET(makeGetReq({ origin: "https://evil.example" }));
  assert.equal(crossSiteGet.status, 403);

  const crossSitePost = await POST(makePostReq({ mode: "read_only" }, { origin: "https://evil.example" }));
  assert.equal(crossSitePost.status, 403);

  const badCt = await POST(makePostReq({ mode: "read_only" }, { "content-type": "text/plain" }));
  assert.equal(badCt.status, 415);

  for (const badBody of [
    {},
    [],
    "{ invalid json",
    { mode: "read_only", extra: true },
    { mode: "yolo" },
    { mode: 123 },
    { other: "auto" },
  ]) {
    const res = await POST(makePostReq(badBody));
    assert.equal(res.status, 400, JSON.stringify(badBody));
  }
});
