import assert from "node:assert/strict";
import test, { after, beforeEach } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "jiti";
import { NextRequest } from "next/server.js";

const original = {
  password: process.env.PI_WEB_PASSWORD,
  ancestors: process.env.PI_WEB_FRAME_ANCESTORS,
  agentDir: process.env.PI_CODING_AGENT_DIR,
};
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-frame-ancestors-"));
process.env.PI_CODING_AGENT_DIR = path.join(tmp, "agent");
const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});
const { proxy } = await jiti.import("../proxy.ts");
const { frameAncestorSources, pageFramingHeaders } = await jiti.import("./frame-ancestors.ts");

function restore(key, value) {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

beforeEach(() => {
  delete process.env.PI_WEB_PASSWORD;
  delete process.env.PI_WEB_FRAME_ANCESTORS;
});
after(() => {
  restore("PI_WEB_PASSWORD", original.password);
  restore("PI_WEB_FRAME_ANCESTORS", original.ancestors);
  restore("PI_CODING_AGENT_DIR", original.agentDir);
  fs.rmSync(tmp, { recursive: true, force: true });
});

function request(reqPath, headers = {}) {
  return new NextRequest(`http://127.0.0.1:30141${reqPath}`, {
    headers: { Host: "127.0.0.1:30141", ...headers },
  });
}

test("page navigation sends frame-ancestors 'self' and X-Frame-Options SAMEORIGIN", () => {
  const response = proxy(request("/"));
  assert.equal(response.headers.get("content-security-policy"), "frame-ancestors 'self'");
  assert.equal(response.headers.get("x-frame-options"), "SAMEORIGIN");
});

test("API routes get no page framing headers", () => {
  const response = proxy(request("/api/sessions"));
  assert.equal(response.headers.get("content-security-policy"), null);
  assert.equal(response.headers.get("x-frame-options"), null);
});

test("PI_WEB_FRAME_ANCESTORS extends frame-ancestors and omits X-Frame-Options", () => {
  process.env.PI_WEB_FRAME_ANCESTORS = "https://portal.example, http://localhost:*";
  const response = proxy(request("/"));
  assert.equal(
    response.headers.get("content-security-policy"),
    "frame-ancestors 'self' https://portal.example http://localhost:*",
  );
  assert.equal(response.headers.get("x-frame-options"), null);
  assert.deepEqual(frameAncestorSources("https://ok.example, https://a.example; script-src *"), ["https://ok.example"]);
  assert.deepEqual(pageFramingHeaders(" , ;"), [
    ["Content-Security-Policy", "frame-ancestors 'self'"],
    ["X-Frame-Options", "SAMEORIGIN"],
  ]);
});
