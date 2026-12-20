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

const {
  inspectAwpRuntimeLayout,
  isTrustedGitHubReleaseAssetUrl,
  parseSha256Sums,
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
  assert.equal(localSource.appCanUpgrade, false);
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

test("upgradeAwpApplication blocks local-source overwrite and succeeds for verified packaged tarball", async (t) => {
  const localDir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-local-upd-"));
  const pkgDir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-pack-upd-"));
  t.after(() => {
    fs.rmSync(localDir, { recursive: true, force: true });
    fs.rmSync(pkgDir, { recursive: true, force: true });
  });

  // local-source layout (has app/, components/, tsconfig.json, no .git)
  fs.mkdirSync(path.join(localDir, "app"), { recursive: true });
  fs.mkdirSync(path.join(localDir, "components"), { recursive: true });
  fs.writeFileSync(path.join(localDir, "tsconfig.json"), "{}", "utf8");
  fs.writeFileSync(path.join(localDir, "package.json"), JSON.stringify({ version: "1.36.0" }), "utf8");

  await assert.rejects(
    () =>
      upgradeAwpApplication({
        cwd: localDir,
        getRunningTasks: async () => 0,
        fetchImpl: async () =>
          new Response(null, {
            status: 302,
            headers: { Location: "https://github.com/koxircom/agent-web-plus/releases/tag/v1.37.2" },
          }),
      }),
    (err) => err?.status === 409,
  );

  // packaged layout
  fs.mkdirSync(path.join(pkgDir, ".next"), { recursive: true });
  fs.writeFileSync(path.join(pkgDir, "package.json"), JSON.stringify({ version: "1.36.0" }), "utf8");

  const payload = Buffer.from("fake-tgz-bytes");
  const payloadHash = createHash("sha256").update(payload).digest("hex");
  let restarted = false;

  const result = await upgradeAwpApplication({
    cwd: pkgDir,
    getRunningTasks: async () => 0,
    scheduleRestart: () => {
      restarted = true;
    },
    fetchImpl: async (url) => {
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
    },
    execImpl: async (cmd, args, opts) => {
      if (cmd === "tar") {
        const extractIdx = args.indexOf("-C");
        const extractDir = args[extractIdx + 1];
        const outPkg = path.join(extractDir, "package");
        fs.mkdirSync(path.join(outPkg, ".next"), { recursive: true });
        fs.writeFileSync(path.join(outPkg, "package.json"), JSON.stringify({ version: "1.37.2" }), "utf8");
      }
      return { stdout: "", stderr: "" };
    },
  });

  assert.equal(result.upgraded, true);
  assert.equal(result.currentVersion, "1.37.2");
  assert.equal(restarted, true);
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
          if (cmd === "npm" && args[0] === "install" && args.includes("--save-exact")) {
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
