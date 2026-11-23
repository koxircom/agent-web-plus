import { readFileSync } from "node:fs";
import { join } from "node:path";
function gateConfiguration(): string | undefined {
  if (process.env.AWP_CODEX_BRIDGE_DENY_JSON !== undefined) return process.env.AWP_CODEX_BRIDGE_DENY_JSON;
  try { return readFileSync(join(process.cwd(), '.awp-codex-bridge-deny.json'), 'utf8'); }
  catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return undefined;
    return '!unreadable-safety-configuration';
  }
}
/** Process-local emergency barrier. Empty by default; never discovers owners. */
export function normalizedBridgeEndpoint(value: string): string {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('Invalid endpoint');
  return url.origin + url.pathname.replace(/\/+$/, '');
}
export function bridgeSafetyGateReason(connectionId: string | undefined, endpoint: string,
  raw = gateConfiguration()): 'blocked' | 'invalid-config' | null {
  if (raw === undefined) return null;
  try {
    const value = JSON.parse(raw);
    if (!value || Array.isArray(value) || typeof value !== 'object'
      || Object.keys(value).some(k => k !== 'connectionIds' && k !== 'endpoints')
      || !Array.isArray(value.connectionIds) || !Array.isArray(value.endpoints)
      || value.connectionIds.some((id: unknown) => typeof id !== 'string' || !/^(legacy|cc_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.test(id))
      || value.endpoints.some((url: unknown) => typeof url !== 'string')) return 'invalid-config';
    const endpoints = value.endpoints.map(normalizedBridgeEndpoint);
    // Either identity matches: aliases cannot escape the endpoint deny rule.
    return value.connectionIds.includes(connectionId ?? 'legacy') || endpoints.includes(normalizedBridgeEndpoint(endpoint)) ? 'blocked' : null;
  } catch { return 'invalid-config'; }
}
