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
import fs3 from "node:fs";
import path6 from "node:path";
import { getAgentDir as getAgentDir4 } from "@earendil-works/pi-coding-agent";

// lib/model-runtime.ts
import {
  createAgentSessionServices,
  getAgentDir as getAgentDir2,
  SettingsManager
} from "@earendil-works/pi-coding-agent";
var MODEL_RUNTIME_CACHE_TTL_MS = 10 * 60 * 1e3;
var MODEL_RUNTIME_SWR_WINDOW_MS = 30 * 60 * 1e3;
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
  globalThis.__piOnModelsCacheInvalidate?.();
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

// lib/model-pricing-sync.ts
import fs2 from "node:fs";
import path5 from "node:path";
import { getAgentDir as getAgentDir3 } from "@earendil-works/pi-coding-agent";

// lib/builtin-model-pricing.ts
import { existsSync as existsSync2, readdirSync, readFileSync as readFileSync3 } from "node:fs";
import path3 from "node:path";
import { fileURLToPath as fileURLToPath2 } from "node:url";
var SUFFIX_RE = /-(?:xhigh|minimal|thinking|medium|high|low|max|fast)$/i;
var DEFAULT_PROVIDER_ORDER = ["openai-codex", "openai", "google", "google-gemini-cli", "google-vertex", "anthropic", "deepseek", "openrouter"];
var cachedCatalog = null;
function isValidNumber(v) {
  return typeof v === "number" && Number.isFinite(v) && v >= 0;
}
function sanitizeCost(raw) {
  if (!raw || typeof raw !== "object") return null;
  const c = raw;
  if (!isValidNumber(c.input) || !isValidNumber(c.output) || !isValidNumber(c.cacheRead) || !isValidNumber(c.cacheWrite)) {
    return null;
  }
  const out = {
    input: c.input,
    output: c.output,
    cacheRead: c.cacheRead,
    cacheWrite: c.cacheWrite
  };
  if (Array.isArray(c.tiers) && c.tiers.length > 0) {
    const validTiers = [];
    for (const t of c.tiers) {
      if (!t || typeof t !== "object") continue;
      const tr = t;
      if (isValidNumber(tr.inputTokensAbove) && isValidNumber(tr.input) && isValidNumber(tr.output) && isValidNumber(tr.cacheRead) && isValidNumber(tr.cacheWrite)) {
        validTiers.push({
          inputTokensAbove: tr.inputTokensAbove,
          input: tr.input,
          output: tr.output,
          cacheRead: tr.cacheRead,
          cacheWrite: tr.cacheWrite
        });
      }
    }
    if (validTiers.length > 0) out.tiers = validTiers;
  }
  return out;
}
function resolveBuiltinDataDir() {
  const metaResolve = import.meta.resolve;
  if (typeof metaResolve === "function") {
    try {
      const entry = fileURLToPath2(metaResolve("@earendil-works/pi-ai"));
      const candidate = path3.join(path3.dirname(entry), "providers", "data");
      if (existsSync2(candidate)) return candidate;
    } catch {
    }
  }
  const roots = [path3.dirname(fileURLToPath2(import.meta.url)), process.cwd()];
  for (const startDir of roots) {
    let cur = startDir;
    for (let i = 0; i < 8; i += 1) {
      const candidate = path3.join(cur, "node_modules", "@earendil-works", "pi-ai", "dist", "providers", "data");
      if (existsSync2(candidate)) return candidate;
      const parent = path3.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }
  throw new Error("Could not locate @earendil-works/pi-ai/dist/providers/data");
}
function loadBuiltinModelCatalog() {
  if (cachedCatalog) return cachedCatalog;
  const records = [];
  const dataDir = resolveBuiltinDataDir();
  for (const fileName of readdirSync(dataDir).filter((n) => n.endsWith(".json")).sort()) {
    try {
      const parsed = JSON.parse(readFileSync3(path3.join(dataDir, fileName), "utf8"));
      for (const apiModels of Object.values(parsed)) {
        if (!apiModels || typeof apiModels !== "object" || Array.isArray(apiModels)) continue;
        for (const item of Object.values(apiModels)) {
          if (!item || typeof item !== "object" || Array.isArray(item)) continue;
          const rec = item;
          const id = typeof rec.id === "string" ? rec.id.trim() : "";
          const provider = typeof rec.provider === "string" ? rec.provider.trim() : fileName.replace(/\.json$/, "");
          const cost = sanitizeCost(rec.cost);
          if (!id || !provider || !cost) continue;
          if (cost.input === 0 && cost.output === 0 && cost.cacheRead === 0 && cost.cacheWrite === 0) continue;
          records.push({
            id,
            name: typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : id,
            provider,
            ...isValidNumber(rec.contextWindow) ? { contextWindow: rec.contextWindow } : {},
            ...isValidNumber(rec.maxTokens) ? { maxTokens: rec.maxTokens } : {},
            cost
          });
        }
      }
    } catch {
    }
  }
  cachedCatalog = records;
  return records;
}
function providerRank(provider, preferredProvider) {
  const pref = preferredProvider?.trim().toLowerCase();
  const p = provider.toLowerCase();
  if (pref && p === pref) return 0;
  const idx = DEFAULT_PROVIDER_ORDER.indexOf(p);
  return idx >= 0 ? idx + 1 : 99;
}
function normalizeCandidateIds(rawId) {
  const exact = rawId.trim().toLowerCase();
  const strippedPrefix = exact.includes("/") ? exact.slice(exact.lastIndexOf("/") + 1) : exact;
  const aliases = /* @__PURE__ */ new Set();
  if (strippedPrefix && strippedPrefix !== exact) aliases.add(strippedPrefix);
  let cur = strippedPrefix;
  for (let i = 0; i < 3; i += 1) {
    const next = cur.replace(SUFFIX_RE, "");
    if (!next || next === cur) break;
    aliases.add(next);
    cur = next;
  }
  return { exact, aliases: [...aliases] };
}
function findBuiltinModelPricing(modelId, preferredProvider) {
  const query = modelId.trim();
  if (!query) return null;
  const catalog = loadBuiltinModelCatalog();
  const { exact, aliases } = normalizeCandidateIds(query);
  const exactMatches = catalog.filter((rec) => rec.id.toLowerCase() === exact).sort((a, b) => providerRank(a.provider, preferredProvider) - providerRank(b.provider, preferredProvider));
  if (exactMatches.length > 0) {
    const best = exactMatches[0];
    return {
      provider: best.provider,
      modelId: best.id,
      name: best.name,
      ...best.contextWindow !== void 0 ? { contextWindow: best.contextWindow } : {},
      ...best.maxTokens !== void 0 ? { maxTokens: best.maxTokens } : {},
      cost: structuredClone(best.cost),
      matchedBy: "exact"
    };
  }
  for (const alias of aliases) {
    const aliasMatches = catalog.filter((rec) => rec.id.toLowerCase() === alias).sort((a, b) => providerRank(a.provider, preferredProvider) - providerRank(b.provider, preferredProvider));
    if (aliasMatches.length > 0) {
      const best = aliasMatches[0];
      return {
        provider: best.provider,
        modelId: best.id,
        name: best.name,
        ...best.contextWindow !== void 0 ? { contextWindow: best.contextWindow } : {},
        ...best.maxTokens !== void 0 ? { maxTokens: best.maxTokens } : {},
        cost: structuredClone(best.cost),
        matchedBy: "alias"
      };
    }
  }
  return null;
}

// lib/model-catalog.ts
var CONSENSUS_MIN_SHARE = 0.6;
var CONSENSUS_MIN_SUPPORT = 5;
var KNOWN_PROVIDER_HOSTS = {
  anthropic: ["api.anthropic.com"],
  google: ["generativelanguage.googleapis.com"],
  openai: ["api.openai.com"],
  openrouter: ["openrouter.ai"]
};
var SUPPORTED_INPUT_MODALITIES = /* @__PURE__ */ new Set(["text", "image"]);
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function cleanString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : void 0;
}
function optionalNonNegativeNumber(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : void 0;
}
function optionalPositiveNumber(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : void 0;
}
function readCost(value) {
  if (!isRecord(value)) return {};
  return {
    input: optionalNonNegativeNumber(value.input),
    output: optionalNonNegativeNumber(value.output),
    cacheRead: optionalNonNegativeNumber(value.cache_read),
    cacheWrite: optionalNonNegativeNumber(value.cache_write)
  };
}
function readInputModalities(value) {
  if (!isRecord(value) || !Array.isArray(value.input)) return void 0;
  const input = Array.from(new Set(value.input.filter((entry) => typeof entry === "string").map((entry) => entry.trim().toLocaleLowerCase()).filter((entry) => SUPPORTED_INPUT_MODALITIES.has(entry))));
  return input.length ? input : void 0;
}
function normalizeProvider(value) {
  return value.trim().toLocaleLowerCase().replace(/[^a-z0-9]/g, "");
}
function normalizeModelId(value) {
  return value.trim().toLocaleLowerCase().replace(/^models\//, "");
}
function hostname(value) {
  if (!value) return void 0;
  try {
    return new URL(value).hostname.toLocaleLowerCase().replace(/\.$/, "");
  } catch {
    return void 0;
  }
}
function hostMatches(actual, expected) {
  return actual === expected || actual.endsWith(`.${expected}`);
}
function providerMatches(entry, providerHint) {
  const normalizedHint = normalizeProvider(providerHint);
  if (!normalizedHint) return false;
  return normalizeProvider(entry.providerId) === normalizedHint || normalizeProvider(entry.providerName) === normalizedHint;
}
function baseUrlMatches(entry, baseUrl) {
  const actualHost = hostname(baseUrl);
  if (!actualHost) return false;
  const knownHosts = KNOWN_PROVIDER_HOSTS[normalizeProvider(entry.providerId)] ?? [];
  const providerHost = hostname(entry.providerBaseUrl);
  return [...knownHosts, ...providerHost ? [providerHost] : []].some((candidate) => hostMatches(actualHost, candidate));
}
function exactModelMatches(entry, query) {
  const normalizedQuery = normalizeModelId(query);
  if (!normalizedQuery) return false;
  const normalizedId = normalizeModelId(entry.id);
  const normalizedFullId = `${entry.providerId.toLocaleLowerCase()}/${normalizedId}`;
  return normalizedId === normalizedQuery || normalizedFullId === normalizedQuery;
}
function validPrice(entry) {
  return entry.cost.input !== void 0 && entry.cost.output !== void 0;
}
function modeValue(values, total, keyFor) {
  if (values.length === 0 || total <= 0) return void 0;
  const groups = /* @__PURE__ */ new Map();
  for (const value of values) {
    const key = keyFor(value);
    const current = groups.get(key);
    if (current) current.count += 1;
    else groups.set(key, { value, count: 1 });
  }
  const ranked = [...groups.values()].sort((a, b) => b.count - a.count);
  const winner = ranked[0];
  if (!winner || winner.count / total < CONSENSUS_MIN_SHARE) return void 0;
  if (ranked[1]?.count === winner.count) return void 0;
  return winner.value;
}
function modeNumber(values) {
  if (values.length === 0) return void 0;
  const groups = /* @__PURE__ */ new Map();
  for (const value of values) groups.set(value, (groups.get(value) ?? 0) + 1);
  const ranked = [...groups.entries()].sort((a, b) => b[1] - a[1]);
  if (!ranked[0] || ranked[1]?.[1] === ranked[0][1]) return void 0;
  return ranked[0][0];
}
function metadataFromEntry(entry) {
  return {
    name: entry.name,
    reasoning: entry.reasoning,
    input: entry.input,
    contextWindow: entry.contextWindow,
    maxTokens: entry.maxTokens
  };
}
function consensusMetadata(entries) {
  const total = entries.length;
  return {
    name: modeValue(entries.map((entry) => entry.name), total, (value) => value.toLocaleLowerCase()),
    reasoning: modeValue(
      entries.flatMap((entry) => entry.reasoning === void 0 ? [] : [entry.reasoning]),
      total,
      String
    ),
    input: modeValue(
      entries.flatMap((entry) => entry.input ? [entry.input] : []),
      total,
      (value) => [...value].sort().join(",")
    ),
    contextWindow: modeValue(
      entries.flatMap((entry) => entry.contextWindow === void 0 ? [] : [entry.contextWindow]),
      total,
      String
    ),
    maxTokens: modeValue(
      entries.flatMap((entry) => entry.maxTokens === void 0 ? [] : [entry.maxTokens]),
      total,
      String
    )
  };
}
function priceFromEntry(entry, method) {
  return {
    status: "reliable",
    method,
    cost: {
      input: entry.cost.input,
      output: entry.cost.output,
      cacheRead: entry.cost.cacheRead ?? 0,
      cacheWrite: entry.cost.cacheWrite ?? 0
    },
    providerId: entry.providerId,
    providerName: entry.providerName,
    support: 1,
    total: 1
  };
}
function consensusPrice(entries) {
  const priced = entries.filter(validPrice);
  if (priced.length === 0) {
    return { status: "unreliable", reason: "no-valid-price", support: 0, total: 0 };
  }
  if (priced.length === 1) {
    return { status: "unreliable", reason: "insufficient-support", support: 1, total: 1 };
  }
  const groups = /* @__PURE__ */ new Map();
  for (const entry of priced) {
    const key = JSON.stringify([entry.cost.input, entry.cost.output]);
    const group = groups.get(key);
    if (group) group.push(entry);
    else groups.set(key, [entry]);
  }
  const ranked = [...groups.values()].sort((a, b) => b.length - a.length);
  const winner = ranked[0];
  if (!winner) {
    return { status: "unreliable", reason: "no-valid-price", support: 0, total: priced.length };
  }
  const hasConsensus = winner.length / priced.length >= CONSENSUS_MIN_SHARE || winner.length >= CONSENSUS_MIN_SUPPORT;
  if (ranked[1]?.length === winner.length || !hasConsensus) {
    return {
      status: "unreliable",
      reason: "conflict",
      support: winner.length,
      total: priced.length
    };
  }
  const cacheRead = modeNumber(winner.map((entry) => entry.cost.cacheRead ?? 0)) ?? 0;
  const cacheWrite = modeNumber(winner.map((entry) => entry.cost.cacheWrite ?? 0)) ?? 0;
  return {
    status: "reliable",
    method: "consensus",
    cost: {
      input: winner[0].cost.input,
      output: winner[0].cost.output,
      cacheRead,
      cacheWrite
    },
    support: winner.length,
    total: priced.length
  };
}
function flattenModelsDevCatalog(value) {
  if (!isRecord(value)) return [];
  const entries = [];
  for (const [providerId, rawProvider] of Object.entries(value)) {
    if (!isRecord(rawProvider) || !isRecord(rawProvider.models)) continue;
    const providerName = cleanString(rawProvider.name) ?? providerId;
    const providerBaseUrl = cleanString(rawProvider.api);
    for (const [fallbackId, rawModel] of Object.entries(rawProvider.models)) {
      if (!isRecord(rawModel)) continue;
      const id = cleanString(rawModel.id) ?? fallbackId;
      if (!id) continue;
      const name = cleanString(rawModel.name) ?? id;
      const entry = {
        key: `${providerId}/${id}`,
        providerId,
        providerName,
        id,
        name,
        cost: readCost(rawModel.cost)
      };
      if (providerBaseUrl) entry.providerBaseUrl = providerBaseUrl;
      if (typeof rawModel.reasoning === "boolean") entry.reasoning = rawModel.reasoning;
      const input = readInputModalities(rawModel.modalities);
      if (input) entry.input = input;
      if (isRecord(rawModel.limit)) {
        const contextWindow = optionalPositiveNumber(rawModel.limit.context);
        const maxTokens = optionalPositiveNumber(rawModel.limit.output);
        if (contextWindow !== void 0) entry.contextWindow = contextWindow;
        if (maxTokens !== void 0) entry.maxTokens = maxTokens;
      }
      entries.push(entry);
    }
  }
  return entries;
}
function recommendModelCatalogPreset(entries, query, providerHint = "", baseUrl = "") {
  const exactEntries = entries.filter((entry) => exactModelMatches(entry, query));
  if (exactEntries.length === 0) {
    return {
      exactMatches: 0,
      metadataMethod: "none",
      preset: {},
      price: { status: "unreliable", reason: "no-exact-match", support: 0, total: 0 }
    };
  }
  const providerEntries = exactEntries.filter((entry) => providerMatches(entry, providerHint));
  const baseUrlEntries = exactEntries.filter((entry) => baseUrlMatches(entry, baseUrl));
  const metadataEntry = providerEntries[0] ?? baseUrlEntries[0];
  const metadataMethod = providerEntries.length ? "provider" : baseUrlEntries.length ? "base-url" : "consensus";
  const preset = metadataEntry ? metadataFromEntry(metadataEntry) : consensusMetadata(exactEntries);
  const providerPrice = providerEntries.find(validPrice);
  const baseUrlPrice = baseUrlEntries.find(validPrice);
  const price = providerPrice ? priceFromEntry(providerPrice, "provider") : baseUrlPrice ? priceFromEntry(baseUrlPrice, "base-url") : consensusPrice(exactEntries);
  if (price.status === "reliable") preset.cost = price.cost;
  return {
    exactMatches: exactEntries.length,
    metadataMethod,
    matchedProviderId: metadataEntry?.providerId,
    matchedProviderName: metadataEntry?.providerName,
    preset,
    price
  };
}

// lib/pricing-catalog-store.ts
import fs from "node:fs";
import os2 from "node:os";
import path4 from "node:path";

// lib/token-cost-pricing.ts
var CURATED_MODEL_PRICING = {
  "gemini-4-hydrogen": { input: 1.5, output: 7.5, cacheRead: 0.075, cacheWrite: 0, source: "curated" },
  "gemini-4-argon": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 0, source: "curated" },
  "gemini-4-neon": { input: 3, output: 15, cacheRead: 0.15, cacheWrite: 0, source: "curated" },
  "gemini-4-carbon": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 0, source: "curated" },
  "gemini-3.8-flash-high": { input: 0.75, output: 3.75, cacheRead: 0.075, cacheWrite: 0, source: "curated" },
  "gemini-3.8-flash": { input: 0.75, output: 3.75, cacheRead: 0.075, cacheWrite: 0, source: "curated" },
  "gemini-2.0-flash": { input: 0.1, output: 0.4, cacheRead: 0.025, cacheWrite: 0.025, source: "curated" },
  "gemini-1.5-pro": { input: 1.25, output: 5, cacheRead: 0.3125, cacheWrite: 0.3125, source: "curated" },
  "deepseek-v4.1-flash": { input: 0.3, output: 1.2, cacheRead: 6e-3, cacheWrite: 0, source: "curated" },
  "deepseek-v4.1-flash-sg": { input: 0.3, output: 1.2, cacheRead: 6e-3, cacheWrite: 0, source: "curated" },
  "deepseek-v4-flash": { input: 0.27, output: 1.1, cacheRead: 6e-3, cacheWrite: 0, source: "curated" },
  "deepseek-flash": { input: 0.3, output: 1.2, cacheRead: 6e-3, cacheWrite: 0, source: "curated" },
  "deepseek-v4-pro": { input: 1.32, output: 3.96, cacheRead: 0.044, cacheWrite: 0, source: "curated" },
  "gpt-6.3-astra": { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10, source: "curated" },
  "gpt-6.2-astra": { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10, source: "curated" },
  "gpt-6.2-sol": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, source: "curated" },
  "gpt-6.1-sol": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, source: "curated" },
  "gpt-6.1-terra": { input: 1, output: 5, cacheRead: 0.05, cacheWrite: 1.25, source: "curated" },
  "gpt-6-astra": { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5, source: "curated" },
  "gpt-6-sol": { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5, source: "curated" },
  "gpt-6-luna": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125, source: "curated" },
  "gpt-5.6-sol": { input: 4, output: 20, cacheRead: 0.4, cacheWrite: 5, source: "curated" },
  "gpt-5.6-terra": { input: 2, output: 12, cacheRead: 0.2, cacheWrite: 2.5, source: "curated" },
  "gpt-5.6-luna": { input: 0.2, output: 1.2, cacheRead: 0.02, cacheWrite: 0.25, source: "curated" },
  "max-model": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, source: "curated" },
  "glm-5.4": { input: 1.4, output: 4.4, cacheRead: 0.26, cacheWrite: 0, source: "curated" },
  "glm-5.3": { input: 1, output: 3.2, cacheRead: 0.2, cacheWrite: 0, source: "curated" },
  "glm-5.3-flash": { input: 0.15, output: 0.5, cacheRead: 0.03, cacheWrite: 0, source: "curated" },
  "kimi-k3.1-pro": { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 0, source: "curated" },
  "kimi-k3.1-pro-highspeed": { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 0, source: "curated" },
  "kimi-k3": { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 0, source: "curated" },
  "minimax-m4": { input: 0.8, output: 3.1, cacheRead: 0.055, cacheWrite: 0, source: "curated" },
  "minimax-m3.1-flash": { input: 0.15, output: 0.6, cacheRead: 0.015, cacheWrite: 0, source: "curated" },
  "grok-4.7": { input: 2, output: 6, cacheRead: 0.5, cacheWrite: 0, source: "curated" },
  "step-5": { input: 1, output: 2.7, cacheRead: 0.1, cacheWrite: 0, source: "curated" },
  "hy4std": { input: 0.834, output: 2.5, cacheRead: 0.042, cacheWrite: 0, source: "curated" },
  "hy4flash": { input: 0.07, output: 0.281, cacheRead: 3e-3, cacheWrite: 0, source: "curated" },
  "hy4-flash": { input: 0.07, output: 0.281, cacheRead: 3e-3, cacheWrite: 0, source: "curated" },
  "hy4flash-free": { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, free: true, source: "curated" },
  "gemma-4-31b-it": { input: 0.13, output: 0.38, cacheRead: 0, cacheWrite: 0, source: "curated" },
  "inkling-2-mini": { input: 0.08, output: 0.32, cacheRead: 0, cacheWrite: 0, source: "curated" },
  "mimo-v2.6-flash": { input: 0.14, output: 0.28, cacheRead: 3e-3, cacheWrite: 0, source: "curated" },
  "qwen3.8-27b": { input: 0.4, output: 1.2, cacheRead: 0, cacheWrite: 0, source: "curated" },
  "qwen3.8-flash-next": { input: 0.15, output: 0.47, cacheRead: 0, cacheWrite: 0, source: "curated" },
  "qwen4-35b-a3b": { input: 0.06, output: 0.36, cacheRead: 3e-3, cacheWrite: 0, source: "curated" },
  "minicpm5-2b": { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, free: true, source: "curated" },
  "minicpm-v-4.7-1b": { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, free: true, source: "curated" },
  "minicpm-v-4.7-35b-a3b": { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, free: true, source: "curated" }
};
var SUFFIX_RE2 = /-(?:xhigh|minimal|thinking|medium|high|low|fast|sg)$/i;
function isPositivePricingRate(rate) {
  if (!rate) return false;
  return rate.input > 0 || rate.output > 0 || rate.cacheRead > 0 || rate.cacheWrite > 0;
}
function isExplicitFreeModel(modelId, provider) {
  const p = (provider ?? "").trim().toLowerCase();
  if (p === "sub2api_local" || p === "local" || p === "ollama") return true;
  const m = (modelId ?? "").trim().toLowerCase();
  return m.endsWith("-free") || m.endsWith(":free");
}
function candidateModelKeys(modelId, provider) {
  const raw = modelId.trim();
  if (!raw) return [];
  const lower = raw.toLowerCase();
  const base = raw.includes("/") ? raw.slice(raw.lastIndexOf("/") + 1) : raw;
  const baseLower = base.toLowerCase();
  const prov = (provider ?? "").trim();
  const provLower = prov.toLowerCase();
  const keys = [];
  const push = (k) => {
    if (k && !keys.includes(k)) keys.push(k);
  };
  if (prov) push(`${prov}/${base}`);
  if (provLower) push(`${provLower}/${baseLower}`);
  push(raw);
  push(lower);
  push(base);
  push(baseLower);
  let cur = baseLower;
  for (let i = 0; i < 3; i += 1) {
    const next = cur.replace(SUFFIX_RE2, "");
    if (!next || next === cur) break;
    push(next);
    cur = next;
  }
  return keys;
}
function normalizeRate(raw) {
  if (!raw || typeof raw !== "object") return null;
  const r = raw;
  const input = r.input;
  const output = r.output;
  const cacheRead = r.cacheRead ?? 0;
  const cacheWrite = r.cacheWrite ?? 0;
  if (typeof input !== "number" || !Number.isFinite(input) || input < 0 || typeof output !== "number" || !Number.isFinite(output) || output < 0 || typeof cacheRead !== "number" || !Number.isFinite(cacheRead) || cacheRead < 0 || typeof cacheWrite !== "number" || !Number.isFinite(cacheWrite) || cacheWrite < 0) {
    return null;
  }
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    ...typeof r.free === "boolean" ? { free: r.free } : {},
    ...typeof r.source === "string" ? { source: r.source } : {},
    ...typeof r.provider === "string" ? { provider: r.provider } : {},
    ...typeof r.modelId === "string" ? { modelId: r.modelId } : {},
    ...typeof r.tiered === "boolean" ? { tiered: r.tiered } : {}
  };
}
function resolvePricingRateFromMap(modelsMap, modelId, provider) {
  const id = typeof modelId === "string" ? modelId.trim() : "";
  if (!id) return null;
  if (isExplicitFreeModel(id, provider)) {
    return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, free: true, source: "curated" };
  }
  const keys = candidateModelKeys(id, provider);
  if (modelsMap && typeof modelsMap === "object") {
    const lowerIndex = /* @__PURE__ */ new Map();
    for (const [k, v] of Object.entries(modelsMap)) {
      const rate = normalizeRate(v);
      if (rate) lowerIndex.set(k.toLowerCase(), rate);
    }
    for (const key of keys) {
      const direct = normalizeRate(modelsMap[key]) ?? lowerIndex.get(key.toLowerCase()) ?? null;
      if (direct && (Boolean(direct.free) || isPositivePricingRate(direct))) return direct;
    }
  }
  for (const key of keys) {
    const curated = CURATED_MODEL_PRICING[key.toLowerCase()];
    if (curated) return curated;
  }
  return null;
}

// lib/pricing-catalog-store.ts
var HALF_MONTH_REFRESH_MS = 15 * 24 * 60 * 60 * 1e3;
function getDefaultAgentDir() {
  const envDir = process.env.PI_CODING_AGENT_DIR;
  if (envDir && envDir.trim()) {
    const trimmed = envDir.trim();
    if (trimmed === "~") return os2.homedir();
    if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
      return path4.join(os2.homedir(), trimmed.slice(2));
    }
    return trimmed;
  }
  return path4.join(os2.homedir(), ".pi", "agent");
}
function getModelPricingCatalogPath(agentDir) {
  return path4.join(agentDir ?? getDefaultAgentDir(), "state", "model-pricing-catalog.json");
}
function readPersistedCatalogFile(catalogPath) {
  try {
    if (!fs.existsSync(catalogPath)) return null;
    const stat = fs.statSync(catalogPath);
    const cached = globalThis.__piPricingCatalogMemCache;
    if (cached && cached.path === catalogPath && cached.mtimeMs === stat.mtimeMs) {
      return cached.catalog;
    }
    const parsed = JSON.parse(fs.readFileSync(catalogPath, "utf-8"));
    if (!parsed || parsed.version !== 1 || typeof parsed.models !== "object" || !parsed.models) return null;
    const catalog = {
      version: 1,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date(stat.mtimeMs).toISOString(),
      nextUpdateAt: typeof parsed.nextUpdateAt === "string" ? parsed.nextUpdateAt : new Date(stat.mtimeMs + HALF_MONTH_REFRESH_MS).toISOString(),
      source: typeof parsed.source === "string" ? parsed.source : "persisted",
      models: parsed.models
    };
    globalThis.__piPricingCatalogMemCache = { path: catalogPath, mtimeMs: stat.mtimeMs, catalog };
    return catalog;
  } catch {
    return null;
  }
}
function isPricingCatalogDue(catalog, nowMs = Date.now()) {
  if (!catalog) return true;
  const updatedMs = Date.parse(catalog.updatedAt);
  if (!Number.isFinite(updatedMs)) return true;
  return nowMs - updatedMs >= HALF_MONTH_REFRESH_MS;
}
function readPricingCatalogMetaSync(agentDir) {
  const persisted = readPersistedCatalogFile(getModelPricingCatalogPath(agentDir));
  return {
    updatedAt: persisted?.updatedAt ?? null,
    nextUpdateAt: persisted?.nextUpdateAt ?? null
  };
}

// lib/model-pricing-sync.ts
var MODELS_DEV_URL = "https://models.dev/api.json";
var FETCH_TIMEOUT_MS = 15e3;
var SCHEDULER_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1e3;
function isValidNumber2(v) {
  return typeof v === "number" && Number.isFinite(v) && v >= 0;
}
function readPersistedPricingCatalogSync(agentDir) {
  const catalogPath = getModelPricingCatalogPath(agentDir ?? getAgentDir3());
  const persisted = readPersistedCatalogFile(catalogPath);
  if (isPricingCatalogDue(persisted) && !agentDir && !isModelNetworkDisabled()) {
    void syncModelPricingCatalog({ force: false }).catch(() => {
    });
  }
  return {
    ...CURATED_MODEL_PRICING,
    ...persisted?.models ?? {}
  };
}
function writeJsonAtomic(filePath, data) {
  const dir = path5.dirname(filePath);
  fs2.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs2.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + "\n", "utf-8");
  fs2.renameSync(tmpPath, filePath);
}
function sanitizeCost2(raw) {
  if (!raw || typeof raw !== "object") return null;
  const c = raw;
  if (!isValidNumber2(c.input) || !isValidNumber2(c.output)) return null;
  return {
    input: c.input,
    output: c.output,
    cacheRead: isValidNumber2(c.cacheRead) ? c.cacheRead : 0,
    cacheWrite: isValidNumber2(c.cacheWrite) ? c.cacheWrite : 0
  };
}
async function syncModelPricingCatalog(options = {}) {
  if (!options.agentDir && !options.fetchImpl && globalThis.__piPricingSyncInFlight) {
    return globalThis.__piPricingSyncInFlight;
  }
  const run = async () => {
    const nowMs = (options.now ?? Date.now)();
    const agentDir = options.agentDir ?? getAgentDir3();
    const catalogPath = getModelPricingCatalogPath(agentDir);
    const existing = readPersistedCatalogFile(catalogPath);
    if (!options.force && existing && !isPricingCatalogDue(existing, nowMs)) {
      return {
        updated: false,
        modelsCount: Object.keys(existing.models).length,
        modelsJsonUpdated: 0,
        updatedAt: existing.updatedAt,
        nextUpdateAt: existing.nextUpdateAt,
        remoteFetched: false
      };
    }
    const models = { ...CURATED_MODEL_PRICING };
    try {
      for (const rec of loadBuiltinModelCatalog()) {
        if (!models[rec.id] || !isPositivePricingRate(models[rec.id])) {
          models[rec.id] = {
            input: rec.cost.input,
            output: rec.cost.output,
            cacheRead: rec.cost.cacheRead,
            cacheWrite: rec.cost.cacheWrite,
            provider: rec.provider,
            modelId: rec.id,
            source: "pi-sdk",
            tiered: Boolean(rec.cost.tiers?.length)
          };
        }
      }
    } catch {
    }
    let remoteEntries = [];
    let remoteFetched = false;
    if (!isModelNetworkDisabled()) {
      try {
        const doFetch = options.fetchImpl ?? fetch;
        const response = await doFetch(MODELS_DEV_URL, {
          cache: "no-store",
          headers: { Accept: "application/json" },
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
        });
        if (response.ok) {
          remoteEntries = flattenModelsDevCatalog(await response.json());
          remoteFetched = remoteEntries.length > 0;
        }
      } catch {
      }
      if (!options.agentDir) {
        try {
          await shareModelCatalogRefresh();
        } catch {
        }
      }
    }
    if (remoteEntries.length > 0) {
      for (const entry of remoteEntries) {
        if (isValidNumber2(entry.cost.input) && isValidNumber2(entry.cost.output) && (entry.cost.input > 0 || entry.cost.output > 0)) {
          const shortId = entry.id.includes("/") ? entry.id.slice(entry.id.lastIndexOf("/") + 1) : entry.id;
          const rate = {
            input: entry.cost.input,
            output: entry.cost.output,
            cacheRead: isValidNumber2(entry.cost.cacheRead) ? entry.cost.cacheRead : 0,
            cacheWrite: isValidNumber2(entry.cost.cacheWrite) ? entry.cost.cacheWrite : 0,
            provider: entry.providerId,
            modelId: shortId,
            source: "models.dev"
          };
          if (!models[shortId] || models[shortId].source !== "manual") {
            models[shortId] = rate;
          }
        }
      }
    }
    const modelsJsonPath = path5.join(agentDir, "models.json");
    let modelsJsonUpdated = 0;
    if (fs2.existsSync(modelsJsonPath)) {
      try {
        const rawText = fs2.readFileSync(modelsJsonPath, "utf-8");
        const modelsDoc = JSON.parse(rawText);
        const providers = modelsDoc?.providers && typeof modelsDoc.providers === "object" ? modelsDoc.providers : {};
        let docModified = false;
        for (const [providerId, providerCfg] of Object.entries(providers)) {
          if (!providerCfg || typeof providerCfg !== "object") continue;
          const baseUrl = typeof providerCfg.baseUrl === "string" ? providerCfg.baseUrl : "";
          const list = Array.isArray(providerCfg.models) ? providerCfg.models : [];
          for (const modelEntry of list) {
            if (!modelEntry || typeof modelEntry !== "object") continue;
            const modelId = typeof modelEntry.id === "string" ? modelEntry.id.trim() : "";
            if (!modelId) continue;
            const existingCost = sanitizeCost2(modelEntry.cost);
            if (existingCost && isPositivePricingRate(existingCost)) {
              models[modelId] = { ...existingCost, provider: providerId, modelId, source: "manual" };
              continue;
            }
            if (isExplicitFreeModel(modelId, providerId)) {
              models[modelId] = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, free: true, provider: providerId, modelId, source: "manual" };
              continue;
            }
            let resolved = null;
            if (remoteEntries.length > 0) {
              const rec = recommendModelCatalogPreset(remoteEntries, modelId, providerId, baseUrl);
              if (rec.price.status === "reliable" && isPositivePricingRate(rec.price.cost)) {
                resolved = { ...rec.price.cost, provider: providerId, modelId, source: "models.dev" };
              }
            }
            if (!resolved) {
              const builtin = findBuiltinModelPricing(modelId, providerId);
              if (builtin && isPositivePricingRate(builtin.cost)) {
                resolved = { ...builtin.cost, provider: providerId, modelId, source: "pi-sdk" };
              }
            }
            if (!resolved) {
              resolved = resolvePricingRateFromMap(models, modelId, providerId);
            }
            if (resolved && isPositivePricingRate(resolved)) {
              models[modelId] = { ...resolved, provider: providerId, modelId };
              if (options.updateModelsJson !== false) {
                modelEntry.cost = {
                  input: resolved.input,
                  output: resolved.output,
                  cacheRead: resolved.cacheRead,
                  cacheWrite: resolved.cacheWrite
                };
                docModified = true;
                modelsJsonUpdated += 1;
              }
            }
          }
          const overrides = providerCfg.modelOverrides && typeof providerCfg.modelOverrides === "object" ? providerCfg.modelOverrides : {};
          for (const [modelId, ov] of Object.entries(overrides)) {
            const ovCost = ov && typeof ov === "object" ? sanitizeCost2(ov.cost) : null;
            if (ovCost && isPositivePricingRate(ovCost)) {
              models[modelId] = { ...ovCost, provider: providerId, modelId, source: "manual" };
            }
          }
        }
        if (docModified) {
          const backupPath = `${modelsJsonPath}.bak-before-pricing`;
          if (!fs2.existsSync(backupPath)) {
            fs2.writeFileSync(backupPath, rawText, "utf-8");
          }
          writeJsonAtomic(modelsJsonPath, modelsDoc);
          if (!options.agentDir) invalidateModelsCache();
        }
      } catch {
      }
    }
    const updatedAt = new Date(nowMs).toISOString();
    const nextUpdateAt = new Date(nowMs + HALF_MONTH_REFRESH_MS).toISOString();
    const payload = {
      version: 1,
      updatedAt,
      nextUpdateAt,
      source: remoteFetched ? "models.dev+pi-sdk+curated" : "pi-sdk+curated",
      models
    };
    writeJsonAtomic(catalogPath, payload);
    const stat = fs2.statSync(catalogPath);
    globalThis.__piPricingCatalogMemCache = { path: catalogPath, mtimeMs: stat.mtimeMs, catalog: payload };
    return {
      updated: true,
      modelsCount: Object.keys(models).length,
      modelsJsonUpdated,
      updatedAt,
      nextUpdateAt,
      remoteFetched
    };
  };
  if (!options.agentDir && !options.fetchImpl) {
    const p = run().finally(() => {
      globalThis.__piPricingSyncInFlight = void 0;
    });
    globalThis.__piPricingSyncInFlight = p;
    return p;
  }
  return run();
}
function ensureHalfMonthlyPricingScheduler() {
  if (typeof globalThis === "undefined") return;
  const catalogPath = getModelPricingCatalogPath();
  const persisted = readPersistedCatalogFile(catalogPath);
  if (isPricingCatalogDue(persisted) && !isModelNetworkDisabled()) {
    void syncModelPricingCatalog({ force: false }).catch(() => {
    });
  }
  if (!globalThis.__piHalfMonthlyPricingTimer) {
    const timer = setInterval(() => {
      const current = readPersistedCatalogFile(getModelPricingCatalogPath());
      if (isPricingCatalogDue(current) && !isModelNetworkDisabled()) {
        void syncModelPricingCatalog({ force: false }).catch(() => {
        });
      }
    }, SCHEDULER_CHECK_INTERVAL_MS);
    if (typeof timer.unref === "function") timer.unref();
    globalThis.__piHalfMonthlyPricingTimer = timer;
  }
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
    if (rate.modelId !== modelId || typeof rate.provider !== "string" || !rate.provider) return false;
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
    const p = modelsJsonPath ?? path6.join(getAgentDir4(), "models.json");
    if (!fs3.existsSync(p)) return manualIds;
    const content = fs3.readFileSync(p, "utf-8");
    const data = JSON.parse(content);
    const providers = data?.providers && typeof data.providers === "object" ? data.providers : {};
    const providerEntries = Object.values(providers);
    if (providerEntries.length === 0) return manualIds;
    const modelOverrides = {};
    for (const providerConfig of providerEntries) {
      if (!providerConfig || typeof providerConfig !== "object") continue;
      if (providerConfig.modelOverrides && typeof providerConfig.modelOverrides === "object") {
        Object.assign(modelOverrides, providerConfig.modelOverrides);
      }
    }
    if (Object.keys(modelOverrides).length > 0) {
      for (const [modelId, override] of Object.entries(modelOverrides)) {
        if (override && typeof override === "object" && "cost" in override && hasExplicitCostField(override.cost)) {
          manualIds.add(modelId);
        }
      }
    }
    for (const providerConfig of providerEntries) {
      const modelsArr = providerConfig && typeof providerConfig === "object" ? providerConfig.models : void 0;
      if (!Array.isArray(modelsArr)) continue;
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
    const p = modelsStorePath ?? path6.join(getAgentDir4(), "models-store.json");
    if (!fs3.existsSync(p)) return null;
    const content = fs3.readFileSync(p, "utf-8");
    const data = JSON.parse(content);
    const checkedAt = data?.["openai-codex"]?.checkedAt;
    return typeof checkedAt === "number" && Number.isFinite(checkedAt) && checkedAt > 0 ? checkedAt : null;
  } catch {
    return null;
  }
}
function getFileMtime(filePath) {
  try {
    if (!filePath || !fs3.existsSync(filePath)) return 0;
    return fs3.statSync(filePath).mtimeMs;
  } catch {
    return 0;
  }
}
function getModelsJsonMtime(modelsJsonPath) {
  return getFileMtime(modelsJsonPath ?? path6.join(getAgentDir4(), "models.json"));
}
function getModelsStoreMtime(modelsStorePath) {
  return getFileMtime(modelsStorePath ?? path6.join(getAgentDir4(), "models-store.json"));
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
    const sdkCost = validateAndExtractCost(m.cost);
    if (sdkCost) {
      if (m.provider !== "openai-codex" && !isManual(m.id)) continue;
      result[m.id] = {
        input: sdkCost.input,
        output: sdkCost.output,
        cacheRead: sdkCost.cacheRead,
        cacheWrite: sdkCost.cacheWrite,
        source: isManual(m.id) ? "manual" : "pi-sdk",
        provider: m.provider,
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
    this.isolatedForTesting = Boolean(
      options.runtimeFactory || options.refreshFn || options.modelsJsonPath !== void 0 || options.modelsStorePath !== void 0 || options.initialCheckedAt !== void 0
    );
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
    if (this.isolatedForTesting) {
      return {
        version: 1,
        currency: "USD",
        unit: "per_1m_tokens",
        updatedAt: snapshot.updatedAt,
        refresh: refreshStatus,
        models: { ...snapshot.models }
      };
    }
    ensureHalfMonthlyPricingScheduler();
    const persistedModels = readPersistedPricingCatalogSync();
    const meta = readPricingCatalogMetaSync();
    const mergedModels = {};
    for (const [id, rate] of Object.entries(persistedModels)) {
      mergedModels[id] = {
        input: rate.input,
        output: rate.output,
        cacheRead: rate.cacheRead,
        cacheWrite: rate.cacheWrite,
        source: rate.source || "curated",
        provider: rate.provider || "curated",
        modelId: rate.modelId || id,
        tiered: Boolean(rate.tiered)
      };
    }
    for (const [id, rate] of Object.entries(snapshot.models)) {
      const existing = mergedModels[id];
      if (!existing || isPositivePricingRate(rate) || !isPositivePricingRate(existing)) {
        mergedModels[id] = rate;
      }
    }
    return {
      version: 1,
      currency: "USD",
      unit: "per_1m_tokens",
      updatedAt: meta.updatedAt ?? snapshot.updatedAt,
      ...meta.nextUpdateAt ? { nextUpdateAt: meta.nextUpdateAt } : {},
      refresh: refreshStatus,
      models: mergedModels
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
      port.postMessage({ id: message.id, mode, body, status: 200 }, [body.buffer]);
    } catch (error) {
      const markedMode = error?.mode;
      if (markedMode === "legacy-central" || markedMode === "native-local") mode = markedMode;
      console.warn("[usage-ledger] Snapshot computation failed");
      const body = new TextEncoder().encode(JSON.stringify({ error: "\u672A\u80FD\u83B7\u53D6\u5230\u6709\u6548\u7684\u8D26\u672C\u5FEB\u7167\u6570\u636E" }));
      port.postMessage({ id: message.id, mode, body, status: 503 }, [body.buffer]);
    }
  });
});
