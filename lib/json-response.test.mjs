import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { jsonResponse } = await createJiti(import.meta.url, { tsconfigPaths: true }).import("./json-response.ts");

test("JSON responses remain unencoded for the HTTP server to negotiate", async () => {
  for (const accept of ["gzip", "gzip;q=0, br", "br", ""]) {
    const response = jsonResponse(
      new Request("http://localhost/test", { headers: { "Accept-Encoding": accept } }),
      { value: "session list ".repeat(200) },
      { headers: { "Cache-Control": "private, no-store" } },
    );
    assert.equal(response.headers.get("Content-Encoding"), null);
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    assert.equal((await response.json()).value, "session list ".repeat(200));
  }
});
