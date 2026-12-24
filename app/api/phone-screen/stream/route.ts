import type { NextRequest } from "next/server";
import { buildBridgeHeaders, resolvePhoneScreenBridgeConfig } from "@/lib/phone-screen-bridge";

export const dynamic = "force-dynamic";

function clampQueryInt(raw: string | null, min: number, max: number, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

export async function GET(request: NextRequest) {
  const cfg = resolvePhoneScreenBridgeConfig();
  if (!cfg) {
    return new Response(JSON.stringify({ error: "Phone screen bridge not configured" }), {
      status: 503,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    });
  }

  const maxSize = clampQueryInt(request.nextUrl.searchParams.get("maxSize"), 320, 1080, 720);
  const quality = clampQueryInt(request.nextUrl.searchParams.get("quality"), 45, 90, 72);
  const minIntervalMs = clampQueryInt(request.nextUrl.searchParams.get("minIntervalMs"), 60, 1500, 90);
  const serial = request.nextUrl.searchParams.get("serial")?.trim();

  const upstreamUrl = new URL(`${cfg.baseUrl}/frame/stream`);
  upstreamUrl.searchParams.set("maxSize", String(maxSize));
  upstreamUrl.searchParams.set("quality", String(quality));
  upstreamUrl.searchParams.set("minIntervalMs", String(minIntervalMs));
  if (serial) upstreamUrl.searchParams.set("serial", serial);

  const controller = new AbortController();
  const onAbort = () => controller.abort();
  request.signal.addEventListener("abort", onAbort, { once: true });

  try {
    const upstreamRes = await fetch(upstreamUrl.toString(), {
      headers: buildBridgeHeaders(cfg.token, { Accept: "text/event-stream" }),
      cache: "no-store",
      signal: controller.signal,
    });
    if (!upstreamRes.ok || !upstreamRes.body) {
      request.signal.removeEventListener("abort", onAbort);
      const errText = await upstreamRes.text().catch(() => "");
      return new Response(
        JSON.stringify({ error: errText || `Upstream returned HTTP ${upstreamRes.status}` }),
        {
          status: upstreamRes.status === 401 ? 502 : upstreamRes.status || 502,
          headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
        },
      );
    }

    const reader = upstreamRes.body.getReader();
    const stream = new ReadableStream<Uint8Array>({
      async pull(streamController) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            streamController.close();
            return;
          }
          if (value) streamController.enqueue(value);
        } catch {
          try {
            streamController.close();
          } catch {}
        }
      },
      cancel() {
        controller.abort();
        void reader.cancel().catch(() => {});
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (err) {
    request.signal.removeEventListener("abort", onAbort);
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : "Failed to connect to phone stream" }),
      {
        status: 502,
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
      },
    );
  }
}
