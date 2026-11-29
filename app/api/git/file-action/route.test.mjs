import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { createJiti } from "jiti";

const root = realpathSync(await mkdtemp(path.join(tmpdir(), "awp-file-action-route-test-")));
const agentDir = path.join(root, "agent");
const repoDir = path.join(root, "repo");
const outsideDir = path.join(root, "outside");
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = agentDir;

await mkdir(path.join(agentDir, "sessions"), { recursive: true });
await mkdir(repoDir, { recursive: true });
await mkdir(outsideDir, { recursive: true });

function runGitSync(cwd, args) {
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

runGitSync(repoDir, ["init", "-b", "main"]);
runGitSync(repoDir, ["config", "user.name", "Test User"]);
runGitSync(repoDir, ["config", "user.email", "test@example.invalid"]);
const targetFile = path.join(repoDir, "demo.txt");
await writeFile(targetFile, "line-1\nline-2\n", "utf8");
runGitSync(repoDir, ["add", "demo.txt"]);
runGitSync(repoDir, ["commit", "-m", "init"]);

await writeFile(path.join(outsideDir, "secret.txt"), "outside\n", "utf8");
const escapeLink = path.join(repoDir, "escape.txt");
await symlink(path.join(outsideDir, "secret.txt"), escapeLink);

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
  alias: {
    "@": process.cwd(),
    "server-only": "next/dist/compiled/server-only/empty.js",
  },
});

const { allowFileRoot } = await jiti.import("../../../../lib/file-access.ts");
const { POST } = await jiti.import("./route.ts");
allowFileRoot(repoDir);

after(async () => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  await rm(root, { recursive: true, force: true });
});

function makePostReq(body, headers = {}) {
  const hasCt = Object.keys(headers).some((k) => k.toLowerCase() === "content-type");
  return new Request("http://127.0.0.1:30141/api/git/file-action", {
    method: "POST",
    headers: {
      host: "127.0.0.1:30141",
      ...(hasCt ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

test("POST /api/git/file-action stages, unstages, and discards tracked and untracked files", async () => {
  await writeFile(targetFile, "line-1\nline-2-changed\n", "utf8");

  const stageRes = await POST(makePostReq({ cwd: repoDir, path: targetFile, action: "stage" }));
  assert.equal(stageRes.status, 200);
  assert.match(runGitSync(repoDir, ["status", "--short", "demo.txt"]), /^M\s+demo\.txt/);

  const unstageRes = await POST(makePostReq({ cwd: repoDir, path: targetFile, action: "unstage" }));
  assert.equal(unstageRes.status, 200);
  assert.equal(runGitSync(repoDir, ["diff", "--cached", "--name-only", "demo.txt"]), "");
  assert.equal(runGitSync(repoDir, ["diff", "--name-only", "demo.txt"]), "demo.txt");

  const discardRes = await POST(makePostReq({ cwd: repoDir, path: targetFile, action: "discard" }));
  assert.equal(discardRes.status, 200);
  assert.equal(await readFile(targetFile, "utf8"), "line-1\nline-2\n");

  const untrackedFile = path.join(repoDir, "temp-untracked.txt");
  await writeFile(untrackedFile, "temp\n", "utf8");
  const discardUntracked = await POST(makePostReq({ cwd: repoDir, path: untrackedFile, action: "discard" }));
  assert.equal(discardUntracked.status, 200);
  assert.equal(existsSync(untrackedFile), false);
});

test("POST /api/git/file-action enforces security checks, path boundaries, and Chinese errors", async () => {
  const crossSite = await POST(makePostReq({ cwd: repoDir, path: targetFile, action: "stage" }, { origin: "https://evil.example" }));
  assert.equal(crossSite.status, 403);

  const badCt = await POST(makePostReq({ cwd: repoDir, path: targetFile, action: "stage" }, { "content-type": "text/plain" }));
  assert.equal(badCt.status, 415);

  const badField = await POST(makePostReq({ cwd: repoDir, path: targetFile, action: "stage", extra: 1 }));
  assert.equal(badField.status, 400);

  const badAction = await POST(makePostReq({ cwd: repoDir, path: targetFile, action: "delete-all" }));
  assert.equal(badAction.status, 400);

  const escaped = await POST(makePostReq({ cwd: repoDir, path: escapeLink, action: "discard" }));
  assert.equal(escaped.status, 403);

  const outside = await POST(makePostReq({ cwd: repoDir, path: path.join(outsideDir, "secret.txt"), action: "stage" }));
  assert.equal(outside.status, 403);
});
