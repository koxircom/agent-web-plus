import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { GET } = await jiti.import("./route.ts");

test("export route marks dynamic file-URL import with webpackIgnore to eliminate Critical dependency warnings", () => {
  const source = readFileSync(new URL("./route.ts", import.meta.url), "utf8");
  const dynamicImports = [...source.matchAll(/\bimport\s*\(([^)]+)\)/g)].map((m) => m[1].trim());
  for (const arg of dynamicImports) {
    if (arg.startsWith('"') || arg.startsWith("'")) continue;
    assert.match(
      arg,
      /^\/\*\s*webpackIgnore:\s*true\s*\*\//,
      `Dynamic import argument must start with /* webpackIgnore: true */: ${arg}`,
    );
  }
});

test("export route rejects invalid or unsupported Codex session ids and missing Pi sessions cleanly", async (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), "awp-export-route-"));
  const prevDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = tmp;
  t.after(() => {
    if (prevDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevDir;
    rmSync(tmp, { recursive: true, force: true });
  });

  const validCodexId = "codex:00000000-0000-4000-8000-000000000001";
  const unsupportedCodexRes = await GET(new Request("http://127.0.0.1/api/sessions/codex/export"), {
    params: Promise.resolve({ id: validCodexId }),
  });
  assert.equal(unsupportedCodexRes.status, 501);

  const malformedCodexRes = await GET(new Request("http://127.0.0.1/api/sessions/codex:bad/export"), {
    params: Promise.resolve({ id: "codex:bad" }),
  });
  assert.equal(malformedCodexRes.status, 400);

  const missingPiRes = await GET(new Request("http://127.0.0.1/api/sessions/00000000-0000-4000-8000-000000000000/export"), {
    params: Promise.resolve({ id: "00000000-0000-4000-8000-000000000000" }),
  });
  assert.equal(missingPiRes.status, 404);
});
