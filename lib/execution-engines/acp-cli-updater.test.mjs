import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const {
  resolveAgyPlatformKey,
  parseOfficialAgyManifest,
  downloadArchiveResumable,
  installOrUpdateAgyCli,
  resolveAgyMirrorUrl,
  formatTransferMbPair,
  formatTransferSpeed,
  formatTransferEta,
} = await jiti.import("./acp-cli-updater.ts");

test("resolveAgyPlatformKey maps Linux, macOS, musl, and Windows targets", () => {
  assert.equal(resolveAgyPlatformKey({ platform: "linux", arch: "x64", hasMusl: false }), "linux_amd64");
  assert.equal(resolveAgyPlatformKey({ platform: "linux", arch: "x64", hasMusl: true }), "linux_amd64_musl");
  assert.equal(resolveAgyPlatformKey({ platform: "linux", arch: "arm64", hasMusl: false }), "linux_arm64");
  assert.equal(resolveAgyPlatformKey({ platform: "darwin", arch: "arm64" }), "darwin_arm64");
  assert.equal(resolveAgyPlatformKey({ platform: "win32", arch: "x64" }), "windows_amd64");
});

test("parseOfficialAgyManifest rejects untrusted hosts and malformed digests", () => {
  const validSha = "a".repeat(128);
  assert.deepEqual(
    parseOfficialAgyManifest({
      version: "1.5.30",
      url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.30/cli_linux_x64.tar.gz",
      sha512: validSha,
    }),
    {
      version: "1.5.30",
      url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.30/cli_linux_x64.tar.gz",
      sha512: validSha,
    },
  );
  assert.throws(() =>
    parseOfficialAgyManifest({
      version: "1.5.30",
      url: "https://evil.example.com/agy.tar.gz",
      sha512: validSha,
    }),
  );
  assert.throws(() =>
    parseOfficialAgyManifest({
      version: "1.5.30",
      url: "https://storage.googleapis.com/antigravity-public/agy.tar.gz",
      sha512: "deadbeef",
    }),
  );
});

test("installOrUpdateAgyCli downloads, enforces SHA-512 verification, and updates atomically", async () => {
  const dir = await mkdtemp(join(tmpdir(), "awp-agy-updater-"));
  try {
    const srcBin = join(dir, "antigravity");
    await writeFile(srcBin, "#!/bin/sh\necho 9.9.9\n", { mode: 0o755 });
    const tarPath = join(dir, "cli.tar.gz");
    execFileSync("tar", ["-czf", tarPath, "-C", dir, "antigravity"]);
    const tarBuf = await readFile(tarPath);
    const realSha = createHash("sha512").update(tarBuf).digest("hex");

    const targetBin = join(dir, "bin", "agy");

    // 1. Corrupted SHA-512 must abort cleanly without creating targetBin
    await assert.rejects(
      () =>
        installOrUpdateAgyCli({
          targetBinaryPath: targetBin,
          agentDir: dir,
          persistBinaryPath: false,
          fetchImpl: async (url) => {
            if (String(url).includes("/manifests/")) {
              return new Response(JSON.stringify({
                version: "9.9.9",
                url: "https://storage.googleapis.com/antigravity-public/9.9.9/cli_linux_x64.tar.gz",
                sha512: "f".repeat(128),
              }));
            }
            return new Response(tarBuf);
          },
        }),
      /SHA-512/,
    );

    // 2. Valid SHA-512 succeeds and verifies executed --version output
    const res = await installOrUpdateAgyCli({
      targetBinaryPath: targetBin,
      agentDir: dir,
      persistBinaryPath: false,
      fetchImpl: async (url) => {
        if (String(url).includes("/manifests/")) {
          return new Response(JSON.stringify({
            version: "9.9.9",
            url: "https://storage.googleapis.com/antigravity-public/9.9.9/cli_linux_x64.tar.gz",
            sha512: realSha,
          }));
        }
        return new Response(tarBuf);
      },
    });
    assert.equal(res.installed, true);
    assert.equal(res.installedVersion, "9.9.9");
    assert.equal(res.latestVersion, "9.9.9");
    assert.equal(res.updateAvailable, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});


test("downloadArchiveResumable resumes dropped 206 streams from partial byte offset", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "awp-agy-resume-"));
  t.after(async () => rm(dir, { recursive: true, force: true }));
  const partPath = join(dir, "cli.part");
  const fullPayload = Buffer.from("0123456789ABCDEF");
  let call = 0;
  const seenRanges = [];
  const progressEvents = [];

  await downloadArchiveResumable({
    url: "https://storage.googleapis.com/antigravity-public/test.tar.gz",
    partPath,
    stallTimeoutMs: 5000,
    maxAttempts: 3,
    onProgress: (ev) => progressEvents.push(ev),
    fetchImpl: async (_url, init) => {
      call += 1;
      seenRanges.push(init?.headers?.Range ?? null);
      if (call === 1) {
        let pulled = 0;
        const stream = new ReadableStream({
          pull(controller) {
            pulled += 1;
            if (pulled === 1) controller.enqueue(fullPayload.subarray(0, 6));
            else controller.error(new Error("simulated network drop"));
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "Content-Length": String(fullPayload.length) },
        });
      }
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(fullPayload.subarray(6));
          controller.close();
        },
      });
      return new Response(stream, {
        status: 206,
        headers: {
          "Content-Range": `bytes 6-${fullPayload.length - 1}/${fullPayload.length}`,
          "Content-Length": String(fullPayload.length - 6),
        },
      });
    },
  });

  assert.equal(call, 2);
  assert.deepEqual(seenRanges, [null, "bytes=6-"]);
  assert.deepEqual(await readFile(partPath), fullPayload);
  assert.ok(progressEvents.some((e) => e.receivedBytes === fullPayload.length));
});



test("resolveAgyMirrorUrl resolves prefix and template mirror URLs safely", () => {
  assert.equal(
    resolveAgyMirrorUrl("https://storage.googleapis.com/antigravity-public/1.5.30/cli_linux_amd64.tar.gz", "1.5.30", "linux_amd64", "http://10.0.0.2:8090/agy"),
    "http://10.0.0.2:8090/agy/cli_linux_amd64.tar.gz",
  );
  assert.equal(
    resolveAgyMirrorUrl("https://storage.googleapis.com/antigravity-public/1.5.30/cli_linux_amd64.tar.gz", "1.5.30", "linux_amd64", "http://10.0.0.2:8090/agy/{version}"),
    "http://10.0.0.2:8090/agy/1.5.30/cli_linux_amd64.tar.gz",
  );
  assert.equal(resolveAgyMirrorUrl("https://storage.googleapis.com/a/cli.tar.gz", "1.5.30", "linux_amd64", ""), null);
});

test("formatTransfer helpers display file size pair, speed, and ETA accurately", () => {
  assert.equal(formatTransferMbPair(50899778, 121189949), "48.5/115.6 MB");
  assert.equal(formatTransferSpeed(139264), "136 KB/s");
  assert.equal(formatTransferSpeed(2516582), "2.4 MB/s");
  assert.equal(formatTransferEta(50899778, 121189949, 139264), "约9分钟");
});

test("installOrUpdateAgyCli falls back cleanly from broken mirror to official URL", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "awp-agy-mirror-fallback-"));
  t.after(async () => rm(dir, { recursive: true, force: true }));
  const srcBin = join(dir, "antigravity");
  await writeFile(srcBin, "#!/bin/sh\necho 9.9.9\n", { mode: 0o755 });
  const tarPath = join(dir, "cli.tar.gz");
  execFileSync("tar", ["-czf", tarPath, "-C", dir, "antigravity"]);
  const tarBuf = await readFile(tarPath);
  const realSha = createHash("sha512").update(tarBuf).digest("hex");
  const targetBin = join(dir, "bin", "agy");
  const requestedUrls = [];

  const res = await installOrUpdateAgyCli({
    targetBinaryPath: targetBin,
    agentDir: dir,
    persistBinaryPath: false,
    mirrorBaseUrl: "http://10.0.0.2:8090/agy",
    fetchImpl: async (url) => {
      requestedUrls.push(String(url));
      if (String(url).includes("/manifests/")) {
        return new Response(JSON.stringify({
          version: "9.9.9",
          url: "https://storage.googleapis.com/antigravity-public/9.9.9/cli_linux_x64.tar.gz",
          sha512: realSha,
        }));
      }
      if (String(url).startsWith("http://10.0.0.2:8090/")) {
        return new Response("not found", { status: 404 });
      }
      return new Response(tarBuf);
    },
  });

  assert.equal(res.installed, true);
  assert.ok(requestedUrls.some((u) => u === "http://10.0.0.2:8090/agy/cli_linux_x64.tar.gz"));
  assert.ok(requestedUrls.some((u) => u === "https://storage.googleapis.com/antigravity-public/9.9.9/cli_linux_x64.tar.gz"));
});
