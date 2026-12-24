import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

test("session row height is reduced to ~88% consistently across sidebar primitives and metadata engines", () => {
  const primitives = read("components/session-sidebar/SessionSidebarPrimitives.tsx");
  const nativeEngine = read("lib/native-sidebar-metadata-engine.ts");
  const fallbackEngine = read("lib/sidebar/session-metadata.ts");
  assert.ok(primitives.includes("export const SESSION_LIST_ITEM_HEIGHT = 32;"));
  assert.ok(primitives.includes("export const SESSION_TAG_ROW_EXTRA = 21;"));
  for (const source of [nativeEngine, fallbackEngine]) {
    assert.ok(source.includes("const SESSION_NORMAL_ITEM_HEIGHT = 32;"));
    assert.ok(source.includes("const SESSION_TAG_ROW_EXTRA = 21;"));
  }
  const enhCss = read("app/enhancements.css");
  assert.doesNotMatch(enhCss, /\.pi-enh-session-row-host\[data-pi-enh-has-tags="true"\]:not\(\[data-pi-enh-has-odoo-addons="true"\]\)\s*\{[^}]*height:\s*60px\s*!important;/);
  assert.match(enhCss, /\.pi-enh-session-row-host\[data-pi-enh-has-tags="true"\]:not\(\[data-pi-enh-has-odoo-addons="true"\]\)\s*\{[^}]*height:\s*53px\s*!important;/);
});
