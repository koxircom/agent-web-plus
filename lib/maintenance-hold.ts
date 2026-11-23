/** Cold-start-only maintenance hold. Never a checkpoint or an idle certificate. */
export function maintenanceHold(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env.PI_WEB_MAINTENANCE_HOLD;
  return value !== undefined && value !== "" && value !== "0";
}
export function assertMaintenanceAllowsOdoo(env: NodeJS.ProcessEnv = process.env): void {
  if (maintenanceHold(env)) throw new Error("Odoo maintenance hold: authority transport and dispatch are unavailable; no request sent");
}
export function localMemoryActivitySummary(rows: readonly {running:boolean; alive:boolean; pending:number}[]) {
  return { version:1, scope:"local-memory-only", registered:rows.length,
    running:rows.filter(r=>r.running).length, alive:rows.filter(r=>r.alive).length,
    pending:rows.reduce((n,r)=>n+r.pending,0),
    externalAuthority:"not-queried", durableQueues:"not-inspected",
    checkpointAvailable:false, safeToRestart:false } as const;
}
