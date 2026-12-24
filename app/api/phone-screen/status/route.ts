import { NextResponse, type NextRequest } from "next/server";
import { buildBridgeHeaders, resolvePhoneScreenBridgeConfig } from "@/lib/phone-screen-bridge";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const cfg = resolvePhoneScreenBridgeConfig();
  if (!cfg) {
    return NextResponse.json(
      { configured: false, available: false },
      { headers: { "Cache-Control": "no-store" } },
    );
  }

  const includeState = request.nextUrl.searchParams.get("includeState") === "1";
  const headers = buildBridgeHeaders(cfg.token);

  try {
    const healthRes = await fetch(`${cfg.baseUrl}/health`, {
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(2200),
    });
    if (!healthRes.ok) {
      return NextResponse.json(
        { configured: true, available: false, reason: `HTTP ${healthRes.status}` },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    const health = (await healthRes.json()) as Record<string, unknown>;
    let state: Record<string, unknown> | null = null;
    if (includeState) {
      try {
        const stateRes = await fetch(`${cfg.baseUrl}/api/state`, {
          headers,
          cache: "no-store",
          signal: AbortSignal.timeout(2500),
        });
        if (stateRes.ok) {
          state = (await stateRes.json()) as Record<string, unknown>;
        }
      } catch {
        // Optional foreground app metadata
      }
    }
    return NextResponse.json(
      {
        configured: true,
        available: true,
        service: typeof health.service === "string" ? health.service : "scrcpy-dive-mcp",
        version: typeof health.version === "string" ? health.version : null,
        activeSessions: Array.isArray(health.activeSessions) ? health.activeSessions : [],
        state,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return NextResponse.json(
      {
        configured: true,
        available: false,
        reason: err instanceof Error ? err.message : "Bridge unreachable",
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  }
}
