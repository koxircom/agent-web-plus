import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { NextRequest } from "next/server.js";
import { createJiti } from "jiti";

const root = realpathSync(await mkdtemp(path.join(tmpdir(), "awp-diff-bundle-route-")));
const agentDir = path.join(root, "agent");
const repoDir = path.join(root, "repo");
const outsideDir = path.join(root, "outside");
const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = agentDir;
await mkdir(path.join(agentDir, "sessions"), { recursive: true });
await mkdir(repoDir, { recursive: true });
await mkdir(outsideDir, { recursive: true });

function gitSync(cwd, args) {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      LC_ALL: "C",
      GIT_AUTHOR_NAME: "Test User",
      GIT_AUTHOR_EMAIL: "test@example.invalid",
      GIT_COMMITTER_NAME: "Test User",
      GIT_COMMITTER_EMAIL: "test@example.invalid",
    },
  }).trim();
}

gitSync(repoDir, ["init", "-b", "main"]);
gitSync(repoDir, ["config", "user.name", "Test User"]);
gitSync(repoDir, ["config", "user.email", "test@example.invalid"]);
await writeFile(path.join(repoDir, "a.txt"), "hello\n", "utf8");
gitSync(repoDir, ["add", "."]);
gitSync(repoDir, ["commit", "-m", "init"]);
await writeFile(path.join(repoDir, "a.txt"), "hello\nworld\n", "utf8");
await writeFile(path.join(repoDir, "b.txt"), "brand new\n", "utf8");

after(async () => {
  if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
  await rm(root, { recursive: true, force: true });
});

const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { "@": process.cwd() } });
const { allowFileRoot } = await jiti.import("../../../../lib/file-access.ts");
const { GET } = await jiti.import("./route.ts");
allowFileRoot(repoDir);

function makeReq(url) {
  return new NextRequest(url, {
    method: "GET",
    headers: { host: "localhost:30141", "x-forwarded-host": "localhost:30141" },
  });
}

test("GET /api/git/diff-bundle enforces path access and returns working diff bundle", async () => {
  const missing = await GET(makeReq("http://localhost:30141/api/git/diff-bundle"));
  assert.equal(missing.status, 400);

  const denied = await GET(makeReq(`http://localhost:30141/api/git/diff-bundle?cwd=${encodeURIComponent(outsideDir)}`));
  assert.equal(denied.status, 403);

  const okRes = await GET(makeReq(`http://localhost:30141/api/git/diff-bundle?cwd=${encodeURIComponent(repoDir)}&scope=working`));
  assert.equal(okRes.status, 200);
  const payload = await okRes.json();
  assert.equal(payload.bundle.isGitRepository, true);
  assert.equal(payload.bundle.branch, "main");
  assert.equal(payload.bundle.totalFiles, 2);
  assert.ok(payload.bundle.files.some((f) => f.filePath === "a.txt"));
  assert.ok(payload.bundle.files.some((f) => f.filePath === "b.txt" && f.status === "untracked"));
});
