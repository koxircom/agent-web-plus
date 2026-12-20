import { NextResponse } from "next/server";
import { probePortalTarget } from "@/lib/portal-detector";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

export async function POST(req: Request) {
  if (!isApiRequestAllowed(req)) {
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403, headers: NO_STORE_HEADERS });
  }
  if (!hasJsonContentType(req)) {
    return NextResponse.json({ error: "Content-Type must be application/json" }, { status: 415, headers: NO_STORE_HEADERS });
  }

  let body: { url?: unknown; probeUrl?: unknown; port?: unknown; host?: unknown } | null;
  try {
    body = (await req.json()) as { url?: unknown; probeUrl?: unknown; port?: unknown; host?: unknown } | null;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400, headers: NO_STORE_HEADERS });
  }

  let targetUrl = typeof body?.url === "string" ? body.url.trim() : "";
  if (!targetUrl && body?.port !== undefined) {
    const portNum = Number(body.port);
    const host = typeof body.host === "string" && body.host.trim() ? body.host.trim() : "127.0.0.1";
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      return NextResponse.json({ error: "无效端口号" }, { status: 400, headers: NO_STORE_HEADERS });
    }
    targetUrl = `http://${host}:${portNum}`;
  }

  if (!targetUrl) {
    return NextResponse.json({ error: "缺少待探测地址 url 或 port" }, { status: 400, headers: NO_STORE_HEADERS });
  }

  const probeUrl = typeof body?.probeUrl === "string" && body.probeUrl.trim()
    ? body.probeUrl.trim()
    : undefined;

  const result = await probePortalTarget(
    { url: targetUrl, ...(probeUrl ? { probeUrl } : {}) },
    { timeoutMs: 800 },
  );

  if ("error" in result) {
    return NextResponse.json(
      { error: result.error },
      { status: result.status, headers: NO_STORE_HEADERS },
    );
  }

  return NextResponse.json(result, { headers: NO_STORE_HEADERS });
}
