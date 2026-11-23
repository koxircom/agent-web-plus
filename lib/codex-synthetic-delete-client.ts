import { isRustFixtureRoot, acceptsRustFixtureCapability } from "./codex-rust-fixture";
const PREFIX = "codex:cc_e9d2aa03-d7b7-4630-9d59-70df243f2901:";
const IDS = new Set([PREFIX + "01a1d51d-8cea-75a2-b911-cb6acd9c7bd5", PREFIX + "01a1d51d-a864-7db2-b495-02ae810cfed6"]);
export function isSyntheticDeleteFixtureId(id: string): boolean { return IDS.has(id) || isRustFixtureRoot(id); }
export function acceptsSyntheticDeleteCapability(id: string, value: unknown): boolean {
  if (isRustFixtureRoot(id)) return acceptsRustFixtureCapability(id, value) && (value as Record<string, unknown>).sessionId === id;
  if (!IDS.has(id) || !value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return v.allowed === true && v.scope === "synthetic_fixture" && v.sessionId === id;
}
export async function readSyntheticDeleteCapability(id: string, signal?: AbortSignal): Promise<boolean> {
  if (!isSyntheticDeleteFixtureId(id)) return false;
  const response = await fetch(`/api/sessions/${encodeURIComponent(id)}/delete-capability`, { cache: "no-store", signal });
  return response.ok && acceptsSyntheticDeleteCapability(id, await response.json());
}
