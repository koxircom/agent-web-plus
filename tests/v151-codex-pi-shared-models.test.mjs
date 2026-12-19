import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mkdtemp, mkdir, writeFile, readFile, rm, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
  alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
});

const {
  isExcludedPiProviderForCodex,
  normalizeCodexBaseUrlForPiProvider,
  toCodexPiProviderId,
  toCodexPiEnvKey,
  encodePiSharedCodexModelId,
  parsePiSharedCodexModelId,
  formatCodexThreadPublicModelId,
  discoverCodexPiSharedCatalog,
} = await jiti.import("../lib/execution-engines/codex-pi-shared-models.ts");
const { ensureCodexSharedEnvironment } = await jiti.import("../lib/execution-engines/shared-agent-env.ts");
const {
  saveNativeCodexSettings,
  readNativeCodexSettings,
} = await jiti.import("../lib/execution-engines/codex-native-settings.ts");
const {
  probeNativeCodexEnvironment,
  createNativeCodexSession,
  listNativeCodexSessions,
  getNativeCodexRuntime,
  disposeAllNativeCodexRuntimes,
  resetNativeCodexDiscoveryCaches,
  invalidateNativeCodexSessionListCache,
} = await jiti.import("../lib/execution-engines/codex-native-engine.ts");
const { encodeNativeCodexSessionId } = await jiti.import("../lib/codex-connection-session-id.ts");

describe("v1.51.0 Codex Pi-shared models unit rules", () => {
  it("strictly excludes all Google OAuth / google-* providers and unknown OAuth while allowing OpenAI-compatible & openai-codex", () => {
    // Hard-blocked Google account OAuth providers
    assert.equal(isExcludedPiProviderForCodex("google-ai-ultra", "google-gemini-cli", { type: "oauth", access: "goog-tok" }), true);
    assert.equal(isExcludedPiProviderForCodex("google-ai-ultra", "openai-responses", { type: "api_key", key: "k" }), true);
    assert.equal(isExcludedPiProviderForCodex("google-gemini-cli", "google-gemini-cli", { type: "oauth", access: "goog-tok" }), true);
    assert.equal(isExcludedPiProviderForCodex("google-antigravity", "openai-completions", { type: "api_key", key: "k" }), true);
    assert.equal(isExcludedPiProviderForCodex("google-oauth", "openai-responses", { type: "oauth", access: "goog-tok" }), true);
    assert.equal(isExcludedPiProviderForCodex("antigravity", "openai-completions", null), true);
    assert.equal(isExcludedPiProviderForCodex("gemini-cli", "openai-completions", null), true);
    assert.equal(isExcludedPiProviderForCodex("google", "google-generative-ai", { type: "api_key", key: "k" }), true);
    assert.equal(isExcludedPiProviderForCodex("custom-proxy", "google-interactions", { type: "api_key", key: "k" }), true);
    assert.equal(isExcludedPiProviderForCodex("anthropic-proxy", "anthropic-messages", { type: "api_key", key: "k" }), true);
    // Unknown third-party OAuth blocked
    assert.equal(isExcludedPiProviderForCodex("my-corp-oauth", "openai-responses", { type: "oauth", access: "tok" }), true);

    // Eligible providers
    assert.equal(isExcludedPiProviderForCodex("workbuddy2api", "openai-completions", null), false);
    assert.equal(isExcludedPiProviderForCodex("sub2api", "openai-responses", null), false);
    assert.equal(isExcludedPiProviderForCodex("deepseek", "openai-completions", { type: "api_key", key: "sk-ds" }), false);
    assert.equal(isExcludedPiProviderForCodex("openai", "openai-responses", { type: "api_key", key: "sk-oa" }), false);
    assert.equal(isExcludedPiProviderForCodex("openai-codex", "openai-codex-responses", { type: "oauth", access: "tok" }), false);
  });

  it("normalizes base URLs and round-trips pi/<provider>/<model> IDs", () => {
    assert.equal(normalizeCodexBaseUrlForPiProvider("openai-codex", "https://chatgpt.com/backend-api"), "https://chatgpt.com/backend-api/codex");
    assert.equal(normalizeCodexBaseUrlForPiProvider("deepseek", "https://api.deepseek.com"), "https://api.deepseek.com/v1");
    assert.equal(normalizeCodexBaseUrlForPiProvider("workbuddy2api", "http://127.0.0.1:18090/v1/"), "http://127.0.0.1:18090/v1");

    assert.equal(toCodexPiProviderId("openai-codex"), "awp_pi_openai_codex");
    assert.equal(toCodexPiEnvKey("openai-codex"), "AWP_PI_KEY_OPENAI_CODEX");

    const encoded = encodePiSharedCodexModelId("workbuddy2api", "org/deepseek-v4.1-flash");
    assert.equal(encoded, "pi/workbuddy2api/org/deepseek-v4.1-flash");
    const parsed = parsePiSharedCodexModelId(encoded);
    assert.deepEqual(parsed, {
      piProvider: "workbuddy2api",
      rawModelId: "org/deepseek-v4.1-flash",
      codexProviderId: "awp_pi_workbuddy2api",
    });

    assert.equal(
      formatCodexThreadPublicModelId("awp_pi_workbuddy2api", "deepseek-v4.1-flash", [
        {
          piProvider: "workbuddy2api",
          codexProviderId: "awp_pi_workbuddy2api",
          displayName: "Pi · workbuddy2api",
          baseUrl: "http://127.0.0.1:18090/v1",
          wireApi: "responses",
          envKey: "AWP_PI_KEY_WORKBUDDY2API",
          httpHeaders: {},
          source: "models.json",
        },
      ]),
      "pi/workbuddy2api/deepseek-v4.1-flash",
    );
    assert.equal(formatCodexThreadPublicModelId("openai", "gpt-5.4", []), "gpt-5.4");
  });

  it("discovers eligible Pi models, hard-excludes Google OAuth, and writes zero plaintext secrets into config.toml", async () => {
    const root = await mkdtemp(join(tmpdir(), "awp-v151-cat-"));
    const agentDir = join(root, "agent");
    const codexHome = join(root, "codex-home");
    const fakeHome = join(root, "home");
    await mkdir(agentDir, { recursive: true });
    await mkdir(codexHome, { recursive: true });
    await mkdir(fakeHome, { recursive: true });

    const wbSecret = "sk-test-wb-secret-value-999";
    const dsSecret = "sk-test-deepseek-secret-888";
    const googleSecret = "ya29.test-google-oauth-NEVER-SHARE";
    const codexAccess = "eyJ.test-openai-codex-access-777";

    try {
      await writeFile(join(agentDir, "models.json"), JSON.stringify({
        providers: {
          workbuddy2api: {
            baseUrl: "http://127.0.0.1:18090/v1",
            apiKey: wbSecret,
            api: "openai-completions",
            models: [
              { id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", reasoning: true, input: ["text"] },
              { id: "qwen-coder", name: "Qwen Coder", reasoning: false, input: ["text"] },
            ],
          },
          "google-antigravity": {
            baseUrl: "http://127.0.0.1:18099/v1",
            apiKey: googleSecret,
            api: "openai-completions",
            models: [
              { id: "gemini-3-pro", name: "Gemini 3 Pro", reasoning: true, input: ["text"] },
            ],
          },
        },
      }), "utf8");

      await writeFile(join(agentDir, "auth.json"), JSON.stringify({
        "google-ai-ultra": {
          type: "oauth",
          access: googleSecret,
          refresh: "1//google-refresh-NEVER-SHARE",
          expires: Date.now() + 3600_000,
        },
        deepseek: {
          type: "api_key",
          key: dsSecret,
        },
        "openai-codex": {
          type: "oauth",
          access: codexAccess,
          refresh: "rt-never-copy-to-codex",
          expires: Date.now() + 3600_000,
          accountId: "acct-test-123",
        },
        "unknown-oauth-corp": {
          type: "oauth",
          access: "corp-oauth-secret",
          expires: Date.now() + 3600_000,
        },
      }), "utf8");

      await writeFile(join(agentDir, "settings.json"), JSON.stringify({
        defaultProvider: "workbuddy2api",
        defaultModel: "deepseek-v4.1-flash",
      }), "utf8");

      const catalog = await discoverCodexPiSharedCatalog({ agentDir, cwd: root });

      // Google providers MUST be excluded everywhere
      assert.ok(catalog.excludedGoogleProviders.includes("google-ai-ultra"));
      assert.ok(catalog.excludedGoogleProviders.includes("google-antigravity"));
      assert.equal(catalog.providers.some((p) => /google|antigravity|unknown-oauth/i.test(p.piProvider)), false);
      assert.equal(catalog.models.some((m) => /google|antigravity|gemini-3-pro/i.test(m.id)), false);
      for (const v of Object.values(catalog.envVars)) {
        assert.notEqual(v, googleSecret);
        assert.notEqual(v, "1//google-refresh-NEVER-SHARE");
        assert.notEqual(v, "rt-never-copy-to-codex");
      }

      // workbuddy2api MUST be present and default
      const wbProv = catalog.providers.find((p) => p.piProvider === "workbuddy2api");
      assert.ok(wbProv);
      assert.equal(wbProv.codexProviderId, "awp_pi_workbuddy2api");
      assert.equal(wbProv.envKey, "AWP_PI_KEY_WORKBUDDY2API");
      assert.equal(catalog.envVars.AWP_PI_KEY_WORKBUDDY2API, wbSecret);
      assert.equal(catalog.defaultModelId, "pi/workbuddy2api/deepseek-v4.1-flash");

      // openai-codex (when available in Pi SDK built-in registry) gets ChatGPT-Account-Id and short-lived access only
      const ocProv = catalog.providers.find((p) => p.piProvider === "openai-codex");
      if (ocProv) {
        assert.equal(ocProv.baseUrl, "https://chatgpt.com/backend-api/codex");
        assert.equal(ocProv.httpHeaders["ChatGPT-Account-Id"], "acct-test-123");
        assert.equal(catalog.envVars[ocProv.envKey], codexAccess);
      }

      // Sync into CODEX_HOME/config.toml and verify zero plaintext secrets leak to disk
      const syncRes = await ensureCodexSharedEnvironment({
        codexHomeDir: codexHome,
        agentDir,
        realHomeDir: fakeHome,
        defaultModel: "pi/workbuddy2api/deepseek-v4.1-flash",
        piModelProviders: catalog.providers,
      });
      assert.ok(syncRes.piSharedProviderNames.includes("workbuddy2api"));
      const toml = await readFile(join(codexHome, "config.toml"), "utf8");
      assert.ok(toml.includes("[model_providers.awp_pi_workbuddy2api]"));
      assert.ok(toml.includes('wire_api = "responses"'));
      assert.ok(toml.includes('env_key = "AWP_PI_KEY_WORKBUDDY2API"'));
      assert.ok(!toml.includes('model = "pi/'));
      assert.ok(!toml.includes(wbSecret), "config.toml MUST NOT contain plaintext API keys");
      assert.ok(!toml.includes(dsSecret), "config.toml MUST NOT contain plaintext DeepSeek keys");
      assert.ok(!toml.includes(codexAccess), "config.toml MUST NOT contain plaintext OAuth access tokens");
      assert.ok(!toml.includes(googleSecret), "config.toml MUST NOT contain Google tokens");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("v1.51.0 Codex native engine Pi-shared routing E2E (mock codex app-server)", () => {
  it("authenticates via Pi shared models, strips pi/ prefix on wire, passes modelProviders, guards cross-provider switch, and self-heals resume", async () => {
    const root = await mkdtemp(join(tmpdir(), "awp-v151-e2e-"));
    const agentDir = join(root, "agent");
    const codexHome = join(root, "codex-home");
    const logPath = join(root, "rpc-log.jsonl");
    const mockBin = join(root, "mock-codex.mjs");
    await mkdir(agentDir, { recursive: true });
    await mkdir(codexHome, { recursive: true });

    const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = agentDir;

    const wbSecret = "sk-e2e-wb-token-42";
    const googleSecret = "ya29.e2e-google-NEVER";

    const mockServerSource = `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
import readline from "node:readline";

const logFile = ${JSON.stringify(logPath)};
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.178.0\\n");
  process.exit(0);
}

const log = (entry) => appendFileSync(logFile, JSON.stringify(entry) + "\\n");
log({
  event: "spawn",
  hasWbKey: process.env.AWP_PI_KEY_WORKBUDDY2API === ${JSON.stringify(wbSecret)},
  hasGoogleLeak: Object.values(process.env).some((v) => String(v || "").includes(${JSON.stringify(googleSecret)})),
});

let resumeRejectOnce = true;
const threads = new Map();
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");

rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  const { id, method, params } = msg;
  if (!method) return;
  log({ method, params });

  if (method === "initialize") {
    return send({ id, result: { serverInfo: { name: "mock-codex", version: "0.178.0" } } });
  }
  if (method === "account/read") {
    return send({ id, result: { account: null, requiresOpenaiAuth: true } });
  }
  if (method === "model/list") {
    return send({ id, result: { data: [{ id: "gpt-5.4", displayName: "GPT-5.4" }], nextCursor: null } });
  }
  if (method === "skills/extraRoots/set") {
    return send({ id, result: {} });
  }
  if (method === "thread/start") {
    const tid = "thr_pi_shared_1";
    const t = {
      id: tid,
      cwd: params.cwd || "/workspace",
      model: params.model || "deepseek-v4.1-flash",
      modelProvider: params.modelProvider || "openai",
      createdAt: Math.floor(Date.now() / 1000),
      updatedAt: Math.floor(Date.now() / 1000),
      preview: "",
      turns: [],
    };
    threads.set(tid, t);
    return send({
      id,
      result: {
        thread: t,
        model: t.model,
        modelProvider: t.modelProvider,
        reasoningEffort: "high",
        cwd: t.cwd,
      },
    });
  }
  if (method === "thread/list") {
    const allowed = Array.isArray(params?.modelProviders) ? new Set(params.modelProviders) : new Set(["openai"]);
    const data = [...threads.values()].filter((t) => allowed.has(t.modelProvider));
    return send({ id, result: { data } });
  }
  if (method === "thread/read") {
    const t = threads.get(params.threadId) || {
      id: params.threadId,
      cwd: "/workspace",
      model: "deepseek-v4.1-flash",
      modelProvider: "awp_pi_workbuddy2api",
      turns: [],
    };
    return send({ id, result: { thread: t } });
  }
  if (method === "thread/resume") {
    if (resumeRejectOnce && params.modelProvider !== "awp_pi_workbuddy2api") {
      resumeRejectOnce = false;
      return send({
        id,
        error: {
          code: -32600,
          message: "Cannot change this thread's model provider from \`awp_pi_workbuddy2api\` to \`openai\` on resume.",
        },
      });
    }
    return send({
      id,
      result: {
        thread: { id: params.threadId, modelProvider: "awp_pi_workbuddy2api", turns: [] },
        model: "deepseek-v4.1-flash",
        modelProvider: "awp_pi_workbuddy2api",
        reasoningEffort: "high",
        cwd: params.cwd || "/workspace",
      },
    });
  }
  if (method === "turn/start") {
    const turnId = "turn_1";
    send({ id, result: { turn: { id: turnId } } });
    send({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
    send({ method: "item/agentMessage/delta", params: { threadId: params.threadId, turnId, itemId: "item_1", delta: "MOCK_PI_SHARED_OK" } });
    send({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: turnId, status: "completed" } } });
    return;
  }
  return send({ id, result: {} });
});
`;

    try {
      await writeFile(mockBin, mockServerSource, "utf8");
      await chmod(mockBin, 0o755);

      await writeFile(join(agentDir, "models.json"), JSON.stringify({
        providers: {
          workbuddy2api: {
            baseUrl: "http://127.0.0.1:18090/v1",
            apiKey: wbSecret,
            api: "openai-completions",
            models: [
              { id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", reasoning: true, input: ["text"] },
              { id: "qwen-coder", name: "Qwen Coder", reasoning: false, input: ["text"] },
            ],
          },
          othergw: {
            baseUrl: "http://127.0.0.1:18091/v1",
            apiKey: "sk-other-gw-key",
            api: "openai-responses",
            models: [
              { id: "other-model", name: "Other Model", reasoning: false, input: ["text"] },
            ],
          },
        },
      }), "utf8");

      await writeFile(join(agentDir, "auth.json"), JSON.stringify({
        "google-ai-ultra": {
          type: "oauth",
          access: googleSecret,
          refresh: "1//google-never",
          expires: Date.now() + 3600_000,
        },
      }), "utf8");

      await saveNativeCodexSettings({
        enabled: true,
        mode: "native",
        binaryPath: mockBin,
        homeDir: codexHome,
        permissionPolicy: "bypass",
        defaultModel: "",
        baseUrl: "",
        clearApiKey: true,
        sharePiModels: true,
      });
      const saved = await readNativeCodexSettings();
      assert.equal(saved.sharePiModels, true);
      resetNativeCodexDiscoveryCaches();
      invalidateNativeCodexSessionListCache();

      // 1. Probe with sharePiModels=true and no ChatGPT login -> authenticated via pi-shared, ONLY Pi models
      const statusOn = await probeNativeCodexEnvironment(true, root);
      assert.equal(statusOn.installed, true);
      assert.equal(statusOn.authenticated, true);
      assert.equal(statusOn.account?.type, "pi-shared");
      assert.ok(statusOn.models.some((m) => m.id === "pi/workbuddy2api/deepseek-v4.1-flash"));
      assert.equal(statusOn.models.some((m) => m.id === "gpt-5.4"), false, "unauthenticated OpenAI models must not be listed");
      assert.equal(statusOn.models.some((m) => /google/i.test(m.id)), false);
      assert.ok(statusOn.sharedEnv?.piSharedProviderNames.includes("workbuddy2api"));

      // 2. Create session with Pi shared model -> strips pi/ prefix on thread/start & turn/start
      const created = await createNativeCodexSession(root, {
        modelId: "pi/workbuddy2api/deepseek-v4.1-flash",
      });
      assert.equal(created.sessionId, encodeNativeCodexSessionId("thr_pi_shared_1"));

      const runtime = await getNativeCodexRuntime(created.sessionId);
      assert.equal(runtime.currentModelId, "pi/workbuddy2api/deepseek-v4.1-flash");
      assert.equal(runtime.currentModelProvider, "awp_pi_workbuddy2api");

      // Same-provider switch succeeds
      await runtime.send({ type: "set_model", modelId: "pi/workbuddy2api/qwen-coder" });
      assert.equal(runtime.currentModelId, "pi/workbuddy2api/qwen-coder");

      // Cross-provider switch on bound thread rejects with clear 409 error
      await assert.rejects(
        () => runtime.send({ type: "set_model", modelId: "pi/othergw/other-model" }),
        (err) => err && err.status === 409 && /跨提供方/.test(err.message),
      );

      // Prompt strips pi/<provider>/ prefix on turn/start
      await runtime.send({ type: "set_model", modelId: "pi/workbuddy2api/deepseek-v4.1-flash" });
      await runtime.send({ type: "prompt", message: "hello pi shared" });
      await new Promise((r) => setTimeout(r, 150));

      // thread/list passes modelProviders including awp_pi_workbuddy2api
      invalidateNativeCodexSessionListCache();
      await listNativeCodexSessions({ force: true });

      // 3. Resume provider-mismatch self-heal test: dispose runtime and resume with unknown initial provider
      await disposeAllNativeCodexRuntimes();
      const resumedRt = await getNativeCodexRuntime(encodeNativeCodexSessionId("thr_unknown_provider_heal"));
      resumedRt.currentModelProvider = null;
      resumedRt.currentModelId = null;
      await resumedRt.ensureConnected("load");
      assert.equal(resumedRt.currentModelProvider, "awp_pi_workbuddy2api");
      assert.equal(resumedRt.currentModelId, "pi/workbuddy2api/deepseek-v4.1-flash");

      // 4. Toggle sharePiModels=false -> unauthenticated and 0 Pi shared models
      await disposeAllNativeCodexRuntimes();
      await saveNativeCodexSettings({ sharePiModels: false });
      resetNativeCodexDiscoveryCaches();
      const statusOff = await probeNativeCodexEnvironment(true, root);
      assert.equal(statusOff.authenticated, false);
      assert.equal(statusOff.account, null);
      assert.equal(statusOff.models.length, 0);

      // Verify RPC log assertions
      const logs = (await readFile(logPath, "utf8"))
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l));
      const spawnLogs = logs.filter((e) => e.event === "spawn");
      assert.ok(spawnLogs.length >= 1);
      assert.equal(spawnLogs[0].hasWbKey, true, "child process must receive AWP_PI_KEY_WORKBUDDY2API");
      assert.equal(spawnLogs.some((e) => e.hasGoogleLeak), false, "child process must NEVER receive Google OAuth tokens");

      const startCall = logs.find((e) => e.method === "thread/start");
      assert.equal(startCall?.params?.model, "deepseek-v4.1-flash");
      assert.equal(startCall?.params?.modelProvider, "awp_pi_workbuddy2api");

      const turnCall = logs.find((e) => e.method === "turn/start");
      assert.equal(turnCall?.params?.model, "deepseek-v4.1-flash");

      const listCall = logs.find((e) => e.method === "thread/list");
      assert.ok(Array.isArray(listCall?.params?.modelProviders));
      assert.ok(listCall.params.modelProviders.includes("awp_pi_workbuddy2api"));

      const resumeCalls = logs.filter((e) => e.method === "thread/resume");
      assert.ok(resumeCalls.some((c) => c.params?.modelProvider === "awp_pi_workbuddy2api"));
    } finally {
      await disposeAllNativeCodexRuntimes().catch(() => {});
      resetNativeCodexDiscoveryCaches();
      if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
      await rm(root, { recursive: true, force: true });
    }
  });
});
