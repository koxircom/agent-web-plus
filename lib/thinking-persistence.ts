export const THINKING_PERSISTENCE_KEY = "pi-thinking-level";
export const THINKING_PERSISTENCE_EVENT = "pi:thinking-persistence-change";

const LEVELS = ["auto", "off", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"] as const;
export type PersistedThinkingLevel = (typeof LEVELS)[number];

export function parsePersistedThinkingLevel(value: string | null): PersistedThinkingLevel | null {
  return value && (LEVELS as readonly string[]).includes(value) ? value as PersistedThinkingLevel : null;
}

/** Match the options offered by ThinkingSelector; never treat max and xhigh as interchangeable. */
export function thinkingRestoreDecision(input: {
  enabled: boolean;
  ready: boolean;
  scope: string | null;
  model: string | null;
  preferred: PersistedThinkingLevel | null;
  current: string | null;
  supported: readonly string[] | null;
  lastAttempt: string | null;
}): { key: string; level: Exclude<PersistedThinkingLevel, "auto"> | null } | null {
  const { enabled, ready, scope, model, preferred, current, supported, lastAttempt } = input;
  if (!enabled || !ready || !scope || !model || !preferred || preferred === "auto") return null;
  const key = JSON.stringify([scope, model, preferred]);
  if (key === lastAttempt) return null;
  // Without a model-specific list the native menu offers all levels except ultra.
  const available = supported ? supported.includes(preferred) : preferred !== "ultra";
  return { key, level: available && current !== preferred ? preferred : null };
}
