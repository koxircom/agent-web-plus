import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  applyOptimisticEnabledModels,
  enabledModelsBulkActions,
  enabledModelsProviderToggle,
  filterEnabledModels,
  isLastEnabledModel,
  providerBadgeLabel,
  stalePatternProvider,
  stalePatternsForProvider,
} = await jiti.import("./enabled-models-helpers.ts");

const source = await readFile(new URL("./EnabledModelsSection.tsx", import.meta.url), "utf8");
const customSectionSource = await readFile(new URL("./models-config/CustomProviderModelsSection.tsx", import.meta.url), "utf8");
const modelsConfigSource = (
  await Promise.all([
    readFile(new URL("./ModelsConfig.tsx", import.meta.url), "utf8"),
    readFile(new URL("./models-config/ProviderDetail.tsx", import.meta.url), "utf8"),
    readFile(new URL("./models-config/ProviderAuthDetails.tsx", import.meta.url), "utf8"),
    readFile(new URL("./models-config/CustomProviderModelsSection.tsx", import.meta.url), "utf8"),
  ])
).join("\n");
const cssSource = await readFile(new URL("../app/settings.css", import.meta.url), "utf8");

const entry = (id, enabled, extra = {}) => ({
  id,
  name: id.toUpperCase(),
  ref: `anthropic/${id}`,
  enabled,
  ...extra,
});

function view(models, overrides = {}) {
  return {
    allEnabled: false,
    patterns: ["anthropic/*"],
    stalePatterns: [],
    enabledTotal: models.filter((model) => model.enabled).length,
    availableTotal: models.length,
    providers: [{
      id: "anthropic",
      name: "Anthropic",
      kind: "builtin",
      enabledCount: models.filter((model) => model.enabled).length,
      models,
    }],
    scope: "global",
    editable: true,
    ...overrides,
  };
}

test("the filter matches model ids and display names", () => {
  const models = [entry("sonnet", true), entry("opus", false)];
  assert.deepEqual(filterEnabledModels(models, "opu").map((model) => model.id), ["opus"]);
  assert.deepEqual(filterEnabledModels(models, "SONNET").map((model) => model.id), ["sonnet"]);
  assert.equal(filterEnabledModels(models, "   ").length, 2);
});

test("bulk actions only offer the direction that changes something", () => {
  const models = [entry("sonnet", true), entry("opus", false)];
  // Other providers keep models on, so both directions are live here.
  const actions = enabledModelsBulkActions(view(models, { enabledTotal: 4 }), models);
  assert.deepEqual(actions.enableRefs, ["anthropic/opus"]);
  assert.deepEqual(actions.disableRefs, ["anthropic/sonnet"]);
  assert.equal(actions.canEnable, true);
  assert.equal(actions.canDisable, true);

  const allOn = [entry("sonnet", true), entry("opus", true)];
  assert.equal(enabledModelsBulkActions(view(allOn), allOn).canEnable, false);
});

test("a bulk disable that would empty the scope is withheld", () => {
  const models = [entry("sonnet", true), entry("opus", false)];
  const actions = enabledModelsBulkActions(view(models), models);
  assert.equal(actions.canDisable, false);
  assert.deepEqual(actions.disableRefs, ["anthropic/sonnet"]);
});

test("a bulk disable stays available while other providers keep models on", () => {
  const models = [entry("sonnet", true)];
  const scoped = view(models, { enabledTotal: 3, availableTotal: 5 });
  assert.equal(enabledModelsBulkActions(scoped, models).canDisable, true);
});

test("read-only project scope disables both bulk actions", () => {
  const models = [entry("sonnet", true), entry("opus", false)];
  const readOnly = view(models, { scope: "project", editable: false, enabledTotal: 4 });
  const actions = enabledModelsBulkActions(readOnly, models);
  assert.equal(actions.canEnable, false);
  assert.equal(actions.canDisable, false);
});

test("the last enabled model is locked on", () => {
  const models = [entry("sonnet", true), entry("opus", false)];
  const single = view(models);
  assert.equal(isLastEnabledModel(single, models[0]), true);
  assert.equal(isLastEnabledModel(single, models[1]), false);
  assert.equal(isLastEnabledModel(view(models, { enabledTotal: 2 }), models[0]), false);
});

test("the sidebar badge only appears while the selector is narrowed", () => {
  const models = [entry("sonnet", true), entry("opus", false)];
  assert.equal(providerBadgeLabel(view(models), "anthropic"), "1/2");
  assert.equal(providerBadgeLabel(view(models, { allEnabled: true }), "anthropic"), null);
  assert.equal(providerBadgeLabel(view(models), "openai"), null);
  assert.equal(providerBadgeLabel(null, "anthropic"), null);
});

test("edits are serialized so two writes cannot race on the settings file", () => {
  assert.match(
    source,
    /if \(pendingRef\.current\) \{\s*\n\s*const idx = queuedRef\.current\.findIndex\(\(item\) => item\.key === key\);\s*\n\s*if \(idx >= 0\) queuedRef\.current\[idx\] = \{ key, body \};\s*\n\s*else queuedRef\.current\.push\(\{ key, body \}\);\s*\n\s*return;/,
  );
  assert.match(source, /queuedRef\.current\.shift\(\)/);
  assert.match(source, /pendingRef\.current = key;/);
  assert.match(source, /const busy = pending !== null;/);
});

test("an unfiltered bulk action is resolved by the server, a filtered one by refs", () => {
  assert.match(
    source,
    /if \(filtered\) controller\.setModels\(bulkKey, refs, enabled\);\s*\n\s*else controller\.setProvider\(provider\.id, enabled\);/,
  );
});

test("known refusals are shown as localized text, not raw server strings", () => {
  assert.match(source, /"last-model": "models\.enabledLastModel"/);
  assert.match(source, /"project-scope": "models\.enabledProjectScope"/);
  assert.match(source, /failure\.messageKey \? t\(failure\.messageKey\) : failure\.message/);
});

test("switches are locked while the scope is not editable, not while another write is in flight", () => {
  assert.match(source, /disabled=\{!view\?\.editable \|\| lastOne\}/);
  assert.match(customSectionSource, /disabled=\{!editable \|\| lastOne\}/);
  // The switch that is waiting still shows its own progress.
  assert.match(source, /loading=\{pending === model\.ref\}/);
  assert.match(customSectionSource, /loading=\{pending === runtimeModel\.ref\}/);
});

function twoProviderView() {
  return {
    allEnabled: false,
    patterns: ["anthropic/*", "openai/*"],
    stalePatterns: [],
    enabledTotal: 2,
    availableTotal: 3,
    providers: [
      {
        id: "anthropic",
        name: "Anthropic",
        kind: "builtin",
        enabledCount: 1,
        models: [entry("sonnet", true), entry("opus", false)],
      },
      {
        id: "openai",
        name: "OpenAI",
        kind: "builtin",
        enabledCount: 1,
        models: [{ id: "gpt", name: "GPT", ref: "openai/gpt", enabled: true }],
      },
    ],
    scope: "global",
    settingsPath: "~/.pi/agent/settings.json",
    editable: true,
  };
}

test("a toggle predicts its outcome so the switch moves on the click", () => {
  const before = twoProviderView();

  const disabled = applyOptimisticEnabledModels(before, { op: "models", refs: ["anthropic/sonnet"], enabled: false });
  assert.equal(disabled?.providers[0].models[0].enabled, false);
  assert.equal(disabled?.providers[0].enabledCount, 0);
  assert.equal(disabled?.enabledTotal, 1, "the other provider keeps its model on");
  // The view it was derived from is untouched.
  assert.equal(before.providers[0].models[0].enabled, true);
  assert.equal(before.enabledTotal, 2);

  const enabled = applyOptimisticEnabledModels(before, { op: "models", refs: ["anthropic/opus"], enabled: true });
  assert.equal(enabled?.providers[0].models[1].enabled, true);
  assert.equal(enabled?.enabledTotal, 3);
  assert.equal(enabled?.allEnabled, true);

  const providerOff = applyOptimisticEnabledModels(before, { op: "provider", provider: "anthropic", enabled: false });
  assert.equal(providerOff?.providers[0].enabledCount, 0);
  assert.equal(providerOff?.enabledTotal, 1);

  const cleared = applyOptimisticEnabledModels(before, { op: "clear" });
  assert.equal(cleared?.enabledTotal, 3);
  assert.equal(cleared?.allEnabled, true);
});

test("an edit that would empty the scope, or cannot be predicted, is not guessed", () => {
  const single = view([entry("sonnet", true)]);
  assert.equal(applyOptimisticEnabledModels(single, { op: "models", refs: ["anthropic/sonnet"], enabled: false }), null);
  assert.equal(applyOptimisticEnabledModels(single, { op: "provider", provider: "anthropic", enabled: false }), null);
  assert.equal(applyOptimisticEnabledModels(single, { op: "models", refs: ["openai/gpt"], enabled: true }), null);
  assert.equal(applyOptimisticEnabledModels(single, { op: "provider", provider: "openai", enabled: true }), null);
  assert.equal(applyOptimisticEnabledModels(null, { op: "clear" }), null);
  const readOnly = view([entry("sonnet", true)], { scope: "project", editable: false });
  assert.equal(applyOptimisticEnabledModels(readOnly, { op: "clear" }), null);
});

test("the panel writes through the cached runtime and rebuilds it in the background", async () => {
  const routeSource = await readFile(new URL("../app/api/models/enabled/route.ts", import.meta.url), "utf8");
  const putSource = routeSource.slice(routeSource.indexOf("export async function PUT"));
  assert.match(putSource, /loadContext\(resolved\.cwd, \{ cachedRuntime: true \}\)/);
  assert.match(putSource, /void getCachedModelRuntimeWithExtensions\(\)\.catch\(\(\) => \{\}\);/);
  // A refused write still puts the predicted view back.
  assert.match(source, /if \(optimisticView && previousView\) \{\s*\n\s*viewRef\.current = previousView;\s*\n\s*setView\(previousView\);/);
});

test("custom providers render per-model switches and bulk actions inside ProviderDetail", () => {
  assert.match(modelsConfigSource, /<CustomProviderModelsSection/);
  assert.match(customSectionSource, /onChange=\{\(checked\) => enabledModels\.setModels\(runtimeModel\.ref, \[runtimeModel\.ref\], checked\)\}/);
  assert.match(customSectionSource, /if \(filtered\) enabledModels\.setModels\(bulkKey, refs, enabled\);\s*\n\s*else enabledModels\.setProvider\(providerName, enabled\);/);
  // Nothing about it is explained in body text any more.
  assert.doesNotMatch(source, /enabledCustomHint/);
  assert.doesNotMatch(source, /provider\.kind === "custom"/);
});

test("why a switch cannot move is visible text it points at, never only its tooltip", () => {
  // Custom provider switches point at visible notes for unsaved, empty, project-scope, and last-model states.
  assert.match(customSectionSource, /<div id=\{customEmptyNoteId\} className="enabled-models-note">\{t\("models\.enabledCustomEmpty"\)\}<\/div>/);
  assert.match(customSectionSource, /<div id=\{unsavedNoteId\} className="enabled-models-note">\{t\("models\.enabledUnsavedHint"\)\}<\/div>/);
  assert.match(customSectionSource, /describedBy=\{!runtimeProvider \? customEmptyNoteId : unsavedNoteId\}/);
  // A built-in provider's rows and Disable all point at the section's notes.
  assert.match(source, /\{showLastModelNote && <div id=\{lastModelNoteId\} className="enabled-models-note">\{t\("models\.enabledLastModel"\)\}<\/div>\}/);
  assert.match(source, /describedBy=\{!editable \? scopeNoteId : lastOne \? lastModelNoteId : undefined\}/);
  // No reason lives in a label or a title any more.
  assert.doesNotMatch(source, /title=\{[^}]*enabledLastModel/);
  assert.doesNotMatch(source, /label=\{[^}]*(enabledLastModel|enabledCustomEmpty|FAILURE_KEYS)/);
  assert.doesNotMatch(customSectionSource, /label=\{[^}]*(enabledLastModel|enabledCustomEmpty|enabledUnsavedHint)/);
});

test("the provider switch is on only while every model of the provider is", () => {
  const providerOf = (models, overrides = {}) => {
    const full = view(models, overrides);
    return [full, { ...full.providers[0], kind: "custom" }];
  };

  // Other providers keep models on, so both directions are live here.
  const [allOn, allOnProvider] = providerOf([entry("sonnet", true), entry("opus", true)], { enabledTotal: 4 });
  assert.deepEqual(enabledModelsProviderToggle(allOn, allOnProvider), { checked: true, blocked: false, reason: null });

  // A partial selection reads as off, and one click completes it.
  const [partial, partialProvider] = providerOf([entry("sonnet", true), entry("opus", false)], { enabledTotal: 4 });
  assert.deepEqual(enabledModelsProviderToggle(partial, partialProvider), { checked: false, blocked: false, reason: null });

  const [none, noneProvider] = providerOf([entry("sonnet", false), entry("opus", false)], { enabledTotal: 3 });
  assert.deepEqual(enabledModelsProviderToggle(none, noneProvider), { checked: false, blocked: false, reason: null });
});

test("the provider switch is locked when it would empty the scope or the file is read-only", () => {
  const lockedOn = view([entry("sonnet", true), entry("opus", true)], { enabledTotal: 2 });
  assert.deepEqual(
    enabledModelsProviderToggle(lockedOn, { ...lockedOn.providers[0], kind: "custom" }),
    { checked: true, blocked: true, reason: "last-model" },
  );

  const readOnly = view([entry("sonnet", true), entry("opus", false)], {
    scope: "project",
    editable: false,
    enabledTotal: 4,
  });
  assert.deepEqual(
    enabledModelsProviderToggle(readOnly, { ...readOnly.providers[0], kind: "custom" }),
    { checked: false, blocked: true, reason: "project-scope" },
  );
});

test("the section is mounted for built-in, api-key, and custom providers", () => {
  assert.match(
    modelsConfigSource,
    /provider\.loggedIn && <EnabledModelsSection providerId=\{provider\.id\} controller=\{enabledModels\} \/>/,
  );
  assert.match(
    modelsConfigSource,
    /provider\.configured && <EnabledModelsSection providerId=\{provider\.id\} controller=\{enabledModels\} \/>/,
  );
  assert.match(modelsConfigSource, /<EnabledModelsBanner controller=\{enabledModels\} \/>/);
  assert.match(modelsConfigSource, /<CustomProviderModelsSection[\s\S]*?providerName=\{name\}/);
});

test("the banner offers to prune unmatched entries only when there are some", () => {
  assert.match(source, /className="enabled-models-banner-pill"[\s\S]*?title=\{view\.settingsPath\}/);
  assert.match(source, /view\.editable && stale > 0 && \(/);
  assert.match(source, /onClick=\{controller\.pruneStale\}/);
  assert.match(source, /const pruneStale = useCallback\(\(\) => mutate\("prune", \{ op: "prune" \}\)/);
});

test("a missing custom provider is not blamed on a sign-in", () => {
  const switchSource = source.slice(
    source.indexOf("export function EnabledModelsProviderSwitch"),
    source.indexOf("export function EnabledModelsSection"),
  );
  assert.match(switchSource, /"models\.enabledCustomEmpty"/);
  assert.doesNotMatch(switchSource, /enabledUnavailable/);
});

test("the section carries the usage heading font and no rule above it", () => {
  assert.match(source, /<span className="enabled-models-title">/);
  const title = cssSource.slice(cssSource.indexOf(".enabled-models-title {"));
  assert.match(title.slice(0, title.indexOf("}")), /font-size: 13px;[\s\S]*font-weight: 600;/);
  const section = cssSource.slice(cssSource.indexOf(".enabled-models-section {"));
  assert.doesNotMatch(section.slice(0, section.indexOf("}")), /border-top/);
});

test("saving models.json resyncs the switches with the pre-save intent", () => {
  assert.match(modelsConfigSource, /enabledModels\.resync\(renames, modelRenames\)/);
  assert.match(modelsConfigSource, /collectModelRenames\(config, savedModelIdsRef\.current, renamesRef\.current\)/);
  assert.match(modelsConfigSource, /savedProvidersRef\.current\.has\(original\)/);
  // Providers that were fully enabled stay fully enabled across the save.
  assert.match(source, /provider\.enabledCount === provider\.models\.length\)\s*\n\s*\.map\(\(provider\) => provider\.id\)/);
});

test("a save landing mid-toggle is queued in FIFO order, not dropped", () => {
  assert.match(source, /queuedRef = useRef<Array<\{ key: string; body: MutationBody \}>>\(\[\]\);/);
  assert.match(source, /queuedRef\.current\.push\(\{ key, body \}\);/);
  assert.match(source, /const nextQueued = queuedRef\.current\.shift\(\) \?\? null;[\s\S]*?mutateRef\.current\?\.\(nextQueued\.key, nextQueued\.body\);/);
});

test("provider options carry the scope badge", async () => {
  const dropdownSource = await readFile(new URL("./models-config/ModelsProviderDropdown.tsx", import.meta.url), "utf8");
  const menuSection = dropdownSource.slice(dropdownSource.indexOf('data-models-provider-dropdown-menu="true"'));
  assert.equal(menuSection.match(/providerBadgeLabel\(enabledModelsView,/g)?.length, 3);
  assert.match(cssSource, /\.models-sidebar-badge \{/);
  assert.match(cssSource, /\.enabled-models-row \+ \.enabled-models-row \{/);
});

test("the saved-model slots mirror every move the draft makes", () => {
  assert.match(modelsConfigSource, /savedModelIdsRef\.current = savedModelIds\(normalized\)/);
  assert.match(modelsConfigSource, /savedModelIdsRef\.current = savedModelIds\(config\)/);
  assert.match(modelsConfigSource, /trackAddedModels\(savedModelIdsRef\.current, providerName, 1\)/);
  assert.match(modelsConfigSource, /savedModelIdsRef\.current\.get\(providerName\)\?\.splice\(index, 1\)/);
  assert.match(modelsConfigSource, /savedModelIdsRef\.current\.delete\(name\)/);
  assert.match(modelsConfigSource, /savedModelIdsRef\.current\.set\(newName, slots\)/);
});

test("model switches show inline auto-saved indicator and ModelsConfig hides footer Save when config is clean", () => {
  assert.match(source, /data-pi-enabled-models-autosaved="true"/);
  assert.match(customSectionSource, /data-pi-enabled-models-autosaved="true"/);
  assert.match(cssSource, /\.enabled-models-saved-badge\s*\{/);
  assert.match(modelsConfigSource, /const hasUnsavedConfigChanges =/);
  assert.match(modelsConfigSource, /const showSaveButton = hasUnsavedConfigChanges \|\| saving \|\| savedOk;/);
  assert.match(modelsConfigSource, /\{showFooter && \(/);
  assert.match(modelsConfigSource, /\{showSaveButton && \(/);
});

test("settings switches across Notifications, ExecutionEngine, and HttpProxy persist automatically on toggle", async () => {
  const notifications = await readFile(new URL("./settings/NotificationsSettingsPanel.tsx", import.meta.url), "utf8");
  const engine = await readFile(new URL("./ExecutionEngineSettings.tsx", import.meta.url), "utf8");
  const proxy = await readFile(new URL("./HttpProxyForm.tsx", import.meta.url), "utf8");

  assert.match(notifications, /const handleFeishuToggle =/);
  assert.match(notifications, /const handleFeishuEventToggle =/);
  assert.match(notifications, /submitFeishuSave\(\s*\{\s*action:\s*"save",\s*enabled:\s*next\s*\}/);
  assert.match(notifications, /submitFeishuSave\(\s*\{\s*action:\s*"save",\s*events:\s*nextEvents\s*\}/);

  assert.match(engine, /autoSavedLabel:\s*enabled \? "默认 Codex 连接已启用（已自动保存）"/);
  assert.match(engine, /overrideSettings:\s*nextSettings/);

  assert.match(proxy, /const candidate = address\.trim\(\);[\s\S]*saveProxy\(\{\s*enabled:\s*true,\s*httpProxy:\s*candidate\s*\}\)/);
});

test("stale model entries are extracted per provider and surfaced in dropdown, banner, and provider detail", async () => {
  assert.equal(stalePatternProvider("cliproxyapi/gemini-3.8-flash-high"), "cliproxyapi");
  assert.equal(stalePatternProvider("nas_gateway/*"), "nas_gateway");
  assert.equal(stalePatternProvider("!sub2api/gpt-6"), "sub2api");
  assert.equal(stalePatternProvider("standalone-model"), null);

  const mockView = {
    allEnabled: false,
    patterns: null,
    stalePatterns: ["cliproxyapi/gemini-3.8-flash-high", "CLIProxyAPI/gemini-pro-agent", "nas_gateway/*"],
    enabledTotal: 1,
    availableTotal: 2,
    providers: [],
    scope: "global",
    settingsPath: "~/.pi/agent/settings.json",
    editable: true,
  };
  assert.deepEqual(stalePatternsForProvider(mockView, "cliproxyapi"), [
    "cliproxyapi/gemini-3.8-flash-high",
    "CLIProxyAPI/gemini-pro-agent",
  ]);
  assert.deepEqual(stalePatternsForProvider(mockView, "nas_gateway"), ["nas_gateway/*"]);
  assert.deepEqual(stalePatternsForProvider(mockView, "openai-codex"), []);

  const dropdownSource = await readFile(new URL("./models-config/ModelsProviderDropdown.tsx", import.meta.url), "utf8");
  assert.match(dropdownSource, /data-stale-pattern=\{pattern\}/);
  assert.match(dropdownSource, /models-sidebar-badge is-stale/);
  assert.match(source, /data-testid="enabled-models-stale-list"/);
  assert.match(source, /enabled-models-stale-note/);
});

test("OAuth detail retains login URL and Google info notices when switching to manual paste prompt", async () => {
  const authDetailsSource = await readFile(new URL("./models-config/ProviderAuthDetails.tsx", import.meta.url), "utf8");
  const authRouteSource = await readFile(new URL("../app/api/auth/login/[provider]/route.ts", import.meta.url), "utf8");

  assert.match(authRouteSource, /else if \(event\.type === "info"\)/);
  assert.match(authRouteSource, /type: "info",\s*message: event\.message/);
  assert.match(authDetailsSource, /setAuthUrl\(data\.url \?\? null\)/);
  assert.match(authDetailsSource, /else if \(data\.type === "info"\)/);
  assert.match(authDetailsSource, /openLoginUrl = loginState\.phase === "auth" \? loginState\.url : authUrl/);
  assert.match(authDetailsSource, /className="oauth-info-notice"/);
});
