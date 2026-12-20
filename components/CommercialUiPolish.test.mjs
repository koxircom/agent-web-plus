import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("bundles self-hosted Inter Variable font and applies --font-sans typography defaults", async () => {
  for (const rel of [
    "public/fonts/InterVariable-latin.woff2",
    "public/fonts/InterVariable-latin-ext.woff2",
    "public/fonts/Inter-LICENSE.txt",
    "public/fonts/Inter-PROVENANCE.json",
  ]) {
    assert.equal(existsSync(path.join(root, rel)), true, `missing ${rel}`);
  }

  const layout = await readFile(path.join(root, "app/layout.tsx"), "utf8");
  assert.match(layout, /InterVariable-latin\.woff2/);
  assert.match(layout, /variable:\s*"--font-inter"/);
  assert.match(layout, /inter\.variable/);

  const globals = await readFile(path.join(root, "app/globals.css"), "utf8");
  assert.match(globals, /--font-sans:\s*var\(--font-inter\)/);
  assert.match(globals, /html,\s*body\s*\{[\s\S]*?font-family:\s*var\(--font-sans\);[\s\S]*?font-feature-settings:\s*"cv02",\s*"cv03",\s*"cv04",\s*"cv11";/);
  assert.match(globals, /@supports not selector\(::-webkit-scrollbar\)\s*\{\s*\.settings-dialog-main,\s*\.settings-section-tabs[\s\S]*?scrollbar-width:\s*thin;/);
});

test("project dropdown uses compact eye icons instead of bulky hide/restore labels", async () => {
  const dropdown = await readFile(
    path.join(root, "components/session-sidebar/SessionSidebarProjectDropdown.tsx"),
    "utf8",
  );
  assert.match(dropdown, /aria-label=\{`\$\{t\("sidebar\.hideProject"\)\}: \$\{project\.root\}`\}/);
  assert.match(dropdown, /aria-label=\{`\$\{t\("sidebar\.restoreProject"\)\}: \$\{project\.root\}`\}/);
  assert.doesNotMatch(dropdown, />\s*\{t\("sidebar\.hideProject"\)\}\s*<\/button>/);
  assert.doesNotMatch(dropdown, />\s*\{t\("sidebar\.restoreProject"\)\}\s*<\/button>/);
  assert.match(dropdown, /className="project-dropdown-action-btn"/);
  assert.match(dropdown, /className="project-dropdown-action-btn is-restore"/);
});

test("v1.37.0 unifies scrollbar thickness (--ow-scrollbar-size: 8px) across chat, sidebar, settings, and minimap preview", async () => {
  const globals = await readFile(path.join(root, "app/globals.css"), "utf8");
  assert.match(globals, /--ow-scrollbar-size:\s*8px;/);
  assert.match(globals, /\[data-pi-native-scroll-owner\]::-webkit-scrollbar,[\s\S]*?\[data-pi-native-session-scroll\]::-webkit-scrollbar\s*\{[\s\S]*?var\(--ow-scrollbar-size,\s*8px\)/);
  assert.match(globals, /::highlight\(awp-find-match\)/);
  assert.match(globals, /::highlight\(awp-find-active\)/);

  const settingsCss = await readFile(path.join(root, "app/settings.css"), "utf8");
  assert.doesNotMatch(settingsCss, /\.settings-section-tabs::-webkit-scrollbar\s*\{\s*width:\s*4px;/);

  const enhCss = await readFile(path.join(root, "app/enhancements.css"), "utf8");
  assert.match(enhCss, /html\.pi-enh-scrollbar-active[\s\S]*?var\(--ow-scrollbar-size,\s*8px\)/);

  const minimapCss = await readFile(path.join(root, "components/ChatMinimap.module.css"), "utf8");
  assert.match(minimapCss, /@supports not selector\(::-webkit-scrollbar\)\s*\{\s*\.preview\s*\{\s*scrollbar-width:\s*thin;/);
  assert.match(minimapCss, /\.preview::-webkit-scrollbar\s*\{[\s\S]*?var\(--ow-scrollbar-size,\s*8px\)/);

  const chatWindow = await readFile(path.join(root, "components/ChatWindow.tsx"), "utf8");
  assert.match(chatWindow, /ChatSessionFindBar/);
  assert.match(chatWindow, /applySessionFindHighlights/);

  const sidebarHook = await readFile(
    path.join(root, "components/session-sidebar/useSessionSidebarSearchState.ts"),
    "utf8",
  );
  assert.match(sidebarHook, /event\.shiftKey/);
});
