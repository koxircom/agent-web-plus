import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Script } from "node:vm";
import ts from "typescript";

const tabSettingsSource = await readFile(new URL("./BrowserTabSettings.tsx", import.meta.url), "utf8");
const panelSource = await readFile(new URL("./SettingsPanel.tsx", import.meta.url), "utf8");
const ompSectionSource = await readFile(new URL("./settings/OmpCapabilitiesSection.tsx", import.meta.url), "utf8");
const changePasswordSource = await readFile(new URL("./settings/ChangePasswordForm.tsx", import.meta.url), "utf8");
const usersPanelSource = await readFile(new URL("./settings/UsersSettingsPanel.tsx", import.meta.url), "utf8");
const myAccountTabSource = await readFile(new URL("./account-permissions/MyAccountTab.tsx", import.meta.url), "utf8");
const sectionMetaSource = await readFile(new URL("./SettingsSectionMeta.tsx", import.meta.url), "utf8");
const isolatedHostSource = await readFile(new URL("./IsolatedSettingsHost.tsx", import.meta.url), "utf8");
const cssSource = await readFile(new URL("../app/settings.css", import.meta.url), "utf8");
const globalCssSource = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
const shellSource = (
  await Promise.all([
    readFile(new URL("./AppShell.tsx", import.meta.url), "utf8"),
    readFile(new URL("./app-shell/AppShellSidebar.tsx", import.meta.url), "utf8"),
    readFile(new URL("./app-shell/AppShellModals.tsx", import.meta.url), "utf8"),
    readFile(new URL("./app-shell/AppShellToolbar.tsx", import.meta.url), "utf8"),
    readFile(new URL("./app-shell/useAppShellLayoutAndPanels.ts", import.meta.url), "utf8"),
    readFile(new URL("./app-shell/useAppShellFileAndTrustOps.ts", import.meta.url), "utf8"),
  ])
).join("\n");
const shortcutSource = await readFile(new URL("./SettingsShortcuts.tsx", import.meta.url), "utf8");
const sidebarSource = await readFile(new URL("./SessionSidebar.tsx", import.meta.url), "utf8");
const agentSessionPanelSource = await readFile(new URL("./AgentSessionPanel.tsx", import.meta.url), "utf8");
const themeSource = await readFile(new URL("../hooks/useTheme.ts", import.meta.url), "utf8");
const themeOptionsSource = await readFile(new URL("../lib/theme.ts", import.meta.url), "utf8");
const enSource = await readFile(new URL("../lib/i18n/messages/en.ts", import.meta.url), "utf8");
const zhSource = await readFile(new URL("../lib/i18n/messages/zh-CN.ts", import.meta.url), "utf8");
const loginSource = await readFile(new URL("../app/login/page.tsx", import.meta.url), "utf8");
const stackedDialogSource = await readFile(new URL("../lib/stacked-dialog.ts", import.meta.url), "utf8");

test("opens one settings panel from direct sidebar shortcuts", () => {
  assert.match(shellSource, /<SettingsPanel/);
  assert.match(shellSource, /setSettingsSection\(section\)/);
  assert.match(shellSource, /initialSection=\{settingsSection\}/);
  assert.match(shortcutSource, /t\("common\.settings"\)/);
  assert.match(shortcutSource, /<SettingsSectionIcon section=\{id\} size=\{14\} strokeWidth=\{2\} \/><span>\{label\}<\/span>/);
  assert.match(shellSource, /<SettingsShortcuts cwd=\{piExecutionReady \? projectTrustCwd : null\} onOpen=\{setSettingsSection\}/);
  assert.doesNotMatch(shellSource, /\["plugins", translate\("common\.plugins"\)\]/);
  assert.doesNotMatch(shellSource, /setModelsConfigOpen|setSkillsConfigOpen|setAgentsConfigOpen|setPluginsConfigOpen/);
});

test("keeps every requested configuration surface inside the settings panel", () => {
  for (const section of ["general", "models", "skills", "agents", "plugins", "mcp", "execution-engine", "collaboration"]) {
    assert.match(panelSource, new RegExp(`id: "${section}"`));
  }
  for (const component of ["ModelsConfig", "SkillsConfig", "AgentsConfig", "PluginsConfig", "McpConfig"]) {
    assert.match(panelSource, new RegExp(`<${component} embedded`));
  }
});

test("Settings › MCP works without a project, and only project sections fall back to General", () => {
  // Mounted with or without a cwd, and remounted when the project changes.
  assert.match(panelSource, /\{sectionHost\("mcp", <McpConfig embedded key=\{cwd \?\? ""\} cwd=\{cwd\} [^\n]*onClose=\{onClose\} \/>\)\}/);
  assert.doesNotMatch(panelSource, /cwd && sectionHost\("mcp"/);
  // The panel marks project-only rows and routes a stale project-only section
  // back to General when the project disappears.
  assert.match(panelSource, /\{ id: "skills", label: t\("common\.skills"\), requiresProject: true \}/);
  assert.match(panelSource, /\{ id: "agents", label: t\("common\.agents"\), requiresProject: true \}/);
  assert.match(panelSource, /\{ id: "plugins", label: t\("common\.plugins"\), requiresProject: true \}/);
  assert.match(panelSource, /\{ id: "mcp", label: t\("settings\.mcp"\), requiresProject: false \}/);
  assert.match(panelSource, /if \(target\.requiresProject && !cwdRef\.current\) return false;/);
  assert.match(panelSource, /if \(isProjectReq && !cwd\) \{\s*activateSection\("general"\);/);
  // The sidebar shortcuts ask the same function instead of naming sections by hand.
  assert.match(shortcutSource, /const disabled = settingsSectionRequiresProject\(id\) && !cwd;/);
  assert.doesNotMatch(shellSource, /section !== "models"/);
  // Its own glyph, not the Plugins fallback.
  assert.match(sectionMetaSource, /if \(section === "mcp"\) return <svg \{\.\.\.common\}>/);
  assert.doesNotMatch(shortcutSource, /from "\.\/SettingsPanel"/);
  for (const source of [enSource, zhSource]) assert.match(source, /"settings\.mcp": "MCP"/);
});

test("restores the settings section and each list detail selection", async () => {
  assert.match(shortcutSource, /getLastSettingsSection\(cwd\)/);
  assert.match(panelSource, /setLastSettingsSection\(initialSection\)/);
  assert.match(panelSource, /setLastSettingsSection\(nextSection\)/);
  for (const name of ["ModelsConfig", "SkillsConfig", "AgentsConfig", "PluginsConfig", "McpConfig"]) {
    assert.match(
      await readFile(new URL(`./${name}.tsx`, import.meta.url), "utf8"),
      /getLastSettingsSelection/,
    );
  }
});

test("keeps visited settings sections mounted and contains nested Escape handling", async () => {
  const modelsSource = (
    await Promise.all([
      readFile(new URL("./ModelsConfig.tsx", import.meta.url), "utf8"),
      readFile(new URL("./models-config/AddProviderPicker.tsx", import.meta.url), "utf8"),
      readFile(new URL("./models-config/ProviderAuthDetails.tsx", import.meta.url), "utf8"),
    ])
  ).join("\n");
  assert.match(panelSource, /mountedSections\.has\(id\)/);
  assert.match(panelSource, /hidden=\{section !== id\}/);
  // Settings closes on an Escape nothing nearer handled (lib/stacked-dialog.test.mjs pins the phases).
  assert.match(panelSource, /useEffect\(\(\) => listenForPanelEscape\(document, onClose\), \[onClose\]\);/);
  assert.doesNotMatch(panelSource, /addEventListener\("keydown"/);
  // An Escape that cancels an IME composition is the input method's, not a request to close.
  assert.match(stackedDialogSource, /if \(event\.key !== "Escape" \|\| event\.defaultPrevented \|\| cancelsComposition\(event\)\) return;/);
  assert.match(modelsSource, /e\.preventDefault\(\);\s*e\.stopPropagation\(\);\s*onClose\(\);/);
});

test("focus moves into Settings as it opens and back to its opener as it closes", () => {
  // Left on the composer a bare /mcp opened Settings from, Escape stopped a running agent
  // and Settings stayed open (lib/stacked-dialog.test.mjs runs focusModalPanel()).
  assert.match(panelSource, /returnFocusRef\.current \?\?= focusModalPanel\(document, panel, \{/);
  assert.match(panelSource, /restoreTextEntry: !window\.matchMedia\?\.\("\(pointer: coarse\)"\)\.matches/);
  assert.match(panelSource, /queueMicrotask\(\(\) => \{\s*if \(panel\?\.isConnected\) return;\s*returnFocusRef\.current\?\.\(\);/);
  assert.match(panelSource, /<div\n\s*ref=\{dialogRef\}\n\s*role="dialog"\n\s*aria-modal="true"\n\s*aria-label=\{t\("settings\.title"\)\}\n\s*tabIndex=\{-1\}/);
  // The dialog element is not a control: no focus ring around the whole page.
  assert.match(cssSource, /\.settings-dialog-backdrop:focus \{\n\s*outline: none;\n\}/);
});

test("Settings › MCP offers Trust through the page's trust dialog, which opens above Settings", () => {
  // AppShell owns trust: its status and its dialog opener go through SettingsPanel to McpConfig.
  assert.match(shellSource, /<SettingsPanel[\s\S]*?projectTrust=\{piExecutionReady \? projectTrust : null\}\n\s*onOpenTrustDialog=\{piExecutionReady \? openProjectTrustDialog : undefined\}[\s\S]*?\/>/);
  assert.match(panelSource, /<McpConfig embedded key=\{cwd \?\? ""\} cwd=\{cwd\} trust=\{projectTrust\} onTrustProject=\{onOpenTrustDialog\} onProjectTrustChanged=\{onProjectTrustChanged\} onClose=\{onClose\} \/>/);
  // The banner and Settings open the same dialog, for the same folder Settings shows.
  assert.match(shellSource, /const openProjectTrustDialog = useCallback\(\(\) => \{\n\s*if \(\!piExecutionReady\) return;\n\s*setProjectTrustError\(null\);\n\s*setProjectTrustDialogOpen\(true\);\n\s*\}, \[piExecutionReady\]\);/);
  assert.match(shellSource, /onClick=\{openProjectTrustDialog\}/);
  assert.match(shellSource, /<SettingsPanel\n\s*resolveReturnFocus=\{resolveSettingsReturnFocus\}\n\s*cwd=\{piExecutionReady \? projectTrustCwd : null\}/);
  assert.match(shellSource, /<ProjectTrustDialog\n\s*cwd=\{projectTrustCwd\}/);
  // Rendered after Settings and stacked above it.
  assert.ok(shellSource.indexOf("<ProjectTrustDialog") > shellSource.indexOf("<SettingsPanel"));
  const zIndex = (selector) => Number(cssSource.match(new RegExp(`\\${selector} \\{[^}]*z-index: (\\d+);`))?.[1]);
  assert.ok(zIndex(".project-trust-backdrop") > zIndex(".settings-dialog-backdrop"));
  // Escape there closes only the dialog: ProjectTrustDialog.test.mjs and lib/stacked-dialog.test.mjs.
});

test("an Add in Settings › MCP hands the folder's new trust to the page, which every section reloads on", () => {
  // Adding a project server writes .pi/mcp.json (the folder now requires trust) and may trust a
  // fresh folder in the same step; the page takes that status only for the folder Settings shows.
  assert.match(shellSource, /<SettingsPanel[\s\S]*?onProjectTrustChanged=\{piExecutionReady \? handleProjectTrustChanged : undefined\}[\s\S]*?\/>/);
  assert.match(shellSource, /const handleProjectTrustChanged = useCallback\(\(cwd: string, status: ProjectTrustStatus\) => \{\n\s*if \(cwd === projectTrustCwd\) setProjectTrust\(status\);\n\s*\}, \[projectTrustCwd\]\);/);
  // Nothing was rebuilt on the server, so the chat keeps its session key.
  const handler = shellSource.slice(shellSource.indexOf("const handleProjectTrustChanged"), shellSource.indexOf("}, [projectTrustCwd]);", shellSource.indexOf("const handleProjectTrustChanged")));
  assert.doesNotMatch(handler, /setSessionKey|setModelsRefreshKey/);
});

test("trusting from Settings › MCP reloads, in place, the other mounted sections whose answer depends on trust", async () => {
  // Visited sections stay mounted (hidden), so each one that reads trust takes the page's
  // status. Still keyed by cwd alone: a remount would drop an install under way or a draft.
  for (const name of ["SkillsConfig", "AgentsConfig", "PluginsConfig"]) {
    assert.match(panelSource, new RegExp(`<${name} embedded key=\\{cwd\\} cwd=\\{cwd\\}[^\\n]*? trust=\\{projectTrust\\} `), name);
  }
  const read = (name) => readFile(new URL(`./${name}.tsx`, import.meta.url), "utf8");
  const [skills, plugins, agents] = await Promise.all(["SkillsConfig", "PluginsConfig", "AgentsConfig"].map(read));
  // Skills and Plugins report "not loaded" and disable the Project scope from the trust at load
  // time: a new decision loads the list again, keeping the selection and update checks; the
  // first load stays the cwd effect's.
  for (const [src, load] of [[skills, "loadSkills"], [plugins, "loadPlugins"]]) {
    assert.match(src, new RegExp(
      "const trustKey = projectTrustReloadKey\\(trust\\);\\n\\s*const loadedTrustKeyRef = useRef\\(trustKey\\);\\n\\s*useEffect\\(\\(\\) => \\{\\n"
      + "\\s*if \\(loadedTrustKeyRef\\.current === trustKey\\) return;\\n\\s*loadedTrustKeyRef\\.current = trustKey;\\n"
      + `\\s*void ${load}\\(\\);\\n\\s*\\}, \\[trustKey, ${load}\\]\\);`,
    ), load);
  }
  // Agents: only the model list (GET /api/models leaves out an untrusted project's extensions).
  assert.match(agents, /const response = await fetch\(`\/api\/models\?cwd=\$\{encodeURIComponent\(cwd\)\}`[\s\S]*?\}, \[cwd, trustKey\]\);/);
  // Models reads models.json, auth and enabledModels, none of which follows trust.
  assert.match(panelSource, /sectionHost\("models", <ModelsConfig embedded cwd=\{cwd\} onClose=\{onClose\} \/>\)/);
});

test("offers five palettes and system theme selection with native radios", () => {
  for (const preference of ["light", "dark", "black", "mist", "rose", "pine", "auto"]) {
    assert.match(themeOptionsSource, new RegExp(`id: "${preference}"`));
  }
  assert.match(panelSource, /THEME_OPTIONS\.map/);
  assert.match(panelSource, /type="radio"/);
  assert.match(panelSource, /setThemePreference\(option\.id\)/);
  assert.match(themeSource, /const setThemePreference = useCallback/);
});

test("keeps language selection in General settings", () => {
  assert.match(panelSource, /t\("common\.language"\)/);
  assert.match(panelSource, /className="settings-select settings-language-select"/);
  assert.match(panelSource, /setLocale\(event\.target\.value/);
});

test("groups chat display controls together without row backgrounds", () => {
  const appearanceSection = panelSource.slice(
    panelSource.indexOf('{t("settings.appearance")}'),
    panelSource.indexOf('{t("settings.chat")}'),
  );
  const chatSection = panelSource.slice(
    panelSource.indexOf('{t("settings.chat")}'),
    panelSource.indexOf("{shellSettings?.isWindows"),
  );

  assert.doesNotMatch(appearanceSection, /settings-chat-content/);
  assert.match(chatSection, /className="settings-chat-options"/);
  assert.equal((chatSection.match(/className="settings-chat-option(?: |")/g) ?? []).length, 4);
  assert.equal((chatSection.match(/<ConfigSwitch/g) ?? []).length, 2);
  for (const key of ["thinkingExpandedDefault", "chatContentWidth", "chatContentFontSize", "quoteSelection"]) {
    assert.match(chatSection, new RegExp(`t\\("settings\\.${key}"\\)`));
  }
  assert.doesNotMatch(panelSource, /ThinkingIcon|settings-thinking-/);
  const chatOptionStyles = cssSource.match(/\.settings-chat-option \{[\s\S]*?\}/)?.[0] ?? "";
  assert.match(chatOptionStyles, /font-size: 12px/);
  assert.doesNotMatch(chatOptionStyles, /background/);
});

test("keeps General free of divider rows", () => {
  assert.match(panelSource, /className="settings-dialog-header"/);
  assert.match(cssSource, /\.settings-dialog-header \{[\s\S]*?display: flex[\s\S]*?align-items: center[\s\S]*?min-height: 50px/);
  assert.doesNotMatch(panelSource, /sections\.find\(\(item\) => item\.id === section\)/);
  assert.doesNotMatch(panelSource, /<section style=\{\{[^}]*borderBottom/);
  assert.doesNotMatch(panelSource, /borderLeft: index > 0/);
});

test("uses one vertical sidebar navigation at every viewport", () => {
  assert.doesNotMatch(panelSource, /settings-mobile-section-picker/);
  assert.match(panelSource, /className="settings-section-tabs"/);
  assert.match(panelSource, /className="settings-section-tab"/);
  assert.match(cssSource, /\.settings-section-tab \{[\s\S]*?width: 100%/);
  assert.match(cssSource, /\.settings-section-icon \{[\s\S]*?flex-shrink: 0/);
  assert.doesNotMatch(cssSource, /\.settings-section-tab(?::[^\s{]+)?::after/);
  assert.match(cssSource, /\.settings-section-tab\[aria-current="page"\] \{[^}]*color: var\(--text\)/);
  assert.match(cssSource, /\.settings-section-tab:focus-visible:not\(\[aria-current="page"\]\)/);
  assert.match(cssSource, /\.settings-section-tab:focus-visible\[aria-current="page"\][\s\S]*?outline: 2px solid var\(--accent\)/);
  assert.doesNotMatch(panelSource, /width: isMobile \? "100%" : 188/);
  assert.match(panelSource, /<main className="settings-dialog-main">/);
  assert.doesNotMatch(panelSource, /<style>/);
});

test("labels agent profiles as sub-agents", () => {
  assert.match(enSource, /"common\.agents": "Sub-agents"/);
  assert.match(enSource, /"agents\.new": "New sub-agent"/);
  assert.match(zhSource, /"common\.agents": "子代理"/);
  assert.match(zhSource, /"agents\.new": "新建子代理"/);
});

test("uses the child-session robot glyph for the sub-agents tab", () => {
  const robotGlyph = /<rect x="5" y="7" width="14" height="11" rx="2" \/>\s*<path d="M9 11h\.01M15 11h\.01M9 15h6M12 7V4M10 4h4" \/>/;
  assert.match(sectionMetaSource, robotGlyph);
  assert.match(agentSessionPanelSource, robotGlyph);
  assert.match(sectionMetaSource, /section === "agents"[\s\S]*?className="settings-section-icon is-agent"/);
  assert.match(cssSource, /\.settings-section-icon\.is-agent \{[\s\S]*?transform: scale\(1\.25\)/);
});

test("uses the compact controls glyph for General", () => {
  assert.match(sectionMetaSource, /section === "general"[\s\S]*?<path d="M20 7h-9M14 17H5" \/>[\s\S]*?<circle cx="7" cy="7" r="3" \/>[\s\S]*?<circle cx="17" cy="17" r="3" \/>/);
});

test("keeps password authentication to one login field and one settings action", () => {
  assert.match(loginSource, /multiUserEnabled && \(/);
  assert.equal((loginSource.match(/<input\b/g) ?? []).length, 2);
  assert.match(loginSource, /type=\{showPassword \? "text" : "password"\}/);
  assert.doesNotMatch(loginSource, /type="email"/);
  assert.match(loginSource, /autoComplete="current-password"/);
  assert.match(loginSource, /safeLoginDestination\(destination, window\.location\.origin\)/);
  assert.match(panelSource, /fetch\("\/api\/web-auth", \{ method: "DELETE" \}\)/);
  assert.match(panelSource, /t\("auth\.logOut"\)/);
  assert.match(loginSource, /className="web-login-composer"[\s\S]*?type=\{showPassword \? "text" : "password"\}[\s\S]*?<button type="submit"/);
  assert.match(globalCssSource, /\.web-login-composer \{[\s\S]*?display: flex;[\s\S]*?border-radius: 14px/);
});

test("provides React-owned childless isolated host for remaining extension sections and native maintenance", () => {
  // Extension sections keep IsolatedSettingsHost; maintenance, notifications, and tags are native React.
  assert.equal((panelSource.match(/<IsolatedSettingsHost/g) ?? []).length, 1);
  assert.match(isolatedHostSource, /useSyncExternalStore\(subscribe, getRenderer, noServerRenderer\)/);
  assert.match(isolatedHostSource, /className="settings-extension-loading" role=\{mountFailed \? "alert" : "status"\}/);
  assert.match(isolatedHostSource, /ref=\{hostRef\}[\s\S]*?data-host-id=\{id\}[\s\S]*?\/\>/);
  assert.match(isolatedHostSource, /useLayoutEffect\(/);
  assert.match(isolatedHostSource, /\[id, renderer, sectionId, mountAttempt(?:, active)?\]/);
  assert.doesNotMatch(panelSource, /cleanupRef|subscribeRenderer\(/);

  assert.match(panelSource, /<GeneralMaintenanceSection\s*\/>/);
  assert.match(panelSource, /<MaintenanceHost/);
  assert.match(panelSource, /className="settings-section-tab-row"/);
  assert.doesNotMatch(panelSource, /TabActionHost|settings-tab-action-host/);
  assert.match(panelSource, /onDoubleClick=\{\(\) => settingsExtensionRegistry\.invokeTabAction\(item\.id\)\}/);
});

test("enforces safe resizing lifecycle: no animating timers, pointercancel reverts, keyboard supports", () => {
  // 1. No unnecessary animation timer or isAnimating
  assert.doesNotMatch(panelSource, /animTimerRef|isAnimating|setIsAnimating/);
  assert.doesNotMatch(cssSource, /\.is-animating/);
  assert.match(cssSource, /\.settings-dialog-surface:not\(\.is-resizing\)/);

  // 2. pointercancel reverts to initial size without saving
  assert.match(panelSource, /handlePointerCancel/);
  assert.match(panelSource, /handlePointerUp/);
  assert.match(panelSource, /onLostPointerCapture=\{handleLostPointerCapture\}/);

  // 3. Keyboard resizing and double click reset
  assert.match(panelSource, /handleSidebarKeyDown/);
  assert.match(panelSource, /handleDialogResizerKeyDown/);
  assert.match(panelSource, /handleSidebarDoubleClick/);
  assert.match(panelSource, /handleDialogDoubleClick/);

  // 4. activateSection verifies target availability
  assert.match(panelSource, /if \(!target\) return false;/);
  assert.match(panelSource, /if \(target\.requiresProject && !cwd(?:Ref\.current)?\) return false;/);
});

test("groups the shared vertical navigation into three categories", () => {
  assert.match(panelSource, /SETTINGS_NAV_GROUPS/);
  assert.doesNotMatch(panelSource, /<optgroup/);
  assert.match(panelSource, /className="settings-nav-group"/);
  assert.match(panelSource, /className="settings-nav-group-title"/);
});

test("renders compact cards and unified settings rows in General settings", () => {
  assert.match(panelSource, /className="settings-general-section settings-card"/);
  assert.match(panelSource, /className="settings-card-header"/);
  assert.match(panelSource, /className="settings-card-title"/);
  assert.match(panelSource, /className="settings-chat-option settings-row"/);
  assert.match(panelSource, /className="settings-row-control settings-chat-range-control"/);
});

test("nav groups and system permissions use dedicated dictionary keys without uppercase drift", () => {
  assert.match(panelSource, /titleKey: "settings\.groupGeneral"/);
  assert.match(panelSource, /titleKey: "settings\.groupAgents"/);
  assert.match(panelSource, /titleKey: "settings\.groupData"/);
  assert.match(panelSource, /t\("settings\.systemPermissions"\)/);
  assert.doesNotMatch(panelSource, /locale\.startsWith\("zh"\)/);
});

test("general styles enforce full main width, 276px themes, switch row sizing and maintenance host styles", () => {
  // 1. General full main width without decorative 820px clamp
  assert.match(cssSource, /\.settings-general\s*\{[\s\S]*?max-width:\s*none;/);

  // 2. Switch row control retains compact width
  assert.match(cssSource, /\.settings-row\.is-switch-row\s+\.settings-row-control\s*\{[\s\S]*?min-width:\s*0;/);

  // 3. ThemeOptions widened to ~276px and responsive via container query
  assert.match(cssSource, /\.settings-theme-options\s*\{[\s\S]*?width:\s*276px;/);
  assert.match(cssSource, /@container\s+settings-main/);

  // 4. Nav group title no uppercase drift
  assert.doesNotMatch(cssSource, /\.settings-nav-group-title\s*\{[^}]*text-transform:\s*uppercase;/);

  // 5. Restored maintenance host shared headings and descriptions
  assert.match(cssSource, /\.settings-general-heading\s*\{/);
  assert.match(cssSource, /\.settings-general-description\s*\{/);
});

test("collaboration relay settings tab is registered natively with lazy loading and requires no project", () => {
  assert.match(panelSource, /\{ id: "collaboration", label: t\("settings\.collaboration"\), requiresProject: false \}/);
  assert.match(zhSource, /"settings\.collaboration": "协作接力"/);
  assert.match(sectionMetaSource, /export const loadCollaborationSettings = \(\) => import\("\.\/CollaborationSettings"\)\.then\(\(module\) => module\.CollaborationSettings\);/);
  assert.match(panelSource, /const CollaborationSettings = dynamic\(loadCollaborationSettings, \{ loading: \(props\) => <SettingsSectionLoading section="collaboration"/);
  assert.match(panelSource, /\{sectionHost\("collaboration", <CollaborationSettings \/>\)\}/);
  assert.match(sectionMetaSource, /if \(section === "collaboration"\) return <svg/);
  assert.match(cssSource, /\.settings-collaboration-panel/);
  assert.match(cssSource, /\.settings-collaboration-card/);
});

test("Browser tab settings has a dedicated native section with the shared editor", () => {
  assert.match(panelSource, /\{ id: "browser-tab", label: t\("settings.browserTab"\), requiresProject: false \}/);
  assert.match(panelSource, /sectionHost\("browser-tab", <BrowserTabSettings cwd=\{browserTabContext\?\.cwd \?\? cwd\}/);
  assert.match(tabSettingsSource, /id="settings-browser-tab-title"/);
  assert.match(tabSettingsSource, /id="settings-browser-tab-template"/);
  for(const label of ["Logo 颜色","标签页主题色","恢复默认","保存标签页设置"]) assert.ok(tabSettingsSource.includes(label));
});

test("General settings hosts the shared account-security and change-password card without duplicating in UsersSettingsPanel", () => {
  assert.match(panelSource, /data-settings-area="account-security"/);
  assert.match(panelSource, /data-settings-area="change-password"/);
  assert.match(panelSource, /t\("settings\.accountSecurity"\)/);
  assert.match(panelSource, /<ChangePasswordForm \/>/);
  assert.match(changePasswordSource, /data-web-user-change-password-form="true"/);
  assert.match(changePasswordSource, /action:\s*"change_password"/);
  assert.doesNotMatch(usersPanelSource, /action:\s*"change_password"|data-web-user-change-password-form/);

  // MyAccountTab reuses ChangePasswordForm for all users (including legacy pi admin) and aligns update_personal_rules
  assert.match(myAccountTabSource, /<ChangePasswordForm \/>/);
  assert.doesNotMatch(myAccountTabSource, /!currentUser\.isLegacyAdmin/);
  assert.match(myAccountTabSource, /action:\s*"update_personal_rules"/);
  assert.doesNotMatch(myAccountTabSource, /change_self_password|update_self_rules/);
});

test("enforces fail-closed capability gating for privileged panels and responsive self-protection in UsersSettingsPanel", () => {
  assert.match(panelSource, /const canManage = webUserCaps\.loaded && webUserCaps\.canManage;/);
  assert.match(panelSource, /\{showAdminSettings && <UsersSettingsPanel \/>\}/);
  assert.match(panelSource, /if \(!canManage\) return;/);
  assert.match(panelSource, /mountedSections\.has\(id\) && \(canManage \|\| MEMBER_ALLOWED_SETTINGS_SECTIONS\.has\(id\)\)/);
  assert.match(usersPanelSource, /const isCurrentUser = Boolean\(data\.currentUser\?\.id && data\.currentUser\.id === user\.id\);/);
  assert.match(usersPanelSource, /disabled=\{busy \|\| isCurrentUser\}/);
  assert.match(usersPanelSource, /disabled=\{busy \|\| isDeleting \|\| isCurrentUser\}/);
  assert.match(cssSource, /@container settings-main \(max-width: 580px\)[\s\S]*?\.users-settings-grid-3/);
});

test("OmpCapabilitiesSection validates /api/omp-features payloads so partial mock objects cannot crash SettingsPanel", () => {
  const sourceFile = ts.createSourceFile("OmpCapabilitiesSection.tsx", ompSectionSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const helpers = sourceFile.statements
    .filter((node) => ts.isFunctionDeclaration(node) && (node.name?.text === "isPlainObject" || node.name?.text === "isRedactedOmpFeaturesConfig"))
    .map((node) => ts.transpileModule(node.getText(sourceFile).replace(/^export\s+/, ""), { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText)
    .join("\n");
  const isRedactedOmpFeaturesConfig = new Script(`${helpers}\nisRedactedOmpFeaturesConfig;`).runInNewContext({});

  assert.equal(isRedactedOmpFeaturesConfig(null), false);
  assert.equal(isRedactedOmpFeaturesConfig({}), false);
  assert.equal(isRedactedOmpFeaturesConfig({ magicKeywords: {}, resilience: {} }), false);
  assert.equal(
    isRedactedOmpFeaturesConfig({
      magicKeywords: { enabled: true },
      gitSplitCommit: { enabled: true },
      resilience: { fallbackChains: {}, credentialPools: {} },
      hashlineEdit: { enabled: true },
      subagentSchema: { enabled: true },
      ttsr: { enabled: true, customRules: [] },
      watchdog: { enabled: false },
      stagedEdits: { enabled: false },
      virtualUris: { enabled: true },
    }),
    true,
  );
  assert.match(ompSectionSource, /if \(!isRedactedOmpFeaturesConfig\(data\?\.config\)\) return;/);
  assert.match(ompSectionSource, /if \(!res\.ok \|\| !isRedactedOmpFeaturesConfig\(data\?\.config\)\)/);
});
