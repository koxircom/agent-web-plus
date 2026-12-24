import { NextResponse, type NextRequest } from "next/server";
import {
  buildBridgeHeaders,
  normalizePhoneActionPayload,
  resolvePhoneScreenBridgeConfig,
} from "@/lib/phone-screen-bridge";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const cfg = resolvePhoneScreenBridgeConfig();
  if (!cfg) {
    return NextResponse.json(
      { ok: false, error: "Phone screen bridge not configured" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "Invalid JSON body" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  let action;
  try {
    action = normalizePhoneActionPayload(rawBody);
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Invalid phone action" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  try {
    const upstreamRes = await fetch(`${cfg.baseUrl}${action.upstreamPath}`, {
      method: "POST",
      headers: buildBridgeHeaders(cfg.token, { "Content-Type": "application/json" }),
      body: JSON.stringify(action.body),
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    });
    const text = await upstreamRes.text();
    let payload: unknown = null;
    try {
      payload = text ? JSON.parse(text) : {};
    } catch {
      payload = { raw: text };
    }
    if (!upstreamRes.ok) {
      return NextResponse.json(
        { ok: false, error: (payload as { error?: string })?.error || `HTTP ${upstreamRes.status}` },
        { status: upstreamRes.status === 401 ? 502 : upstreamRes.status, headers: { "Cache-Control": "no-store" } },
      );
    }
    return NextResponse.json(
      { ok: true, result: payload },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Phone action failed" },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }
}
