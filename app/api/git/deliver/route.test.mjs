import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { NextRequest } from "next/server.js";
import { createJiti } from "jiti";

const root = realpathSync(await mkdtemp(path.join(tmpdir(), "awp-deliver-route-test-")));
const agentDir = path.join(root, "agent");
const repoDir = path.join(root, "repo");
const outsideDir = path.join(root, "outside");
const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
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
await writeFile(path.join(repoDir, "a.txt"), "hello\n", "utf8");
runGitSync(repoDir, ["add", "a.txt"]);
runGitSync(repoDir, ["commit", "-m", "init"]);
runGitSync(repoDir, ["checkout", "-b", "feat/work"]);

const jiti = createJiti(import.meta.url, {
  tsconfigPaths: true,
  alias: {
    "@": process.cwd(),
    "server-only": "next/dist/compiled/server-only/empty.js",
  },
});

const { allowFileRoot } = await jiti.import("../../../../lib/file-access.ts");
const { GET, POST } = await jiti.import("./route.ts");
allowFileRoot(repoDir);

after(async () => {
  if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
  await rm(root, { recursive: true, force: true });
});

function makeGetReq(cwdParam) {
  return new NextRequest(`http://localhost:30141/api/git/deliver?cwd=${encodeURIComponent(cwdParam)}`, {
    headers: { host: "localhost:30141" },
  });
}

function makePostReq(body, headers = {}) {
  const hasCt = Object.keys(headers).some((k) => k.toLowerCase() === "content-type");
  return new Request("http://localhost:30141/api/git/deliver", {
    method: "POST",
    headers: {
      host: "localhost:30141",
      origin: "http://localhost:30141",
      "sec-fetch-site": "same-origin",
      ...(hasCt ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

test("GET and POST /api/git/deliver enforce access guards and commit changes", async () => {
  const deniedGet = await GET(makeGetReq(outsideDir));
  assert.equal(deniedGet.status, 403);

  const crossOrigin = await POST(
    makePostReq({ cwd: repoDir, action: "commit" }, { origin: "https://evil.example", "sec-fetch-site": "cross-site" }),
  );
  assert.equal(crossOrigin.status, 403);

  const getOk = await GET(makeGetReq(repoDir));
  assert.equal(getOk.status, 200);
  const statusPayload = await getOk.json();
  assert.equal(statusPayload.status.branch, "feat/work");
  assert.equal(statusPayload.status.isDefaultBranch, false);

  await writeFile(path.join(repoDir, "a.txt"), "hello v2\n", "utf8");
  const commitRes = await POST(
    makePostReq({
      cwd: repoDir,
      action: "commit",
      commitMessage: "feat: update a.txt",
      expectedBranch: "feat/work",
    }),
  );
  assert.equal(commitRes.status, 200);
  const commitJson = await commitRes.json();
  assert.equal(commitJson.commit.status, "created");
  assert.equal(commitJson.commit.summary, "feat: update a.txt");
  assert.equal(commitJson.status.hasWorkingTreeChanges, false);
});
