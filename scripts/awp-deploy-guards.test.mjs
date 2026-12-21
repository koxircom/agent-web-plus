import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import test from "node:test";

test("awp-checked-build.sh uses shared flock build mutex and tmpfs webpack cache", async () => {
  const src = await readFile(new URL("./awp-checked-build.sh", import.meta.url), "utf8");
  assert.match(src, /\.awp-build\.lock/);
  assert.match(src, /flock -n 9/);
  assert.match(src, /AWP_WEBPACK_CACHE_DIR=.*\/tmp\/awp-webpack-cache/);
  execFileSync("bash", ["-n", "scripts/awp-checked-build.sh"]);
});

test("deploy-synology-instance.sh enforces deploy lock, build lock check, idempotency, and deploy-pending cleanup", async () => {
  const src = await readFile(new URL("./deploy-synology-instance.sh", import.meta.url), "utf8");
  assert.match(src, /--expected-build-id/);
  assert.match(src, /--notice-seconds/);
  assert.match(src, /awp-deploy-\$\{PORT\}\.lock/);
  assert.match(src, /flock -s -n "\$SRC\/\.awp-build\.lock"/);
  assert.match(src, /DEPLOY_ALREADY_UP_TO_DATE/);
  assert.match(src, /deploy-pending\.json/);
  assert.match(src, /trap cleanup_deploy_pending EXIT/);
  execFileSync("sh", ["-n", "scripts/deploy-synology-instance.sh"]);
});

test("awp-idle-deploy.sh enforces single global watcher lock and idempotent exit", async () => {
  const src = await readFile(new URL("./awp-idle-deploy.sh", import.meta.url), "utf8");
  assert.match(src, /awp-idle-deploy-\$\{PORT\}\.lock/);
  assert.match(src, /flock -n 7/);
  assert.match(src, /alreadyDeployed/);
  execFileSync("bash", ["-n", "scripts/awp-idle-deploy.sh"]);
});

test("health route exposes read-only deployPending when state/deploy-pending.json is fresh", async () => {
  const src = await readFile(new URL("../app/api/health/route.ts", import.meta.url), "utf8");
  assert.match(src, /readDeployPending/);
  assert.match(src, /deploy-pending\.json/);
  assert.match(src, /deployPending \? \{ deployPending \} : \{\}/);
});
