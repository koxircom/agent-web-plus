import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { loadOptionalAsset, loadXlsxEngine, isValidOptionalAssetIntegrity } = await jiti.import("./optional-assets.ts");

test("isValidOptionalAssetIntegrity validates sha256 SRI and optional hex sha256", () => {
  assert.equal(isValidOptionalAssetIntegrity({ path: "/agent-web-assets/xlsx.js", integrity: "sha256-abcDEF123+/=" }), true);
  assert.equal(isValidOptionalAssetIntegrity({ path: "/agent-web-assets/xlsx.js", integrity: "md5-invalid" }), false);
  assert.equal(isValidOptionalAssetIntegrity({ path: "", integrity: "sha256-abc=" }), false);
  assert.equal(isValidOptionalAssetIntegrity({ path: "/a.js", integrity: "sha256-abc=", sha256: "bad" }), false);
});

test("loadXlsxEngine rejects tampered SRI before touching DOM", async () => {
  const appended = [];
  const win = {
    document: {
      head: { appendChild: (el) => appended.push(el) },
      createElement: () => ({ dataset: {}, remove() {} }),
    },
  };
  await assert.rejects(
    () => loadOptionalAsset("xlsx-engine", win, {
      "xlsx-engine": { path: "/agent-web-assets/tampered.js", integrity: "md5-invalid" },
    }),
    /完整性校验/,
  );
  assert.equal(appended.length, 0);
});

test("loadXlsxEngine deduplicates concurrent script loads, enforces SRI, and caches by path", async () => {
  const appended = [];
  const win = {
    document: {
      head: { appendChild: (el) => appended.push(el) },
      createElement: () => ({ dataset: {}, remove() {} }),
    },
  };
  const manifest = {
    "xlsx-engine": {
      path: "/agent-web-assets/xlsx-engine-test.js",
      integrity: "sha256-testDigest123=",
    },
  };

  const p1 = loadXlsxEngine(win, manifest);
  const p2 = loadXlsxEngine(win, manifest);
  assert.equal(appended.length, 1);
  assert.equal(appended[0].src, "/agent-web-assets/xlsx-engine-test.js");
  assert.equal(appended[0].integrity, "sha256-testDigest123=");
  assert.equal(appended[0].crossOrigin, "anonymous");
  assert.equal(appended[0].dataset.piOptionalAsset, "xlsx-engine");

  const fakeXlsx = { read: () => ({ SheetNames: [], Sheets: {} }), utils: { sheet_to_json: () => [] } };
  win.XLSX = fakeXlsx;
  appended[0].onload();

  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1, fakeXlsx);
  assert.equal(r2, fakeXlsx);

  // Subsequent load returns cached instance without adding a second script tag
  const r3 = await loadXlsxEngine(win, manifest);
  assert.equal(r3, fakeXlsx);
  assert.equal(appended.length, 1);
});

test("loadXlsxEngine cleans up script element on load error", async () => {
  let removed = false;
  const appended = [];
  const win = {
    document: {
      head: { appendChild: (el) => appended.push(el) },
      createElement: () => ({ dataset: {}, remove() { removed = true; } }),
    },
  };
  const manifest = {
    "xlsx-engine": { path: "/agent-web-assets/xlsx-fail.js", integrity: "sha256-testDigest123=" },
  };
  const p = loadXlsxEngine(win, manifest);
  appended[0].onerror();
  await assert.rejects(() => p, /加载失败/);
  assert.equal(removed, true);
});
