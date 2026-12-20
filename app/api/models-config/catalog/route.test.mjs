import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test, { beforeEach, afterEach } from "node:test";
import { createJiti } from "jiti";
import { NextRequest } from "next/server.js";

const projectRoot = fileURLToPath(new URL("../../../..", import.meta.url));
const jiti = createJiti(import.meta.url, {
  alias: { "@": projectRoot },
  interopDefault: true,
  moduleCache: false,
});

const { GET } = await jiti.import("./route.ts");
const originalFetch = globalThis.fetch;

beforeEach(() => {
  globalThis.__piModelsDevCatalogCache = undefined;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  globalThis.__piModelsDevCatalogCache = undefined;
});

test("catalog builtin=1 returns built-in pi-ai pricing match", async () => {
  const res = await GET(new NextRequest("http://127.0.0.1:30141/api/models-config/catalog?builtin=1&q=claude-sonnet-4-5&provider=anthropic"));
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.source, "pi-sdk-builtin");
  assert.ok(data.match, "expected built-in pricing match");
  assert.equal(typeof data.match.cost.input, "number");
  assert.equal(typeof data.match.cost.output, "number");
});

test("catalog pricing=1&refresh=1 fetches models.dev fresh data and bypasses stale cache", async () => {
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    const price = fetchCount === 1 ? 3 : 2.5;
    return new Response(
      JSON.stringify({
        anthropic: {
          id: "anthropic",
          name: "Anthropic",
          models: {
            "claude-sonnet-4-5": {
              id: "claude-sonnet-4-5",
              name: "Claude Sonnet 4.5",
              limit: { context: 200000, output: 64000 },
              cost: { input: price, output: 15, cache_read: 0.3, cache_write: 3.75 },
            },
          },
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };

  const r1 = await GET(new NextRequest("http://127.0.0.1:30141/api/models-config/catalog?pricing=1&refresh=1&q=claude-sonnet-4-5&provider=anthropic"));
  assert.equal(r1.status, 200);
  const d1 = await r1.json();
  assert.equal(d1.source, "models.dev");
  assert.equal(d1.match.cost.input, 3);
  assert.equal(fetchCount, 1);

  const r2 = await GET(new NextRequest("http://127.0.0.1:30141/api/models-config/catalog?pricing=1&refresh=1&q=claude-sonnet-4-5&provider=anthropic"));
  assert.equal(r2.status, 200);
  const d2 = await r2.json();
  assert.equal(d2.source, "models.dev");
  assert.equal(d2.match.cost.input, 2.5);
  assert.equal(fetchCount, 2);
});

test("catalog pricing=1 gracefully falls back to built-in pricing when models.dev fails", async () => {
  globalThis.fetch = async () => {
    throw new Error("offline network unreachable");
  };

  const res = await GET(new NextRequest("http://127.0.0.1:30141/api/models-config/catalog?pricing=1&refresh=1&q=claude-sonnet-4-5&provider=anthropic"));
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.source, "pi-sdk-builtin-fallback");
  assert.match(data.remoteError || "", /offline/);
  assert.ok(data.match, "fallback must still find built-in match");
  assert.equal(typeof data.match.cost.input, "number");
});
