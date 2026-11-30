#!/usr/bin/env node
/**
 * Generate an auditable, non-tarball QUALITY-REPORT.json summarizing source SHA,
 * workspace cleanliness, runtime/lockfile fingerprints, build ID, release assets,
 * verification checks (with explicit evidenceType), T1-T6/V1-V2 coverageMap,
 * CI run provenance, and remaining issues.
 */

import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const VALID_EVIDENCE_TYPES = new Set([
  "static_audit",
  "synthetic_test",
  "real_process_integration",
  "browser_e2e",
]);

export const COVERAGE_KEYS = ["T1", "T2", "T3", "T4", "T5", "T6", "V1", "V2"];

export const LOCAL_CANDIDATE_CI_URL = "local-candidate: not pushed or executed on remote CI";

export function sha256File(filePath) {
  const hash = createHash("sha256");
  hash.update(readFileSync(filePath));
  return hash.digest("hex");
}

function writeAtomicJson(filePath, data) {
  const resolved = path.resolve(filePath);
  const dir = path.dirname(resolved);
  mkdirSync(dir, { recursive: true });
  const tempPath = path.join(dir, `.${path.basename(resolved)}-${randomUUID()}.tmp`);
  const payload = `${JSON.stringify(data, null, 2)}\n`;
  try {
    writeFileSync(tempPath, payload, { encoding: "utf8", mode: 0o600, flush: true });
    renameSync(tempPath, resolved);
  } catch (error) {
    try {
      unlinkSync(tempPath);
    } catch {
      // Ignore cleanup error
    }
    throw error;
  }
}

function isSymlinkNodeModules(root) {
  try {
    return lstatSync(path.join(root, "node_modules")).isSymbolicLink();
  } catch {
    return false;
  }
}

export function collectGitState(root) {
  const resolvedRoot = path.resolve(root);
  const headRes = spawnSync("git", ["rev-parse", "HEAD"], {
    cwd: resolvedRoot,
    encoding: "utf8",
    shell: false,
  });
  const sourceSha =
    headRes.status === 0 && /^[0-9a-f]{40}$/.test((headRes.stdout || "").trim())
      ? headRes.stdout.trim()
      : null;

  const statusRes = spawnSync("git", ["status", "--porcelain"], {
    cwd: resolvedRoot,
    encoding: "utf8",
    shell: false,
  });
  if (statusRes.status !== 0) {
    return { sourceSha, dirty: true, dirtyEntries: ["git_status_unavailable"] };
  }

  const symlinkNodeModules = isSymlinkNodeModules(resolvedRoot);
  const dirtyEntries = [];
  for (const rawLine of (statusRes.stdout || "").split(/\r?\n/)) {
    if (!rawLine) continue;
    const entryPath = rawLine.slice(3).trim();
    if (
      symlinkNodeModules &&
      rawLine.startsWith("?? ") &&
      (entryPath === "node_modules" || entryPath === "node_modules/")
    ) {
      continue;
    }
    dirtyEntries.push(rawLine);
  }
  return {
    sourceSha,
    dirty: dirtyEntries.length > 0,
    dirtyEntries,
  };
}

export function collectEnvironmentMetadata(root) {
  const resolvedRoot = path.resolve(root);
  const lockPath = path.join(resolvedRoot, "package-lock.json");
  const buildIdPath = path.join(resolvedRoot, ".next", "BUILD_ID");

  let packageLockSha256 = null;
  if (existsSync(lockPath)) {
    const st = lstatSync(lockPath);
    if (!st.isSymbolicLink() && st.isFile()) {
      packageLockSha256 = sha256File(lockPath);
    }
  }

  let buildId = null;
  if (existsSync(buildIdPath)) {
    const st = lstatSync(buildIdPath);
    if (!st.isSymbolicLink() && st.isFile()) {
      buildId = readFileSync(buildIdPath, "utf8").trim() || null;
    }
  }

  return {
    packageLockSha256,
    nodeVersion: process.version,
    platform: process.platform,
    buildId,
  };
}

export function collectArtifacts(artifactPaths) {
  const artifacts = [];
  for (const rawPath of artifactPaths || []) {
    const resolved = path.resolve(rawPath);
    const st = lstatSync(resolved);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new Error(`Artifact must be a regular non-symlink file: ${rawPath}`);
    }
    artifacts.push({
      name: path.basename(resolved),
      sha256: sha256File(resolved),
      size: statSync(resolved).size,
    });
  }
  return artifacts;
}

export function inferEvidenceType(name, command = "") {
  const target = `${name} ${command}`.toLowerCase();
  if (
    target.includes("e2e") ||
    target.includes("playwright") ||
    target.includes(".pw.") ||
    target.includes("bench:v113") ||
    target.includes("bench-v113")
  ) {
    return "browser_e2e";
  }
  if (
    target.includes("integration") ||
    target.includes("qa:release") ||
    target.includes("release-gate") ||
    target.includes("real_process")
  ) {
    return "real_process_integration";
  }
  if (
    target.includes("typecheck") ||
    target.includes("lint") ||
    target.includes("check:") ||
    target.includes("check-") ||
    target.includes("publication") ||
    target.includes("freeze") ||
    target.includes("version") ||
    target.includes("static")
  ) {
    return "static_audit";
  }
  return "synthetic_test";
}

function sanitizeLogFileName(name) {
  return String(name || "check")
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "") || "check";
}

export function executeCheckCommand(check, { root, logsDir }) {
  const name = String(check.name || "").trim();
  if (!name) {
    throw new Error("Check entry requires a non-empty name");
  }
  const commandText = Array.isArray(check.command)
    ? check.command.join(" ")
    : String(check.command || "").trim();
  if (!commandText) {
    throw new Error(`Check "${name}" requires a non-empty command`);
  }
  const evidenceType = check.evidenceType || inferEvidenceType(name, commandText);
  if (!VALID_EVIDENCE_TYPES.has(evidenceType)) {
    throw new Error(`Invalid evidenceType "${evidenceType}" for check "${name}"`);
  }

  mkdirSync(logsDir, { recursive: true });
  const logFile = path.join(logsDir, `${sanitizeLogFileName(name)}.log`);
  const cwd = check.cwd ? path.resolve(root, check.cwd) : path.resolve(root);

  const startedAt = new Date().toISOString();
  const result = Array.isArray(check.command)
    ? spawnSync(check.command[0], check.command.slice(1), {
        cwd,
        encoding: "utf8",
        shell: false,
        env: { ...process.env, ...(check.env || {}) },
      })
    : spawnSync(commandText, {
        cwd,
        encoding: "utf8",
        shell: true,
        env: { ...process.env, ...(check.env || {}) },
      });

  const exitCode = result.status === null ? 1 : result.status;
  const status = result.error || exitCode !== 0 ? "failed" : "passed";
  const logBody = [
    `# check: ${name}`,
    `# command: ${commandText}`,
    `# startedAt: ${startedAt}`,
    `# exitCode: ${exitCode}`,
    result.error ? `# error: ${result.error.message}` : "",
    "",
    result.stdout || "",
    result.stderr || "",
  ]
    .filter((line) => line !== undefined)
    .join("\n");
  writeFileSync(logFile, logBody, { encoding: "utf8" });

  const relLogPath = path.relative(path.resolve(root), logFile).split(path.sep).join("/");
  return {
    name,
    command: commandText,
    status,
    exitCode,
    logPath: relLogPath.startsWith("..") ? path.basename(logFile) : relLogPath,
    evidenceType,
  };
}

export function normalizeProvidedCheck(check) {
  const name = String(check.name || "").trim();
  if (!name) {
    throw new Error("Check entry requires a non-empty name");
  }
  const command = Array.isArray(check.command)
    ? check.command.join(" ")
    : String(check.command || "");
  const evidenceType = check.evidenceType || inferEvidenceType(name, command);
  if (!VALID_EVIDENCE_TYPES.has(evidenceType)) {
    throw new Error(`Invalid evidenceType "${evidenceType}" for check "${name}"`);
  }
  const status = String(check.status || "not_run");
  const exitCode = check.exitCode ?? (status === "passed" ? 0 : 1);
  return {
    name,
    command,
    status,
    exitCode,
    logPath: typeof check.logPath === "string" ? check.logPath : null,
    evidenceType,
  };
}

export function loadQaStateChecks(qaStatePath) {
  const resolved = path.resolve(qaStatePath);
  const parsed = JSON.parse(readFileSync(resolved, "utf8"));
  if (!parsed || !Array.isArray(parsed.shards)) {
    throw new Error(`Invalid QA state JSON: ${qaStatePath}`);
  }
  return parsed.shards.map((shard) => {
    const name = String(shard.name || "");
    const cmd = Array.isArray(shard.command) ? shard.command.join(" ") : String(shard.command || `qa:${name}`);
    return {
      name: `qa:${name}`,
      command: cmd,
      status: String(shard.status || "not_run"),
      exitCode: shard.exitCode ?? (shard.status === "passed" ? 0 : 1),
      logPath: typeof shard.logPath === "string" ? shard.logPath : null,
      evidenceType: inferEvidenceType(name, cmd),
    };
  });
}

export function buildCoverageMap(checks, overrides = {}) {
  const map = {};
  for (const key of COVERAGE_KEYS) {
    const override = overrides?.[key];
    if (override && typeof override === "object") {
      const linked = Array.isArray(override.checks) ? override.checks : [];
      const matched = checks.filter((c) => linked.includes(c.name));
      const derivedStatus =
        typeof override.status === "string"
          ? override.status
          : matched.length === 0
            ? "not_run"
            : matched.every((c) => c.status === "passed")
              ? "passed"
              : "failed";
      map[key] = {
        status: derivedStatus,
        checks: linked,
        evidenceTypes: [...new Set(matched.map((c) => c.evidenceType))],
        ...(typeof override.notes === "string" ? { notes: override.notes } : {}),
      };
      continue;
    }

    const lowerKey = key.toLowerCase();
    const matched = checks.filter(
      (c) =>
        (Array.isArray(c.coverage) && c.coverage.includes(key)) ||
        c.name.toLowerCase().includes(lowerKey),
    );
    map[key] = {
      status:
        matched.length === 0
          ? "not_run"
          : matched.every((c) => c.status === "passed")
            ? "passed"
            : "failed",
      checks: matched.map((c) => c.name),
      evidenceTypes: [...new Set(matched.map((c) => c.evidenceType))],
    };
  }
  return map;
}

export function resolveCiRunUrl(explicitUrl) {
  if (typeof explicitUrl === "string" && explicitUrl.trim()) {
    return explicitUrl.trim();
  }
  const server = process.env.GITHUB_SERVER_URL?.trim();
  const repo = process.env.GITHUB_REPOSITORY?.trim();
  const runId = process.env.GITHUB_RUN_ID?.trim();
  if (server && repo && runId) {
    return `${server}/${repo}/actions/runs/${runId}`;
  }
  return LOCAL_CANDIDATE_CI_URL;
}

export function generateQualityReport(options = {}) {
  const root = path.resolve(options.root || process.cwd());
  const outPath = path.resolve(options.outPath || path.join(root, "QUALITY-REPORT.json"));
  const logsDir = path.resolve(
    options.logsDir || path.join(root, ".quality-runs", "quality-report-logs"),
  );

  // Collect git state BEFORE writing outPath so creating the report never self-dirties the repo.
  const gitState = collectGitState(root);
  const envMeta = collectEnvironmentMetadata(root);
  const artifacts = collectArtifacts(options.artifacts || []);

  const checks = [];
  for (const spec of options.checks || []) {
    if (spec && typeof spec.status === "string" && spec.run !== true) {
      checks.push(normalizeProvidedCheck(spec));
    } else {
      checks.push(executeCheckCommand(spec, { root, logsDir }));
    }
  }
  if (options.qaStatePath) {
    checks.push(...loadQaStateChecks(options.qaStatePath));
  }

  const coverageMap = buildCoverageMap(checks, options.coverageMap || {});
  const remainingIssues = [
    ...(Array.isArray(options.remainingIssues) ? options.remainingIssues : []),
    ...checks
      .filter((c) => c.status !== "passed")
      .map((c) => `check_not_passed:${c.name}:${c.status}`),
  ];

  const report = {
    schema: 1,
    generatedAt: new Date().toISOString(),
    sourceSha: gitState.sourceSha,
    dirty: gitState.dirty,
    packageLockSha256: envMeta.packageLockSha256,
    nodeVersion: envMeta.nodeVersion,
    platform: envMeta.platform,
    buildId: envMeta.buildId,
    artifacts,
    checks,
    coverageMap,
    ciRunUrl: resolveCiRunUrl(options.ciRunUrl),
    remainingIssues,
  };

  if (options.write !== false) {
    writeAtomicJson(outPath, report);
  }

  return { report, outPath };
}

function parseCheckFlag(raw) {
  const first = raw.indexOf("::");
  const second = first === -1 ? -1 : raw.indexOf("::", first + 2);
  if (first === -1 || second === -1) {
    throw new Error(`--check must use "<name>::<evidenceType>::<command>" format: ${raw}`);
  }
  return {
    name: raw.slice(0, first).trim(),
    evidenceType: raw.slice(first + 2, second).trim(),
    command: raw.slice(second + 2).trim(),
  };
}

function parseCliArgs(argv) {
  const opts = {
    root: process.cwd(),
    outPath: null,
    logsDir: null,
    artifacts: [],
    checks: [],
    qaStatePath: null,
    ciRunUrl: null,
    remainingIssues: [],
    allowFailed: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      i += 1;
      if (i >= argv.length) throw new Error(`Missing value for ${arg}`);
      return argv[i];
    };
    if (arg === "--root") opts.root = next();
    else if (arg === "--out") opts.outPath = next();
    else if (arg === "--logs-dir") opts.logsDir = next();
    else if (arg === "--artifact") opts.artifacts.push(next());
    else if (arg === "--check") opts.checks.push(parseCheckFlag(next()));
    else if (arg === "--checks-file") {
      const loaded = JSON.parse(readFileSync(path.resolve(next()), "utf8"));
      if (!Array.isArray(loaded)) throw new Error("--checks-file must contain a JSON array");
      opts.checks.push(...loaded);
    } else if (arg === "--qa-state") opts.qaStatePath = next();
    else if (arg === "--ci-run-url") opts.ciRunUrl = next();
    else if (arg === "--remaining-issue") opts.remainingIssues.push(next());
    else if (arg === "--allow-failed") opts.allowFailed = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    const { report, outPath } = generateQualityReport(opts);
    const hasFailures = report.checks.some((c) => c.status !== "passed");
    console.log(
      JSON.stringify(
        {
          outPath,
          sourceSha: report.sourceSha,
          dirty: report.dirty,
          checksTotal: report.checks.length,
          checksPassed: report.checks.filter((c) => c.status === "passed").length,
          artifactsCount: report.artifacts.length,
          ciRunUrl: report.ciRunUrl,
          remainingIssues: report.remainingIssues,
        },
        null,
        2,
      ),
    );
    process.exit(hasFailures && !opts.allowFailed ? 1 : 0);
  } catch (error) {
    console.error(`generate-quality-report error: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
}
