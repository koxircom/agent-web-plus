import assert from "node:assert/strict";
import { homedir, tmpdir } from "node:os";
import test, { after, beforeEach } from "node:test";
import { createJiti } from "jiti";
import { NextRequest } from "next/server.js";

const originalPassword = process.env.PI_WEB_PASSWORD;
const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});

const { GET } = await jiti.import("./route.ts");
const { createWebSessionToken } = await jiti.import("../../../lib/web-auth.ts");

function makeRequest(path, headers = {}) {
  return new NextRequest(`http://localhost${path}`, {
    headers: { Host: "localhost", ...headers },
  });
}

beforeEach(() => {
  delete process.env.PI_WEB_PASSWORD;
});

after(() => {
  if (originalPassword === undefined) delete process.env.PI_WEB_PASSWORD;
  else process.env.PI_WEB_PASSWORD = originalPassword;
});

test("GET /api/health returns minimal public status without leaking internals", async () => {
  process.env.PI_WEB_PASSWORD = "secret";
  const res = GET(makeRequest("/api/health"));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.status, "ok");
  assert.equal(typeof body.version, "string");
  assert.equal(typeof body.uptimeSeconds, "number");
  assert.equal("checks" in body, false);
  assert.equal("runtime" in body, false);
  assert.equal("memory" in body, false);
  assert.equal("eventLoop" in body, false);
});

test("GET /api/health?detail=1 requires authentication when password is enabled", async () => {
  process.env.PI_WEB_PASSWORD = "secret";
  const unauthRes = GET(makeRequest("/api/health?detail=1"));
  assert.equal(unauthRes.status, 401);
  assert.equal(unauthRes.headers.get("cache-control"), "no-store");

  const token = createWebSessionToken("secret");
  const cookieRes = GET(makeRequest("/api/health?detail=1", { Cookie: `pi_web_session=${token}` }));
  assert.equal(cookieRes.status, 200);
  const cookieBody = await cookieRes.json();
  assert.equal(cookieBody.ok, true);
  assert.equal(typeof cookieBody.checks?.dataDirWritable, "boolean");
  assert.equal(typeof cookieBody.runtime?.nodeVersion, "string");
  assert.equal(typeof cookieBody.runtime?.activeSessions, "number");
  assert.equal(typeof cookieBody.runtime?.activeTerminals, "number");
  assert.ok(cookieBody.runtime?.sdk && "pi-coding-agent" in cookieBody.runtime.sdk);
  assert.equal(typeof cookieBody.runtime?.memory?.rssBytes, "number");
  assert.equal(typeof cookieBody.runtime?.memory?.heapUsedBytes, "number");
  assert.equal(typeof cookieBody.runtime?.memory?.heapTotalBytes, "number");
  assert.equal(typeof cookieBody.runtime?.eventLoop?.p50Ms, "number");
  assert.equal(typeof cookieBody.runtime?.eventLoop?.p95Ms, "number");
  assert.equal(typeof cookieBody.runtime?.eventLoop?.maxMs, "number");
  assert.equal(typeof cookieBody.runtime?.eventLoop?.jankCount, "number");
  assert.equal(typeof cookieBody.runtime?.storageCleanup?.runs, "number");

  const serialized = JSON.stringify(cookieBody);
  assert.equal(serialized.includes(process.cwd()), false, "detail health must not expose cwd");
  assert.equal(serialized.includes(homedir()), false, "detail health must not expose home dir");
  assert.equal(serialized.includes(tmpdir()), false, "detail health must not expose tmp dir");

  const basic = `Basic ${Buffer.from("pi:secret", "utf8").toString("base64")}`;
  const basicRes = GET(makeRequest("/api/health?detail=1", { Authorization: basic }));
  assert.equal(basicRes.status, 200);
});

test("GET /api/health?detail=1 succeeds directly when password auth is disabled", async () => {
  const res = GET(makeRequest("/api/health?detail=1"));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(typeof body.checks?.dataDirWritable, "boolean");
  assert.equal(typeof body.runtime?.nodeVersion, "string");
  assert.equal(typeof body.runtime?.memory?.rssBytes, "number");
  assert.equal(typeof body.runtime?.eventLoop?.jankCount, "number");
});
