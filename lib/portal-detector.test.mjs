import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { "@": process.cwd() } });
const {
  detectPortalsFromMessages,
  extractHtmlTitle,
  isPrivateOrLoopbackIpHost,
  probePortalTarget,
  stripAnsiSequences,
  validateProbeTargetUrl,
} = await jiti.import("./portal-detector.ts");

test("stripAnsiSequences removes terminal color codes before URL extraction", () => {
  const raw = "\x1b[32m➜\x1b[39m  \x1b[1mLocal:\x1b[22m   \x1b[36mhttp://localhost:\x1b[1m5173\x1b[22m/\x1b[39m";
  assert.equal(stripAnsiSequences(raw), "➜  Local:   http://localhost:5173/");
});

test("detectPortalsFromMessages rewrites loopback/wildcard hosts, deduplicates, and filters selfPort", () => {
  const messages = [
    {
      role: "assistant",
      content: [{ type: "text", text: "Ignoring old error retry" }],
      model: "test",
      provider: "test",
      retryAttempt: true,
    },
    {
      role: "bashExecution",
      command: "curl http://localhost:30140/api/health",
      output: "AWP self check http://127.0.0.1:30140/api/health ok",
    },
    {
      role: "toolResult",
      toolCallId: "t1",
      toolName: "bash",
      content: [
        {
          type: "text",
          text: "\x1b[32mVITE v5.0.0\x1b[39m ready\n  ➜  Local:   http://localhost:5173/\n  ➜  Network: http://0.0.0.0:5173/",
        },
      ],
    },
    {
      role: "assistant",
      content: [
        {
          type: "text",
          text: "FastAPI 文档服务已启动在 http://127.0.0.1:8000/docs ，另有一个外部内网面板在 http://10.0.0.5:8080 。",
        },
      ],
      model: "test",
      provider: "test",
    },
  ];

  const detected = detectPortalsFromMessages(messages, {
    browserHostname: "10.0.0.2",
    selfPort: 30140,
  });

  assert.equal(detected.length, 3);
  assert.deepEqual(
    detected.map((d) => ({ port: d.port, url: d.url, probeUrl: d.probeUrl })),
    [
      { port: 8080, url: "http://10.0.0.5:8080", probeUrl: "http://10.0.0.5:8080" },
      { port: 8000, url: "http://10.0.0.2:8000", probeUrl: "http://127.0.0.1:8000" },
      { port: 5173, url: "http://10.0.0.2:5173", probeUrl: "http://127.0.0.1:5173" },
    ],
  );
  assert.equal(detected[1].serviceName, "FastAPI");
  assert.equal(detected[2].serviceName, "Vite");
});

test("detectPortalsFromMessages handles bare localhost:port and ignores DB ports without scheme", () => {
  const messages = [
    {
      role: "toolResult",
      toolCallId: "t2",
      toolName: "bash",
      content: [
        {
          type: "text",
          text: "Postgres at localhost:5432, Next.js listening on 0.0.0.0:3005",
        },
      ],
    },
  ];

  const detected = detectPortalsFromMessages(messages, {
    browserHostname: "10.0.0.2",
    selfPort: 30140,
  });

  assert.equal(detected.length, 1);
  assert.equal(detected[0].port, 3005);
  assert.equal(detected[0].url, "http://10.0.0.2:3005");
  assert.equal(detected[0].serviceName, "Next.js");
});

test("validateProbeTargetUrl strictly enforces private/loopback SSRF allowlist", () => {
  // Allowed targets
  assert.ok(validateProbeTargetUrl("http://127.0.0.1:3000"));
  assert.ok(validateProbeTargetUrl("http://localhost:5173"));
  assert.ok(validateProbeTargetUrl("http://10.0.0.2:8080"));
  assert.ok(validateProbeTargetUrl("http://192.168.1.42:4000"));
  assert.ok(validateProbeTargetUrl("http://172.16.0.1:9000"));
  assert.ok(validateProbeTargetUrl("http://172.31.255.254:9000"));
  assert.ok(validateProbeTargetUrl("http://[::1]:3000"));

  // Disallowed SSRF targets
  const blocked = [
    "http://169.254.169.254/latest/meta-data",
    "http://8.8.8.8:80",
    "https://example.com:443",
    "http://172.15.0.1:8080",
    "http://172.32.0.1:8080",
    "http://192.169.1.1:8080",
    "http://11.0.0.1:8080",
    "http://0.0.0.0:3000",
    "http://127.0.0.2:3000",
    "file:///etc/passwd",
    "ftp://127.0.0.1:21",
    "http://user:pass@127.0.0.1:3000",
    "http://2130706433:80",
    "http://0177.0.0.1:80",
    "http://[::ffff:169.254.169.254]:80",
    "http://localhost.attacker.com:3000",
  ];
  for (const url of blocked) {
    assert.equal(validateProbeTargetUrl(url), null, `Expected SSRF block for ${url}`);
  }
  assert.equal(isPrivateOrLoopbackIpHost("172.20.1.5"), true);
  assert.equal(isPrivateOrLoopbackIpHost("172.32.1.5"), false);
});

test("probePortalTarget enforces manual redirect, extracts title, and handles unreachable", async () => {
  let capturedInit = null;
  const okRes = await probePortalTarget(
    { url: "http://10.0.0.2:4173", probeUrl: "http://127.0.0.1:4173" },
    {
      fetchImpl: async (_url, init) => {
        capturedInit = init;
        return new Response("<html><head><title>Demo &amp; Portal</title></head></html>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      },
    },
  );
  assert.equal(capturedInit.redirect, "manual");
  assert.deepEqual(okRes, {
    port: 4173,
    url: "http://10.0.0.2:4173",
    reachable: true,
    statusCode: 200,
    title: "Demo & Portal",
  });

  const ssrfRes = await probePortalTarget({ url: "http://169.254.169.254:80" });
  assert.equal("error" in ssrfRes, true);
  assert.equal(ssrfRes.status, 400);

  const downRes = await probePortalTarget(
    { url: "http://127.0.0.1:49999" },
    {
      fetchImpl: async () => {
        throw new Error("ECONNREFUSED");
      },
    },
  );
  assert.deepEqual(downRes, {
    port: 49999,
    url: "http://127.0.0.1:49999",
    reachable: false,
  });
  assert.equal(extractHtmlTitle("<title>Hello</title>"), "Hello");
});
