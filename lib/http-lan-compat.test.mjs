import test from "node:test";
import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { hash as fastSha256 } from "fast-sha256";
import { pendingSessionInfo } from "./session-catalog-client.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true, moduleCache: false });

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

test("createClientUuid falls back cleanly without crypto.randomUUID or crypto", async (t) => {
  const originalCrypto = globalThis.crypto;
  t.after(() => {
    Object.defineProperty(globalThis, "crypto", { value: originalCrypto, configurable: true });
  });

  const { createClientUuid } = await jiti.import(path.join(rootDir, "hooks/use-agent-session/session-types-and-utils.ts"));

  Object.defineProperty(globalThis, "crypto", {
    value: { getRandomValues: webcrypto.getRandomValues.bind(webcrypto) },
    configurable: true,
  });
  const uuidFromRandomValues = createClientUuid();
  assert.match(uuidFromRandomValues, UUID_V4_RE);

  Object.defineProperty(globalThis, "crypto", {
    value: undefined,
    configurable: true,
  });
  const uuidFromMathFallback = createClientUuid();
  assert.equal(typeof uuidFromMathFallback, "string");
  assert.ok(uuidFromMathFallback.length > 8);
});

test("HTTP-LAN sensitive client modules contain no unguarded randomUUID, subtle.digest, or clipboard.writeText", () => {
  const treeSrc = readFileSync(path.join(rootDir, "hooks/use-agent-session/useSessionTreeActions.ts"), "utf8");
  const sendSrc = readFileSync(path.join(rootDir, "hooks/use-agent-session/runSessionSend.ts"), "utf8");
  const slashSrc = readFileSync(path.join(rootDir, "hooks/use-agent-session/runBuiltinSlashCommand.ts"), "utf8");
  const excelSrc = readFileSync(path.join(rootDir, "components/ExcelSheetPreview.tsx"), "utf8");
  const submissionsSrc = readFileSync(path.join(rootDir, "lib/prompt-submissions.ts"), "utf8");

  assert.doesNotMatch(treeSrc, /crypto\.randomUUID\s*\(/);
  assert.doesNotMatch(sendSrc, /(?<!typeof )crypto\.randomUUID\s*\(\s*\)\s*,/);
  assert.match(sendSrc, /typeof crypto\.randomUUID === "function"/);
  assert.doesNotMatch(slashSrc, /navigator\.clipboard\.writeText\s*\(/);
  assert.match(slashSrc, /copyText\s*\(/);
  assert.doesNotMatch(excelSrc, /navigator\.clipboard\.writeText\s*\(/);
  assert.match(excelSrc, /copyText\s*\(/);
  assert.doesNotMatch(submissionsSrc, /crypto\.subtle\.digest\s*\(/);
});

test("runSessionSendAction Stop-during-create works over HTTP LAN when crypto.randomUUID is undefined", async () => {
  const source = readFileSync(path.join(rootDir, "hooks/useAgentSession.ts"), "utf8");
  const sendSource = readFileSync(path.join(rootDir, "hooks/use-agent-session/runSessionSend.ts"), "utf8");
  const sendActionSource = sendSource
    .slice(sendSource.indexOf("export async function runSessionSendAction"))
    .replace("export async function runSessionSendAction", "async function runSessionSendAction");
  const helper = readFileSync(path.join(rootDir, "lib/prompt-preparation.ts"), "utf8").replace("export function", "function");
  const extract = (a, b) => source.slice(source.indexOf(a), source.indexOf(b, source.indexOf(a)));
  const code =
    stripTypeScriptTypes(
      helper +
        "\n" +
        sendActionSource +
        "\n" +
        extract("  const handleSend = useCallback", "  const executeBash = useCallback") +
        "\n" +
        extract("  const executeBash = useCallback", "  const handleFork = useCallback"),
    ) + "\n({handleSend,executeBash,handleAbort})";

  const deferred = () => {
    let resolve, reject;
    const promise = new Promise((a, b) => {
      resolve = a;
      reject = b;
    });
    return { resolve, reject, promise };
  };
  const tick = () => new Promise((r) => setImmediate(r));
  const newSession = deferred();
  const state = {
    running: false,
    bash: false,
    messages: [],
    restored: [],
    notices: [],
    commands: [],
    stopping: false,
    sessionSubmissions: [],
    promptScrollRevision: 0,
  };
  const ref = (current) => ({ current });
  const scope = {
    crypto: { getRandomValues: webcrypto.getRandomValues.bind(webcrypto) },
    AbortController,
    DOMException,
    Promise,
    useCallback: (f) => f,
    waitForPromptPreparation: undefined,
    executionEngine: "pi",
    isNew: true,
    newSessionCwd: "/test",
    newSessionDraftKey: "new:draft:/test",
    newSessionModel: null,
    pendingSessionInfo,
    onSessionSubmissionChange: (...args) => state.sessionSubmissions.push(args),
    session: null,
    composerDraftKey: "draft",
    assistantRunIdentityRef: ref(null),
    dataRef: ref(null),
    activeLeafIdRef: ref(null),
    assistantRunIdentityFor: () => null,
    newSessionModelOverrideRef: ref(null),
    pendingNewSessionSettingsPromiseRef: ref(null),
    bindUserMessageIdentity: () => {},
    AgentCommandError: class extends Error {},
    sessionHookMountedRef: ref(true),
    newSessionPromotedRef: ref(false),
    restoreDraftSubmission: () => {},
    agentRunningRef: ref(false),
    bashRunningRef: ref(false),
    sessionIdRef: ref(null),
    ensuringNewSessionRef: ref(null),
    promptRunIdRef: ref(0),
    rpcPromptPendingRef: ref(false),
    optimisticUserMessageRef: ref(null),
    entryIdsRef: ref([]),
    pendingScrollToUserRef: ref(false),
    preparationRef: ref(null),
    stopRequestedRef: ref(false),
    stopInFlightRef: ref(null),
    executeBashRef: ref(null),
    ensureNewSession: () => {
      const pending = newSession.promise.then((s) => {
        scope.sessionIdRef.current = s;
        return s;
      });
      scope.ensuringNewSessionRef.current = pending;
      return pending;
    },
    maintainEventsConnected: () => {},
    sendAgentCommand: async (_s, c) => {
      state.commands.push(c);
    },
    restoreSubmission: (...args) => state.restored.push(args),
    restoreRejectedIdentity: () => {},
    opts: { chatInputRef: null },
    resolveComposerDraftKey: () => "draft",
    setMessages: (f) => (state.messages = f(state.messages)),
    setAgentRunning: (v) => (state.running = v),
    setBashRunning: (v) => (state.bash = v),
    setPendingBash: () => {},
    setStopRequested: (v) => (state.stopping = v),
    setAgentPhase: () => {},
    setPromptAnchorActive: () => {},
    setPromptScrollRevision: (u) => {
      state.promptScrollRevision = u(state.promptScrollRevision);
    },
    setPendingModel: () => {},
    dispatch: () => {},
    bumpSessionEpoch: () => {},
    cancelEventStreamGrace: () => {},
    markOptimisticUserMessage: () => {},
    userMessageKey: () => "user",
    promoteNewSession: () => {},
    waitForPromptSettlement: () => {},
    reconcileAgentState: () => {},
    loadSession: async () => {},
    closeEvents: () => {},
    addNotice: (n) => state.notices.push(n),
    isPromptRejectedError: () => false,
    console,
  };
  const { handleSend, handleAbort } = vm.runInNewContext(code, scope);
  const sending = handleSend("http lan stop create");
  await tick();
  await handleAbort();
  newSession.resolve("s-http-lan");
  await sending;

  assert.equal(state.notices.length, 0);
  const retained = state.commands.filter((c) => c.type === "retain_stopped_prompt");
  assert.equal(retained.length, 1);
  assert.match(retained[0].requestId, UUID_V4_RE);
});

test("fast-sha256 digest used by reconcileDurableHandoff matches node crypto SHA-256 bit-for-bit", () => {
  const payload = JSON.stringify([
    "请总结这个工作区",
    [{ data: "iVBORw0KGgo=", mimeType: "image/png" }],
    "followUp",
    ["read", "grep"],
  ]);
  const encoded = new TextEncoder().encode(payload);
  const fastHex = Array.from(fastSha256(encoded), (b) => b.toString(16).padStart(2, "0")).join("");
  const nodeHex = createHash("sha256").update(encoded).digest("hex");
  assert.equal(fastHex, nodeHex);
});

test("runBuiltinSlashCommand /copy falls back via execCommand when navigator.clipboard is undefined", async (t) => {
  const originalNavigator = globalThis.navigator;
  const originalDocument = globalThis.document;
  const originalFetch = globalThis.fetch;
  const originalHTMLElement = globalThis.HTMLElement;
  t.after(() => {
    Object.defineProperty(globalThis, "navigator", { value: originalNavigator, configurable: true });
    Object.defineProperty(globalThis, "document", { value: originalDocument, configurable: true });
    Object.defineProperty(globalThis, "HTMLElement", { value: originalHTMLElement, configurable: true });
    globalThis.fetch = originalFetch;
  });

  let copiedValue = "";
  const ta = {
    value: "",
    style: {},
    select: () => {},
    remove: () => {},
  };
  Object.defineProperty(globalThis, "navigator", { value: {}, configurable: true });
  Object.defineProperty(globalThis, "HTMLElement", { value: class {}, configurable: true });
  Object.defineProperty(globalThis, "document", {
    value: {
      activeElement: null,
      createElement: () => ta,
      body: { appendChild: () => {} },
      execCommand: (cmd) => {
        if (cmd === "copy") {
          copiedValue = ta.value;
          return true;
        }
        return false;
      },
    },
    configurable: true,
  });
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ success: true, data: { text: "assistant reply over http lan" } }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });

  const { runBuiltinSlashCommand } = await jiti.import(path.join(rootDir, "hooks/use-agent-session/runBuiltinSlashCommand.ts"));
  const notices = [];
  const result = await runBuiltinSlashCommand("/copy", {
    executionEngine: "pi",
    sessionIdRef: { current: "sess-lan" },
    addNotice: (n) => notices.push(n),
    ensureNewSession: async () => "sess-lan",
    isCompacting: false,
    setIsCompacting: () => {},
    setCompactError: () => {},
    setCompactResult: () => {},
    loadSession: async () => false,
    promoteNewSession: () => {},
    setAutoCompactionEnabled: () => {},
    loadTools: async () => {},
    loadSlashCommands: async () => [],
    loadModels: async () => {},
    setSessionStatsOverride: () => {},
    slashCommandsForMcp: async () => [],
    agentRunningRef: { current: false },
    bashRunningRef: { current: false },
    appendedLeafRef: { current: null },
    activeLeafId: null,
    entryIdsRef: { current: [] },
  });

  assert.equal(result.handled, true);
  assert.equal(result.message, "Copied last assistant message");
  assert.equal(copiedValue, "assistant reply over http lan");
  assert.equal(notices[0].type, "success");
});

test("prepareStopRuntimeForPrompt cancellation becomes definitively rejected preDispatchStop without readPromptReceipt fallback", async (t) => {
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  const originalLocalStorage = globalThis.localStorage;
  t.after(() => {
    globalThis.fetch = originalFetch;
    Object.defineProperty(globalThis, "window", { value: originalWindow, configurable: true });
    Object.defineProperty(globalThis, "localStorage", { value: originalLocalStorage, configurable: true });
  });

  const storage = new Map();
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    configurable: true,
  });
  Object.defineProperty(globalThis, "window", { value: { addEventListener: () => {}, removeEventListener: () => {} }, configurable: true });

  const { createNativeSessionCacheEngine } = await jiti.import(path.join(rootDir, "lib/native-session-cache-engine.ts"));
  const { sendAgentCommand, isPromptRejectedError } = await jiti.import(path.join(rootDir, "lib/agent-client.ts"));

  const engine = createNativeSessionCacheEngine();
  const pendingStopRuntimePreparations = new Map();
  const receiptReads = [];

  globalThis.fetch = async (url, init) => {
    if (String(url).includes("requestId=")) {
      receiptReads.push(String(url));
      return new Response(JSON.stringify({ status: "unknown" }), { status: 200 });
    }
    const parsedBody = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    if (parsedBody?.type === "stage_prompt") {
      return new Response(JSON.stringify({
        success: true,
        requestId: parsedBody.requestId,
        receipt: { status: "staged" },
      }), { status: 200 });
    }
    const prep = engine.prepareStopRuntimeForPrompt(
      { sessionId: "sess-stop", urlStr: "/api/agent/sess-stop" },
      url,
      init,
      {
        baseFetch: async () => {
          const entries = pendingStopRuntimePreparations.get("sess-stop");
          if (entries) {
            for (const entry of entries) entry.cancelled = true;
          }
          return { ok: true, json: async () => ({ data: { isStreaming: false } }) };
        },
        originalWindowFetch: null,
        pendingStopRuntimePreparations,
        win: {},
      },
    );
    await prep;
    return new Response(JSON.stringify({ success: true }), { status: 200 });
  };

  let caught;
  try {
    await sendAgentCommand("sess-stop", { type: "prompt", message: "queued test", streamingBehavior: "followUp" });
  } catch (e) {
    caught = e;
  }

  assert.ok(caught);
  assert.equal(isPromptRejectedError(caught), true);
  assert.equal(caught.preDispatchStop, true);
  assert.equal(receiptReads.length, 0);
});
