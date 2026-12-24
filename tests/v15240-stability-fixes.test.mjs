import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createJiti } from "jiti";

const root = path.resolve(import.meta.dirname, "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { supportsServerNavigationIndex } = await jiti.import("../hooks/useNavigationIndex.ts");

test("supportsServerNavigationIndex skips plain Pi sessions and allows codex/acp", () => {
  assert.equal(supportsServerNavigationIndex("01a2977b-0b9c-7649-9ab6-d6d865b7dc66"), false);
  assert.equal(supportsServerNavigationIndex(null), false);
  assert.equal(supportsServerNavigationIndex("codex:thread-1"), true);
  assert.equal(supportsServerNavigationIndex("acp:session-1"), true);
});

test("ChatMinimap clears stale loadError once full history is already loaded", () => {
  const src = read("components/ChatMinimap.tsx");
  assert.match(src, /if \(!historyState\.hasEarlierMessages && loadError\)\s*\{\s*setLoadError\(false\);/);
  assert.match(src, /readMinimapHistoryState\(latestLoadedUsers\)\.hasEarlierMessages/);
});

test("error boundaries and root layout wire automatic single-shot ChunkLoadError recovery", () => {
  for (const rel of ["app/error.tsx", "app/global-error.tsx", "components/ChunkLoadRecoveryListener.tsx"]) {
    const src = read(rel);
    assert.match(src, /isChunkLoadError/);
    assert.match(src, /shouldAutoReloadForChunkError/);
    assert.match(src, /window\.location\.reload\(\)/);
  }
  const layout = read("app/layout.tsx");
  assert.match(layout, /<ChunkLoadRecoveryListener\s*\/>/);
});
