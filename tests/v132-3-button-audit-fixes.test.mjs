import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

const root = process.cwd();
const read = (rel) => readFile(path.join(root, rel), "utf8");

test("useInlineConfirm hook and .config-button-danger.is-confirming CSS provide unified two-step confirm behavior", async () => {
  const [hookSrc, settingsCss] = await Promise.all([
    read("hooks/useInlineConfirm.ts"),
    read("app/settings.css"),
  ]);

  assert.match(hookSrc, /export const INLINE_CONFIRM_TIMEOUT_MS = 4500;/);
  assert.match(hookSrc, /export function useInlineConfirm/);
  assert.match(hookSrc, /document\.addEventListener\("pointerdown", onPointerDown, true\)/);
  assert.match(hookSrc, /document\.addEventListener\("keydown", onKeyDown, true\)/);
  assert.match(hookSrc, /event\.stopImmediatePropagation\?\.\(\)/);
  assert.match(settingsCss, /\.config-button-danger\.is-confirming[\s\S]*?background:\s*#dc2626/);
});

test("archived session panels use unified useInlineConfirm and retire legacy settings-panels engine", async () => {
  const fs = await import("node:fs");
  assert.equal(fs.existsSync(path.join(root, "lib/native-settings-panels-engine.ts")), false);

  const [piArchivedSrc, codexArchivedSrc] = await Promise.all([
    read("components/settings/PiArchivedSessionsTab.tsx"),
    read("components/CodexArchivedPanel.tsx"),
  ]);

  assert.match(piArchivedSrc, /useInlineConfirm/);
  assert.match(piArchivedSrc, /isConfirming\("batch-delete"\)/);
  assert.match(piArchivedSrc, /isConfirming\("delete-before-date"\)/);
  assert.match(piArchivedSrc, /isConfirming\(deleteKey\)/);

  assert.match(codexArchivedSrc, /useInlineConfirm/);
  assert.match(codexArchivedSrc, /busyAction\?\.id === session\.id && busyAction\.kind === "restore"/);
  assert.match(codexArchivedSrc, /busyAction\?\.id === session\.id && busyAction\.kind === "delete"/);
});

test("AgentsConfig, TagsSettingsPanel, ProviderAuthDetails, and account management use non-blocking two-click inline confirmations", async () => {
  const [agentsSrc, tagsSrc, authSrc, usersTabSrc, groupsTabSrc, usersSettingsSrc] = await Promise.all([
    read("components/AgentsConfig.tsx"),
    read("components/settings/TagsSettingsPanel.tsx"),
    read("components/models-config/ProviderAuthDetails.tsx"),
    read("components/account-permissions/UsersTab.tsx"),
    read("components/account-permissions/GroupsTab.tsx"),
    read("components/settings/UsersSettingsPanel.tsx"),
  ]);

  assert.doesNotMatch(agentsSrc, /window\.confirm\(/);
  assert.match(agentsSrc, /useInlineConfirm/);
  assert.match(agentsSrc, /t\("i18n\.confirmDelete"\)/);
  assert.match(agentsSrc, /t\("i18n\.deleting"\)/);

  assert.match(tagsSrc, /useInlineConfirm/);
  assert.match(tagsSrc, /data-inline-confirm-id=\{tag\.id\}/);
  assert.match(tagsSrc, /is-confirming/);

  assert.match(authSrc, /useInlineConfirm/);
  assert.match(authSrc, /t\("i18n\.confirmDisconnect"\)/);
  assert.match(authSrc, /setDisconnecting\(true\)/);

  for (const src of [usersTabSrc, groupsTabSrc, usersSettingsSrc]) {
    assert.match(src, /useInlineConfirm/);
    assert.match(src, /is-confirming/);
    assert.match(src, /正在删除…/);
    assert.match(src, /确认删除/);
  }
});

test("ComposerQueue, Goal controls, ThinkingSelector, SavedPromptMenu, SessionRowMenu, and FileExplorer isolate Escape & outside-click resets", async () => {
  const [queueSrc, modeSrc, thinkingSrc, savedSrc, menuSrc, explorerSrc] = await Promise.all([
    read("components/ComposerQueue.tsx"),
    read("components/chat-input/NativeComposerModeControls.tsx"),
    read("components/ThinkingSelector.tsx"),
    read("components/SavedPromptMenu.tsx"),
    read("components/SessionRowMenu.tsx"),
    read("components/FileExplorer.tsx"),
  ]);

  assert.match(queueSrc, /target\?\.closest\("\.pi-enh-queue-delete-confirming"\)/);
  assert.match(queueSrc, /event\.stopImmediatePropagation\?\.\(\)/);
  assert.match(queueSrc, /4500/);

  assert.match(modeSrc, /deletingGoalRef/);
  assert.match(modeSrc, /goalDeleteBtnRef/);
  assert.match(modeSrc, /event\.stopImmediatePropagation\?\.\(\)/);
  assert.match(modeSrc, /4500/);

  assert.match(thinkingSrc, /window\.addEventListener\("pointerdown", outside, true\)/);
  assert.match(thinkingSrc, /window\.addEventListener\("keydown", escape, true\)/);
  assert.match(thinkingSrc, /event\.stopPropagation\(\)/);

  assert.match(savedSrc, /!event\.defaultPrevented/);
  assert.match(savedSrc, /event\.preventDefault\(\)/);

  assert.match(menuSrc, /deletingKind === "tag" \? "正在删除…"/);
  assert.match(menuSrc, /if \(!removeTag\) return;/);

  assert.match(explorerSrc, /actionsRef = useRef<HTMLDivElement>\(null\)/);
  assert.match(explorerSrc, /!confirmDiscard \|\| busyAction === "discard"/);
  assert.match(explorerSrc, /event\.stopImmediatePropagation\?\.\(\)/);
});
