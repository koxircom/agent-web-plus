import { NextResponse } from "next/server";
import { retryOnLockBusy } from "@/lib/lock-busy-retry";
import { fenceMemberUncertainArchiveIntent } from "@/lib/member-ui-state";
import { fenceUncertainArchiveIntent, ModelsConfigReadError } from "@/lib/models-config-store";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { resolveRequestWebUser } from "@/lib/web-users";

export const dynamic = "force-dynamic";

function isAllowedIdentity(id: unknown, archivedAt: unknown): boolean {
  const allowedId = process.env.PI_WEB_ARCHIVE_FENCE_ALLOWED_ID;
  const allowedAt = process.env.PI_WEB_ARCHIVE_FENCE_ALLOWED_ARCHIVED_AT;
  return process.env.PI_WEB_ARCHIVE_FENCE_WRITERS_VERIFIED === "1"
    && !!allowedId && !!allowedAt && id === allowedId && typeof archivedAt === "number"
    && Number.isFinite(archivedAt) && archivedAt > 0 && archivedAt === Number(allowedAt);
}

export async function GET(req: Request) {
  if (!isApiRequestAllowed(req)) return NextResponse.json({ error: "请求来源不受信任" }, { status: 403, headers: { "Cache-Control": "no-store" } });
  const url = new URL(req.url);
  const available = isAllowedIdentity(url.searchParams.get("id"), Number(url.searchParams.get("archivedAt")));
  return NextResponse.json({ available }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
  if (!isApiRequestAllowed(req)) return NextResponse.json({ error: "请求来源不受信任" }, { status: 403 });
  if (!hasJsonContentType(req)) return NextResponse.json({ error: "请求格式无效" }, { status: 415 });
  // Set only by an operator after all legacy writers and routes are excluded.
  if (process.env.PI_WEB_ARCHIVE_FENCE_WRITERS_VERIFIED !== "1") {
    return NextResponse.json({ error: "未确认所有归档请求均由支持栅栏的服务处理" }, { status: 503 });
  }
  let body: unknown;
  try {
    const reader = req.body?.getReader();
    if (!reader) throw new Error("missing body");
    const chunks: Uint8Array[] = []; let total = 0;
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      total += next.value.byteLength;
      if (total > 8192) { void reader.cancel().catch(() => {}); return NextResponse.json({ error: "请求过大" }, { status: 413 }); }
      chunks.push(next.value);
    }
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } catch { return NextResponse.json({ error: "请求内容无效" }, { status: 400 }); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "请求内容无效" }, { status: 400 });
  const { id, archivedAt } = body as { id: string; archivedAt: number };
  // The rollout gate identifies one independently inspected intent, never a class of sessions.
  if (!isAllowedIdentity(id, archivedAt)) {
    return NextResponse.json({ error: "该归档意图不在已核实的范围内" }, { status: 403 });
  }
  try {
    const user = resolveRequestWebUser(req);
    const result = await retryOnLockBusy(() =>
      user && user.role === "member"
        ? fenceMemberUncertainArchiveIntent(user.username, id, archivedAt)
        : fenceUncertainArchiveIntent(id, archivedAt),
    );
    return NextResponse.json({ ok: true, id, archivedAt, ...result });
  } catch (error) {
    if (error instanceof TypeError) return NextResponse.json({ error: "归档意图无效" }, { status: 400 });
    if (error instanceof ModelsConfigReadError) return NextResponse.json({ error: "归档数据无法读取，未作修改" }, { status: 409 });
    if (error instanceof Error && error.message.includes("LOCK_BUSY")) {
      return NextResponse.json({ error: "归档服务繁忙" }, { status: 503, headers: { "Retry-After": "1" } });
    }
    return NextResponse.json({ error: "归档意图栅栏未确认" }, { status: 500 });
  }
}
