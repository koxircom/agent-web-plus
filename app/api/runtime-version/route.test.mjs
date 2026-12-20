import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { moduleCache: false });
const { GET } = await jiti.import("./route.ts");

test("runtime version is local and cannot be cached", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = () => { throw new Error("upstream must not be called"); };
  try {
    const response = GET();
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal((await response.json()).version, process.env.NEXT_PUBLIC_APP_VERSION ?? "0.0.0");
  } finally {
    globalThis.fetch = original;
  }
});
