import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const sidebar = await readFile(new URL("./SessionSidebar.tsx", import.meta.url), "utf8");
const registry = await readFile(new URL("../enhancements/modules/02-plugin-registry-and-settings-schema.js", import.meta.url), "utf8");
const composer = await readFile(new URL("../enhancements/modules/05-composer-and-input-workflow.js", import.meta.url), "utf8");
const scheduler = await readFile(new URL("../enhancements/modules/06-chat-view-and-tool-cards.js", import.meta.url), "utf8");

test("native session search button owns the shortcut title and accessible label", () => {
  assert.match(sidebar, /title=\{`\$\{t\("sidebar\.toggleSessionSearch"\)\}\$\{sessionSearchShortcutEnabled \? " \(Ctrl\+F\)" : ""\}`\}/);
  assert.match(sidebar, /aria-label=\{`\$\{t\("sidebar\.toggleSessionSearch"\)\}\$\{sessionSearchShortcutEnabled \? " \(Ctrl\+F\)" : ""\}`\}/);
  assert.match(sidebar, /isEnhancementPluginEnabled as isEnhancementChatPluginEnabled/);
  assert.match(sidebar, /isEnhancementChatPluginEnabled\("session-search-shortcut"\)/);
  assert.match(sidebar, /setSessionSearchShortcutEnabled\(isEnhancementPluginFastActive\("session-search-shortcut"\)\)/);
  assert.match(sidebar, /addEventListener\(SESSION_SEARCH_PREFERENCES_EVENT, syncFromPreferences\)/);
  assert.match(sidebar, /addEventListener\("storage", syncFromStorage\)/);
});

test("shortcut preference changes notify the native sidebar while preserving the shortcut toggle", () => {
  const stateChange = registry.slice(registry.indexOf("function onPluginStateChanged"), registry.indexOf("function ", registry.indexOf("function onPluginStateChanged") + 1));
  assert.match(stateChange, /id === "session-search-shortcut" \|\| id === "session-search-project-folding"/);
  assert.match(stateChange, /dispatchEvent\(new Event\("pi:session-search-preferences-change"\)\)/);
  assert.doesNotMatch(stateChange, /syncSearchButtonHint/);
  assert.match(composer, /function handleSearchShortcutKeydown\(e\)[\s\S]*?if \(!isPluginEnabled\("session-search-shortcut"\)\) return;/);
  assert.match(composer, /addManagedListener\(document, "keydown", handleSearchShortcutKeydown, true\)/);
  assert.match(composer, /window\.__PI_ENH_TOGGLE_SESSION_SEARCH__ = toggleSessionSearch/);
});

test("legacy DOM title mutation and its bridge are removed", () => {
  assert.doesNotMatch(composer, /function syncSearchButtonHint/);
  assert.doesNotMatch(composer, /__PI_ENH_SYNC_SEARCH_BUTTON_HINT__/);
  assert.doesNotMatch(composer, /data-pi-orig-(?:title|aria)/);
  assert.doesNotMatch(registry, /syncSearchButtonHint/);
  assert.doesNotMatch(scheduler, /syncSearchButtonHint/);
});
