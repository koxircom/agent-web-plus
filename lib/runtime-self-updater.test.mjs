import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd(), "server-only": "next/dist/compiled/server-only/empty.js" },
  moduleCache: false,
});

const progressTestAgentDir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-progress-agent-"));
process.env.PI_CODING_AGENT_DIR = progressTestAgentDir;
process.on("exit", () => {
  try {
    fs.rmSync(progressTestAgentDir, { recursive: true, force: true });
  } catch {
    // Ignore cleanup failure
  }
});

const {
  extractNpmPackageFromUrl,
  getRuntimeUpgradeProgress,
  inspectAwpRuntimeLayout,
  isTrustedGitHubReleaseAssetUrl,
  parseSha256Sums,
  resolveExecInvocation,
  startRuntimePackageUpgrade,
  upgradeAwpApplication,
  upgradePiSdkOrDurable,
} = await jiti.import("./runtime-self-updater.ts");

test("inspectAwpRuntimeLayout distinguishes packaged, git-source, and local-source installs", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "awp-layout-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  fs.writeFileSync(path.join(tmp, "package.json"), JSON.stringify({ version: "1.40.0" }), "utf8");

  const packaged = inspectAwpRuntimeLayout(tmp, {
    isSourceTree: false,
    hasGitRepo: false,
    hasNextBuild: true,
    packageWritable: true,
  });
  assert.equal(packaged.installMode, "packaged");
  assert.equal(packaged.appCanUpgrade, true);
  assert.equal(packaged.sdkCanUpgrade, false);

  // 打包发行版（如 Windows npm 全局安装）带有 node_modules 中的 Pi 核心依赖时允许原地升级 SDK
  fs.mkdirSync(path.join(tmp, "node_modules/@earendil-works/pi-coding-agent"), { recursive: true });
  fs.writeFileSync(
    path.join(tmp, "node_modules/@earendil-works/pi-coding-agent/package.json"),
    JSON.stringify({ version: "1.10.0" }),
    "utf8",
  );
  const packagedWithSdk = inspectAwpRuntimeLayout(tmp, {
    isSourceTree: false,
    hasGitRepo: false,
    hasNextBuild: true,
    packageWritable: true,
  });
  assert.equal(packagedWithSdk.installMode, "packaged");
  assert.equal(packagedWithSdk.sdkCanUpgrade, true);
  assert.equal(packagedWithSdk.sdkUpgradeBlockedReason, null);

  const gitSource = inspectAwpRuntimeLayout(tmp, {
    isSourceTree: true,
    hasGitRepo: true,
    hasNextBuild: true,
    packageWritable: true,
  });
  assert.equal(gitSource.installMode, "git-source");
  assert.equal(gitSource.appCanUpgrade, true);
  assert.equal(gitSource.sdkCanUpgrade, true);

  const localSource = inspectAwpRuntimeLayout(tmp, {
    isSourceTree: true,
    hasGitRepo: false,
    hasNextBuild: true,
    packageWritable: true,
  });
  assert.equal(localSource.installMode, "local-source");
  assert.equal(localSource.appCanUpgrade, true);
  assert.equal(localSource.sdkCanUpgrade, true);
});

test("parseSha256Sums and URL trust validation reject untrusted origins", () => {
  assert.equal(isTrustedGitHubReleaseAssetUrl("https://github.com/koxircom/agent-web-plus/releases/download/v1.0.0/a.tgz"), true);
  assert.equal(isTrustedGitHubReleaseAssetUrl("https://objects.githubusercontent.com/some/asset"), true);
  assert.equal(isTrustedGitHubReleaseAssetUrl("http://github.com/insecure.tgz"), false);
  assert.equal(isTrustedGitHubReleaseAssetUrl("https://evil.example.com/a.tgz"), false);

  const sum = "a".repeat(64);
  assert.equal(parseSha256Sums(`${sum}  agent-web-plus-1.2.3.tgz\n`, "agent-web-plus-1.2.3.tgz"), sum);
  assert.equal(parseSha256Sums(`${sum}  other.tgz\n`, "agent-web-plus-1.2.3.tgz"), null);
});

test("upgradeAwpApplication blocks local-source without .next and upgrades local-source or Windows packaged builds", async (t) => {
  const blockedDir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-local-blocked-"));
  const localDir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-local-upd-"));
  const pkgDir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-pack-upd-"));
  t.after(() => {
    fs.rmSync(blockedDir, { recursive: true, force: true });
    fs.rmSync(localDir, { recursive: true, force: true });
    fs.rmSync(pkgDir, { recursive: true, force: true });
  });

  const payload = Buffer.from("fake-tgz-bytes");
  const payloadHash = createHash("sha256").update(payload).digest("hex");
  const fetchImpl = async (url) => {
    const s = String(url);
    if (s.endsWith("/releases/latest")) {
      return new Response(null, {
        status: 302,
        headers: { Location: "https://github.com/koxircom/agent-web-plus/releases/tag/v1.37.2" },
      });
    }
    if (s.endsWith("/SHA256SUMS")) {
      return new Response(`${payloadHash}  agent-web-plus-1.37.2.tgz\n`, { status: 200 });
    }
    if (s.endsWith("/agent-web-plus-1.37.2.tgz")) {
      return new Response(payload, { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };
  const execImpl = async (cmd, args) => {
    if (cmd === "tar") {
      const extractIdx = args.indexOf("-C");
      const extractDir = args[extractIdx + 1];
      const outPkg = path.join(extractDir, "package");
      fs.mkdirSync(path.join(outPkg, ".next"), { recursive: true });
      fs.writeFileSync(path.join(outPkg, "package.json"), JSON.stringify({ version: "1.37.2" }), "utf8");
    }
    return { stdout: "", stderr: "" };
  };

  // local-source without .next remains blocked
  fs.mkdirSync(path.join(blockedDir, "app"), { recursive: true });
  fs.mkdirSync(path.join(blockedDir, "components"), { recursive: true });
  fs.writeFileSync(path.join(blockedDir, "tsconfig.json"), "{}", "utf8");
  fs.writeFileSync(path.join(blockedDir, "package.json"), JSON.stringify({ version: "1.36.0" }), "utf8");
  await assert.rejects(
    () =>
      upgradeAwpApplication({
        cwd: blockedDir,
        getRunningTasks: async () => 0,
        layoutOverrides: { isDocker: false, isSourceTree: true, hasGitRepo: false, hasNextBuild: false, packageWritable: true },
        fetchImpl,
      }),
    (err) => err?.status === 409,
  );

  // local-source with .next (Docker source deployments such as 30141/30142)
  fs.mkdirSync(path.join(localDir, "app"), { recursive: true });
  fs.mkdirSync(path.join(localDir, "components"), { recursive: true });
  fs.mkdirSync(path.join(localDir, ".next"), { recursive: true });
  fs.writeFileSync(path.join(localDir, "tsconfig.json"), "{}", "utf8");
  fs.writeFileSync(path.join(localDir, "package.json"), JSON.stringify({ version: "1.36.0" }), "utf8");
  let localRestarted = false;
  const localResult = await upgradeAwpApplication({
    cwd: localDir,
    getRunningTasks: async () => 0,
    layoutOverrides: { isDocker: true, isSourceTree: true, hasGitRepo: false, hasNextBuild: true, packageWritable: true },
    scheduleRestart: () => {
      localRestarted = true;
    },
    fetchImpl,
    execImpl,
  });
  assert.equal(localResult.installMode, "local-source");
  assert.equal(localResult.upgraded, true);
  assert.equal(localResult.currentVersion, "1.37.2");
  assert.equal(localResult.restarting, true);
  assert.equal(localRestarted, true);
  assert.equal(fs.existsSync(path.join(localDir, "app")), true);
  assert.equal(fs.existsSync(path.join(localDir, "components")), true);

  // packaged layout on Windows triggers the detached restart helper
  fs.mkdirSync(path.join(pkgDir, ".next"), { recursive: true });
  fs.writeFileSync(path.join(pkgDir, "package.json"), JSON.stringify({ version: "1.36.0" }), "utf8");
  let winRestartCwd = null;
  const winResult = await upgradeAwpApplication({
    cwd: pkgDir,
    platform: "win32",
    getRunningTasks: async () => 0,
    layoutOverrides: { isDocker: false, isSourceTree: false, hasGitRepo: false, hasNextBuild: true, packageWritable: true },
    scheduleWindowsRestart: (dir) => {
      winRestartCwd = dir;
    },
    fetchImpl,
    execImpl,
  });
  assert.equal(winResult.upgraded, true);
  assert.equal(winResult.currentVersion, "1.37.2");
  assert.equal(winResult.restarting, true);
  assert.equal(winResult.restartRequired, false);
  assert.equal(winRestartCwd, pkgDir);

  // packaged layout on non-Docker/non-Windows still asks for a manual restart
  const manualDir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-pack-manual-"));
  t.after(() => fs.rmSync(manualDir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(manualDir, ".next"), { recursive: true });
  fs.writeFileSync(path.join(manualDir, "package.json"), JSON.stringify({ version: "1.36.0" }), "utf8");
  const manualResult = await upgradeAwpApplication({
    cwd: manualDir,
    platform: "darwin",
    getRunningTasks: async () => 0,
    layoutOverrides: { isDocker: false, isSourceTree: false, hasGitRepo: false, hasNextBuild: true, packageWritable: true },
    fetchImpl,
    execImpl,
  });
  assert.equal(manualResult.restarting, false);
  assert.equal(manualResult.restartRequired, true);
});

test("extractNpmPackageFromUrl parses tarball and metadata URLs", () => {
  assert.equal(
    extractNpmPackageFromUrl("https://registry.npmjs.org/@earendil-works/pi-durable/-/pi-durable-1.11.0.tgz"),
    "@earendil-works/pi-durable",
  );
  assert.equal(
    extractNpmPackageFromUrl("https://registry.npmjs.org/@earendil-works%2Fpi-coding-agent"),
    "@earendil-works/pi-coding-agent",
  );
  assert.equal(extractNpmPackageFromUrl("not a url"), null);
});

test("resolveExecInvocation routes npm through cmd.exe on Windows to avoid spawn EINVAL", () => {
  const win = resolveExecInvocation(
    "npm",
    ["install", "--save-exact", "@earendil-works/pi-durable@1.11.0"],
    "win32",
    "C:\\Windows\\System32\\cmd.exe",
  );
  assert.equal(win.command, "C:\\Windows\\System32\\cmd.exe");
  assert.deepEqual(win.args, [
    "/d",
    "/s",
    "/c",
    "npm",
    "install",
    "--save-exact",
    "@earendil-works/pi-durable@1.11.0",
  ]);
  const posix = resolveExecInvocation("npm", ["install"], "linux");
  assert.deepEqual(posix, { command: "npm", args: ["install"] });
});

test("upgradePiSdkOrDurable upgrades packaged Windows installs without next build and schedules detached restart", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-win-packaged-upd-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, ".next"), { recursive: true });
  fs.mkdirSync(path.join(dir, "bin"), { recursive: true });
  fs.mkdirSync(path.join(dir, "node_modules/@earendil-works/pi-durable"), { recursive: true });
  fs.writeFileSync(path.join(dir, "bin/agent-web.js"), "#!/usr/bin/env node\n", "utf8");
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ version: "1.53.12", dependencies: { "@earendil-works/pi-durable": "1.10.0" } }, null, 2),
    "utf8",
  );
  fs.writeFileSync(
    path.join(dir, "node_modules/@earendil-works/pi-durable/package.json"),
    JSON.stringify({ version: "1.10.0" }),
    "utf8",
  );

  const origFetch = globalThis.fetch;
  const origChecker = globalThis.__piDurableReleaseChecker;
  t.after(() => {
    globalThis.fetch = origFetch;
    globalThis.__piDurableReleaseChecker = origChecker;
  });
  globalThis.__piDurableReleaseChecker = undefined;
  globalThis.fetch = async (url) => {
    if (String(url).includes("pi-durable")) {
      return new Response(JSON.stringify({ version: "1.11.0" }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  };

  const execCalls = [];
  let restartedCwd = null;
  const result = await upgradePiSdkOrDurable("durable", {
    cwd: dir,
    platform: "win32",
    layoutOverrides: {
      isSourceTree: false,
      hasGitRepo: false,
      hasNextBuild: true,
      isDocker: false,
      packageWritable: true,
    },
    getRunningTasks: async () => 0,
    shutdownDurableWorker: async () => {},
    scheduleWindowsRestart: (cwd) => {
      restartedCwd = cwd;
    },
    execImpl: async (cmd, args) => {
      execCalls.push([cmd, ...args]);
      if (cmd === "npm" && args[0] === "install" && args.includes("--save-exact")) {
        assert.ok(args.includes("@earendil-works/pi-durable@1.11.0"));
        fs.writeFileSync(
          path.join(dir, "package.json"),
          JSON.stringify({ version: "1.53.12", dependencies: { "@earendil-works/pi-durable": "1.11.0" } }, null, 2),
          "utf8",
        );
        fs.writeFileSync(
          path.join(dir, "node_modules/@earendil-works/pi-durable/package.json"),
          JSON.stringify({ version: "1.11.0" }),
          "utf8",
        );
      }
      return { stdout: "", stderr: "" };
    },
  });

  assert.equal(result.upgraded, true);
  assert.equal(result.installedVersion, "1.11.0");
  assert.equal(result.restarting, true);
  assert.equal(result.restartRequired, false);
  assert.equal(result.canUpgrade, true);
  assert.equal(restartedCwd, dir);
  assert.equal(execCalls.some((call) => call[0] === "npm" && call[1] === "run" && call[2] === "build"), false);
  assert.equal(execCalls.some((call) => call[0] === "npm" && call[1] === "install" && call.includes("--no-package-lock")), true);
  assert.equal(execCalls.some((call) => call[0] === "npm" && call[1] === "install" && call.includes("--loglevel=http")), true);
  assert.equal(execCalls.some((call) => call[0] === "npm" && call[1] === "install" && call.includes("--omit=dev")), true);
  assert.equal(execCalls.some((call) => call[0] === "npm" && call[1] === "install" && call.includes("--prefer-online")), true);
  assert.equal(execCalls.some((call) => call[0] === "npm" && call[1] === "install" && call.includes("--prefer-offline")), false);
  assert.equal(execCalls.some((call) => call[0] === "npm" && call[1] === "install" && call.includes("--include=dev")), false);
  assert.equal(fs.existsSync(path.join(dir, "package-lock.json")), false);
  const progress = getRuntimeUpgradeProgress("durable");
  assert.equal(progress?.state, "restarting");
  assert.equal(progress?.targetVersion, "1.11.0");

  // 模拟服务重启后内存进度丢失：持久化的 restarting 状态在服务恢复响应后转为 completed
  const persistedPath = path.join(progressTestAgentDir, "state", "runtime-upgrade-progress.json");
  const persisted = JSON.parse(fs.readFileSync(persistedPath, "utf8"));
  assert.equal(persisted.durable?.state, "restarting");
  persisted.durable.updatedAt = Date.now() - 10_000;
  fs.writeFileSync(persistedPath, JSON.stringify(persisted), "utf8");
  delete globalThis.__awpRuntimeUpgradeProgress;
  const recovered = getRuntimeUpgradeProgress("durable");
  assert.equal(recovered?.state, "completed");
  assert.equal(recovered?.result?.restarting, true);
});

test("startRuntimePackageUpgrade returns immediately and reports completion progress", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-async-upd-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, ".next"), { recursive: true });
  fs.mkdirSync(path.join(dir, "bin"), { recursive: true });
  fs.mkdirSync(path.join(dir, "node_modules/@earendil-works/pi-durable"), { recursive: true });
  fs.writeFileSync(path.join(dir, "bin/agent-web.js"), "#!/usr/bin/env node\n", "utf8");
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ version: "1.53.12", dependencies: { "@earendil-works/pi-durable": "1.10.0" } }, null, 2),
    "utf8",
  );
  fs.writeFileSync(
    path.join(dir, "node_modules/@earendil-works/pi-durable/package.json"),
    JSON.stringify({ version: "1.10.0" }),
    "utf8",
  );
  const origFetch = globalThis.fetch;
  const origChecker = globalThis.__piDurableReleaseChecker;
  t.after(() => {
    globalThis.fetch = origFetch;
    globalThis.__piDurableReleaseChecker = origChecker;
  });
  globalThis.__piDurableReleaseChecker = undefined;
  globalThis.fetch = async (url) => {
    if (String(url).includes("pi-durable")) {
      return new Response(JSON.stringify({ version: "1.11.0" }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  };

  const initial = startRuntimePackageUpgrade("durable", {
    cwd: dir,
    platform: "win32",
    layoutOverrides: {
      isSourceTree: false,
      hasGitRepo: false,
      hasNextBuild: true,
      isDocker: false,
      packageWritable: true,
    },
    getRunningTasks: async () => 0,
    shutdownDurableWorker: async () => {},
    scheduleWindowsRestart: () => {},
    execImpl: async (cmd, args) => {
      if (cmd === "npm" && args[0] === "install" && args.includes("--save-exact")) {
        fs.writeFileSync(
          path.join(dir, "node_modules/@earendil-works/pi-durable/package.json"),
          JSON.stringify({ version: "1.11.0" }),
          "utf8",
        );
      }
      return { stdout: "", stderr: "" };
    },
  });
  assert.equal(initial.state, "preparing");
  let progress = getRuntimeUpgradeProgress("durable");
  for (let i = 0; i < 50 && progress?.state !== "completed" && progress?.state !== "error"; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    progress = getRuntimeUpgradeProgress("durable");
  }
  assert.equal(progress?.state, "completed");
  assert.equal(progress?.percent, 100);
  assert.equal(progress?.result?.installedVersion, "1.11.0");
});

test("startRuntimePackageUpgrade queues concurrent pi and durable upgrades and restarts once", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-queue-upd-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, "node_modules/@earendil-works/pi-coding-agent"), { recursive: true });
  fs.mkdirSync(path.join(dir, "node_modules/@earendil-works/pi-durable"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify(
      {
        version: "1.53.32",
        dependencies: {
          "@earendil-works/pi-coding-agent": "1.11.0",
          "@earendil-works/pi-durable": "1.11.0",
        },
      },
      null,
      2,
    ),
    "utf8",
  );
  fs.writeFileSync(
    path.join(dir, "node_modules/@earendil-works/pi-coding-agent/package.json"),
    JSON.stringify({ version: "1.11.0" }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(dir, "node_modules/@earendil-works/pi-durable/package.json"),
    JSON.stringify({ version: "1.11.0" }),
    "utf8",
  );

  const origFetch = globalThis.fetch;
  const origPiChecker = globalThis.__piAgentReleaseChecker;
  const origDurableChecker = globalThis.__piDurableReleaseChecker;
  t.after(() => {
    globalThis.fetch = origFetch;
    globalThis.__piAgentReleaseChecker = origPiChecker;
    globalThis.__piDurableReleaseChecker = origDurableChecker;
  });
  globalThis.__piAgentReleaseChecker = async () => ({
    latestVersion: "1.12.0",
    releaseUrl: "https://github.com/earendil-works/pi/releases/tag/v1.12.0",
  });
  globalThis.__piDurableReleaseChecker = undefined;
  globalThis.fetch = async (url) => {
    const href = String(url);
    if (href.includes("pi-coding-agent") || href.includes("pi-durable")) {
      return new Response(JSON.stringify({ version: "1.12.0" }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  };

  const installOrder = [];
  let restartCount = 0;
  const deps = {
    cwd: dir,
    platform: "linux",
    layoutOverrides: {
      isSourceTree: false,
      hasGitRepo: false,
      hasNextBuild: true,
      isDocker: true,
      packageWritable: true,
    },
    getRunningTasks: async () => 0,
    shutdownDurableWorker: async () => {},
    scheduleRestart: () => {
      restartCount += 1;
    },
    execImpl: async (cmd, args) => {
      if (cmd === "npm" && args[0] === "install" && args.includes("--save-exact") && !args.includes("--dry-run")) {
        const target = args.find((arg) =>
          arg.startsWith("@earendil-works/pi-coding-agent@") || arg.startsWith("@earendil-works/pi-durable@"),
        );
        if (target) {
          const pkgName = target.startsWith("@earendil-works/pi-coding-agent@")
            ? "@earendil-works/pi-coding-agent"
            : "@earendil-works/pi-durable";
          installOrder.push(pkgName);
          const version = target.slice(pkgName.length + 1);
          const pkgPath = path.join(dir, "package.json");
          const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
          pkg.dependencies = { ...(pkg.dependencies ?? {}), [pkgName]: version };
          fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2), "utf8");
          fs.writeFileSync(
            path.join(dir, "node_modules", pkgName, "package.json"),
            JSON.stringify({ version }),
            "utf8",
          );
        }
      }
      return { stdout: "", stderr: "" };
    },
  };

  const first = startRuntimePackageUpgrade("pi", deps);
  assert.equal(first.state, "preparing");
  const second = startRuntimePackageUpgrade("durable", deps);
  assert.equal(second.state, "queued");
  assert.match(second.message, /队列/);

  // 同一组件在执行/排队期间重复点击仍应被拒绝
  assert.throws(() => startRuntimePackageUpgrade("pi", deps), (err) => err?.status === 409);

  let piProgress = getRuntimeUpgradeProgress("pi");
  let durableProgress = getRuntimeUpgradeProgress("durable");
  for (let i = 0; i < 200; i += 1) {
    piProgress = getRuntimeUpgradeProgress("pi");
    durableProgress = getRuntimeUpgradeProgress("durable");
    if (
      (piProgress?.state === "completed" || piProgress?.state === "error")
      && (durableProgress?.state === "completed" || durableProgress?.state === "error")
    ) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(piProgress?.state, "completed");
  assert.equal(durableProgress?.state, "completed");
  assert.equal(piProgress?.result?.installedVersion, "1.12.0");
  assert.equal(durableProgress?.result?.installedVersion, "1.12.0");
  assert.deepEqual(installOrder, ["@earendil-works/pi-coding-agent", "@earendil-works/pi-durable"]);
  assert.equal(restartCount, 1);
});

test("upgradePiSdkOrDurable enforces running task guard and rolls back package.json if build fails", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-sdk-upd-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, "app"), { recursive: true });
  fs.mkdirSync(path.join(dir, "components"), { recursive: true });
  fs.mkdirSync(path.join(dir, "node_modules/@earendil-works/pi-durable"), { recursive: true });
  fs.writeFileSync(path.join(dir, "tsconfig.json"), "{}", "utf8");
  const initialPkg = JSON.stringify({ version: "1.46.0", dependencies: { "@earendil-works/pi-durable": "1.10.0" } }, null, 2);
  fs.writeFileSync(path.join(dir, "package.json"), initialPkg, "utf8");
  fs.writeFileSync(
    path.join(dir, "node_modules/@earendil-works/pi-durable/package.json"),
    JSON.stringify({ version: "1.10.0" }),
    "utf8",
  );

  await assert.rejects(
    () => upgradePiSdkOrDurable("durable", { cwd: dir, getRunningTasks: async () => 1 }),
    (err) => err?.status === 409,
  );

  // Force failure during `npm run build` and verify package.json rolls back
  const origFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = origFetch; });
  globalThis.fetch = async (url) => {
    if (String(url).includes("pi-durable")) {
      return new Response(JSON.stringify({ version: "1.11.0" }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  };

  await assert.rejects(
    () =>
      upgradePiSdkOrDurable("durable", {
        cwd: dir,
        getRunningTasks: async () => 0,
        execImpl: async (cmd, args) => {
          if (cmd === "npm" && args[0] === "install" && args.includes("--save-exact") && !args.includes("--dry-run")) {
            fs.writeFileSync(
              path.join(dir, "package.json"),
              JSON.stringify({ version: "1.46.0", dependencies: { "@earendil-works/pi-durable": "1.11.0" } }, null, 2),
              "utf8",
            );
            return { stdout: "", stderr: "" };
          }
          if (cmd === "npm" && args[0] === "run" && args[1] === "build") {
            throw new Error("simulated build error");
          }
          return { stdout: "", stderr: "" };
        },
      }),
    (err) => err?.status === 502 && err.message.includes("回滚"),
  );

  assert.equal(fs.readFileSync(path.join(dir, "package.json"), "utf8"), initialPkg);
});

test("createNpmProgressLineHandler exposes live download speed, cache tarballs, and resolve metadata rate", async () => {
  const { createNpmProgressLineHandler } = await jiti.import("./runtime-self-updater.ts");
  const startedAt = Date.now() - 2000;

  const resolveHandler = createNpmProgressLineHandler("durable", startedAt, { mode: "resolve" });
  resolveHandler(
    "npm http fetch GET 200 https://registry.npmjs.org/@earendil-works%2fpi-durable 120ms (cache miss)",
  );
  let progress = getRuntimeUpgradeProgress("durable");
  assert.equal(progress?.state, "resolving");
  assert.match(progress?.message || "", /正在解析依赖元数据（1 个请求）/);
  assert.match(progress?.speed || "", /请求\/秒$/);
  assert.match(progress?.detail || "", /pi-durable/);

  const installHandler = createNpmProgressLineHandler("pi", startedAt);
  installHandler("npm http cache @earendil-works/pi-coding-agent@1.11.0 15ms (cache hit)");
  installHandler(
    "npm http fetch GET 200 https://registry.npmjs.org/@earendil-works/pi-coding-agent/-/pi-coding-agent-1.11.0.tgz 450ms (cache miss)",
  );
  progress = getRuntimeUpgradeProgress("pi");
  assert.equal(progress?.state, "downloading");
  assert.equal(progress?.completedUnits, 2);
  assert.match(progress?.message || "", /已获取 2 个包/);
  assert.match(progress?.speed || "", /包\/秒$/);
  assert.match(progress?.detail || "", /pi-coding-agent/);
  assert.equal(extractNpmPackageFromUrl("@earendil-works/pi-coding-agent@1.11.0"), "@earendil-works/pi-coding-agent");
});
