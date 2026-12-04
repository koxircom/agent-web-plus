import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const projectRoot = fileURLToPath(new URL("..", import.meta.url));
const jiti = createJiti(import.meta.url, {
  alias: { "@": projectRoot },
  interopDefault: true,
  moduleCache: false,
});

const {
  DURABLE_STATE_PROBE_TIMEOUT_MS,
  DURABLE_STATE_REVISION_KEY,
  DECORATION_OP_PREFIX,
  canUseLegacyModelsConfig,
  ensureEnhancementsRuntime: bootstrapEnsureRuntime,
} = await jiti.import("./enhancement-state-bootstrap.ts");

const {
  ensureEnhancementsRuntime: componentEnsureRuntime,
} = await jiti.import("../components/PiWebEnhancementsRuntime.tsx");

function createMockStorage(initialEntries = {}) {
  const map = new Map(Object.entries(initialEntries).map(([k, v]) => [k, String(v)]));
  return {
    get length() {
      return map.size;
    },
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, val) {
      map.set(String(key), String(val));
    },
    removeItem(key) {
      map.delete(String(key));
    },
    key(index) {
      return Array.from(map.keys())[index] ?? null;
    },
  };
}

function createHarness({
  storageEntries = {},
  unreadableStorage = false,
  initialDurableFlag = undefined,
  fetchImpl = undefined,
  runtimeSucceeds = true,
} = {}) {
  const timeline = [];
  const runtimeLoads = [];
  const activeTimers = new Map();
  let nextTimerId = 1;
  const timerCalls = [];
  const clearedTimerIds = [];
  const fetchCalls = [];
  let shouldSucceed = runtimeSucceeds;

  const doc = {
    visibilityState: "visible",
    getElementById() {
      return null;
    },
  };

  const setTimeoutMock = (fn, ms) => {
    const id = nextTimerId++;
    timerCalls.push({ id, ms, fn });
    activeTimers.set(id, { id, ms, fn });
    timeline.push(`set_timer:${ms}`);
    return id;
  };

  const clearTimeoutMock = (id) => {
    clearedTimerIds.push(id);
    activeTimers.delete(id);
    timeline.push("clear_timer");
  };

  const defaultFetch = async (url, init = {}) => {
    fetchCalls.push({ url, init });
    timeline.push(`fetch:${init.method || "GET"}:${url}`);
    return new Response(null, {
      status: 200,
      headers: { "X-Pi-Enhancement-State": "present" },
    });
  };

  const win = {
    document: doc,
    setTimeout: setTimeoutMock,
    clearTimeout: clearTimeoutMock,
    fetch: async (url, init = {}) => {
      fetchCalls.push({ url, init });
      timeline.push(`fetch:${init.method || "GET"}:${url}`);
      if (fetchImpl) {
        return fetchImpl(url, init, { timeline, activeTimers });
      }
      return defaultFetch(url, init);
    },
  };

  const loadRuntime = async (targetWin, opts) => {
    runtimeLoads.push({
      opts,
      nativeFlagAtLoad: targetWin.__PI_ENH_NATIVE_STATE_API__,
      durableFlagAtLoad: targetWin.__PI_ENH_DURABLE_STATE_ENABLED__,
    });
    timeline.push(`load_runtime:${targetWin.__PI_ENH_DURABLE_STATE_ENABLED__}`);
    if (!shouldSucceed) {
      throw new Error("simulated runtime load error");
    }
    targetWin.__PI_WEB_ENHANCEMENTS_LOADED__ = true;
    return true;
  };

  if (unreadableStorage) {
    Object.defineProperty(win, "localStorage", {
      get() {
        throw new Error("SecurityError: localStorage is disabled");
      },
    });
  } else {
    win.localStorage = createMockStorage(storageEntries);
  }

  if (initialDurableFlag !== undefined) {
    win.__PI_ENH_DURABLE_STATE_ENABLED__ = initialDurableFlag;
  }

  return {
    win,
    timeline,
    runtimeLoads,
    loadRuntime,
    setShouldSucceed: (v) => { shouldSucceed = v; },
    activeTimers,
    timerCalls,
    clearedTimerIds,
    fetchCalls,
  };
}

test("order and concurrency deduplication: two ensure entrypoints share one promise, set __PI_ENH_NATIVE_STATE_API__=true first, keep pending fail-closed, and boot native runtime only after HEAD resolves", async () => {
  let resolveHead;
  let capturedSignal = null;

  const harness = createHarness({
    fetchImpl: (_url, init) => {
      capturedSignal = init.signal;
      return new Promise((resolve) => {
        resolveHead = resolve;
      });
    },
  });

  const p1 = bootstrapEnsureRuntime(harness.win, {
    standaloneVersion: "1.0.0",
    loadRuntime: harness.loadRuntime,
  });
  const p2 = componentEnsureRuntime(harness.win);

  assert.equal(p1, p2, "Both ensure entrypoints must return the exact same pending promise");
  assert.equal(harness.win.__PI_ENH_NATIVE_STATE_API__, true);
  assert.equal(harness.win.__PI_ENH_DURABLE_STATE_ENABLED__, true);
  assert.equal(harness.fetchCalls.length, 1);
  assert.equal(harness.fetchCalls[0].url, "/api/enhancement-state");
  assert.equal(harness.fetchCalls[0].init.method, "HEAD");
  assert.equal(harness.fetchCalls[0].init.cache, "no-store");
  assert.equal(harness.fetchCalls[0].init.credentials, "same-origin");
  assert.ok(capturedSignal);
  assert.equal(capturedSignal.aborted, false);
  assert.equal(harness.timerCalls.length, 1);
  assert.equal(harness.timerCalls[0].ms, DURABLE_STATE_PROBE_TIMEOUT_MS);
  assert.equal(harness.runtimeLoads.length, 0);

  resolveHead(
    new Response(null, {
      status: 200,
      headers: { "X-Pi-Enhancement-State": "absent" },
    }),
  );

  const finalDurable = await p1;
  assert.equal(finalDurable, false);
  assert.equal(harness.win.__PI_ENH_DURABLE_STATE_ENABLED__, false);
  assert.equal(harness.activeTimers.size, 0);
  assert.equal(harness.clearedTimerIds.length, 1);
  assert.equal(harness.runtimeLoads.length, 1);
  assert.equal(harness.runtimeLoads[0].nativeFlagAtLoad, true);
  assert.equal(harness.runtimeLoads[0].durableFlagAtLoad, false);
  assert.deepEqual(harness.timeline, [
    `set_timer:${DURABLE_STATE_PROBE_TIMEOUT_MS}`,
    "fetch:HEAD:/api/enhancement-state",
    "clear_timer",
    "load_runtime:false",
  ]);
});

test("explicit boolean flags from inline bootstrap skip network wait and prevent downgrade when local revision or outbox exists", async () => {
  const hTrue = createHarness({ initialDurableFlag: true });
  const resTrue = await bootstrapEnsureRuntime(hTrue.win, { loadRuntime: hTrue.loadRuntime });
  assert.equal(resTrue, true);
  assert.equal(hTrue.fetchCalls.length, 0);
  assert.equal(hTrue.win.__PI_ENH_NATIVE_STATE_API__, true);
  assert.equal(hTrue.win.__PI_ENH_DURABLE_STATE_ENABLED__, true);
  assert.equal(hTrue.runtimeLoads.length, 1);

  const hFalseClean = createHarness({
    initialDurableFlag: false,
    storageEntries: { [DURABLE_STATE_REVISION_KEY]: "0" },
  });
  const resFalseClean = await bootstrapEnsureRuntime(hFalseClean.win, { loadRuntime: hFalseClean.loadRuntime });
  assert.equal(resFalseClean, false);
  assert.equal(hFalseClean.fetchCalls.length, 0);
  assert.equal(hFalseClean.win.__PI_ENH_DURABLE_STATE_ENABLED__, false);
  assert.equal(hFalseClean.runtimeLoads.length, 1);
  assert.equal(hFalseClean.runtimeLoads[0].durableFlagAtLoad, false);

  const hFalseOldRev = createHarness({
    initialDurableFlag: false,
    storageEntries: { [DURABLE_STATE_REVISION_KEY]: "4" },
  });
  assert.equal(canUseLegacyModelsConfig(hFalseOldRev.win), false);
  assert.equal(await bootstrapEnsureRuntime(hFalseOldRev.win, { loadRuntime: hFalseOldRev.loadRuntime }), true);
  assert.equal(hFalseOldRev.fetchCalls.length, 0);
  assert.equal(hFalseOldRev.win.__PI_ENH_DURABLE_STATE_ENABLED__, true);
  assert.equal(hFalseOldRev.runtimeLoads[0].durableFlagAtLoad, true);

  const hFalseOutbox = createHarness({
    initialDurableFlag: false,
    storageEntries: { [`${DECORATION_OP_PREFIX}123`]: '{"op":"pin"}' },
  });
  assert.equal(await bootstrapEnsureRuntime(hFalseOutbox.win, { loadRuntime: hFalseOutbox.loadRuntime }), true);
  assert.equal(hFalseOutbox.win.__PI_ENH_DURABLE_STATE_ENABLED__, true);
});

test("HEAD absent with local old revision, outbox keys, or unreadable localStorage stays fail-closed (durable=true)", async () => {
  const absentFetch = async () =>
    new Response(null, {
      status: 200,
      headers: { "X-Pi-Enhancement-State": "absent" },
    });

  const hRev = createHarness({
    storageEntries: { [DURABLE_STATE_REVISION_KEY]: "12" },
    fetchImpl: absentFetch,
  });
  assert.equal(await bootstrapEnsureRuntime(hRev.win, { loadRuntime: hRev.loadRuntime }), true);
  assert.equal(hRev.win.__PI_ENH_DURABLE_STATE_ENABLED__, true);
  assert.equal(hRev.runtimeLoads[0].durableFlagAtLoad, true);

  const hOutbox = createHarness({
    storageEntries: { [`${DECORATION_OP_PREFIX}pending`]: "1" },
    fetchImpl: absentFetch,
  });
  assert.equal(await bootstrapEnsureRuntime(hOutbox.win, { loadRuntime: hOutbox.loadRuntime }), true);
  assert.equal(hOutbox.win.__PI_ENH_DURABLE_STATE_ENABLED__, true);

  const hUnreadable = createHarness({
    unreadableStorage: true,
    fetchImpl: absentFetch,
  });
  assert.equal(canUseLegacyModelsConfig(hUnreadable.win), false);
  assert.equal(await bootstrapEnsureRuntime(hUnreadable.win, { loadRuntime: hUnreadable.loadRuntime }), true);
  assert.equal(hUnreadable.win.__PI_ENH_DURABLE_STATE_ENABLED__, true);
});

test("network failure, non-200 status, unknown header, and 3000ms AbortController timeout all stay fail-closed (durable=true) and clean up timers", async () => {
  const hNetErr = createHarness({
    fetchImpl: async () => {
      throw new Error("ECONNREFUSED");
    },
  });
  assert.equal(await bootstrapEnsureRuntime(hNetErr.win, { loadRuntime: hNetErr.loadRuntime }), true);
  assert.equal(hNetErr.win.__PI_ENH_DURABLE_STATE_ENABLED__, true);
  assert.equal(hNetErr.activeTimers.size, 0);
  assert.equal(hNetErr.runtimeLoads.length, 1);

  const hHttp500 = createHarness({
    fetchImpl: async () =>
      new Response(null, {
        status: 500,
        headers: { "X-Pi-Enhancement-State": "absent" },
      }),
  });
  assert.equal(await bootstrapEnsureRuntime(hHttp500.win, { loadRuntime: hHttp500.loadRuntime }), true);
  assert.equal(hHttp500.win.__PI_ENH_DURABLE_STATE_ENABLED__, true);
  assert.equal(hHttp500.activeTimers.size, 0);

  for (const headerVal of ["unknown", "", null]) {
    const headers = headerVal === null ? {} : { "X-Pi-Enhancement-State": headerVal };
    const hUnknown = createHarness({
      fetchImpl: async () => new Response(null, { status: 200, headers }),
    });
    assert.equal(await bootstrapEnsureRuntime(hUnknown.win, { loadRuntime: hUnknown.loadRuntime }), true);
    assert.equal(hUnknown.win.__PI_ENH_DURABLE_STATE_ENABLED__, true);
    assert.equal(hUnknown.activeTimers.size, 0);
  }

  let hangingSignal = null;
  const hTimeout = createHarness({
    fetchImpl: (_url, init) => {
      hangingSignal = init.signal;
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => {
          reject(new DOMException("The operation was aborted.", "AbortError"));
        });
      });
    },
  });

  const timeoutPromise = bootstrapEnsureRuntime(hTimeout.win, { loadRuntime: hTimeout.loadRuntime });
  assert.equal(hTimeout.timerCalls.length, 1);
  assert.equal(hTimeout.timerCalls[0].ms, 3000);
  assert.equal(hangingSignal.aborted, false);
  assert.equal(hTimeout.runtimeLoads.length, 0);

  hTimeout.timerCalls[0].fn();
  assert.equal(hangingSignal.aborted, true);

  assert.equal(await timeoutPromise, true);
  assert.equal(hTimeout.win.__PI_ENH_DURABLE_STATE_ENABLED__, true);
  assert.equal(hTimeout.activeTimers.size, 0);
  assert.equal(hTimeout.runtimeLoads.length, 1);
  assert.equal(hTimeout.runtimeLoads[0].durableFlagAtLoad, true);
});

test("hot reload (__PI_ENH_RELOAD__) and native runtime retries remain intact", async () => {
  const h = createHarness({
    runtimeSucceeds: false,
    fetchImpl: async () =>
      new Response(null, {
        status: 200,
        headers: { "X-Pi-Enhancement-State": "present" },
      }),
  });

  await bootstrapEnsureRuntime(h.win, { standaloneVersion: "1.22.0", loadRuntime: h.loadRuntime });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(h.runtimeLoads.length, 1);
  assert.equal(h.runtimeLoads[0].opts.standaloneVersion, "1.22.0");
  assert.equal(h.runtimeLoads[0].opts.forceReload, false);

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const retryTimer = h.timerCalls.at(-1);
    assert.equal(retryTimer.ms, 1000 * attempt);
    retryTimer.fn();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(h.runtimeLoads.length, 1 + attempt);
    assert.equal(h.runtimeLoads.at(-1).opts.forceReload, true);
  }

  const timersBeforeFourthErr = h.timerCalls.length;
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(h.timerCalls.length, timersBeforeFourthErr);

  h.setShouldSucceed(true);
  h.win.__PI_ENH_RELOAD__(true);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(h.runtimeLoads.length, 5);
  assert.equal(h.runtimeLoads.at(-1).opts.forceReload, true);
  assert.equal(h.win.__PI_WEB_ENHANCEMENTS_LOADED__, true);
});

test("bootstrap sets __PI_OFFICIAL_AGENT_VERSION__ and prevents canonical fake 0.99.1 override", async () => {
  const h1 = createHarness({
    fetchImpl: async () =>
      new Response(null, {
        status: 200,
        headers: { "X-Pi-Enhancement-State": "present" },
      }),
  });
  await bootstrapEnsureRuntime(h1.win, { standaloneVersion: "1.22.0", loadRuntime: h1.loadRuntime });
  assert.equal(h1.win.__PI_OFFICIAL_AGENT_VERSION__, "0.87.1");

  const h2 = createHarness({
    fetchImpl: async () =>
      new Response(null, {
        status: 200,
        headers: { "X-Pi-Enhancement-State": "present" },
      }),
  });
  await bootstrapEnsureRuntime(h2.win, {
    standaloneVersion: "1.22.0",
    officialPiVersion: "0.87.1",
    loadRuntime: h2.loadRuntime,
  });
  assert.equal(h2.win.__PI_OFFICIAL_AGENT_VERSION__, "0.87.1");

  const h3 = createHarness({
    fetchImpl: async () =>
      new Response(null, {
        status: 200,
        headers: { "X-Pi-Enhancement-State": "present" },
      }),
  });
  h3.win.__PI_OFFICIAL_AGENT_VERSION__ = "0.99.1";
  await bootstrapEnsureRuntime(h3.win, {
    standaloneVersion: "1.22.0",
    officialPiVersion: "0.87.1",
    loadRuntime: h3.loadRuntime,
  });
  assert.equal(h3.win.__PI_OFFICIAL_AGENT_VERSION__, "0.87.1");
});

test("standalone manifests remain private and supplied defaults contain no user metadata", async () => {
  const { readFileSync, existsSync } = await import("node:fs");
  const { join } = await import("node:path");

  const publicDir = join(projectRoot, "public");

  const packageJson = JSON.parse(readFileSync(join(projectRoot, "package.json"), "utf8"));
  assert(packageJson.files.includes("!public/pi-*-manifest.json"), "Instance manifests must stay out of published packages");
  for (const [name, validate] of [
    ["pi-shortcuts-manifest.json", (value) => assert(Array.isArray(value) && value.length >= 4)],
    ["pi-tags-manifest.json", (value) => { assert.deepEqual(value.definitions, []); assert.deepEqual(value.mappings, {}); }],
    ["pi-odoo-addons-manifest.json", (value) => assert.deepEqual(value.sessions, {})],
  ]) {
    const path = join(publicDir, name);
    if (existsSync(path)) validate(JSON.parse(readFileSync(path, "utf8")));
  }

  const loaderPath = join(publicDir, "pi-web-enhancement-loader.js");
  assert.equal(existsSync(loaderPath), true);
  const loaderContent = readFileSync(loaderPath, "utf8");
  assert.match(loaderContent, /__PI_WEB_LOADER_INJECTED__/);
});

test("native state endpoints omit instance query param while legacy preserves selector isolation", async () => {
  const { readFileSync } = await import("node:fs");
  const { join } = await import("node:path");

  const regHelpers = readFileSync(join(projectRoot, "lib", "native-registry-helpers-engine.ts"), "utf8");
  const settingsPanels = readFileSync(join(projectRoot, "lib", "native-settings-panels-engine.ts"), "utf8");
  const appMaint = readFileSync(join(projectRoot, "lib", "native-app-maintenance.ts"), "utf8");

  assert.match(
    regHelpers,
    /const endpoint\s*=\s*isNative\s*\?\s*`\$\{getDurableStateBaseUrl\(\)\}\/enhancement-state`\s*:\s*`\$\{getDurableStateBaseUrl\(\)\}\/enhancement-state\?instance=\$\{getDurableStateInstanceParam\(\)\}`/
  );
  assert.match(
    settingsPanels,
    /const url\s*=\s*isNative\s*\?\s*`\$\{deps\.getDurableStateBaseUrl\(\)\}\/enhancement-state\/operations`\s*:\s*`\$\{deps\.getDurableStateBaseUrl\(\)\}\/enhancement-state\/operations\?instance=\$\{deps\.getDurableStateInstanceParam\(\)\}`/
  );
  assert.match(appMaint, /10\.0\.0\.89/);
});
