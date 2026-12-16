import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const { resolveAcpClientVersion } = await jiti.import("./acp-engine.ts");

test("resolveAcpClientVersion reads runtime package version and removes stale 1.43.0", () => {
  const pkg = JSON.parse(readFileSync(path.join(process.cwd(), "package.json"), "utf8"));
  assert.equal(resolveAcpClientVersion(), pkg.version);
  const src = readFileSync(path.join(process.cwd(), "lib/execution-engines/acp-engine.ts"), "utf8");
  assert.doesNotMatch(src, /"1\.43\.0"/);
});
