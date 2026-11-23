import assert from "node:assert/strict";
import test, { after } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const agentDir = await mkdtemp(join(tmpdir(), "pi-codex-connections-route-"));
process.env.PI_CODING_AGENT_DIR = agentDir;
after(() => rm(agentDir, { recursive: true, force: true }));

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd(), "server-only": "next/dist/compiled/server-only/empty.js" },
  moduleCache: false,
});
const route = await jiti.import("./route.ts");
const legacyRoute = await jiti.import("../route.ts");

function request(method, body, headers = {}) {
  return new Request("http://127.0.0.1/api/execution-engines/connections", {
    method,
    headers: { host: "127.0.0.1", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

test("connections API enforces same-origin checks and explicit locked migration", async () => {
  const crossOrigin = await route.GET(request("GET", undefined, {
    origin: "http://attacker.invalid",
    "sec-fetch-site": "cross-site",
  }));
  assert.equal(crossOrigin.status, 403);

  const initial = await route.GET(request("GET"));
  assert.equal(initial.status, 200);
  assert.equal((await initial.json()).migrationRequired, false);

  const settings = await jiti.import("@/lib/execution-engine-settings");
  await settings.saveExecutionEngineSettings({
    defaultEngine: "pi",
    codex: {
      enabled: true,
      url: "http://legacy.example",
      username: "route-user",
      password: "synthetic-route-secret",
    },
  }, { agentDir });

  const blockedCreate = await route.POST(request("POST", {
    operation: "create",
    expectedRevision: 0,
    connection: { name: "new", url: "http://new.example" },
  }, { "content-type": "application/json", origin: "http://127.0.0.1" }));
  assert.equal(blockedCreate.status, 409);
  assert.equal((await blockedCreate.json()).code, "LEGACY_MIGRATION_REQUIRED");

  const migrated = await route.POST(request("POST", {
    operation: "migrate-legacy",
    expectedRevision: 0,
  }, { "content-type": "application/json", origin: "http://127.0.0.1" }));
  assert.equal(migrated.status, 200);
  const migratedBody = await migrated.json();
  assert.equal(migratedBody.registry.connections[0].id, "legacy");
  assert.equal(JSON.stringify(migratedBody).includes("synthetic-route-secret"), false);
  assert.equal(Object.hasOwn(migratedBody.registry.connections[0], "password"), false);

  const missingContentType = await route.POST(request("POST", {
    operation: "select", expectedRevision: 1, id: "legacy",
  }));
  assert.equal(missingContentType.status, 415);

  const blockedLegacyWrite = await legacyRoute.PUT(request("PUT", {
    codex: { url: "http://changed.example" },
  }, { "content-type": "application/json", origin: "http://127.0.0.1" }));
  assert.equal(blockedLegacyWrite.status, 409);

  const oldPublicSettings = await legacyRoute.GET(request("GET"));
  assert.equal(oldPublicSettings.status, 200);
  assert.equal(JSON.stringify(await oldPublicSettings.json()).includes("synthetic-route-secret"), false);

  const after = await route.GET(request("GET"));
  const snapshot = await after.json();
  assert.equal(snapshot.migrationRequired, false);
  assert.equal(JSON.stringify(snapshot).includes("synthetic-route-secret"), false);
});
