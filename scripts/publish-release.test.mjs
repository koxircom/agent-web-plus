import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const TARGET_SHA = "a".repeat(40);
const PUBLISH_SCRIPT = path.resolve("scripts/publish-release.py");

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function createValidTgz(targetPath, memberName = "package/main.js", content = 'console.log("ready");\n') {
  const py = `
import io, tarfile
from pathlib import Path
data = ${JSON.stringify(content)}.encode('utf-8')
with tarfile.open(${JSON.stringify(targetPath)}, 'w:gz') as archive:
    info = tarfile.TarInfo(${JSON.stringify(memberName)})
    info.size = len(data)
    archive.addfile(info, io.BytesIO(data))
`;
  const res = spawnSync("python3", ["-c", py], { encoding: "utf8" });
  assert.equal(res.status, 0, res.stderr);
}

function makeValidReport(assetPath, assetBytes, overrides = {}) {
  return {
    schema: 1,
    sourceSha: TARGET_SHA,
    dirty: false,
    packageLockSha256: "b".repeat(64),
    nodeVersion: process.version,
    platform: process.platform,
    buildId: "test-build",
    artifacts: [
      {
        name: path.basename(assetPath),
        sha256: sha256(assetBytes),
        size: assetBytes.length,
      },
    ],
    checks: [
      {
        name: "typecheck",
        command: "npm run typecheck",
        status: "passed",
        exitCode: 0,
        logPath: "logs/typecheck.log",
        evidenceType: "static_audit",
      },
      {
        name: "test:v113",
        command: "npm run test:v113",
        status: "passed",
        exitCode: 0,
        logPath: "logs/test-v113.log",
        evidenceType: "synthetic_test",
      },
    ],
    coverageMap: { T4: { status: "passed" }, T6: { status: "passed" } },
    ciRunUrl: "local-candidate: not pushed or executed on remote CI",
    remainingIssues: [],
    ...overrides,
  };
}

function runPublishCli(args) {
  return spawnSync("python3", [PUBLISH_SCRIPT, ...args], {
    encoding: "utf8",
  });
}

test("publish-release.py --apply requires --quality-report and rejects missing/stale/dirty/failed/tampered reports", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "awp-pub-gate-"));
  const root = path.join(base, "repo");
  const assetPath = path.join(base, "agent-web-plus-1.13.0.tgz");
  const notesPath = path.join(base, "notes.md");
  const reportPath = path.join(base, "QUALITY-REPORT.json");

  t.after(async () => {
    await rm(base, { recursive: true, force: true });
  });

  await mkdir(root, { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ version: "1.13.0" }), "utf8");
  createValidTgz(assetPath);
  const assetBytes = await readFile(assetPath);
  await writeFile(notesPath, "发布说明：v1.13.0 稳定版。\n", "utf8");

  const baseArgs = [
    "--root",
    root,
    "--tag",
    "v1.13.0",
    "--target",
    TARGET_SHA,
    "--asset",
    assetPath,
    "--notes-file",
    notesPath,
  ];

  // 1. --apply without --quality-report must fail non-zero before touching GitHub
  const missingFlag = runPublishCli([...baseArgs, "--apply"]);
  assert.notEqual(missingFlag.status, 0);
  const missingFlagReceipt = JSON.parse(missingFlag.stdout);
  assert.equal(missingFlagReceipt.status, "failed");
  assert.match(missingFlagReceipt.error, /--quality-report/);

  // 2. Preflight with non-existent --quality-report file must fail non-zero
  const missingFile = runPublishCli([...baseArgs, "--quality-report", path.join(base, "nope.json")]);
  assert.notEqual(missingFile.status, 0);
  assert.match(JSON.parse(missingFile.stdout).error, /不存在/);

  // 3. Preflight with dirty: true must fail non-zero
  await writeFile(reportPath, JSON.stringify(makeValidReport(assetPath, assetBytes, { dirty: true })), "utf8");
  const dirtyRes = runPublishCli([...baseArgs, "--quality-report", reportPath]);
  assert.notEqual(dirtyRes.status, 0);
  assert.match(JSON.parse(dirtyRes.stdout).error, /未提交改动/);

  // 4. Preflight with stale sourceSha must fail non-zero
  await writeFile(reportPath, JSON.stringify(makeValidReport(assetPath, assetBytes, { sourceSha: "b".repeat(40) })), "utf8");
  const staleRes = runPublishCli([...baseArgs, "--quality-report", reportPath]);
  assert.notEqual(staleRes.status, 0);
  assert.match(JSON.parse(staleRes.stdout).error, /sourceSha/);

  // 5. Preflight with failed, skipped, or not_run check must fail non-zero
  for (const badStatus of ["failed", "skipped", "not_run"]) {
    const badReport = makeValidReport(assetPath, assetBytes, {
      checks: [
        { name: "typecheck", status: "passed", exitCode: 0 },
        { name: "e2e", status: badStatus, exitCode: badStatus === "failed" ? 1 : null },
      ],
    });
    await writeFile(reportPath, JSON.stringify(badReport), "utf8");
    const checkRes = runPublishCli([...baseArgs, "--quality-report", reportPath]);
    assert.notEqual(checkRes.status, 0, badStatus);
    assert.match(JSON.parse(checkRes.stdout).error, /未通过的检查项/);
  }

  // 6. Preflight with tampered asset SHA256 mismatch must fail non-zero
  await writeFile(reportPath, JSON.stringify(makeValidReport(assetPath, assetBytes)), "utf8");
  createValidTgz(assetPath, "package/main.js", 'console.log("tampered");\n');
  const tamperedRes = runPublishCli([...baseArgs, "--quality-report", reportPath]);
  assert.notEqual(tamperedRes.status, 0);
  assert.match(JSON.parse(tamperedRes.stdout).error, /SHA256/);
});

test("publish-release.py validate_quality_report and mocked publish succeed only with matching clean quality report", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "awp-pub-ok-"));
  const root = path.join(base, "repo");
  const assetPath = path.join(base, "agent-web-plus-1.13.0.tgz");
  const notesPath = path.join(base, "notes.md");
  const reportPath = path.join(base, "QUALITY-REPORT.json");

  t.after(async () => {
    await rm(base, { recursive: true, force: true });
  });

  await mkdir(root, { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ version: "1.13.0" }), "utf8");
  createValidTgz(assetPath);
  const assetBytes = await readFile(assetPath);
  await writeFile(notesPath, "发布说明：v1.13.0 验收通过。\n", "utf8");
  await writeFile(reportPath, JSON.stringify(makeValidReport(assetPath, assetBytes)), "utf8");

  const pyScript = `
import importlib.util, json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('publisher', ${JSON.stringify(PUBLISH_SCRIPT)})
pub = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pub)

args = SimpleNamespace(
    root=Path(${JSON.stringify(root)}),
    tag='v1.13.0',
    target=${JSON.stringify(TARGET_SHA)},
    asset=[Path(${JSON.stringify(assetPath)})],
    notes_file=Path(${JSON.stringify(notesPath)}),
    quality_report=Path(${JSON.stringify(reportPath)}),
    apply=False,
)
receipt = {}
with patch.object(pub, 'authentication', return_value={'account': 'koxircom'}), \\
     patch.object(pub, 'tag_commit', return_value=${JSON.stringify(TARGET_SHA)}), \\
     patch.object(pub, 'release_for_tag', return_value=None):
    pub.publish(args, receipt)
print(json.dumps(receipt))
`;
  const okRes = spawnSync("python3", ["-c", pyScript], { encoding: "utf8" });
  assert.equal(okRes.status, 0, okRes.stderr);
  const receipt = JSON.parse(okRes.stdout);
  assert.equal(receipt.status, "preflight-passed");
  assert.equal(receipt.qualityReport.sourceSha, TARGET_SHA);
  assert.equal(receipt.qualityReport.dirty, false);
  assert.deepEqual(receipt.qualityReport.verifiedAssets, ["agent-web-plus-1.13.0.tgz"]);
});

test("CI workflow and docs/ci/ci.yml.example stay synced and install Playwright Chromium per browser job", async () => {
  const workflow = await readFile(path.resolve(".github/workflows/ci.yml"), "utf8");
  const example = await readFile(path.resolve("docs/ci/ci.yml.example"), "utf8");
  assert.equal(workflow, example);
  assert.match(workflow, /name:\s*Bench v1\.13/);
  const installMatches = workflow.match(/npx playwright install --with-deps chromium/g) || [];
  assert.equal(installMatches.length, 2, "both build-and-release-gate and playwright-e2e must install Chromium");
});
