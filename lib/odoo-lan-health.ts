import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

export type OdooLanHealthState = "recovering-owner" | "retrying-handoff" | "needs-attention";
export interface OdooLanHealth {
  resource: string;
  state: OdooLanHealthState;
  reason: string;
  updatedAt: string;
}

// Diagnostics are a projection, never an ownership authority. No credentials here.
const KEY = Symbol.for("agent-web-plus/odoo-lan-health/v1");
const globals = globalThis as unknown as Record<symbol, unknown>;
const store = (globals[KEY] ??= { rows: new Map<string, OdooLanHealth>(), file: undefined }) as {
  rows: Map<string, OdooLanHealth>;
  file?: string;
};

function safeReason(reason: string): string {
  return String(reason).replace(/[\r\n\x00-\x1f]/g, " ")
    .replace(/[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}/gi, "[内部标识]")
    .replace(/\b(token|password|authorization|secret)\s*[:=]\s*\S+/gi, "$1=[已隐藏]")
    .slice(0, 400);
}

function persist(): void {
  if (!store.file) return; // Isolated consumers/tests do not touch runtime state.
  const temporary = `${store.file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.mkdirSync(path.dirname(store.file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(temporary, JSON.stringify([...store.rows.values()]), { mode: 0o600 });
    fs.chmodSync(temporary, 0o600);
    fs.renameSync(temporary, store.file);
  } catch {
    try { fs.unlinkSync(temporary); } catch { /* No partial diagnostic file to retain. */ }
    console.warn("[Odoo接力] 诊断状态无法持久化；未改变任何业务锁");
  }
}

/** Enable only from service lifecycle, not from an individual session or test dispatcher. */
export function configureOdooLanHealthPersistence(file = path.join(
  process.env.PI_CODING_AGENT_DIR || process.env.PI_AGENT_DIR || path.join(os.homedir(), ".pi", "agent"),
  "state", "odoo-lan-health.json",
)): void {
  store.file = file;
  try {
    const rows: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!Array.isArray(rows)) return;
    for (const row of rows) {
      if (row && typeof row.resource === "string" && /^[a-zA-Z0-9_.:-]{1,160}$/.test(row.resource)
        && ["recovering-owner", "retrying-handoff", "needs-attention"].includes(row.state)
        && typeof row.reason === "string" && typeof row.updatedAt === "string") {
        store.rows.set(row.resource, { resource: row.resource, state: row.state,
          reason: safeReason(row.reason), updatedAt: row.updatedAt });
      }
    }
  } catch { /* Missing/bad diagnostic cache is not an empty ownership snapshot. */ }
}

export function recordOdooLanHealth(resource: string, state: OdooLanHealthState, reason: string): void {
  if (!/^[a-zA-Z0-9_.:-]{1,160}$/.test(resource)) return;
  const clean = safeReason(reason);
  const previous = store.rows.get(resource);
  if (previous?.state === state && previous.reason === clean) return;
  store.rows.set(resource, { resource, state, reason: clean, updatedAt: new Date().toISOString() });
  persist();
}

export function clearOdooLanHealth(resource: string): void {
  if (store.rows.delete(resource)) persist();
}

export function getOdooLanHealth(resource: string): OdooLanHealth | undefined {
  const row = store.rows.get(resource);
  return row ? { ...row } : undefined;
}
