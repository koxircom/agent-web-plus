import { createRequire as workerCreateRequire } from "node:module"; const require = workerCreateRequire(import.meta.url);

// lib/usage-ledger-worker-entry.ts
import { parentPort } from "node:worker_threads";

// lib/usage-ledger-service.ts
import { spawn } from "node:child_process";
import { readFileSync as readFileSync2, statSync } from "node:fs";

// lib/usage-delete-guard.ts
import { SessionManager, getAgentDir } from "@earendil-works/pi-coding-agent";
import { existsSync, readFileSync } from "fs";
import * as nodeModuleNamespace from "module";
import { basename, dirname, isAbsolute, join, resolve as resolvePath } from "path";
import { fileURLToPath } from "url";
var REQUIRED_GUARD_FILES = [
  "pi-usage-delete-guard.cjs",
  "pi-usage-seal-worker.cjs",
  "usage-storage-paths.cjs",
  "generate-usage-ledger.js",
  "usage-ledger-core.js"
];
function hasCompleteGuardBinDir(binDir) {
  return REQUIRED_GUARD_FILES.every((fileName) => existsSync(join(binDir, fileName)));
}
function verifyGuardBinInRoot(pkgRoot) {
  const resolvedRoot = resolvePath(pkgRoot);
  const candidateBin = join(resolvedRoot, "bin", "usage-guard");
  if (hasCompleteGuardBinDir(candidateBin)) {
    return candidateBin;
  }
  throw new Error(`[usage-delete-guard] Incomplete or missing usage-guard bin directory in: ${pkgRoot}`);
}
function searchUpwardForGuardBin(startDir) {
  let current = resolvePath(startDir);
  for (let depth = 0; depth < 12; depth += 1) {
    const candidate = join(current, "bin", "usage-guard");
    if (hasCompleteGuardBinDir(candidate)) {
      return candidate;
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}
function findDotNextPackageRoot(startDir) {
  let current = resolvePath(startDir);
  for (let depth = 0; depth < 16; depth += 1) {
    if (basename(current) === ".next") {
      const parent2 = dirname(current);
      return parent2 !== current ? parent2 : null;
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}
function isPiWebPackageRoot(dir) {
  const pkgJsonPath = join(dir, "package.json");
  if (!existsSync(pkgJsonPath)) return false;
  try {
    const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf8"));
    return pkg.name === "@agegr/pi-web";
  } catch {
    return false;
  }
}
function findOwningPackageRoot(startDir) {
  const dotNextRoot = findDotNextPackageRoot(startDir);
  if (dotNextRoot) return dotNextRoot;
  let current = resolvePath(startDir);
  for (let depth = 0; depth < 12; depth += 1) {
    const guardBinDir2 = join(current, "bin", "usage-guard");
    if (existsSync(guardBinDir2) || isPiWebPackageRoot(current)) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}
function normalizeRuntimeFilePath(raw) {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("node:") || trimmed.startsWith("internal/") || trimmed.startsWith("[") || trimmed.startsWith("webpack-internal:") || trimmed.startsWith("rsc:")) {
    return null;
  }
  let filePath = trimmed;
  if (trimmed.startsWith("file://")) {
    try {
      filePath = fileURLToPath(trimmed);
    } catch {
      return null;
    }
  }
  if (!isAbsolute(filePath)) return null;
  if (filePath.includes(join("node_modules", "jiti"))) return null;
  return filePath;
}
function getRuntimeModuleFilePath() {
  const origPrepare = Error.prepareStackTrace;
  try {
    let sites = [];
    Error.prepareStackTrace = (_err, stack) => {
      sites = Array.isArray(stack) ? stack : [];
      return "";
    };
    const probe = new Error();
    void probe.stack;
    for (const site of sites) {
      const candidate = normalizeRuntimeFilePath(site.getFileName?.()) ?? normalizeRuntimeFilePath(site.getScriptNameOrSourceURL?.());
      if (candidate) return candidate;
    }
  } catch {
  } finally {
    Error.prepareStackTrace = origPrepare;
  }
  const stackText = new Error().stack ?? "";
  for (const line of stackText.split("\n")) {
    const match = line.match(/\((file:\/\/[^)]+|\/[^):]+|[A-Za-z]:\\[^):]+)/) ?? line.match(/at\s+(file:\/\/\S+|\/[^:\s]+|[A-Za-z]:\\[^:\s]+)/);
    if (match?.[1]) {
      const candidate = normalizeRuntimeFilePath(match[1]);
      if (candidate) return candidate;
    }
  }
  return null;
}
function getNativeCreateRequire() {
  const proc = process;
  const methodKey = ["create", "Require"].join("");
  if (typeof proc.getBuiltinModule === "function") {
    const builtinMod = proc.getBuiltinModule("node:module") ?? proc.getBuiltinModule("module");
    const fn = builtinMod?.[methodKey];
    if (typeof fn === "function") {
      return fn.bind(builtinMod);
    }
  }
  const fallbackMod = nodeModuleNamespace;
  const fallbackFn = fallbackMod?.[methodKey];
  if (typeof fallbackFn === "function") {
    return fallbackFn.bind(fallbackMod);
  }
  throw new Error("[usage-delete-guard] Native module.createRequire is unavailable");
}
function loadNativeCommonJs(scriptPath) {
  const absPath = resolvePath(scriptPath);
  const createReq = getNativeCreateRequire();
  const runtimeRequire = createReq(absPath);
  return runtimeRequire(absPath);
}
function resolveUsageGuardBinDir(customPkgRoot) {
  if (customPkgRoot) {
    return verifyGuardBinInRoot(customPkgRoot);
  }
  const runtimeFile = getRuntimeModuleFilePath();
  if (runtimeFile) {
    const owningRoot = findOwningPackageRoot(dirname(runtimeFile));
    if (owningRoot) {
      return verifyGuardBinInRoot(owningRoot);
    }
  }
  if (typeof process.argv[1] === "string" && process.argv[1].trim()) {
    const argvBin = searchUpwardForGuardBin(dirname(resolvePath(process.argv[1])));
    if (argvBin) return argvBin;
  }
  const foundFromCwd = searchUpwardForGuardBin(process.cwd());
  if (foundFromCwd) return foundFromCwd;
  throw new Error("[usage-delete-guard] Trusted bin/usage-guard directory not found or incomplete");
}
function loadUsageDeleteGuard(customPkgRoot) {
  const binDir = resolveUsageGuardBinDir(customPkgRoot);
  if (globalThis.__piUsageDeleteGuardModule && globalThis.__piUsageDeleteGuardBinDir === binDir) {
    return globalThis.__piUsageDeleteGuardModule;
  }
  const guardScriptPath = join(binDir, "pi-usage-delete-guard.cjs");
  const guardModule = loadNativeCommonJs(guardScriptPath);
  globalThis.__piUsageDeleteGuardModule = guardModule;
  globalThis.__piUsageDeleteGuardBinDir = binDir;
  return guardModule;
}
function ensureSessionWriteGuardInstalled(SessionManagerClass = SessionManager) {
  const guard = loadUsageDeleteGuard();
  return guard.installSessionWriteGuard(SessionManagerClass);
}
var GUARD_VERSION = loadUsageDeleteGuard().GUARD_VERSION;
var deletedPaths = loadUsageDeleteGuard().deletedPaths;
ensureSessionWriteGuardInstalled();

// lib/usage-ledger-service.ts
import * as os from "node:os";
import path from "node:path";
var guardBinDir = resolveUsageGuardBinDir();
var storagePaths = loadNativeCommonJs(path.join(guardBinDir, "usage-storage-paths.cjs"));
var ledgerCore = loadNativeCommonJs(path.join(guardBinDir, "usage-ledger-core.js"));
function readValidLedger(filePath, validate) {
  let value;
  try {
    value = JSON.parse(readFileSync2(filePath, "utf8"));
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || value.version !== 2 || !Array.isArray(value.buckets)) return null;
  try {
    validate(value);
    return value;
  } catch {
    return null;
  }
}
function defaultNativeLedgerPath(source) {
  return storagePaths.resolveUsagePathsForLedger({ source }).outputFile;
}
function runGenerator(source, cwd) {
  return new Promise((resolve, reject) => {
    const script = path.join(guardBinDir, "generate-usage-ledger.js");
    const child = spawn(process.execPath, [script, "--source", source], {
      cwd,
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe"]
    });
    let stderr = "";
    let settled = false;
    let timeout;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (error) reject(error);
      else resolve();
    };
    child.stderr?.on("data", (chunk) => {
      if (stderr.length < 4096) stderr += String(chunk).slice(0, 4096 - stderr.length);
    });
    child.once("error", (error) => finish(error));
    child.once("spawn", () => {
      try {
        if (child.pid) os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
      } catch {
      }
    });
    const timeoutMs = Number(process.env.PI_USAGE_GENERATOR_TIMEOUT_MS) || 18e4;
    timeout = setTimeout(() => {
      child.kill();
      finish(new Error("Usage ledger generation timed out"));
    }, timeoutMs);
    child.once("close", (code, signal) => {
      if (code === 0) finish();
      else finish(new Error(stderr.trim() || `Usage ledger generator exited (${code ?? signal ?? "unknown"})`));
    });
  });
}
function modeError(message, mode) {
  const error = new Error(message);
  error.mode = mode;
  return error;
}
function createUsageLedgerService(options = {}) {
  const cwd = options.cwd || process.cwd();
  const platform = options.platform || process.platform;
  const validate = options.validate || ledgerCore.validate;
  const nativeSource = platform === "win32" ? "windows" : "nas";
  const resolveNativePath = options.resolveNativeLedgerPath || defaultNativeLedgerPath;
  const generate = options.generate || runGenerator;
  const now = options.now || Date.now;
  const refreshIntervalMs = options.refreshIntervalMs ?? 5 * 6e4;
  let generation = null;
  let nextBackgroundAttempt = 0;
  let backgroundFailed = false;
  let lastVerifiedRefresh = 0;
  const publicLedgerPath = path.join(cwd, "public", "pi-usage-ledger.json");
  function readCentral() {
    const configured = typeof process.env.PI_USAGE_DATA_DIR === "string" && process.env.PI_USAGE_DATA_DIR.trim().length > 0;
    let globalLedgerPath = null;
    if (configured) {
      const storage = storagePaths.resolveUsageStorage({ source: "nas" });
      globalLedgerPath = storage.enabled ? storage.globalLedgerFile || null : null;
    }
    if (globalLedgerPath) {
      const globalLedger = readValidLedger(globalLedgerPath, validate);
      if (globalLedger) return { ledger: globalLedger, mode: "legacy-central" };
    }
    const publicLedger = readValidLedger(publicLedgerPath, validate);
    if (publicLedger) return { ledger: publicLedger, mode: "legacy-central" };
    if (configured) {
      throw modeError("Configured central usage ledger is missing or invalid", "legacy-central");
    }
    return null;
  }
  async function runSingleflight(source) {
    if (!generation) {
      generation = generate(source, cwd).finally(() => {
        generation = null;
      });
    }
    return generation;
  }
  async function readNative() {
    const nativeLedgerPath = resolveNativePath(nativeSource);
    const existing = readValidLedger(nativeLedgerPath, validate);
    if (existing) {
      let stale = false;
      try {
        stale = now() - Math.max(statSync(nativeLedgerPath).mtimeMs, lastVerifiedRefresh) >= refreshIntervalMs;
      } catch {
        stale = true;
      }
      if (stale && !generation && now() >= nextBackgroundAttempt) {
        nextBackgroundAttempt = now() + refreshIntervalMs;
        backgroundFailed = false;
        void runSingleflight(nativeSource).then(() => {
          if (!readValidLedger(nativeLedgerPath, validate)) throw new Error("Usage ledger refresh produced an invalid snapshot");
          lastVerifiedRefresh = now();
        }).catch(() => {
          backgroundFailed = true;
          nextBackgroundAttempt = now() + refreshIntervalMs;
        });
      }
      const refreshStatus = stale && generation ? "loading" : stale && backgroundFailed ? "error" : void 0;
      return { ledger: existing, mode: "native-local", ...refreshStatus ? { refreshStatus } : {} };
    }
    await runSingleflight(nativeSource);
    const generated = readValidLedger(nativeLedgerPath, validate);
    if (!generated) throw modeError("Native usage ledger generation produced no valid snapshot", "native-local");
    return { ledger: generated, mode: "native-local" };
  }
  async function get() {
    const central = readCentral();
    if (central) return central;
    return readNative();
  }
  async function post() {
    const central = readCentral();
    if (central) return central;
    await runSingleflight(nativeSource);
    const generated = readValidLedger(resolveNativePath(nativeSource), validate);
    if (!generated) throw modeError("Native usage ledger generation produced no valid snapshot", "native-local");
    backgroundFailed = false;
    lastVerifiedRefresh = now();
    nextBackgroundAttempt = now() + refreshIntervalMs;
    return { ledger: generated, mode: "native-local" };
  }
  return { get, post };
}
var serviceKey = /* @__PURE__ */ Symbol.for("pi-web.usage-ledger-service");
function getService() {
  const target = globalThis;
  return target[serviceKey] ||= createUsageLedgerService();
}
function getUsageLedger() {
  return getService().get();
}
function refreshUsageLedger() {
  return getService().post();
}

// lib/usage-ledger-engines.ts
import { createHash } from "node:crypto";
import path2 from "node:path";
var core = loadNativeCommonJs(path2.join(resolveUsageGuardBinDir(), "usage-ledger-core.js"));
var settle = async (work) => {
  try {
    return { value: await work() };
  } catch (error) {
    return { error };
  }
};
function combineUsageLedgers(pi, codex) {
  const piValue = "value" in pi ? pi.value : null;
  const codexValue = "value" in codex ? codex.value : null;
  if (!piValue && !codexValue) throw "error" in pi ? pi.error : new Error("\u7528\u91CF\u8D26\u672C\u6682\u4E0D\u53EF\u7528");
  if (codexValue) core.validate(codexValue);
  const coverage = codexValue?.sources?.codex;
  const engineStatus = {
    pi: !piValue ? { status: "unavailable", message: "Pi Agent \u7528\u91CF\u6682\u4E0D\u53EF\u7528\uFF0C\u5F53\u524D\u7EDF\u8BA1\u4E0D\u5B8C\u6574" } : piValue.refreshStatus === "loading" ? { status: "loading", message: "\u6B63\u5728\u540E\u53F0\u66F4\u65B0 Pi Agent \u7528\u91CF\uFF0C\u6682\u663E\u793A\u4E0A\u6B21\u5FEB\u7167" } : piValue.refreshStatus === "error" ? { status: "partial", message: "Pi Agent \u7528\u91CF\u66F4\u65B0\u5931\u8D25\uFF0C\u6682\u663E\u793A\u4E0A\u6B21\u5FEB\u7167" } : { status: "ready" },
    codex: "error" in codex ? { status: "unavailable", message: "Codex \u7528\u91CF\u6682\u4E0D\u53EF\u7528\uFF0C\u8BF7\u68C0\u67E5\u6267\u884C\u7AEF\u8FDE\u63A5\u6216\u5347\u7EA7\u8FDE\u63A5\u5668" } : !codexValue ? { status: "disabled", message: "\u5C1A\u672A\u542F\u7528 Codex \u6267\u884C\u5F15\u64CE" } : codexValue.error ? { status: "unavailable", message: "Codex \u7528\u91CF\u540C\u6B65\u5931\u8D25\uFF0C\u4FDD\u7559\u4E0A\u6B21\u5FEB\u7167" } : codexValue.loading ? { status: "loading", message: "\u6B63\u5728\u6574\u7406 Codex \u5386\u53F2\u7528\u91CF\uFF0C\u5F53\u524D\u7EDF\u8BA1\u5C1A\u672A\u5B8C\u6574" } : coverage?.unavailableHistoryCount ? { status: "partial", message: `Codex \u6709 ${coverage.unavailableHistoryCount} \u6761\u5386\u53F2\u8BB0\u5F55\u7684\u6587\u4EF6\u5DF2\u4E0D\u53EF\u7528\uFF0C\u4EC5\u7EDF\u8BA1\u53EF\u6838\u5BF9\u7528\u91CF` } : coverage?.complete === false ? coverage.counterGapCount ? { status: "unavailable", message: "Codex \u90E8\u5206\u5386\u53F2\u8BA1\u6570\u7F3A\u5931\uFF0C\u5F53\u524D\u4EC5\u5C55\u793A\u53EF\u6838\u5BF9\u7528\u91CF" } : { status: "loading", message: "\u6B63\u5728\u7B49\u5F85 Codex \u5386\u53F2\u8BB0\u5F55\u5199\u5165\u5B8C\u6210\uFF0C\u5F53\u524D\u4EC5\u5C55\u793A\u5B8C\u6574\u8BB0\u5F55" } : { status: "ready" }
  };
  const tag = (ledger2, engine) => (ledger2?.buckets || []).map((bucket) => ({ ...bucket, engine }));
  const old = piValue?.ledger;
  const ledger = {
    ...old || {},
    version: 2,
    generatedAt: (/* @__PURE__ */ new Date()).toISOString(),
    snapshotId: !codexValue && !("error" in codex) ? old?.snapshotId : createHash("sha256").update(JSON.stringify([old?.snapshotId, codexValue?.snapshotId, engineStatus])).digest("hex").slice(0, 24),
    buckets: [...tag(old || null, "pi"), ...tag(codexValue, "codex")],
    sessions: { ...old?.sessions, ...codexValue?.sessions },
    sources: { ...old?.sources, ...codexValue?.sources || {} },
    engineStatus
  };
  const aggregate = core.aggregate(ledger);
  const fields = ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "totalTokens", "messageCount", "calls", "records", "costNano", "unpricedTokens", "missingUsage"];
  ledger.totals = Object.fromEntries(fields.map((key) => [key, aggregate[key]]));
  core.validate(ledger);
  return { ledger, mode: piValue?.mode || "native-local" };
}
async function readUsageByEngine(operation, _readCodex, _refreshCodex = false) {
  const result = combineUsageLedgers(await settle(operation), { value: null });
  result.ledger.engineStatus = { ...result.ledger.engineStatus, codex: { status: "disabled", message: "Codex \u7EDF\u8BA1\u5DF2\u505C\u7528\uFF0C\u8BF7\u4F7F\u7528\u5B98\u65B9\u8D26\u53F7\u7EDF\u8BA1" } };
  return result;
}

// lib/usage-pricing.ts
import fs from "node:fs";
import path3 from "node:path";
import { getAgentDir as getAgentDir3 } from "@earendil-works/pi-coding-agent";

// lib/model-runtime.ts
import {
  createAgentSessionServices,
  getAgentDir as getAgentDir2,
  SettingsManager
} from "@earendil-works/pi-coding-agent";
async function createModelRuntimeWithExtensions() {
  const agentDir = getAgentDir2();
  const services = await createAgentSessionServices({ cwd: agentDir, agentDir });
  return services.modelRuntime;
}

// lib/models-cache.ts
var MODELS_CACHE_STALE_MS = 5 * 6e4;
function getModelsCacheState() {
  if (!globalThis.__piModelsCacheState) {
    globalThis.__piModelsCacheState = {
      entries: /* @__PURE__ */ new Map(),
      inFlight: /* @__PURE__ */ new Map(),
      generation: 0
    };
  }
  return globalThis.__piModelsCacheState;
}
function invalidateModelsCache() {
  const state = getModelsCacheState();
  state.generation += 1;
  state.entries.clear();
  state.inFlight.clear();
}

// lib/model-catalog-refresh.ts
var CATALOG_REFRESH_TIMEOUT_MS = 15e3;
function serializeCatalogCost(cost) {
  if (!cost) return "";
  const input = cost.input ?? "";
  const output = cost.output ?? "";
  const cacheRead = cost.cacheRead ?? "";
  const cacheWrite = cost.cacheWrite ?? "";
  const tiers = Array.isArray(cost.tiers) ? JSON.stringify(cost.tiers) : "";
  return `${input}:${output}:${cacheRead}:${cacheWrite}:${tiers}`;
}
function modelCatalogSignature(models) {
  return models.map((model) => `${model.provider}\0${model.id}\0${model.name}\0${serializeCatalogCost(model.cost)}`).sort().join("\n");
}
function isModelNetworkDisabled() {
  return process.env.PI_OFFLINE !== void 0;
}
async function refreshModelCatalogs(options = {}) {
  if (isModelNetworkDisabled()) return { completed: false, changed: false, reason: "offline" };
  const timeout = AbortSignal.timeout(CATALOG_REFRESH_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  let runtime;
  try {
    runtime = await createModelRuntimeWithExtensions();
  } catch {
    return { completed: false, changed: false, reason: "runtime" };
  }
  const before = modelCatalogSignature(runtime.getModels());
  let completed = false;
  try {
    const result = await runtime.refresh({
      ...options.providers ? { providers: options.providers } : {},
      force: true,
      signal
    });
    completed = !result.aborted && result.errors.size === 0;
  } catch {
    completed = false;
  }
  const changed = modelCatalogSignature(runtime.getModels()) !== before;
  if (changed) invalidateModelsCache();
  return { completed, changed };
}
function getPasses() {
  if (!globalThis.__piModelCatalogRefreshPasses) globalThis.__piModelCatalogRefreshPasses = /* @__PURE__ */ new Map();
  return globalThis.__piModelCatalogRefreshPasses;
}
function shareModelCatalogRefresh(options = {}) {
  const key = options.providers ? [...options.providers].sort().join(",") : "";
  const passes = getPasses();
  const running = passes.get(key);
  if (running) return running;
  const pass = refreshModelCatalogs({ ...options, signal: void 0 }).finally(() => {
    if (passes.get(key) === pass) passes.delete(key);
  });
  passes.set(key, pass);
  return pass;
}

// lib/usage-pricing.ts
var PRICING_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1e3;
var PRICING_RETRY_COOLDOWN_MS = 5 * 60 * 1e3;
function isValidPricingRate(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}
function validateAndExtractCost(cost) {
  if (!cost || typeof cost !== "object") return null;
  const c = cost;
  if (!isValidPricingRate(c.input) || !isValidPricingRate(c.output) || !isValidPricingRate(c.cacheRead) || !isValidPricingRate(c.cacheWrite)) {
    return null;
  }
  const tiered = Array.isArray(c.tiers) && c.tiers.length > 0;
  return {
    input: c.input,
    output: c.output,
    cacheRead: c.cacheRead,
    cacheWrite: c.cacheWrite,
    tiered
  };
}
function areValidModelsPricing(models) {
  if (!models || typeof models !== "object") return false;
  const entries = Object.entries(models);
  if (entries.length === 0) return false;
  for (const [modelId, rate] of entries) {
    if (!rate || typeof rate !== "object") return false;
    if (rate.modelId !== modelId || rate.provider !== "openai-codex") return false;
    if (!isValidPricingRate(rate.input) || !isValidPricingRate(rate.output) || !isValidPricingRate(rate.cacheRead) || !isValidPricingRate(rate.cacheWrite)) {
      return false;
    }
  }
  return true;
}
function hasExplicitCostField(cost) {
  if (!cost || typeof cost !== "object") return false;
  const c = cost;
  return isValidPricingRate(c.input) || isValidPricingRate(c.output) || isValidPricingRate(c.cacheRead) || isValidPricingRate(c.cacheWrite) || Array.isArray(c.tiers) && c.tiers.length > 0;
}
function readManualCostModelIds(modelsJsonPath) {
  const manualIds = /* @__PURE__ */ new Set();
  try {
    const p = modelsJsonPath ?? path3.join(getAgentDir3(), "models.json");
    if (!fs.existsSync(p)) return manualIds;
    const content = fs.readFileSync(p, "utf-8");
    const data = JSON.parse(content);
    const providerConfig = data?.providers?.["openai-codex"];
    if (!providerConfig || typeof providerConfig !== "object") return manualIds;
    const modelOverrides = providerConfig.modelOverrides;
    if (modelOverrides && typeof modelOverrides === "object") {
      for (const [modelId, override] of Object.entries(modelOverrides)) {
        if (override && typeof override === "object" && "cost" in override && hasExplicitCostField(override.cost)) {
          manualIds.add(modelId);
        }
      }
    }
    const modelsArr = providerConfig.models;
    if (Array.isArray(modelsArr)) {
      for (const m of modelsArr) {
        if (m && typeof m === "object" && typeof m.id === "string" && "cost" in m && hasExplicitCostField(m.cost)) {
          manualIds.add(m.id);
        }
      }
    }
  } catch {
  }
  return manualIds;
}
function getStoredCheckedAt(modelsStorePath) {
  try {
    const p = modelsStorePath ?? path3.join(getAgentDir3(), "models-store.json");
    if (!fs.existsSync(p)) return null;
    const content = fs.readFileSync(p, "utf-8");
    const data = JSON.parse(content);
    const checkedAt = data?.["openai-codex"]?.checkedAt;
    return typeof checkedAt === "number" && Number.isFinite(checkedAt) && checkedAt > 0 ? checkedAt : null;
  } catch {
    return null;
  }
}
function getFileMtime(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return 0;
    return fs.statSync(filePath).mtimeMs;
  } catch {
    return 0;
  }
}
function getModelsJsonMtime(modelsJsonPath) {
  return getFileMtime(modelsJsonPath ?? path3.join(getAgentDir3(), "models.json"));
}
function getModelsStoreMtime(modelsStorePath) {
  return getFileMtime(modelsStorePath ?? path3.join(getAgentDir3(), "models-store.json"));
}
function buildPricingModels(runtimeModels, manualCostModelIds) {
  const result = {};
  const isManual = (id) => {
    if (!manualCostModelIds) return false;
    if (manualCostModelIds instanceof Set) return manualCostModelIds.has(id);
    if (manualCostModelIds instanceof Map) return manualCostModelIds.has(id);
    return false;
  };
  for (const m of runtimeModels) {
    if (m.provider !== "openai-codex") continue;
    const sdkCost = validateAndExtractCost(m.cost);
    if (sdkCost) {
      result[m.id] = {
        input: sdkCost.input,
        output: sdkCost.output,
        cacheRead: sdkCost.cacheRead,
        cacheWrite: sdkCost.cacheWrite,
        source: isManual(m.id) ? "manual" : "pi-sdk",
        provider: "openai-codex",
        modelId: m.id,
        tiered: sdkCost.tiered
      };
    }
  }
  return result;
}
var UsagePricingManager = class {
  constructor(options = {}) {
    this.cachedSnapshot = null;
    this.modelsJsonMtimeMs = -1;
    this.modelsStoreMtimeMs = -1;
    this.modelsStoreCheckedAt = null;
    // SDK checkedAt records attempts (including failed HTTP reads), not successful updates.
    this.lastRefreshedAt = 0;
    this.lastVerifiedRefreshedAt = 0;
    this.lastAttemptedAt = 0;
    this.refreshPromise = null;
    this.lastRefreshError = null;
    this.initOrSyncPromise = null;
    this.now = options.now ?? (() => Date.now());
    this.runtimeFactory = options.runtimeFactory ?? createModelRuntimeWithExtensions;
    this.refreshFn = options.refreshFn ?? shareModelCatalogRefresh;
    this.modelsJsonPath = options.modelsJsonPath;
    this.modelsStorePath = options.modelsStorePath;
    this.initialCheckedAt = options.initialCheckedAt;
    this.isOffline = options.isOffline ?? isModelNetworkDisabled;
  }
  invalidate() {
    this.cachedSnapshot = null;
    this.modelsJsonMtimeMs = -1;
    this.modelsStoreMtimeMs = -1;
    this.modelsStoreCheckedAt = null;
    this.lastVerifiedRefreshedAt = 0;
    this.initOrSyncPromise = null;
  }
  async getPricing() {
    const offline = this.isOffline();
    const currentJsonMtime = getModelsJsonMtime(this.modelsJsonPath);
    const currentStoreMtime = this.modelsStorePath !== void 0 ? getModelsStoreMtime(this.modelsStorePath) : this.initialCheckedAt !== void 0 ? 0 : getModelsStoreMtime();
    const currentStoredCheckedAt = this.modelsStorePath !== void 0 ? getStoredCheckedAt(this.modelsStorePath) : this.initialCheckedAt !== void 0 ? this.initialCheckedAt : getStoredCheckedAt();
    const needsInit = !this.cachedSnapshot;
    const needsJsonSync = currentJsonMtime !== this.modelsJsonMtimeMs;
    const needsStoreSync = currentStoreMtime !== this.modelsStoreMtimeMs || currentStoredCheckedAt !== null && currentStoredCheckedAt !== this.modelsStoreCheckedAt;
    if (needsInit || needsJsonSync || needsStoreSync) {
      if (!this.initOrSyncPromise) {
        this.initOrSyncPromise = this.syncRuntimeState({
          currentJsonMtime,
          currentStoreMtime,
          currentStoredCheckedAt,
          offline
        }).finally(() => {
          this.initOrSyncPromise = null;
        });
      }
      await this.initOrSyncPromise;
    }
    const needsRefresh = this.lastRefreshError ? this.now() - this.lastAttemptedAt >= PRICING_RETRY_COOLDOWN_MS : this.now() - this.lastRefreshedAt >= PRICING_REFRESH_INTERVAL_MS;
    if (!offline && needsRefresh && !this.refreshPromise) {
      this.triggerBackgroundRefresh();
    }
    const refreshStatus = offline ? { state: "offline" } : this.refreshPromise ? { state: "refreshing" } : this.lastRefreshError ? {
      state: "error",
      attemptedAt: this.lastRefreshError.attemptedAt,
      message: this.lastRefreshError.message
    } : {
      state: this.lastVerifiedRefreshedAt > 0 && this.now() - this.lastRefreshedAt < PRICING_REFRESH_INTERVAL_MS ? "current" : "cached"
    };
    const snapshot = this.cachedSnapshot ?? {
      version: 1,
      currency: "USD",
      unit: "per_1m_tokens",
      updatedAt: null,
      refresh: refreshStatus,
      models: {}
    };
    return {
      version: 1,
      currency: "USD",
      unit: "per_1m_tokens",
      updatedAt: snapshot.updatedAt,
      refresh: refreshStatus,
      models: { ...snapshot.models }
    };
  }
  async syncRuntimeState(params) {
    const {
      currentJsonMtime,
      currentStoreMtime,
      currentStoredCheckedAt,
      offline
    } = params;
    let freshModels = null;
    try {
      const runtime = await this.runtimeFactory();
      const manualIds = readManualCostModelIds(this.modelsJsonPath);
      const built = buildPricingModels(runtime.getModels(), manualIds);
      if (areValidModelsPricing(built)) {
        freshModels = built;
      }
    } catch {
      freshModels = null;
    }
    if (freshModels) {
      this.modelsJsonMtimeMs = currentJsonMtime;
      this.modelsStoreMtimeMs = currentStoreMtime;
      const isNewStoreCheckedAt = currentStoredCheckedAt !== null && currentStoredCheckedAt !== this.modelsStoreCheckedAt;
      this.modelsStoreCheckedAt = currentStoredCheckedAt;
      if (isNewStoreCheckedAt && currentStoredCheckedAt > 0) {
        this.lastRefreshedAt = currentStoredCheckedAt;
      }
      if (this.cachedSnapshot && JSON.stringify(this.cachedSnapshot.models) !== JSON.stringify(freshModels)) {
        this.lastVerifiedRefreshedAt = 0;
      }
      const updatedAt = this.lastVerifiedRefreshedAt > 0 ? new Date(this.lastVerifiedRefreshedAt).toISOString() : null;
      if (this.cachedSnapshot) {
        this.cachedSnapshot.models = freshModels;
        this.cachedSnapshot.updatedAt = updatedAt;
      } else {
        const isFresh = this.lastVerifiedRefreshedAt > 0 && this.now() - this.lastRefreshedAt < PRICING_REFRESH_INTERVAL_MS;
        this.cachedSnapshot = {
          version: 1,
          currency: "USD",
          unit: "per_1m_tokens",
          updatedAt,
          refresh: {
            state: offline ? "offline" : isFresh ? "current" : "cached"
          },
          models: freshModels
        };
      }
    } else {
      if (!this.cachedSnapshot) {
        if (currentStoredCheckedAt && this.lastRefreshedAt === 0) {
          this.lastRefreshedAt = currentStoredCheckedAt;
        }
        this.cachedSnapshot = {
          version: 1,
          currency: "USD",
          unit: "per_1m_tokens",
          updatedAt: null,
          refresh: {
            state: offline ? "offline" : "error",
            message: "Failed to initialize valid pricing models from runtime"
          },
          models: {}
        };
      }
    }
  }
  triggerBackgroundRefresh() {
    const attemptTime = this.now();
    this.lastAttemptedAt = attemptTime;
    const attemptedAt = new Date(attemptTime).toISOString();
    const promise = (async () => {
      try {
        const result = await this.refreshFn({ providers: ["openai-codex"] });
        if (result.completed) {
          let freshModels = null;
          try {
            const freshRuntime = await this.runtimeFactory();
            const manualIds = readManualCostModelIds(this.modelsJsonPath);
            const built = buildPricingModels(freshRuntime.getModels(), manualIds);
            if (areValidModelsPricing(built)) {
              freshModels = built;
            }
          } catch {
            freshModels = null;
          }
          if (freshModels) {
            const finishTime = this.now();
            this.lastRefreshedAt = finishTime;
            this.lastVerifiedRefreshedAt = finishTime;
            this.lastRefreshError = null;
            this.modelsJsonMtimeMs = getModelsJsonMtime(this.modelsJsonPath);
            this.modelsStoreMtimeMs = this.modelsStorePath !== void 0 || this.initialCheckedAt === void 0 ? getModelsStoreMtime(this.modelsStorePath) : 0;
            this.modelsStoreCheckedAt = this.modelsStorePath !== void 0 || this.initialCheckedAt === void 0 ? getStoredCheckedAt(this.modelsStorePath) : this.initialCheckedAt;
            if (this.cachedSnapshot) {
              this.cachedSnapshot = {
                version: 1,
                currency: "USD",
                unit: "per_1m_tokens",
                updatedAt: new Date(finishTime).toISOString(),
                refresh: {
                  state: "current"
                },
                models: freshModels
              };
            }
          } else {
            this.lastRefreshError = {
              attemptedAt,
              message: "Refreshed catalog contains empty or invalid pricing models"
            };
          }
        } else {
          const message = result.reason ? `Refresh skipped: ${result.reason}` : "Refresh failed to complete";
          this.lastRefreshError = { attemptedAt, message };
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.lastRefreshError = { attemptedAt, message };
      } finally {
        this.refreshPromise = null;
      }
    })();
    this.refreshPromise = promise;
  }
  async getModelPricing(modelId) {
    const snapshot = await this.getPricing();
    return snapshot.models[modelId];
  }
  getRunningRefreshPromise() {
    return this.refreshPromise;
  }
};
function getDefaultManager() {
  if (!globalThis.__piDefaultUsagePricingManager) {
    globalThis.__piDefaultUsagePricingManager = new UsagePricingManager();
  }
  return globalThis.__piDefaultUsagePricingManager;
}
function getUsagePricing() {
  return getDefaultManager().getPricing();
}

// lib/usage-ledger-worker-entry.ts
import { gzipSync } from "node:zlib";
if (!parentPort) throw new Error("Usage ledger worker requires a parent port");
var port = parentPort;
var queue = Promise.resolve();
port.on("message", (message) => {
  if (!message || !Number.isSafeInteger(message.id) || typeof message.refresh !== "boolean") return;
  queue = queue.then(async () => {
    let mode = process.env.PI_USAGE_DATA_DIR?.trim() ? "legacy-central" : "native-local";
    try {
      const result = await readUsageByEngine(message.refresh ? refreshUsageLedger : getUsageLedger, void 0, message.refresh);
      mode = result.mode;
      let pricing;
      try {
        pricing = await getUsagePricing();
      } catch {
        console.warn("[usage-ledger] Pricing snapshot unavailable");
      }
      const body = new TextEncoder().encode(JSON.stringify(pricing ? { ...result.ledger, pricing } : result.ledger));
      const compressed = new Uint8Array(gzipSync(body));
      port.postMessage({ id: message.id, mode, body, compressed, status: 200 }, [body.buffer, compressed.buffer]);
    } catch (error) {
      const markedMode = error?.mode;
      if (markedMode === "legacy-central" || markedMode === "native-local") mode = markedMode;
      console.warn("[usage-ledger] Snapshot computation failed");
      const body = new TextEncoder().encode(JSON.stringify({ error: "\u672A\u80FD\u83B7\u53D6\u5230\u6709\u6548\u7684\u8D26\u672C\u5FEB\u7167\u6570\u636E" }));
      port.postMessage({ id: message.id, mode, body, status: 503 }, [body.buffer]);
    }
  });
});
