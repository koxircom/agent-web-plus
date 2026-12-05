import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const root = process.cwd();
const jiti = createJiti(import.meta.url, { alias: { "@": root }, interopDefault: true, moduleCache: false });

test("v1.30.7 safety labels use clear Chinese approval wording and distinct SVG menu", async () => {
  const helpers = await jiti.import("../components/app-shell/app-shell-helpers.ts");
  assert.equal(helpers.TOOL_SAFETY_LABELS.read_only, "只读模式");
  assert.equal(helpers.TOOL_SAFETY_LABELS.confirm_destructive, "帮我批准");
  assert.equal(helpers.TOOL_SAFETY_LABELS.auto, "完全访问权限");

  const [menuSrc, toolbarSrc, opsSrc, globalsCss] = await Promise.all([
    readFile(path.join(root, "components/ToolSafetyModeMenu.tsx"), "utf8"),
    readFile(path.join(root, "components/app-shell/AppShellToolbar.tsx"), "utf8"),
    readFile(path.join(root, "components/app-shell/useAppShellFileAndTrustOps.ts"), "utf8"),
    readFile(path.join(root, "app/globals.css"), "utf8"),
  ]);

  assert.match(menuSrc, /data-safety-mode-trigger="true"/);
  assert.match(menuSrc, /data-safety-mode-menu="true"/);
  assert.match(menuSrc, /role="menuitemradio"/);
  assert.match(menuSrc, /data-safety-option=\{optMode\}/);
  assert.match(menuSrc, /<ToolSafetyModeIcon mode=\{mode\} size=\{15\} \/>/);
  assert.match(toolbarSrc, /<ToolSafetyModeMenu\s/);
  assert.match(opsSrc, /handleSelectToolSafetyMode/);
  assert.match(globalsCss, /\.ow-safety-menu \{/);
  assert.match(globalsCss, /\.ow-safety-menu-item\.is-danger-active \{/);
});
