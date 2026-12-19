import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { createJiti } from "jiti";

const root = realpathSync(await mkdtemp(path.join(tmpdir(), "awp-hunk-route-test-")));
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
await writeFile(
  targetFile,
  Array.from({ length: 14 }, (_, i) => `row-${i + 1}`).join("\n") + "\n",
  "utf8",
);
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
  return new Request("http://localhost:30141/api/git/hunk", {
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

test("POST /api/git/hunk enforces origin, content-type, body validation, and path boundaries with Chinese errors", async () => {
  const crossSite = await POST(
    makePostReq({ cwd: repoDir, path: targetFile, action: "reject", hunkIndex: 0 }, {
      origin: "https://evil.example",
      "sec-fetch-site": "cross-site",
    }),
  );
  assert.equal(crossSite.status, 403);
  assert.match((await crossSite.json()).error, /不受信任/);

  const badCt = await POST(
    makePostReq({ cwd: repoDir, path: targetFile, action: "reject", hunkIndex: 0 }, {
      "content-type": "text/plain",
    }),
  );
  assert.equal(badCt.status, 415);
  assert.match((await badCt.json()).error, /JSON/);

  const badJson = await POST(makePostReq("{bad-json"));
  assert.equal(badJson.status, 400);

  const extraKey = await POST(
    makePostReq({ cwd: repoDir, path: targetFile, action: "reject", hunkIndex: 0, extra: true }),
  );
  assert.equal(extraKey.status, 400);

  const badAction = await POST(
    makePostReq({ cwd: repoDir, path: targetFile, action: "delete", hunkIndex: 0 }),
  );
  assert.equal(badAction.status, 400);

  const badIndex = await POST(
    makePostReq({ cwd: repoDir, path: targetFile, action: "reject", hunkIndex: -1 }),
  );
  assert.equal(badIndex.status, 400);

  const outsidePath = await POST(
    makePostReq({ cwd: repoDir, path: path.join(outsideDir, "secret.txt"), action: "reject", hunkIndex: 0 }),
  );
  assert.equal(outsidePath.status, 403);

  const symlinkEscape = await POST(
    makePostReq({ cwd: repoDir, path: escapeLink, action: "reject", hunkIndex: 0 }),
  );
  assert.equal(symlinkEscape.status, 403);
});

test("POST /api/git/hunk executes accept and reject on multi-hunk file accurately", async () => {
  await writeFile(
    targetFile,
    Array.from({ length: 14 }, (_, i) => {
      if (i === 1) return "row-2-changed";
      if (i === 12) return "row-13-changed";
      return `row-${i + 1}`;
    }).join("\n") + "\n",
    "utf8",
  );

  const acceptRes = await POST(
    makePostReq({ cwd: repoDir, path: targetFile, action: "accept", hunkIndex: 0 }),
  );
  assert.equal(acceptRes.status, 200);
  const acceptBody = await acceptRes.json();
  assert.equal(acceptBody.ok, true);
  assert.equal(acceptBody.action, "accept");
  assert.equal(acceptBody.hunksCount, 2);

  const staged = runGitSync(repoDir, ["diff", "--cached", "demo.txt"]);
  assert.match(staged, /\+row-2-changed/);
  assert.doesNotMatch(staged, /\+row-13-changed/);

  const rejectRes = await POST(
    makePostReq({ cwd: repoDir, path: targetFile, action: "reject", hunkIndex: 1 }),
  );
  assert.equal(rejectRes.status, 200);
  const rejectBody = await rejectRes.json();
  assert.equal(rejectBody.ok, true);
  assert.equal(rejectBody.action, "reject");

  const disk = await readFile(targetFile, "utf8");
  assert.ok(disk.includes("row-2-changed"));
  assert.ok(!disk.includes("row-13-changed"));
  assert.ok(disk.includes("row-13"));
});

test("FileViewer Diff helpers group hunks and format structured Chinese review prompts", async () => {
  const React = await jiti.import("react");
  const { renderToStaticMarkup } = await jiti.import("react-dom/server");
  const { I18nProvider } = await jiti.import("../../../../hooks/useI18n.tsx");
  const { DiffView, buildDiffReviewPrompt, groupDiffHunks } = await jiti.import("../../../../components/FileViewer.tsx");
  const patch = [
    "diff --git a/src/app.ts b/src/app.ts",
    "--- a/src/app.ts",
    "+++ b/src/app.ts",
    "@@ -1,3 +1,3 @@",
    " const a = 1;",
    "-const b = 2;",
    "+const b = 3;",
    " export { a, b };",
    "@@ -10,3 +10,3 @@",
    " const c = 4;",
    "-const d = 5;",
    "+const d = 6;",
    " export { c, d };",
  ].join("\n");

  const hunks = groupDiffHunks(patch);
  assert.equal(hunks.length, 2);
  assert.equal(hunks[0].index, 0);
  assert.equal(hunks[1].index, 1);

  for (const layout of ["stacked", "split"]) {
    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { initialLocale: "zh-CN" },
        React.createElement(DiffView, {
          patch,
          relativePath: "src/app.ts",
          layout,
          canMutateHunks: true,
        }),
      ),
    );
    assert.match(html, /data-diff-hunk-accept="0"/);
    assert.match(html, /data-diff-hunk-reject="0"/);
    assert.match(html, /data-diff-hunk-accept="1"/);
    assert.match(html, /data-diff-hunk-reject="1"/);
    assert.match(html, /接受此块/);
    assert.match(html, /撤销此块/);
    assert.match(html, /data-diff-comment-trigger="true"/);
  }

  const prompt = buildDiffReviewPrompt("src/app.ts", [
    {
      key: "0:new:2:1",
      hunkIndex: 0,
      side: "new",
      lineNo: 2,
      snippetLines: [" const a = 1;", "+const b = 3;", " export { a, b };"],
      comment: "请把变量 b 改回不可变配置",
    },
  ]);
  assert.match(prompt, /src\/app\.ts:L2/);
  assert.match(prompt, /请把变量 b 改回不可变配置/);
  assert.match(prompt, /\+const b = 3;/);
});
