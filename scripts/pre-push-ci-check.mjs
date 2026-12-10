#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const STEPS = [
  { name: "typecheck", cmd: ["npm", "run", "typecheck"] },
  { name: "check:version", cmd: ["npm", "run", "check:version"] },
  { name: "check:publication", cmd: ["npm", "run", "check:publication"] },
  { name: "check:enhancements-freeze", cmd: ["npm", "run", "check:enhancements-freeze"] },
  { name: "test:pw:check-manifest", cmd: ["npm", "run", "test:pw:check-manifest"] },
  { name: "python:scripts-unittest", cmd: ["python3", "-m", "unittest", "discover", "-s", "scripts", "-v"] },
  { name: "python:qa-runner", cmd: ["python3", "scripts/qa/test_runner.py"] },
  { name: "python:odoo-lock", cmd: ["python3", "bin/odoo-addon-lock.test.py", "-v"] },
  { name: "python:odoo-guards", cmd: ["python3", "bin/odoo-lan-controller-guards.test.py", "-v"] },
  ...[13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29].map((n) => ({
    name: `test:v1${n}`,
    cmd: ["npm", "run", `test:v1${n}`],
  })),
  { name: "test:contracts", cmd: ["npm", "run", "test:contracts"] },
  { name: "build", cmd: ["npm", "run", "build"] },
  { name: "bench:v113", cmd: ["npm", "run", "bench:v113"] },
  { name: "qa:release", cmd: ["npm", "run", "qa:release"] },
  ...[10, 11, 12, 13, 14, 16, 17, 18, 19, 20].map((n) => ({
    name: `test:e2e:v1${n}`,
    cmd: ["npm", "run", `test:e2e:v1${n}`],
  })),
  { name: "test:contracts:browser", cmd: ["npm", "run", "test:contracts:browser"] },
  { name: "test:pw:core", cmd: ["npm", "run", "test:pw:core"] },
];

const startedAt = Date.now();
const summary = [];

for (const step of STEPS) {
  const stepStart = Date.now();
  process.stdout.write(`\n[check:ci-parity] >>> ${step.name}: ${step.cmd.join(" ")}\n`);
  const res = spawnSync(step.cmd[0], step.cmd.slice(1), {
    cwd: rootDir,
    stdio: "inherit",
    env: { ...process.env, PI_WEB_DISABLE_FEISHU_NOTIFICATIONS: "1" },
  });
  const sec = ((Date.now() - stepStart) / 1000).toFixed(2);
  if (res.status !== 0) {
    console.error(`\n[check:ci-parity] FAIL ${step.name} after ${sec}s (exit=${res.status ?? 1})`);
    process.exit(res.status ?? 1);
  }
  summary.push({ step: step.name, sec });
  console.log(`[check:ci-parity] PASS ${step.name} (${sec}s)`);
}

const totalSec = ((Date.now() - startedAt) / 1000).toFixed(2);
console.log(`\n[check:ci-parity] ALL ${summary.length} STEPS PASSED in ${totalSec}s`);
