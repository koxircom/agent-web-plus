import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Script } from "node:vm";
import { createJiti } from "jiti";
import ts from "typescript";

const projectRoot = process.cwd();
const jiti = createJiti(import.meta.url, {
  alias: { "@": projectRoot },
  jsx: { runtime: "automatic" },
  interopDefault: true,
  moduleCache: false,
});

test("collectProviderListingInputs counts models per provider in O(M) time cleanly", async () => {
  const { collectProviderListingInputs } = await jiti.import("../lib/provider-listing-runtime.ts");
  const mockRuntime = {
    getModels: () => [
      { provider: "openai", id: "gpt-5" },
      { provider: "openai", id: "gpt-4o" },
      { provider: "anthropic", id: "claude-4" },
    ],
    listCredentials: async () => [{ providerId: "openai", type: "oauth" }],
    getProviders: () => [
      { id: "openai", name: "OpenAI", auth: { oauth: { name: "ChatGPT" } } },
      { id: "anthropic", name: "Anthropic", auth: { apiKey: { login: async () => ({}) } } },
      { id: "empty", name: "Empty", auth: {} },
    ],
    getProviderAuthStatus: (id) => ({ authenticated: id === "openai" }),
  };

  const rows = await collectProviderListingInputs(mockRuntime);
  assert.deepEqual(rows.map((r) => [r.id, r.modelCount, r.credentialType]), [
    ["openai", 2, "oauth"],
    ["anthropic", 1, undefined],
    ["empty", 0, undefined],
  ]);
});

test("auth-providers-cache coalesces concurrent reads, invalidates on fingerprint or explicit clear, and handles warmAuthProvidersCache", async () => {
  const {
    getCachedAuthProvidersPayload,
    invalidateAuthProvidersCache,
    warmAuthProvidersCache,
  } = await jiti.import("../lib/auth-providers-cache.ts");
  const { invalidateModelRuntimeCache } = await jiti.import("../lib/model-runtime.ts");

  invalidateAuthProvidersCache();
  let loads = 0;
  let release;
  let fingerprint = "sig-v1";
  let clock = 1_000_000;

  const mockRuntime = () => ({
    getModels: () => [{ provider: "p1", id: "m1" }],
    listCredentials: async () => [],
    getProviders: () => [{ id: "p1", name: `P1-${loads}`, auth: { apiKey: { login: async () => ({}) } } }],
    getProviderAuthStatus: () => ({ authenticated: false }),
  });

  const deps = {
    getAgentDir: () => "/tmp/auth-cache-test-dir",
    getFingerprint: () => fingerprint,
    now: () => clock,
    loadRuntime: () => {
      loads += 1;
      return new Promise((resolve) => {
        release = () => resolve(mockRuntime());
      });
    },
  };

  const p1 = getCachedAuthProvidersPayload(deps);
  const p2 = getCachedAuthProvidersPayload(deps);
  await Promise.resolve();
  assert.equal(loads, 1, "concurrent cold calls share singleflight flight");
  release();
  const [res1, res2] = await Promise.all([p1, p2]);
  assert.equal(res1.apiKeyProviders[0].displayName, "P1-1");
  assert.equal(res2.apiKeyProviders[0].displayName, "P1-1");

  const immediateDeps = {
    ...deps,
    loadRuntime: async () => {
      loads += 1;
      return mockRuntime();
    },
  };
  const res3 = await getCachedAuthProvidersPayload(immediateDeps);
  assert.equal(loads, 1, "fresh cache hit skips runtime build");
  assert.equal(res3.apiKeyProviders[0].displayName, "P1-1");

  fingerprint = "sig-v2";
  const res4 = await getCachedAuthProvidersPayload(immediateDeps);
  assert.equal(loads, 2, "fingerprint change invalidates cache");
  assert.equal(res4.apiKeyProviders[0].displayName, "P1-2");

  // Cascade invalidation from invalidateModelRuntimeCache()
  invalidateModelRuntimeCache();
  const res5 = await getCachedAuthProvidersPayload(immediateDeps);
  assert.equal(loads, 3, "invalidateModelRuntimeCache clears auth providers cache");
  assert.equal(res5.apiKeyProviders[0].displayName, "P1-3");

  await assert.doesNotReject(() => warmAuthProvidersCache());
  invalidateAuthProvidersCache();
});

test("resizeChatInputTextarea honors dynamic configuredMaxRows changes and clears heightCss when emptied", () => {
  const source = ts.createSourceFile(
    "chat-input-helpers.tsx",
    readFileSync(new URL("../components/chat-input/chat-input-helpers.tsx", import.meta.url), "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const declaration = source.statements.find(
    (node) => ts.isFunctionDeclaration(node) && node.name?.text === "resizeChatInputTextarea",
  );
  assert.ok(declaration);
  const script = new Script(
    ts.transpileModule(declaration.getText(source), {
      compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
    }).outputText,
  );

  let maxRows = 4;
  const metrics = {
    paddingTop: "4px",
    paddingBottom: "4px",
    borderTopWidth: "1px",
    borderBottomWidth: "1px",
    lineHeight: "20px",
    fontSize: "14px",
  };
  const context = {
    exports: {},
    readComposerMaxRowsPreference: () => maxRows,
    document: { documentElement: { style: { getPropertyValue: () => "14px" } } },
    getComputedStyle: () => metrics,
  };
  script.runInNewContext(context);
  const resize = context.exports.resizeChatInputTextarea;

  let heightValue = "auto";
  const textarea = {
    value: "hello",
    clientWidth: 400,
    clientHeight: 30,
    scrollHeight: 150,
    style: {
      get height() { return heightValue; },
      set height(v) { heightValue = v; },
    },
    closest: (sel) => (sel === ".chat-composer-card" ? { dataset: {} } : null),
  };

  resize(textarea);
  assert.equal(heightValue, "90px", "4 rows * 20 + 8 padding + 2 border = 90px");

  maxRows = 2;
  textarea.clientHeight = 90;
  textarea.scrollHeight = 90;
  resize(textarea);
  assert.equal(heightValue, "50px", "changing maxRows invalidates cached maxHeight immediately");

  textarea.value = "";
  resize(textarea);
  assert.equal(heightValue, "auto");
  assert.equal(textarea.__piResizeCache.heightCss, "auto");
  assert.equal(textarea.__piResizeCache.len, 0);
});

test("skipHistory preserves wire baseline & resident freshness and capability resets clear settings cache", async () => {
  const hookSrc = readFileSync(new URL("../hooks/useAgentSession.ts", import.meta.url), "utf8");
  assert.match(hookSrc, /if \(skipHistory\)[\s\S]*setSessionWireBaseline\([\s\S]*markSessionResidentFresh\(sid\)/);

  const { fetchCachedSettingsJson, readCachedSettingsJson, resetSettingsTabPrefetchForTests } = await jiti.import(
    "../lib/settings-tab-prefetch.ts",
  );
  const { resetWebUserCapabilitiesCache } = await jiti.import("../lib/web-user-client.ts");

  resetSettingsTabPrefetchForTests();
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ providers: [] }),
  });
  try {
    await fetchCachedSettingsJson("/api/models/enabled?cwd=/tmp");
    assert.ok(readCachedSettingsJson("/api/models/enabled?cwd=/tmp"));
    resetWebUserCapabilitiesCache();
    assert.equal(readCachedSettingsJson("/api/models/enabled?cwd=/tmp"), null);
  } finally {
    globalThis.fetch = prevFetch;
    resetSettingsTabPrefetchForTests();
  }
});
