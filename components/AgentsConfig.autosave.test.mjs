import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const agentsSource = await readFile(new URL("./AgentsConfig.tsx", import.meta.url), "utf8");
const engineSource = await readFile(new URL("./ExecutionEngineSettings.tsx", import.meta.url), "utf8");
const tabSource = await readFile(new URL("./BrowserTabSettings.tsx", import.meta.url), "utf8");
const modelsSource = await readFile(new URL("./ModelsConfig.tsx", import.meta.url), "utf8");

test("AgentsConfig auto-saves discrete controls immediately, debounces/flushes text edits, and hides Save in clean edit mode", () => {
  assert.match(agentsSource, /const persistEditProfile = useCallback/);
  assert.match(agentsSource, /const flushPendingEdit = useCallback/);
  assert.match(agentsSource, /ModelSelector[\s\S]*?onChange=\{\(provider, modelId\) => update\("model", `\$\{provider\}\/\$\{modelId\}`, \{ immediate: true \}\)\}/);
  assert.match(agentsSource, /ModelSelector[\s\S]*?onClear=\{\(\) => update\("model", undefined, \{ immediate: true \}\)\}/);
  assert.match(agentsSource, /aria-label=\{t\("agents\.thinking"\)\}[\s\S]*?\{ immediate: true \}/);
  assert.match(agentsSource, /TOOL_OPTIONS\.map[\s\S]*?\{ immediate: true \}/);
  assert.match(agentsSource, /t\("agents\.loadSkills"\)[\s\S]*?\{ immediate: true \}/);
  assert.match(agentsSource, /t\("agents\.loadExtensions"\)[\s\S]*?\{ immediate: true \}/);
  assert.match(agentsSource, /t\("agents\.inheritContext"\)[\s\S]*?\{ immediate: true \}/);
  assert.match(agentsSource, /t\("agents\.background"\)[\s\S]*?\{ immediate: true \}/);
  assert.match(agentsSource, /onBlur=\{flushPendingEdit\}/);
  assert.match(agentsSource, /data-pi-agents-autosaved=/);
  assert.match(agentsSource, /\{\(creating \|\| Boolean\(error\)\) && \(\s*<ConfigButton\s+variant="primary"[\s\S]*?onClick=\{\(\) => void save\(\)\}/);
  assert.match(agentsSource, /const remove = async \(\) => \{[\s\S]*?pendingEditRef\.current = null;[\s\S]*?await saveQueueRef\.current\.catch\(\(\) => \{\}\);[\s\S]*?fetch\("\/api\/subagents\/profiles", \{[\s\S]*?method: "DELETE"/);
  assert.match(agentsSource, /const toggleProfileEnabled = useCallback[\s\S]*?pendingEditRef\.current[\s\S]*?enabled/);
});

test("ExecutionEngineSettings auto-saves defaultEngine select and hides legacy Save button when clean", () => {
  assert.match(engineSource, /aria-label="默认执行引擎"[\s\S]*?overrideSettings: nextSettings/);
  assert.match(engineSource, /默认执行引擎已切换为 Codex（已自动保存）/);
  assert.match(engineSource, /const hasUnsavedLegacyInputs = savedLegacy !== null/);
  assert.match(engineSource, /\{\(hasUnsavedLegacyInputs \|\| saving \|\| Boolean\(saveError\)\) && \(\s*<ConfigButton variant="primary"/);
});

test("BrowserTabSettings auto-saves presets and auto-color resets immediately", () => {
  assert.match(tabSource, /const updateAndAutoSave = \(patch: Partial<BrowserTabAppearance>\)/);
  assert.match(tabSource, /onClick=\{\(\) => updateAndAutoSave\(\{ titleTemplate: template \}\)\}/);
  assert.match(tabSource, /onClick=\{\(\) => updateAndAutoSave\(\{ \[key\]: "" \}\)\}/);
  assert.match(tabSource, /\{\(changed \|\| saving\) && \(\s*<ConfigButton size="small" variant="primary" aria-label="保存标签页设置"/);
});

test("ModelsConfig auto-saves discrete model order, deletion, and toggle/select edits without hiding manual draft Save", () => {
  assert.match(modelsSource, /const persistConfigSnapshot = useCallback/);
  assert.match(modelsSource, /function hasEmptyModelId/);
  assert.match(modelsSource, /isDiscreteChange && !loading && !loadError && !hasEmptyModelId\(nextConfig\)/);
  assert.match(modelsSource, /const applyModelOrder = useCallback[\s\S]*?persistConfigSnapshot\(change\.config\)/);
  assert.match(modelsSource, /const deleteModels = useCallback[\s\S]*?persistConfigSnapshot\(next\)/);
});
