import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const read = (relative) => readFileSync(new URL(relative, import.meta.url), "utf8");
const panel = read("./SettingsPanel.tsx");
const group = read("./SettingsGroup.tsx");
const globals = read("../app/globals.css");
const settings = read("../app/settings.css");

test("T3 group implementation and license are retained without a second settings store", () => {
  assert.match(group, /Copyright \(c\) 2026 T3 Tools Inc/);
  assert.match(group, /rounded-xl border border-border\/60 bg-card\/40 shadow-xs\/5/);
  assert.match(group, /data-slot="settings-group"/);
  assert.doesNotMatch(group, /useState|useEffect|localStorage|MutationObserver|setTimeout/);
  assert.equal((panel.match(/<SettingsGroup divided=\{false\}/g) ?? []).length, 3);
  assert.match(read("../THIRD_PARTY_NOTICES.md"), /T3 Tools Inc\.[\s\S]*Permission is hereby granted/);
});

test("pure-black tokens override the native dark root and preserve lifted surfaces", () => {
  const black = globals.match(/html\[data-theme="black"\],\s*\[data-theme="black"\]\s*\{([^}]+)\}/)?.[1];
  assert.ok(black);
  assert.match(black, /--bg:\s*#000000;/);
  assert.match(black, /--bg-panel:\s*#000000;/);
  assert.match(black, /--tool-bg:\s*#111111;/);
  assert.match(black, /color-scheme:\s*dark;/);
  assert.match(globals, /--color-card:\s*var\(--tool-bg\)/);
  assert.match(globals, /@import "tailwindcss" source\("\.\.\/"\)/);
});

test("theme previews use native palette tokens and settings tabs have no obsolete accent rail", () => {
  assert.match(panel, /data-theme=\{option\.id === "auto" \? undefined : option\.id\}/);
  assert.match(panel, /setThemePreference\(option\.id\)/);
  assert.doesNotMatch(settings, /\.settings-section-tab(?::[^\s{]+)?::after/);
  assert.doesNotMatch(settings, /\.settings-section-tab[^}]*transition:\s*all/s);
  assert.match(settings, /\.settings-theme-option-label\s*\{[^}]*white-space:\s*normal/s);
});

test("native theme owner subscribes to real storage changes without echo writes", () => {
  const hook = read("../hooks/useTheme.ts");
  assert.equal((hook.match(/window\.addEventListener\("storage", syncThemeFromStorage\)/g) ?? []).length, 1);
  assert.match(hook, /function syncThemeFromStorage\(event: StorageEvent\)[\s\S]*setThemeState\(preference, theme, false\)/);
});
