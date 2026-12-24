import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  buildCustomModelRows,
  collectModelRenames,
  discoveredModelToEntry,
  fillEmptyModelFields,
  hasModelCostDraftValue,
  modelCostToDraft,
  parseCompleteModelCost,
  savedModelIds,
  serializeHeaderRows,
  setCompatBool,
  trackAddedModels,
  updateHeaderRow,
} = await jiti.import("./models-config-helpers.ts");

const source = await readFile(new URL("./ModelsConfig.tsx", import.meta.url), "utf8");
const dropdownSource = await readFile(new URL("./models-config/ModelsProviderDropdown.tsx", import.meta.url), "utf8");
const providerDetailSource = await readFile(new URL("./models-config/ProviderDetail.tsx", import.meta.url), "utf8");
const customSectionSource = await readFile(new URL("./models-config/CustomProviderModelsSection.tsx", import.meta.url), "utf8");
const modelDetailSource = await readFile(new URL("./models-config/ModelDetail.tsx", import.meta.url), "utf8");
const thinkingEditorSource = await readFile(new URL("./models-config/ThinkingLevelMapEditor.tsx", import.meta.url), "utf8");
const pickerSource = await readFile(new URL("./models-config/AddProviderPicker.tsx", import.meta.url), "utf8");
const cssSource = await readFile(new URL("../app/settings.css", import.meta.url), "utf8");

test("uses unified top provider dropdown and mounts custom models list in ProviderDetail", () => {
  assert.doesNotMatch(source, /<ConfigSidebar\b/);
  assert.match(source, /<ModelsProviderDropdown\b/);
  assert.doesNotMatch(dropdownSource, /models-sidebar-indented-item/);
  assert.doesNotMatch(dropdownSource, /models-sidebar-add-item/);
  assert.match(cssSource, /\.models-sidebar-indented-item \{[\s\S]*?padding-left: 26px/);
  assert.match(providerDetailSource, /<CustomProviderModelsSection[\s\S]*?providerName=\{name\}/);
  assert.match(modelDetailSource, /className="models-detail-back-button"/);
});

test("ignores malformed auth provider responses", () => {
  assert.match(
    source,
    /if \(Array\.isArray\(d\.oauthProviders\)\) setOauthProviders\(d\.oauthProviders\)/,
  );
  assert.match(
    source,
    /if \(Array\.isArray\(d\.apiKeyProviders\)\) setApiKeyProviders\(d\.apiKeyProviders\)/,
  );
});

test("custom model config exposes provider-level request headers", () => {
  const providerDetail = providerDetailSource;
  assert.match(providerDetail, /<HeaderListEditor/);
  assert.match(providerDetail, /headers=\{provider\.headers\}/);
  assert.match(providerDetail, /set\("headers", headers\)/);
});

test("custom model config exposes model headers and supportsDeveloperRole compat flag", () => {
  // Model-level headers editor, wired to the model entry.
  assert.match(modelDetailSource, /headers=\{model\.headers\}/);
  assert.match(modelDetailSource, /set\("headers", headers\)/);

  // Model-level compat toggle reads the effective (provider+model) value so
  // hand-edited models.json settings are reflected, while writes stay on the
  // model entry as an explicit per-model override.
  assert.match(modelDetailSource, /effectiveCompat\(provider, model\)\["supportsDeveloperRole"\] !== false/);
  assert.match(modelDetailSource, /setCompatBool\(model, "supportsDeveloperRole", v\)/);
});

test("disabling the developer role writes an explicit false override", () => {
  assert.deepEqual(
    setCompatBool({ compat: { supportsStore: true } }, "supportsDeveloperRole", false),
    { compat: { supportsStore: true, supportsDeveloperRole: false } },
  );
});

test("editing a header preserves row order and stable identities", () => {
  const rows = [
    { id: 10, name: "X-First", value: "one" },
    { id: 11, name: "X-Second", value: "two" },
  ];
  const updated = updateHeaderRow(rows, 10, { name: "X-First-Edited" });

  assert.deepEqual(updated.map(({ id, name }) => ({ id, name })), [
    { id: 10, name: "X-First-Edited" },
    { id: 11, name: "X-Second" },
  ]);
  assert.deepEqual(serializeHeaderRows(updated), {
    "X-First-Edited": "one",
    "X-Second": "two",
  });
});

test("blank header drafts are omitted until they have a name", () => {
  const rows = [
    { id: 1, name: "X-Existing", value: "kept" },
    { id: 2, name: "", value: "draft value" },
  ];

  assert.deepEqual(serializeHeaderRows(rows), { "X-Existing": "kept" });
  assert.deepEqual(
    serializeHeaderRows(updateHeaderRow(rows, 2, { name: "X-Draft" })),
    { "X-Existing": "kept", "X-Draft": "draft value" },
  );
});

test("model cost drafts default blank prices to zero unless all are blank", () => {
  const complete = {
    input: "1.25",
    output: "10",
    cacheRead: "0.125",
    cacheWrite: "0",
  };
  assert.deepEqual(parseCompleteModelCost(complete), {
    input: 1.25,
    output: 10,
    cacheRead: 0.125,
    cacheWrite: 0,
  });
  assert.deepEqual(parseCompleteModelCost({ ...complete, input: "", cacheWrite: "" }), {
    input: 0,
    output: 10,
    cacheRead: 0.125,
    cacheWrite: 0,
  });
  assert.deepEqual(parseCompleteModelCost({ input: "1.25", output: "", cacheRead: "", cacheWrite: "" }), {
    input: 1.25,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
  });
  assert.equal(parseCompleteModelCost(modelCostToDraft()), undefined);
  assert.equal(parseCompleteModelCost({ ...complete, output: "not-a-price" }), undefined);
  assert.equal(parseCompleteModelCost({ ...complete, output: "-1" }), undefined);
  assert.equal(hasModelCostDraftValue(modelCostToDraft()), false);
  assert.equal(hasModelCostDraftValue({ ...complete, cacheWrite: "" }), true);
});

test("manual price editing commits completed costs and removes only an all-blank group", () => {
  const modelDetail = modelDetailSource;

  assert.match(modelDetail, /const completeCost = parseCompleteModelCost\(nextDraft\)/);
  assert.match(modelDetail, /if \(completeCost\)/);
  assert.match(modelDetail, /delete nextModel\.cost/);
  assert.match(modelDetail, /const nextDraft = \{ \.\.\.costDraftRef\.current, \[key\]: value \}/);
  assert.match(modelDetail, /costDraftRef\.current = nextDraft/);
  assert.match(modelDetail, /costTemplateRef\.current/);
  assert.match(modelDetail, /value=\{costDraft\[key\]\}/);
});

test("model specs keep catalog-filled prices visible outside advanced settings", () => {
  const modelDetail = modelDetailSource;
  const specsIndex = modelDetail.indexOf('t("models.modelSpecs")');
  const costIndex = modelDetail.indexOf('t("models.costPerMillion")');
  const advancedIndex = modelDetail.indexOf('t("models.advancedSettings")');

  assert.ok(specsIndex >= 0);
  assert.ok(costIndex > specsIndex);
  assert.ok(advancedIndex > costIndex);
  assert.match(modelDetail, /setCostEditing\(false\)/);
  assert.match(modelDetail, /formatCost\(key\)/);
});

test("per-model settings use one primary divider before advanced settings", () => {
  const modelDetail = modelDetailSource;

  assert.equal(
    (modelDetail.match(/borderTop: "1px solid var\(--border\)"/g) ?? []).length,
    1,
  );
  assert.doesNotMatch(modelDetail, /borderBottom: "1px solid var\(--border\)"/);
});

test("thinking level overrides keep explicit default, disabled, and custom controls", () => {
  const editor = thinkingEditorSource;

  assert.match(editor, /THINKING_LEVELS\.map/);
  assert.match(editor, />\s*Default\s*</);
  assert.match(editor, />\s*Disabled\s*</);
  assert.match(editor, />\s*Custom\s*</);
  assert.match(editor, /state === "omit"/);
  assert.match(editor, /state === "null"/);
  assert.match(editor, /state === "string"/);
});

const draft = (models) => ({ providers: { stepfun: { models: models.map((id) => ({ id })) } } });

test("a model renamed in place is reported with its saved reference", () => {
  const slots = savedModelIds(draft(["aaa", "ddd"]));
  assert.deepEqual(
    collectModelRenames(draft(["aaa", "ddd1"]), slots, new Map()),
    [{ from: "stepfun/ddd", to: "stepfun/ddd1" }],
  );
});

test("a model rename keeps the provider id the settings file still spells", () => {
  const slots = savedModelIds(draft(["aaa", "ddd"]));
  // The panel renamed the provider too, so the slots moved with it.
  const moved = new Map([["house", slots.get("stepfun")]]);
  assert.deepEqual(
    collectModelRenames(
      { providers: { house: { models: [{ id: "aaa" }, { id: "ddd1" }] } } },
      moved,
      new Map([["stepfun", "house"]]),
    ),
    [{ from: "stepfun/ddd", to: "house/ddd1" }],
  );
});

test("added and removed models never look like a rename", () => {
  const slots = savedModelIds(draft(["aaa", "ddd"]));
  trackAddedModels(slots, "stepfun", 1);
  assert.deepEqual(collectModelRenames(draft(["aaa", "ddd", "new"]), slots, new Map()), []);

  const spliced = savedModelIds(draft(["aaa", "ddd"]));
  spliced.get("stepfun").splice(0, 1);
  assert.deepEqual(collectModelRenames(draft(["ddd"]), spliced, new Map()), []);
});

test("a blank id in a half-typed row is not a rename yet", () => {
  const slots = savedModelIds(draft(["aaa", "ddd"]));
  assert.deepEqual(collectModelRenames(draft(["aaa", ""]), slots, new Map()), []);
});

test("a provider added since the last save has no saved slots to compare", () => {
  assert.deepEqual(collectModelRenames(draft(["aaa"]), new Map(), new Map()), []);
});

test("bulk model selection helpers toggle, extend ranges, and remove entries together with saved slots", async () => {
  const {
    extendModelSelection,
    modifierClickSelection,
    removeModelEntries,
    toggleModelSelection,
  } = await jiti.import("./models-config-helpers.ts");
  assert.deepEqual([...toggleModelSelection(new Set([1, 2]), 2)], [1]);
  assert.deepEqual([...toggleModelSelection(new Set([1]), 3)].sort(), [1, 3]);
  assert.deepEqual([...extendModelSelection(new Set(), 3, 1)].sort(), [1, 2, 3]);
  assert.deepEqual([...modifierClickSelection(1, 3, true)].sort(), [1, 2, 3]);
  assert.deepEqual([...modifierClickSelection(1, 3, false)].sort(), [1, 3]);

  const slots = savedModelIds(draft(["a", "b", "c", "d"]));
  const next = removeModelEntries(draft(["a", "b", "c", "d"]), slots, "stepfun", [1, 3]);
  assert.deepEqual(next.providers.stepfun.models.map((m) => m.id), ["a", "c"]);
  assert.deepEqual(slots.get("stepfun"), ["a", "c"]);
});

test("large provider and discovered model lists defer filtering and use O(1) selection lookups", () => {
  const providerDetail = providerDetailSource;
  assert.match(providerDetail, /const deferredDiscoveryQuery = useDeferredValue\(discoveryQuery\)/);
  assert.match(providerDetail, /const selectedModelIdSet = useMemo\(\(\) => new Set\(selectedModelIds\)/);
  assert.match(providerDetail, /selectedModelIdSet\.has\(model\.id\)/);
  assert.doesNotMatch(providerDetail, /selectedModelIds\.includes\(/);

  const picker = pickerSource;
  assert.match(picker, /const deferredSearch = useDeferredValue\(search\)/);
  assert.match(picker, /useMemo\(/);

  assert.match(source, /const deferredProviders = useDeferredValue\(providers\)/);
  assert.match(source, /customProviders=\{deferredProviders\}/);
  assert.match(dropdownSource, /filteredCustom\.map\(\(\{ name, brand \}\)/);
  // Client component must stay free of server-only SDK/catalog imports.
  assert.doesNotMatch(source, /deferred-provider-models|@earendil-works\/pi-coding-agent/);
});

test("ModelsConfig exposes manual refresh-latest-official-pricing button alongside builtin pricing", () => {
  assert.match(modelDetailSource, /data-pi-apply-builtin-pricing="true"/);
  assert.match(modelDetailSource, /data-pi-refresh-official-pricing="true"/);
  assert.match(modelDetailSource, /pricing:\s*"1"/);
  assert.match(modelDetailSource, /refresh:\s*"1"/);
});

test("buildCustomModelRows joins draft models with runtime enabledModels state and preserves draft indices", async () => {
  assert.match(customSectionSource, /useDeferredValue\(query\)/);

  const draftModels = [
    { id: "gpt-6.1-sol", name: "GPT-6.1 Sol" },
    { id: "gpt-6-astra", name: "GPT-6 Astra" },
    { id: "draft-unsaved-model" },
  ];
  const runtimeProvider = {
    id: "workbuddy2api",
    name: "workbuddy2api",
    kind: "custom",
    enabledCount: 1,
    models: [
      { id: "gpt-6-astra", name: "GPT-6 Astra", ref: "workbuddy2api/gpt-6-astra", enabled: false },
      { id: "gpt-6.1-sol", name: "GPT-6.1 Sol", ref: "workbuddy2api/gpt-6.1-sol", enabled: true },
    ],
  };

  const full = buildCustomModelRows(draftModels, runtimeProvider, "");
  assert.equal(full.totalCount, 3);
  assert.equal(full.enabledCount, 1);
  assert.equal(full.unsavedCount, 1);
  assert.deepEqual(full.rows.map((row) => [row.index, row.model.id, row.runtimeModel?.enabled ?? null]), [
    [0, "gpt-6.1-sol", true],
    [1, "gpt-6-astra", false],
    [2, "draft-unsaved-model", null],
  ]);

  const filtered = buildCustomModelRows(draftModels, runtimeProvider, "astra");
  assert.equal(filtered.enabledCount, 1);
  assert.equal(filtered.totalCount, 3);
  assert.deepEqual(filtered.rows.map((row) => [row.index, row.model.id]), [[1, "gpt-6-astra"]]);
  assert.deepEqual(filtered.runtimeRows.map((model) => model.id), ["gpt-6-astra"]);

  const withoutRuntime = buildCustomModelRows(draftModels, undefined, "");
  assert.equal(withoutRuntime.totalCount, 3);
  assert.equal(withoutRuntime.enabledCount, 0);
  assert.equal(withoutRuntime.unsavedCount, 3);
  assert.ok(withoutRuntime.rows.every((row) => row.runtimeModel === undefined));
});

test("ModelsConfig mounts compact ModelsProviderDropdown across all viewports under has-provider-dropdown", () => {
  assert.match(source, /models-config-layout has-provider-dropdown/);
  assert.match(source, /<ModelsProviderDropdown[\s\S]*?onAddProvider=\{\(\) => setPickerOpen\(true\)\}/);
  assert.match(cssSource, /\.models-provider-dropdown-bar\s*\{[\s\S]*?display:\s*flex;/);
  assert.match(
    cssSource,
    /\.models-config-layout\.has-provider-dropdown\s*>\s*\.config-split-view\s*\{\s*flex-direction:\s*column;/,
  );
  assert.match(
    cssSource,
    /\.models-config-layout\.has-provider-dropdown\s*>\s*\.config-split-view\s*>\s*\.models-provider-dropdown-bar\s*\{\s*display:\s*flex;/,
  );
});

test("discoveredModelToEntry preserves discovered capabilities and ModelsConfig uses it", () => {
  assert.match(source, /models\.push\(discoveredModelToEntry\(discoveredModel\)\)/);

  const full = discoveredModelToEntry({
    id: "deepseek-v4.1-flash-sg",
    name: "Deepseek-V4.1-Flash（付费）",
    input: ["text", "image"],
    reasoning: true,
    contextWindow: 1000000,
    maxTokens: 128000,
    compat: { supportsReasoningEffort: true },
  });
  assert.deepEqual(full, {
    id: "deepseek-v4.1-flash-sg",
    name: "Deepseek-V4.1-Flash（付费）",
    input: ["text", "image"],
    reasoning: true,
    contextWindow: 1000000,
    maxTokens: 128000,
    compat: { supportsReasoningEffort: true },
  });

  const minimal = discoveredModelToEntry({ id: "gpt-5" });
  assert.deepEqual(minimal, { id: "gpt-5" });
});

test("fillEmptyModelFields upgrades text-only input to image when catalog preset supports image", () => {
  const upgraded = fillEmptyModelFields(
    { id: "qwen4-35b", input: ["text"] },
    { id: "qwen4-35b", input: ["text", "image"] },
  );
  assert.equal(upgraded.appliedCount, 1);
  assert.deepEqual(upgraded.model.input, ["text", "image"]);

  const alreadyMultimodal = fillEmptyModelFields(
    { id: "qwen4-35b", input: ["text", "image"] },
    { id: "qwen4-35b", input: ["text", "image"] },
  );
  assert.equal(alreadyMultimodal.appliedCount, 0);
  assert.deepEqual(alreadyMultimodal.model.input, ["text", "image"]);

  const stillTextOnly = fillEmptyModelFields(
    { id: "deepseek-pro", input: ["text"] },
    { id: "deepseek-pro", input: ["text"] },
  );
  assert.equal(stillTextOnly.appliedCount, 0);
  assert.deepEqual(stillTextOnly.model.input, ["text"]);
});

test("ModelDetail guards pricing requests with requestId + AbortController and ModelsConfig keeps setConfig updaters pure", () => {
  assert.match(modelDetailSource, /pricingRequestIdRef/);
  assert.match(modelDetailSource, /pricingAbortRef/);
  assert.match(modelDetailSource, /if \(controller\.signal\.aborted \|\| requestId !== pricingRequestIdRef\.current\) return;/);
  const deleteStart = source.indexOf("const deleteProvider");
  const addStart = source.indexOf("const addModel");
  const addEnd = source.indexOf("const addDiscoveredModels");
  const slice = source.slice(deleteStart, addEnd);
  assert.ok(deleteStart >= 0 && addStart > deleteStart && addEnd > addStart);
  assert.equal((slice.match(/setConfig\(/g) ?? []).length, 2);
});

test("v1.37.1 OAuth/API-key refresh bypasses stale caches, refreshes enabled models, and updates trigger label", async () => {
  assert.match(source, /invalidateSettingsPrefetch\("\/api\/auth\/providers"\)/);
  assert.match(source, /invalidateSettingsPrefetch\("\/api\/models\/enabled"\)/);
  assert.match(source, /refreshEnabledModels\(\)/);
  assert.match(source, /allOAuth=\{oauthProviders\}/);
  assert.match(source, /allApiKey=\{apiKeyProviders\}/);
  assert.match(dropdownSource, /allOAuth\?\.find/);
  assert.match(dropdownSource, /allApiKey\?\.find/);

  const loginRoute = await readFile(new URL("../app/api/auth/login/[provider]/route.ts", import.meta.url), "utf8");
  assert.match(
    loginRoute,
    /await loginOptions\.flush\(\);[\s\S]*invalidateModelsCache\(\);[\s\S]*invalidateModelRuntimeCache\(\);[\s\S]*invalidateAuthProvidersCache\(\);[\s\S]*send\(controller,\s*\{\s*type:\s*"success"\s*\}\)/,
  );
});

test("v1.37.2 AddProviderPicker shows Official OAuth pilot dates under Google AI Ultra plan", () => {
  assert.match(pickerSource, /providerId === "google-ai-ultra"/);
  assert.match(pickerSource, /Official · 2026-12-09–2027-01-09/);
  assert.match(pickerSource, /whiteSpace:\s*"nowrap"/);
});

test("v1.37.3 covers all built-in Pi 1.9.0 provider icons with valid SVG symbols and theme-safe fills", async () => {
  const iconSrc = await readFile(new URL("./ProviderIcon.tsx", import.meta.url), "utf8");
  const svgSrc = await readFile(new URL("../public/provider-icons.svg", import.meta.url), "utf8");
  const authDetailSrc = await readFile(new URL("./models-config/ProviderAuthDetails.tsx", import.meta.url), "utf8");

  assert.doesNotMatch(svgSrc, /fill="#fff"/i);
  assert.match(iconSrc, /fill="currentColor"/);
  assert.doesNotMatch(iconSrc, /fill=\{icon\.color \? undefined : "currentColor"\}/);

  for (const id of [
    "google-ai-ultra",
    "meta",
    "radius",
    "baseten",
    "typesafe",
    "azure",
    "qwen-token-plan",
    "qwen-token-plan-cn",
    "qwen-token-plan-individual",
    "qwen-token-plan-individual-cn",
  ]) {
    assert.ok(iconSrc.includes(`"${id}"`) || iconSrc.includes(`${id}:`), `ProviderIcon missing ${id}`);
  }
  for (const sym of ["meta", "baseten", "radius", "typesafe", "azure", "qwen", "google", "kimi"]) {
    assert.ok(svgSrc.includes(`id="${sym}"`), `provider-icons.svg missing symbol ${sym}`);
  }
  assert.match(authDetailSrc, /<ProviderIcon id=\{provider\.id\} size=\{18\} \/>/);
});

