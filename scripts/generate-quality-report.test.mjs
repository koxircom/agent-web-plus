import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  COVERAGE_KEYS,
  LOCAL_CANDIDATE_CI_URL,
  generateQualityReport,
} from "./generate-quality-report.mjs";

function sha256(textOrBuffer) {
  return createHash("sha256").update(textOrBuffer).digest("hex");
}

function git(cwd, ...args) {
  const res = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(res.status, 0, `git ${args.join(" ")} failed: ${res.stderr}`);
  return (res.stdout || "").trim();
}

test("generateQualityReport collects clean git SHA, ignores symlink node_modules, hashes lockfile/artifacts, and records evidenceType + coverageMap", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "awp-qreport-"));
  const repo = path.join(base, "repo");
  const externalModules = path.join(base, "external-node-modules");
  const outPath = path.join(base, "QUALITY-REPORT.json");
  const logsDir = path.join(base, "logs");
  const artifactPath = path.join(base, "awp-v1.13.0.tgz");

  const savedGhEnv = {
    GITHUB_SERVER_URL: process.env.GITHUB_SERVER_URL,
    GITHUB_REPOSITORY: process.env.GITHUB_REPOSITORY,
    GITHUB_RUN_ID: process.env.GITHUB_RUN_ID,
  };
  delete process.env.GITHUB_SERVER_URL;
  delete process.env.GITHUB_REPOSITORY;
  delete process.env.GITHUB_RUN_ID;

  t.after(async () => {
    for (const [key, val] of Object.entries(savedGhEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
    await rm(base, { recursive: true, force: true });
  });

  await mkdir(repo, { recursive: true });
  await mkdir(externalModules, { recursive: true });
  await mkdir(path.join(repo, ".next"), { recursive: true });

  const lockContent = '{"name":"test-awp","lockfileVersion":3}\n';
  await writeFile(path.join(repo, "package-lock.json"), lockContent, "utf8");
  await writeFile(path.join(repo, "README.md"), "# test\n", "utf8");
  await writeFile(path.join(repo, ".gitignore"), ".next/\n", "utf8");
  await writeFile(path.join(repo, ".next", "BUILD_ID"), "build-abc-123\n", "utf8");
  await writeFile(artifactPath, "tarball-bytes-sample", "utf8");

  git(repo, "init");
  git(repo, "config", "user.email", "ci@example.invalid");
  git(repo, "config", "user.name", "CI Bot");
  git(repo, "add", "package-lock.json", "README.md", ".gitignore");
  git(repo, "commit", "-m", "init");
  const headSha = git(repo, "rev-parse", "HEAD");

  // Symlinked node_modules (like swarm worktrees) must NOT mark repo dirty
  await symlink(externalModules, path.join(repo, "node_modules"));

  const { report } = generateQualityReport({
    root: repo,
    outPath,
    logsDir,
    artifacts: [artifactPath],
    checks: [
      {
        name: "T4:policy-static",
        evidenceType: "static_audit",
        command: [process.execPath, "-e", "console.log('static ok')"],
      },
      {
        name: "T6:unit-synth",
        evidenceType: "synthetic_test",
        command: [process.execPath, "-e", "console.log('synth ok')"],
      },
      {
        name: "T1:real-integration",
        evidenceType: "real_process_integration",
        command: [process.execPath, "-e", "console.log('int ok')"],
      },
      {
        name: "V1:browser-e2e",
        evidenceType: "browser_e2e",
        command: [process.execPath, "-e", "console.log('e2e ok')"],
      },
    ],
  });

  assert.equal(report.sourceSha, headSha);
  assert.equal(report.dirty, false);
  assert.equal(report.packageLockSha256, sha256(lockContent));
  assert.equal(report.nodeVersion, process.version);
  assert.equal(report.platform, process.platform);
  assert.equal(report.buildId, "build-abc-123");
  assert.equal(report.ciRunUrl, LOCAL_CANDIDATE_CI_URL);
  assert.deepEqual(report.remainingIssues, []);
  assert.deepEqual(report.artifacts, [
    {
      name: "awp-v1.13.0.tgz",
      sha256: sha256("tarball-bytes-sample"),
      size: Buffer.byteLength("tarball-bytes-sample"),
    },
  ]);

  assert.equal(report.checks.length, 4);
  assert.deepEqual(
    report.checks.map((c) => c.evidenceType),
    ["static_audit", "synthetic_test", "real_process_integration", "browser_e2e"],
  );
  for (const check of report.checks) {
    assert.equal(check.status, "passed");
    assert.equal(check.exitCode, 0);
    assert.ok(check.logPath);
  }

  for (const key of COVERAGE_KEYS) {
    assert.ok(key in report.coverageMap, `missing coverageMap key ${key}`);
  }
  assert.equal(report.coverageMap.T4.status, "passed");
  assert.equal(report.coverageMap.T6.status, "passed");
  assert.equal(report.coverageMap.T1.status, "passed");
  assert.equal(report.coverageMap.V1.status, "passed");
  assert.equal(report.coverageMap.T2.status, "not_run");

  const written = JSON.parse(await readFile(outPath, "utf8"));
  assert.equal(written.sourceSha, headSha);

  // Modifying a tracked file marks dirty: true
  await writeFile(path.join(repo, "README.md"), "# modified\n", "utf8");
  const dirtyReport = generateQualityReport({
    root: repo,
    outPath,
    logsDir,
    checks: [
      {
        name: "failing-check",
        evidenceType: "synthetic_test",
        command: [process.execPath, "-e", "process.exit(3)"],
      },
    ],
  }).report;
  assert.equal(dirtyReport.dirty, true);
  assert.equal(dirtyReport.checks[0].status, "failed");
  assert.equal(dirtyReport.checks[0].exitCode, 3);
  assert.ok(dirtyReport.remainingIssues.includes("check_not_passed:failing-check:failed"));
});

test("generate-quality-report CLI exits non-zero when a check fails", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "awp-qreport-cli-"));
  const outPath = path.join(base, "QUALITY-REPORT.json");
  t.after(async () => {
    await rm(base, { recursive: true, force: true });
  });

  const res = spawnSync(
    process.execPath,
    [
      path.resolve("scripts/generate-quality-report.mjs"),
      "--root",
      process.cwd(),
      "--out",
      outPath,
      "--logs-dir",
      path.join(base, "logs"),
      "--check",
      `fail-probe::synthetic_test::${process.execPath} -e "process.exit(2)"`,
    ],
    { encoding: "utf8" },
  );
  assert.equal(res.status, 1);
  const report = JSON.parse(await readFile(outPath, "utf8"));
  assert.equal(report.checks[0].status, "failed");
  assert.equal(report.checks[0].exitCode, 2);
});

test("scripts/qa/run.py invalidates fingerprint on node version, package-lock.json, and enforces --no-resume", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "awp-qa-fp-"));
  const repo = path.join(base, "repo");
  const qaDir = path.join(repo, "scripts", "qa");
  const binDir = path.join(base, "bin");
  const outDir = path.join(base, "out");
  const counterFile = path.join(base, "runs.txt");

  t.after(async () => {
    await rm(base, { recursive: true, force: true });
  });

  await mkdir(qaDir, { recursive: true });
  await mkdir(binDir, { recursive: true });
  await mkdir(path.join(repo, "node_modules", "next"), { recursive: true });
  await mkdir(path.join(repo, "tests"), { recursive: true });

  const runnerSrc = await readFile(path.resolve("scripts/qa/run.py"), "utf8");
  await writeFile(path.join(qaDir, "run.py"), runnerSrc, "utf8");
  await writeFile(path.join(repo, "package.json"), '{"name":"qa-fp","version":"1.0.0"}\n', "utf8");
  await writeFile(path.join(repo, "package-lock.json"), '{"lockfileVersion":3,"v":1}\n', "utf8");
  await writeFile(path.join(repo, "node_modules", "next", "package.json"), '{"name":"next","version":"16.0.0"}\n', "utf8");
  await writeFile(path.join(repo, "tests", "smoke.mjs"), "console.log('ok')\n", "utf8");

  const nodeShim = path.join(binDir, "node");
  await writeFile(
    nodeShim,
    `#!/usr/bin/env python3
import os, sys
if sys.argv[1:] == ["--version"]:
    print(os.environ.get("FAKE_NODE_VERSION", "v22.23.4"))
    raise SystemExit(0)
with open(${JSON.stringify(counterFile)}, "a", encoding="utf-8") as f:
    f.write("run\\n")
print("ok")
`,
    { mode: 0o755 },
  );

  // Manifest intentionally omits package-lock.json from fingerprint.paths to verify sdk_versions/build_fingerprint hashes it directly
  const manifest = {
    schema: 1,
    runnerVersion: "1",
    runtime: { requiredPackages: ["next"] },
    fingerprint: {
      paths: ["tests", "package.json"],
      excludeDirs: ["node_modules"],
      excludeFilePatterns: [],
    },
    suites: {
      focused: {
        shards: [
          {
            name: "smoke",
            command: [nodeShim, "tests/smoke.mjs"],
            files: ["tests/smoke.mjs"],
            timeoutSeconds: 10,
          },
        ],
      },
    },
  };
  await writeFile(path.join(qaDir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");

  const envBase = { ...process.env, PATH: `${binDir}:${process.env.PATH || ""}` };
  const runQa = (extraArgs, envExtra = {}) =>
    spawnSync("python3", [path.join(qaDir, "run.py"), "--suite", "focused", "--output-dir", outDir, ...extraArgs], {
      cwd: repo,
      env: { ...envBase, ...envExtra },
      encoding: "utf8",
    });

  // Run 1: initial
  const r1 = runQa([]);
  assert.equal(r1.status, 0, r1.stderr);
  const state1 = JSON.parse(await readFile(path.join(outDir, "latest.json"), "utf8"));
  assert.equal(state1.fingerprintDetails.platform, process.platform);
  assert.equal(state1.fingerprintDetails.nodeVersion, "v22.23.4");
  assert.equal(state1.fingerprintDetails.runnerVersion, "1");
  assert.ok(state1.fingerprintDetails.packageLockSha256);

  // Run 2: --resume reuses
  const r2 = runQa(["--resume"]);
  assert.equal(r2.status, 0, r2.stderr);
  assert.equal((await readFile(counterFile, "utf8")).trim().split("\n").length, 1);

  // Run 3: --resume --no-resume forces rerun
  const r3 = runQa(["--resume", "--no-resume"]);
  assert.equal(r3.status, 0, r3.stderr);
  assert.equal((await readFile(counterFile, "utf8")).trim().split("\n").length, 2);

  // Run 4: changing package-lock.json invalidates fingerprint even with --resume
  await writeFile(path.join(repo, "package-lock.json"), '{"lockfileVersion":3,"v":2}\n', "utf8");
  const r4 = runQa(["--resume"]);
  assert.equal(r4.status, 0, r4.stderr);
  assert.equal((await readFile(counterFile, "utf8")).trim().split("\n").length, 3);

  // Run 5: changing node --version invalidates fingerprint even with --resume
  const r5 = runQa(["--resume"], { FAKE_NODE_VERSION: "v24.0.0" });
  assert.equal(r5.status, 0, r5.stderr);
  assert.equal((await readFile(counterFile, "utf8")).trim().split("\n").length, 4);
});
