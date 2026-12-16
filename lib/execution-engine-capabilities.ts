/**
 * Single source of truth for execution-engine classification and capability gates
 * across Pi Agent, Codex, and Antigravity (ACP).
 *
 * Pure module (zero Node.js dependencies) — safe to import from both Next.js
 * Server Routes / lib modules and React Client Components / Hooks.
 */

export type ExecutionEngine = "pi" | "codex" | "acp";

export interface ExecutionEngineCapabilities {
  readonly engine: ExecutionEngine;
  readonly label: string;
  readonly supportsFork: boolean;
  readonly supportsForkBranch: boolean;
  readonly supportsClone: boolean;
  readonly supportsBranches: boolean;
  readonly supportsCheckpoints: boolean;
  readonly supportsHandoff: boolean;
  readonly supportsShare: boolean;
  readonly supportsTerminal: boolean;
  readonly supportsCompact: boolean;
  readonly supportsAutoCompact: boolean;
  readonly supportsReload: boolean;
  readonly supportsMcpSettings: boolean;
  readonly supportsSessionStats: boolean;
  readonly supportsNativeSubagents: boolean;
  readonly supportsToolPresets: boolean;
  readonly supportsToolSafetyPolicy: boolean;
  readonly supportsConnectionId: boolean;
  readonly supportsDurable: boolean;
  readonly supportsAutoName: boolean;
  readonly supportsInlineBash: boolean;
  readonly supportsViewedTerminalSuppression: boolean;
}

const CAPABILITY_TABLE: Readonly<Record<ExecutionEngine, ExecutionEngineCapabilities>> = Object.freeze({
  pi: Object.freeze({
    engine: "pi",
    label: "Pi Agent",
    supportsFork: true,
    supportsForkBranch: true,
    supportsClone: true,
    supportsBranches: true,
    supportsCheckpoints: true,
    supportsHandoff: true,
    supportsShare: true,
    supportsTerminal: true,
    supportsCompact: true,
    supportsAutoCompact: true,
    supportsReload: true,
    supportsMcpSettings: true,
    supportsSessionStats: true,
    supportsNativeSubagents: false,
    supportsToolPresets: true,
    supportsToolSafetyPolicy: true,
    supportsConnectionId: false,
    supportsDurable: true,
    supportsAutoName: true,
    supportsInlineBash: true,
    supportsViewedTerminalSuppression: true,
  }),
  codex: Object.freeze({
    engine: "codex",
    label: "Codex",
    supportsFork: true,
    supportsForkBranch: false,
    supportsClone: false,
    supportsBranches: false,
    supportsCheckpoints: false,
    supportsHandoff: false,
    supportsShare: false,
    supportsTerminal: false,
    supportsCompact: true,
    supportsAutoCompact: false,
    supportsReload: false,
    supportsMcpSettings: false,
    supportsSessionStats: false,
    supportsNativeSubagents: true,
    supportsToolPresets: false,
    supportsToolSafetyPolicy: false,
    supportsConnectionId: true,
    supportsDurable: false,
    supportsAutoName: false,
    supportsInlineBash: false,
    supportsViewedTerminalSuppression: false,
  }),
  acp: Object.freeze({
    engine: "acp",
    label: "Antigravity",
    supportsFork: true,
    supportsForkBranch: false,
    supportsClone: false,
    supportsBranches: false,
    supportsCheckpoints: false,
    supportsHandoff: false,
    supportsShare: true,
    supportsTerminal: true,
    supportsCompact: true,
    supportsAutoCompact: false,
    supportsReload: false,
    supportsMcpSettings: false,
    supportsSessionStats: true,
    supportsNativeSubagents: true,
    supportsToolPresets: false,
    supportsToolSafetyPolicy: false,
    supportsConnectionId: false,
    supportsDurable: false,
    supportsAutoName: true,
    supportsInlineBash: false,
    supportsViewedTerminalSuppression: true,
  }),
});

export function isExecutionEngine(value: unknown): value is ExecutionEngine {
  return value === "pi" || value === "codex" || value === "acp";
}

/**
 * Canonical session-ID -> engine classifier.
 * Never write binary `sessionId.startsWith("codex:") ? "codex" : "pi"` checks —
 * always use this helper so ACP (`acp:`) sessions are never misclassified as Pi.
 */
export function classifySessionEngine(
  sessionId: string | null | undefined,
  fallback: ExecutionEngine = "pi",
): ExecutionEngine {
  if (typeof sessionId === "string") {
    if (sessionId.startsWith("codex:")) return "codex";
    if (sessionId.startsWith("acp:")) return "acp";
  }
  return fallback;
}

export function isEngineSessionId(
  sessionId: string | null | undefined,
  engine: ExecutionEngine,
): boolean {
  if (typeof sessionId !== "string" || !sessionId) return false;
  return classifySessionEngine(sessionId) === engine;
}

/**
 * Resolve the immutable capability descriptor for an engine name or session ID.
 */
export function getEngineCapabilities(
  engineOrSessionId: ExecutionEngine | string | null | undefined,
  fallback: ExecutionEngine = "pi",
): ExecutionEngineCapabilities {
  if (isExecutionEngine(engineOrSessionId)) {
    return CAPABILITY_TABLE[engineOrSessionId];
  }
  return CAPABILITY_TABLE[classifySessionEngine(engineOrSessionId, fallback)];
}

export type EngineCapabilityFlag = {
  [K in keyof ExecutionEngineCapabilities]: ExecutionEngineCapabilities[K] extends boolean ? K : never;
}[keyof ExecutionEngineCapabilities];

export function hasEngineCapability(
  engineOrSessionId: ExecutionEngine | string | null | undefined,
  capability: EngineCapabilityFlag,
  fallback: ExecutionEngine = "pi",
): boolean {
  return getEngineCapabilities(engineOrSessionId, fallback)[capability];
}
