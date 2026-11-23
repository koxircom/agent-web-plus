/** Explicit opt-in for frozen, isolated QA capabilities. Never enabled by port alone. */
export function syntheticMaintenanceEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PI_WEB_SYNTHETIC_MAINTENANCE === "1";
}
