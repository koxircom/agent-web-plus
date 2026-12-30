#!/usr/bin/env node
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

function parseArgs(argv) {
  const args = {
    target: process.env.PI_LSP_EXTENSION_DIR || path.join(os.homedir(), ".pi/agent/git/github.com/trotsky1997/pi-lsp-extension"),
    awpRoot: process.env.AWP_APP_ROOT || "/app",
    check: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--target" && argv[i + 1]) {
      args.target = path.resolve(argv[i + 1]);
      i += 1;
    } else if (token === "--awp-root" && argv[i + 1]) {
      args.awpRoot = path.resolve(argv[i + 1]);
      i += 1;
    } else if (token === "--check") {
      args.check = true;
    }
  }
  return args;
}

export function buildLspAutoPolicyBridgeSource(awpRoot = "/app") {
  const normalizedRoot = String(awpRoot || "/app").replace(/\\/g, "/");
  return `import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface EffectiveLspDecision {
  allowed: boolean;
  effectiveHookMode: "agent_end" | "edit_write" | "disabled";
  source: string;
  reason: string;
  fingerprintChanged?: boolean;
  autoRecovered?: boolean;
}

export interface RecordOutcomeResult {
  autoDisabled: boolean;
  block: { reason?: string; serverId?: string } | null;
}

type PolicyModule = {
  evaluateEffectiveLspDecision: (options: {
    cwd: string;
    serverId?: string;
    agentDir?: string;
    readOnlySession?: boolean;
    settingsHookMode?: "agent_end" | "edit_write" | "disabled";
  }) => EffectiveLspDecision;
  recordLspOutcome: (input: {
    cwd: string;
    serverId: string;
    outcome: "ok" | "binary_missing" | "crash" | "init_failed" | "timeout" | "no_response" | "false_positive_noise";
    message?: string;
    diagnostics?: Array<{ severity?: number; code?: string | number; source?: string; message?: string }>;
  }, agentDir?: string) => RecordOutcomeResult;
};

const BRIDGE_FILENAME = fileURLToPath(import.meta.url);
const BRIDGE_DIR = path.dirname(BRIDGE_FILENAME);
const DEFAULT_AWP_ROOT = ${JSON.stringify(normalizedRoot)};
let cachedMod: PolicyModule | null | undefined;
let warnedMissing = false;

function resolvePolicyModule(): PolicyModule | null {
  if (cachedMod !== undefined) return cachedMod;
  const candidateModules = [
    process.env.AWP_LSP_POLICY_MODULE,
    path.join(DEFAULT_AWP_ROOT, "lib", "lsp-auto-policy.ts"),
    path.resolve(BRIDGE_DIR, "lib", "lsp-auto-policy.ts"),
  ].filter((p): p is string => Boolean(p && p.trim()));

  const modulePath = candidateModules.find((p) => existsSync(p));
  if (!modulePath) {
    cachedMod = null;
    return null;
  }

  const jitiSearchRoots = [
    BRIDGE_DIR,
    DEFAULT_AWP_ROOT,
    path.dirname(path.dirname(modulePath)),
  ];

  for (const root of jitiSearchRoots) {
    const jitiEntry = path.join(root, "node_modules", "jiti");
    if (!existsSync(jitiEntry)) continue;
    try {
      const req = createRequire(BRIDGE_FILENAME);
      const { createJiti } = req(jitiEntry) as {
        createJiti: (filename: string, opts?: Record<string, unknown>) => (id: string) => unknown;
      };
      const jiti = createJiti(BRIDGE_FILENAME, { moduleCache: false });
      const loaded = jiti(modulePath) as Partial<PolicyModule>;
      if (
        typeof loaded?.evaluateEffectiveLspDecision === "function"
        && typeof loaded?.recordLspOutcome === "function"
      ) {
        cachedMod = loaded as PolicyModule;
        return cachedMod;
      }
    } catch (err) {
      if (!warnedMissing) {
        warnedMissing = true;
        console.warn("[lsp-auto-policy-bridge] failed to load AWP policy module via jiti:", err);
      }
    }
  }

  cachedMod = null;
  return null;
}

export function evaluateEffectiveLspDecision(options: {
  cwd: string;
  serverId?: string;
  agentDir?: string;
  readOnlySession?: boolean;
  settingsHookMode?: "agent_end" | "edit_write" | "disabled";
}): EffectiveLspDecision {
  const mod = resolvePolicyModule();
  if (mod) {
    return mod.evaluateEffectiveLspDecision(options);
  }
  const fallbackMode = options.settingsHookMode ?? "agent_end";
  return {
    allowed: fallbackMode !== "disabled",
    effectiveHookMode: fallbackMode,
    source: "policy_bypassed",
    reason: "未检测到 AWP LSP 智能策略模块，回退默认手动配置。",
  };
}

export function recordLspOutcome(
  input: {
    cwd: string;
    serverId: string;
    outcome: "ok" | "binary_missing" | "crash" | "init_failed" | "timeout" | "no_response" | "false_positive_noise";
    message?: string;
    diagnostics?: Array<{ severity?: number; code?: string | number; source?: string; message?: string }>;
  },
  agentDir?: string,
): RecordOutcomeResult {
  const mod = resolvePolicyModule();
  if (mod) {
    return mod.recordLspOutcome(input, agentDir);
  }
  return { autoDisabled: false, block: null };
}
`;
}

export function patchLspCoreSource(source) {
  let next = source;

  // 1. Ensure <agentDir>/bin is searched by which() and prepended to spawned language server PATH
  if (!next.includes("resolveAwpAgentBinDirs")) {
    const searchPathsAnchor = `const SEARCH_PATHS = [
  ...(process.env.PATH?.split(path.delimiter) || []),`;
    if (!next.includes(searchPathsAnchor)) {
      throw new Error("Unable to locate SEARCH_PATHS anchor in lsp-core.ts");
    }
    next = next.replace(
      searchPathsAnchor,
      `function resolveAwpAgentBinDirs(): string[] {
  const dirs: string[] = [];
  const envAgentDir = (process.env.PI_CODING_AGENT_DIR || "").trim();
  if (envAgentDir) dirs.push(path.join(path.resolve(envAgentDir), "bin"));
  dirs.push(path.join(os.homedir(), ".pi", "agent", "bin"));
  if (process.env.HOME) dirs.push(path.join(process.env.HOME, ".pi", "agent", "bin"));
  return [...new Set(dirs)];
}

const SEARCH_PATHS = [
  ...resolveAwpAgentBinDirs(),
  ...(process.env.PATH?.split(path.delimiter) || []),`,
    );
  }

  if (!next.includes("const candidateDirs = [...resolveAwpAgentBinDirs(), ...SEARCH_PATHS];")) {
    next = next.replace(
      "  for (const dir of SEARCH_PATHS) {",
      "  const candidateDirs = [...resolveAwpAgentBinDirs(), ...SEARCH_PATHS];\n  for (const dir of candidateDirs) {",
    );
  }

  const oldSpawnEnv = `function buildSpawnEnv(settings: LSPServerSettings): NodeJS.ProcessEnv {
  return settings.env ? { ...process.env, ...settings.env } : process.env;
}`;
  const newSpawnEnv = `function buildSpawnEnv(settings: LSPServerSettings): NodeJS.ProcessEnv {
  const base: NodeJS.ProcessEnv = settings.env ? { ...process.env, ...settings.env } : { ...process.env };
  const currentPath = base.PATH || "";
  const parts = currentPath.split(path.delimiter).filter(Boolean);
  const extra = resolveAwpAgentBinDirs().filter((d) => !parts.includes(d));
  if (extra.length > 0) {
    base.PATH = [...extra, ...parts].join(path.delimiter);
  }
  return base;
}`;
  if (next.includes(oldSpawnEnv)) {
    next = next.replace(oldSpawnEnv, newSpawnEnv);
  }

  if (!next.includes("export async function shutdownServer(serverId: string)")) {
    const shutdownAnchor = `export async function shutdownManager(): Promise<void> {
  const manager = sharedManager;
  if (!manager) return;

  // Clear singleton pointers first so new requests never receive a manager
  // that's currently being shut down.
  sharedManager = null;
  managerCwd = null;

  await manager.shutdown();
}`;
    if (!next.includes(shutdownAnchor)) {
      throw new Error("Unable to locate shutdownManager() anchor in lsp-core.ts");
    }
    next = next.replace(
      shutdownAnchor,
      `${shutdownAnchor}

export async function shutdownServer(serverId: string): Promise<boolean> {
  if (!sharedManager) return false;
  return sharedManager.stopServer(serverId);
}`,
    );
  }

  if (!next.includes("async stopServer(serverId: string): Promise<boolean>")) {
    const stopClientTail = `    try { client.connection.end(); } catch {}
    try { client.process.kill(); } catch {}
  }`;
    if (!next.includes(stopClientTail)) {
      throw new Error("Unable to locate stopClient() tail anchor in lsp-core.ts");
    }
    next = next.replace(
      stopClientTail,
      `${stopClientTail}

  async stopServer(serverId: string): Promise<boolean> {
    const target = (serverId || "").trim().toLowerCase();
    if (!target) return false;
    let stopped = 0;
    for (const [k, client] of Array.from(this.clients.entries())) {
      const clientId = (client.serverId || "").trim().toLowerCase();
      if (clientId === target || k.toLowerCase().startsWith(\`\${target}:\`)) {
        this.clients.delete(k);
        this.broken.add(k);
        stopped += 1;
        await this.stopClient(client);
      }
    }
    return stopped > 0;
  }`,
    );
  }
  return next;
}

export function patchFormatterOrAnalyzerSource(source, kind = "formatter") {
  let next = source;
  if (!next.includes('import * as os from "node:os";')) {
    next = next.replace(
      'import * as path from "node:path";',
      'import * as os from "node:os";\nimport * as path from "node:path";',
    );
  }
  if (!next.includes("resolveAwpAgentBinDirs")) {
    const anchor = `const SEARCH_PATHS = [
  ...(process.env.PATH?.split(path.delimiter) || []),`;
    if (!next.includes(anchor)) {
      throw new Error(`Unable to locate SEARCH_PATHS anchor in ${kind}-core.ts`);
    }
    next = next.replace(
      anchor,
      `function resolveAwpAgentBinDirs(): string[] {
  const dirs: string[] = [];
  const envAgentDir = (process.env.PI_CODING_AGENT_DIR || "").trim();
  if (envAgentDir) dirs.push(path.join(path.resolve(envAgentDir), "bin"));
  dirs.push(path.join(os.homedir(), ".pi", "agent", "bin"));
  if (process.env.HOME) dirs.push(path.join(process.env.HOME, ".pi", "agent", "bin"));
  return [...new Set(dirs)];
}

const SEARCH_PATHS = [
  ...resolveAwpAgentBinDirs(),
  ...(process.env.PATH?.split(path.delimiter) || []),`,
    );
  }
  if (!next.includes("const candidateDirs = [...resolveAwpAgentBinDirs(), ...SEARCH_PATHS];")) {
    next = next.replace(
      "  for (const dir of SEARCH_PATHS) {",
      "  const candidateDirs = [...resolveAwpAgentBinDirs(), ...SEARCH_PATHS];\n  for (const dir of candidateDirs) {",
    );
  }

  const fnName = kind === "formatter" ? "buildFormatterEnv" : "buildAnalyzerEnv";
  const settingsType = kind === "formatter" ? "FormatterSettings" : "AnalyzerSettings";
  const oldEnvFn = `function ${fnName}(settings: ${settingsType}): Record<string, string> | undefined {
  const env = getFormatterEnv(settings);
  return env ? { ...process.env, ...env } as Record<string, string> : undefined;
}`;
  const newEnvFn = `function ${fnName}(settings: ${settingsType}): Record<string, string> | undefined {
  const env = getFormatterEnv(settings);
  const merged = { ...process.env, ...(env || {}) } as Record<string, string>;
  const currentPath = merged.PATH || "";
  const parts = currentPath.split(path.delimiter).filter(Boolean);
  const extra = resolveAwpAgentBinDirs().filter((d) => !parts.includes(d));
  if (extra.length > 0) {
    merged.PATH = [...extra, ...parts].join(path.delimiter);
  }
  return merged;
}`;
  if (next.includes(oldEnvFn)) {
    next = next.replace(oldEnvFn, newEnvFn);
  }
  return next;
}

export function patchLspExtensionSource(source) {
  let next = source;

  // 1. Ensure shutdownServer import
  if (!next.includes("shutdownServer")) {
    next = next.replace(
      'import { formatDiagnostic, getOrCreateManager, getServerConfigsForFile, shutdownManager } from "./lsp-core.js";',
      'import { formatDiagnostic, getOrCreateManager, getServerConfigsForFile, shutdownManager, shutdownServer } from "./lsp-core.js";',
    );
  }

  // 2. Ensure autoBlockedServers state right after autoDisabledReason
  if (!next.includes("const autoBlockedServers = new Set<string>();")) {
    const anchor = "  let autoDisabledReason: string | null = null;";
    if (!next.includes(anchor)) {
      throw new Error("Unable to locate autoDisabledReason in lsp.ts");
    }
    next = next.replace(
      anchor,
      `  let autoDisabledReason: string | null = null;
  let lastPolicyCwd: string | null = null;
  const autoBlockedServers = new Set<string>();`,
    );
  }

  // 3. Update restoreHookState
  const oldRestore = `  function restoreHookState(ctx: ExtensionContext): void {
    const resolved = resolveLspUiState(ctx.cwd, undefined, globalSettingsPath);
    const autoPolicy = evaluateEffectiveLspDecision({ cwd: ctx.cwd });
    autoDisabledReason = autoPolicy.allowed ? null : autoPolicy.reason;
    hookMode = autoPolicy.allowed ? resolved.hookMode : "disabled";`;
  const newRestore = `  function restoreHookState(ctx: ExtensionContext): void {
    const resolved = resolveLspUiState(ctx.cwd, undefined, globalSettingsPath);
    if (lastPolicyCwd !== ctx.cwd) {
      autoBlockedServers.clear();
      lastPolicyCwd = ctx.cwd;
    }
    const autoPolicy = evaluateEffectiveLspDecision({ cwd: ctx.cwd, settingsHookMode: resolved.hookMode });
    autoDisabledReason = autoPolicy.allowed ? null : autoPolicy.reason;
    hookMode = autoPolicy.allowed ? autoPolicy.effectiveHookMode : "disabled";`;
  if (next.includes(oldRestore)) {
    next = next.replace(oldRestore, newRestore);
  }

  // 4. Update updateLspStatus to annotate partially auto-blocked servers
  const oldStatusEnd = `    let text = \`\${GREEN}LSP\${RESET}\`;
    if (activityHint) text += \` \${activityHint}\`;
    if (clientsText) text += \` \${clientsText}\`;
    statusUpdateFn("lsp", text);`;
  const newStatusEnd = `    const blockedText = autoBlockedServers.size > 0
      ? \` \${DIM}(off:\${[...autoBlockedServers].join(",")})\${RESET}\`
      : "";
    let text = \`\${GREEN}LSP\${RESET}\`;
    if (activityHint) text += \` \${activityHint}\`;
    if (clientsText) text += \` \${clientsText}\`;
    if (blockedText) text += blockedText;
    statusUpdateFn("lsp", text);`;
  if (next.includes(oldStatusEnd)) {
    next = next.replace(oldStatusEnd, newStatusEnd);
  }

  // 5. Respect per-server policy + autoBlockedServers in ensureActiveClientForFile
  const oldEnsure = `  function ensureActiveClientForFile(filePath: string, cwd: string): string | undefined {
    const absPath = normalizeFilePath(filePath, cwd);
    const cfg = getServerConfig(absPath, cwd);
    if (!cfg) return undefined;

    if (!activeClients.has(cfg.id)) {`;
  const newEnsure = `  function ensureActiveClientForFile(filePath: string, cwd: string): string | undefined {
    const absPath = normalizeFilePath(filePath, cwd);
    const cfg = getServerConfig(absPath, cwd);
    if (!cfg) return undefined;
    if (autoBlockedServers.has(cfg.id)) return undefined;
    const serverDecision = evaluateEffectiveLspDecision({ cwd, serverId: cfg.id, settingsHookMode: hookMode });
    if (!serverDecision.allowed) {
      autoBlockedServers.add(cfg.id);
      return undefined;
    }

    if (!activeClients.has(cfg.id)) {`;
  if (next.includes(oldEnsure)) {
    next = next.replace(oldEnsure, newEnsure);
  }

  // 6. Single-server independent handleAutoCircuitBreaker
  const oldBreaker = `  async function handleAutoCircuitBreaker(
    ctx: ExtensionContext,
    serverId: string,
    reason: string,
  ): Promise<void> {
    await shutdownManager();
    activeClients.clear();
    hookMode = "disabled";
    autoDisabledReason = reason;
    updateLspStatus();
    const note = \`已自动学习并关闭该项目的 \${serverId} LSP：\${reason}\`;
    if (ctx.hasUI) ctx.ui.notify(note, "warning");
    else console.error(note);
  }`;
  const newBreaker = `  async function handleAutoCircuitBreaker(
    ctx: ExtensionContext,
    serverId: string,
    reason: string,
  ): Promise<void> {
    await shutdownServer(serverId);
    activeClients.delete(serverId);
    autoBlockedServers.add(serverId);
    const resolved = resolveLspUiState(ctx.cwd, undefined, globalSettingsPath);
    const wsDecision = evaluateEffectiveLspDecision({ cwd: ctx.cwd, settingsHookMode: resolved.hookMode });
    if (!wsDecision.allowed) {
      hookMode = "disabled";
      autoDisabledReason = reason;
    }
    updateLspStatus();
    const note = \`已自动学习并关闭该项目的 \${serverId} LSP（不影响其他正常语言服务器）：\${reason}\`;
    if (ctx.hasUI) ctx.ui.notify(note, "warning");
    else console.error(note);
  }`;
  if (next.includes(oldBreaker)) {
    next = next.replace(oldBreaker, newBreaker);
  }

  // 7. Update collectDiagnostics to check autoBlockedServers, pass settingsHookMode, and skip recording when policy_bypassed
  const oldCollectDecision = `    const decision = evaluateEffectiveLspDecision({ cwd: ctx.cwd, serverId: cfg.id });
    if (!decision.allowed) {
      autoDisabledReason = decision.reason;
      return undefined;
    }`;
  const newCollectDecision = `    if (autoBlockedServers.has(cfg.id)) return undefined;
    const decision = evaluateEffectiveLspDecision({ cwd: ctx.cwd, serverId: cfg.id, settingsHookMode: hookMode });
    if (!decision.allowed) {
      autoBlockedServers.add(cfg.id);
      if (decision.source !== "policy_bypassed") {
        autoDisabledReason = decision.reason;
      }
      updateLspStatus();
      return undefined;
    }`;
  if (next.includes(oldCollectDecision)) {
    next = next.replace(oldCollectDecision, newCollectDecision);
  }

  const oldNoResp = `      if (!result.receivedResponse) {
        const errText = result.error || "no response / timeout";
        const isMissing = /enoent|eacces|not found/i.test(errText);
        const rec = recordLspOutcome({
          cwd: ctx.cwd,
          serverId: cfg.id,
          outcome: isMissing ? "binary_missing" : "timeout",
          message: errText,
        });
        if (rec.autoDisabled) {
          await handleAutoCircuitBreaker(ctx, cfg.id, rec.block?.reason || errText);
        }
        return undefined;
      }

      const noiseRec = recordLspOutcome({
        cwd: ctx.cwd,
        serverId: cfg.id,
        outcome: "ok",
        diagnostics: result.diagnostics,
      });
      if (noiseRec.autoDisabled) {
        await handleAutoCircuitBreaker(ctx, cfg.id, noiseRec.block?.reason || "high false-positive noise");
        return undefined;
      }`;
  const newNoResp = `      const skipAutoLearn = decision.source === "policy_bypassed";
      if (!result.receivedResponse) {
        if (!skipAutoLearn) {
          const errText = result.error || "no response / timeout";
          const isMissing = /enoent|eacces|not found/i.test(errText);
          const rec = recordLspOutcome({
            cwd: ctx.cwd,
            serverId: cfg.id,
            outcome: isMissing ? "binary_missing" : "timeout",
            message: errText,
          });
          if (rec.autoDisabled) {
            await handleAutoCircuitBreaker(ctx, cfg.id, rec.block?.reason || errText);
          }
        }
        return undefined;
      }

      if (!skipAutoLearn) {
        const noiseRec = recordLspOutcome({
          cwd: ctx.cwd,
          serverId: cfg.id,
          outcome: "ok",
          diagnostics: result.diagnostics,
        });
        if (noiseRec.autoDisabled) {
          await handleAutoCircuitBreaker(ctx, cfg.id, noiseRec.block?.reason || "high false-positive noise");
          return undefined;
        }
      }`;
  if (next.includes(oldNoResp)) {
    next = next.replace(oldNoResp, newNoResp);
  }

  const oldCatch = `    } catch (error) {
      const errText = error instanceof Error ? error.message : String(error);
      const isMissing = /enoent|eacces|not found/i.test(errText);
      const rec = recordLspOutcome({
        cwd: ctx.cwd,
        serverId: cfg.id,
        outcome: isMissing ? "binary_missing" : "crash",
        message: errText,
      });
      if (rec.autoDisabled) {
        await handleAutoCircuitBreaker(ctx, cfg.id, rec.block?.reason || errText);
      }
      return undefined;
    }`;
  const newCatch = `    } catch (error) {
      if (decision.source !== "policy_bypassed") {
        const errText = error instanceof Error ? error.message : String(error);
        const isMissing = /enoent|eacces|not found/i.test(errText);
        const rec = recordLspOutcome({
          cwd: ctx.cwd,
          serverId: cfg.id,
          outcome: isMissing ? "binary_missing" : "crash",
          message: errText,
        });
        if (rec.autoDisabled) {
          await handleAutoCircuitBreaker(ctx, cfg.id, rec.block?.reason || errText);
        }
      }
      return undefined;
    }`;
  if (next.includes(oldCatch)) {
    next = next.replace(oldCatch, newCatch);
  }

  // 8. Pass settingsHookMode in tool_call checks
  next = next.replace(
    "const lspDecision = evaluateEffectiveLspDecision({ cwd: ctx.cwd });",
    "const lspDecision = evaluateEffectiveLspDecision({ cwd: ctx.cwd, settingsHookMode: hookMode });",
  );
  next = next.replace(
    "if (cfg && !evaluateEffectiveLspDecision({ cwd: ctx.cwd, serverId: cfg.id }).allowed) continue;",
    "if (cfg && !evaluateEffectiveLspDecision({ cwd: ctx.cwd, serverId: cfg.id, settingsHookMode: hookMode }).allowed) continue;",
  );
  next = next.replace(
    "const mutationDecision = evaluateEffectiveLspDecision({ cwd: ctx.cwd });",
    "const mutationDecision = evaluateEffectiveLspDecision({ cwd: ctx.cwd, settingsHookMode: hookMode });",
  );

  // 9. Preserve formatter/analyzer diagnostics (e.g. ruff / ruff-check) in agent_end and Odoo degrade modes,
  //    while honoring explicit workspace force_disable.
  const oldProcessStart = `  async function processMutationToolFiles(
    toolName: string,
    input: Record<string, unknown>,
    ctx: ExtensionContext,
  ): Promise<string[]> {
    const filePaths = extractToolFilePaths(toolName, input);
    if (filePaths.length === 0) return [];`;
  const newProcessStart = `  async function processMutationToolFiles(
    toolName: string,
    input: Record<string, unknown>,
    ctx: ExtensionContext,
  ): Promise<string[]> {
    const filePaths = extractToolFilePaths(toolName, input);
    if (filePaths.length === 0) return [];
    const wsPolicy = evaluateEffectiveLspDecision({ cwd: ctx.cwd, settingsHookMode: hookMode });
    if (wsPolicy.source === "override_force_disable") return [];`;
  if (!next.includes('if (wsPolicy.source === "override_force_disable") return [];') && next.includes(oldProcessStart)) {
    next = next.replace(oldProcessStart, newProcessStart);
  }

  next = next.replaceAll(
    'if (extras.length === 0 || hookMode === "agent_end" || hookMode === "disabled") return;',
    "if (extras.length === 0) return;",
  );

  return next;
}

export function syncLspExtension(options) {
  const { target, awpRoot, check } = options;
  const corePath = path.join(target, "lsp-core.ts");
  const lspPath = path.join(target, "lsp.ts");
  const formatterPath = path.join(target, "formatter-core.ts");
  const analyzerPath = path.join(target, "analyzer-core.ts");
  const bridgePath = path.join(target, "lsp-auto-policy-bridge.ts");

  if (!existsSync(corePath) || !existsSync(lspPath)) {
    throw new Error(`Target does not look like pi-lsp-extension: ${target}`);
  }

  const origCore = readFileSync(corePath, "utf8");
  const nextCore = patchLspCoreSource(origCore);

  const origLsp = readFileSync(lspPath, "utf8");
  const nextLsp = patchLspExtensionSource(origLsp);

  const hasFormatter = existsSync(formatterPath);
  const origFormatter = hasFormatter ? readFileSync(formatterPath, "utf8") : "";
  const nextFormatter = hasFormatter ? patchFormatterOrAnalyzerSource(origFormatter, "formatter") : "";

  const hasAnalyzer = existsSync(analyzerPath);
  const origAnalyzer = hasAnalyzer ? readFileSync(analyzerPath, "utf8") : "";
  const nextAnalyzer = hasAnalyzer ? patchFormatterOrAnalyzerSource(origAnalyzer, "analyzer") : "";

  const nextBridge = buildLspAutoPolicyBridgeSource(awpRoot);
  const origBridge = existsSync(bridgePath) ? readFileSync(bridgePath, "utf8") : "";

  const changed = [];
  if (nextCore !== origCore) changed.push("lsp-core.ts");
  if (hasFormatter && nextFormatter !== origFormatter) changed.push("formatter-core.ts");
  if (hasAnalyzer && nextAnalyzer !== origAnalyzer) changed.push("analyzer-core.ts");
  if (nextBridge !== origBridge) changed.push("lsp-auto-policy-bridge.ts");
  if (nextLsp !== origLsp) changed.push("lsp.ts");

  if (!check && changed.length > 0) {
    const backupOnce = (filePath, suffix) => {
      const bak = `${filePath}.${suffix}`;
      if (!existsSync(bak)) copyFileSync(filePath, bak);
    };
    if (nextCore !== origCore) {
      backupOnce(corePath, "bak-v15337");
      writeFileSync(corePath, nextCore, "utf8");
    }
    if (hasFormatter && nextFormatter !== origFormatter) {
      backupOnce(formatterPath, "bak-v15337");
      writeFileSync(formatterPath, nextFormatter, "utf8");
    }
    if (hasAnalyzer && nextAnalyzer !== origAnalyzer) {
      backupOnce(analyzerPath, "bak-v15337");
      writeFileSync(analyzerPath, nextAnalyzer, "utf8");
    }
    if (nextBridge !== origBridge) {
      writeFileSync(bridgePath, nextBridge, "utf8");
    }
    if (nextLsp !== origLsp) {
      backupOnce(lspPath, "bak-v15337");
      writeFileSync(lspPath, nextLsp, "utf8");
    }
  }

  return { target, awpRoot, changed, upToDate: changed.length === 0 };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  const result = syncLspExtension(args);
  console.log(JSON.stringify(result));
  if (args.check && !result.upToDate) {
    process.exitCode = 1;
  }
}
