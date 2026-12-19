import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const nextConfigMod = await jiti.import("../next.config.ts");
const nextConfig = nextConfigMod.default ?? nextConfigMod;

function makeMockWebpackConfig() {
  return {
    module: { rules: [] },
    cache: {
      type: "filesystem",
      cacheDirectory: "/app/.next/cache/webpack",
    },
  };
}

function withEnv(overrides, fn) {
  const prev = {};
  for (const key of Object.keys(overrides)) {
    prev[key] = process.env[key];
    const val = overrides[key];
    if (val === undefined) delete process.env[key];
    else process.env[key] = val;
  }
  const restore = () => {
    for (const key of Object.keys(overrides)) {
      if (prev[key] === undefined) delete process.env[key];
      else process.env[key] = prev[key];
    }
  };
  try {
    const out = fn();
    if (out && typeof out.then === "function") {
      return out.finally(restore);
    }
    restore();
    return out;
  } catch (err) {
    restore();
    throw err;
  }
}

test("next.config.ts disables filesystem webpack cache by default in production builds when AWP_WEBPACK_CACHE_DIR is unset", () => {
  withEnv(
    {
      AWP_WEBPACK_CACHE_DIR: undefined,
      AWP_ALLOW_DISK_WEBPACK_CACHE: undefined,
      AWP_PROC_MOUNTS_PATH: undefined,
    },
    () => {
      const cfg = nextConfig.webpack(makeMockWebpackConfig(), { dev: false });
      assert.equal(cfg.cache, false);
    },
  );
});

test("next.config.ts keeps dev filesystem webpack cache untouched when AWP_WEBPACK_CACHE_DIR is unset", () => {
  withEnv(
    {
      AWP_WEBPACK_CACHE_DIR: undefined,
      AWP_ALLOW_DISK_WEBPACK_CACHE: undefined,
      AWP_PROC_MOUNTS_PATH: undefined,
    },
    () => {
      const cfg = nextConfig.webpack(makeMockWebpackConfig(), { dev: true });
      assert.equal(cfg.cache.type, "filesystem");
      assert.equal(cfg.cache.cacheDirectory, "/app/.next/cache/webpack");
    },
  );
});

test("next.config.ts allows AWP_WEBPACK_CACHE_DIR on verified tmpfs/ramfs mounts and rejects non-RAM mounts on Linux", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "awp-next-cache-"));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const ramDir = join(root, "ram-mount");
  const ramfsDir = join(root, "ramfs-mount");
  const diskDir = join(root, "disk-mount");
  await mkdir(ramDir, { recursive: true });
  await mkdir(ramfsDir, { recursive: true });
  await mkdir(diskDir, { recursive: true });

  const realRam = await realpath(ramDir);
  const realRamfs = await realpath(ramfsDir);
  const realDisk = await realpath(diskDir);
  const mountsFile = join(root, "proc-mounts");
  await writeFile(
    mountsFile,
    [
      `/dev/root / ext4 rw,relatime 0 0`,
      `tmpfs ${realRam} tmpfs rw,nosuid,nodev,size=4194304k 0 0`,
      `ramfs ${realRamfs} ramfs rw 0 0`,
      `/dev/nvme0n1p1 ${realDisk} ext4 rw,relatime 0 0`,
    ].join("\n") + "\n",
    "utf8",
  );

  if (process.platform === "linux") {
    // Non-existent nested path under tmpfs mount must resolve via nearest existing ancestor and pass.
    const nestedTmpfsCache = join(ramDir, "awp-webpack-cache");
    withEnv(
      {
        AWP_WEBPACK_CACHE_DIR: nestedTmpfsCache,
        AWP_ALLOW_DISK_WEBPACK_CACHE: undefined,
        AWP_PROC_MOUNTS_PATH: mountsFile,
      },
      () => {
        const cfg = nextConfig.webpack(makeMockWebpackConfig(), { dev: false });
        assert.equal(typeof cfg.cache, "object");
        assert.equal(cfg.cache.type, "filesystem");
        assert.equal(cfg.cache.cacheDirectory, resolve(nestedTmpfsCache));
      },
    );

    // ramfs mount also passes.
    const nestedRamfsCache = join(ramfsDir, "cache");
    withEnv(
      {
        AWP_WEBPACK_CACHE_DIR: nestedRamfsCache,
        AWP_ALLOW_DISK_WEBPACK_CACHE: undefined,
        AWP_PROC_MOUNTS_PATH: mountsFile,
      },
      () => {
        const cfg = nextConfig.webpack(makeMockWebpackConfig(), { dev: false });
        assert.equal(typeof cfg.cache, "object");
        assert.equal(cfg.cache.cacheDirectory, resolve(nestedRamfsCache));
      },
    );

    // ext4 mount must be rejected in production builds to protect SSD endurance.
    const nestedDiskCache = join(diskDir, "cache");
    withEnv(
      {
        AWP_WEBPACK_CACHE_DIR: nestedDiskCache,
        AWP_ALLOW_DISK_WEBPACK_CACHE: undefined,
        AWP_PROC_MOUNTS_PATH: mountsFile,
      },
      () => {
        const cfg = nextConfig.webpack(makeMockWebpackConfig(), { dev: false });
        assert.equal(cfg.cache, false);
      },
    );
  }

  // Explicit AWP_ALLOW_DISK_WEBPACK_CACHE=1 escape hatch works both with and without custom dir.
  const explicitDiskCache = join(diskDir, "opt-in-cache");
  withEnv(
    {
      AWP_WEBPACK_CACHE_DIR: explicitDiskCache,
      AWP_ALLOW_DISK_WEBPACK_CACHE: "1",
      AWP_PROC_MOUNTS_PATH: mountsFile,
    },
    () => {
      const cfg = nextConfig.webpack(makeMockWebpackConfig(), { dev: false });
      assert.equal(typeof cfg.cache, "object");
      assert.equal(cfg.cache.cacheDirectory, resolve(explicitDiskCache));
    },
  );

  withEnv(
    {
      AWP_WEBPACK_CACHE_DIR: undefined,
      AWP_ALLOW_DISK_WEBPACK_CACHE: "1",
      AWP_PROC_MOUNTS_PATH: mountsFile,
    },
    () => {
      const cfg = nextConfig.webpack(makeMockWebpackConfig(), { dev: false });
      assert.equal(typeof cfg.cache, "object");
      assert.equal(cfg.cache.cacheDirectory, "/app/.next/cache/webpack");
    },
  );
});
