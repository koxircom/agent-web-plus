import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

const root = process.cwd();
const read = (rel) => readFile(path.join(root, rel), "utf8");

test("ConfigEntityPicker keeps dropdown menus accessible, never auto-focuses search, and isolates inline toggle clicks", async () => {
  const [pickerSrc, modelsDropdownSrc, globalsCss, settingsCss] = await Promise.all([
    read("components/ConfigEntityPicker.tsx"),
    read("components/models-config/ModelsProviderDropdown.tsx"),
    read("app/globals.css"),
    read("app/settings.css"),
  ]);

  assert.doesNotMatch(pickerSrc, /autoFocus/i);
  assert.doesNotMatch(pickerSrc, /searchInputRef|filterInputRef/);
  assert.match(pickerSrc, /data-config-entity-picker=\{pickerId\}/);
  assert.match(pickerSrc, /data-config-entity-picker-trigger="true"/);
  assert.match(pickerSrc, /data-config-entity-picker-menu="true"/);
  assert.match(pickerSrc, /data-config-entity-picker-filter="true"/);
  assert.match(pickerSrc, /document\.addEventListener\("pointerdown", onPointerDown, true\)/);
  assert.match(pickerSrc, /window\.addEventListener\("keydown", onKeyDown, true\)/);
  assert.match(pickerSrc, /event\.stopPropagation\(\);[\s\S]*?event\.stopImmediatePropagation\?\.\(\)/);
  assert.match(pickerSrc, /className="config-entity-picker-option-aside"[\s\S]*?onClick=\{\(event\) => event\.stopPropagation\(\)\}/);
  assert.match(pickerSrc, /className="config-entity-picker-actions"[\s\S]*?if \(isOpen\) close\(\);/);
  assert.match(modelsDropdownSrc, /event\.stopImmediatePropagation\?\.\(\)/);

  assert.match(globalsCss, /--ow-menu-selected:/);
  assert.match(globalsCss, /\.config-entity-picker-menu\s*\{[\s\S]*?border-radius:\s*var\(--ow-radius-menu,\s*13px\)/);
  assert.match(globalsCss, /\.config-entity-picker-option-row\.is-active\s*\{[\s\S]*?var\(--ow-menu-selected/);
  assert.match(globalsCss, /\.config-entity-picker-action\.is-primary:hover:not\(:disabled\)[\s\S]*?var\(--ow-cta-hover/);
  assert.match(globalsCss, /\.config-entity-picker-option-main\s*\{[\s\S]*?border-radius:\s*var\(--ow-radius-menu-item,\s*8px\)/);
  assert.match(globalsCss, /\.account-wb-split\s*\{[\s\S]*?display:\s*flex;[\s\S]*?flex-direction:\s*column;/);
  assert.match(settingsCss, /\.config-split-view\.has-entity-picker\s*\{[\s\S]*?flex-direction:\s*column;/);
  assert.match(settingsCss, /\.models-provider-dropdown-bar\s*\{[\s\S]*?display:\s*flex;/);
  assert.match(settingsCss, /\.models-provider-dropdown-option\.is-active\s*\{[\s\S]*?var\(--ow-menu-selected/);
});

test("all 7 settings and account master-detail panels use unified top dropdown pickers without nested sidebars", async () => {
  const [modelsSrc, agentsSrc, skillsSrc, pluginsSrc, mcpSrc, usersSrc, groupsSrc, modelsDropdownSrc] =
    await Promise.all([
      read("components/ModelsConfig.tsx"),
      read("components/AgentsConfig.tsx"),
      read("components/SkillsConfig.tsx"),
      read("components/PluginsConfig.tsx"),
      read("components/McpConfig.tsx"),
      read("components/account-permissions/UsersTab.tsx"),
      read("components/account-permissions/GroupsTab.tsx"),
      read("components/models-config/ModelsProviderDropdown.tsx"),
    ]);

  assert.doesNotMatch(modelsSrc, /<ConfigSidebar\b/);
  assert.match(modelsSrc, /<ModelsProviderDropdown\b/);
  assert.equal((modelsSrc.match(/const hasUnsavedConfigChanges =/g) ?? []).length, 1);
  assert.doesNotMatch(modelsDropdownSrc, /autoFocus/i);

  for (const [name, src] of [
    ["AgentsConfig", agentsSrc],
    ["SkillsConfig", skillsSrc],
    ["PluginsConfig", pluginsSrc],
    ["McpConfig", mcpSrc],
  ]) {
    assert.doesNotMatch(src, /<ConfigSidebar\b/, `${name} must not mount ConfigSidebar`);
    assert.match(src, /<ConfigEntityPicker\b/, `${name} must mount ConfigEntityPicker`);
    assert.match(src, /<ConfigEntityOption\b/, `${name} must render ConfigEntityOption rows`);
    assert.doesNotMatch(src, /autoFocus/i, `${name} must not auto-focus search`);
  }

  for (const [name, src] of [
    ["UsersTab", usersSrc],
    ["GroupsTab", groupsSrc],
  ]) {
    assert.doesNotMatch(src, /account-wb-list-pane/, `${name} must not render middle aside pane`);
    assert.match(src, /<ConfigEntityPicker\b/, `${name} must mount ConfigEntityPicker`);
    assert.match(src, /<ConfigEntityOption\b/, `${name} must render ConfigEntityOption rows`);
  }

  // Skills & Plugins expose manual filter + inline toggle switches inside dropdown
  assert.match(skillsSrc, /pickerId="skills"[\s\S]*?searchable/);
  assert.match(skillsSrc, /aside=\{[\s\S]*?<ConfigSwitch/);
  assert.match(pluginsSrc, /pickerId="plugins"[\s\S]*?searchable/);
  assert.match(pluginsSrc, /aside=\{[\s\S]*?<ConfigSwitch/);
});

test("EnabledModelsBanner renders compact single-line status strip while preserving path tooltip and action hooks", async () => {
  const enabledSrc = await read("components/EnabledModelsSection.tsx");
  const settingsCss = await read("app/settings.css");

  assert.match(enabledSrc, /className="enabled-models-banner-pill"[\s\S]*?title=\{view\.settingsPath\}/);
  assert.match(enabledSrc, /className="enabled-models-banner-stale"/);
  assert.match(enabledSrc, /onClick=\{controller\.pruneStale\}/);
  assert.match(enabledSrc, /onClick=\{controller\.clearScope\}/);
  assert.match(settingsCss, /\.enabled-models-banner-pill\s*\{/);
  assert.match(settingsCss, /\.enabled-models-banner-stale\s*\{/);
});
