import { NextResponse } from "next/server";
import { mutateMemberArchivedSessionsAsync } from "@/lib/member-ui-state";
import { mutateArchivedSessionsAsync, ModelsConfigReadError, ModelsConfigWriteError } from "@/lib/models-config-store";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { resolveRequestWebUser } from "@/lib/web-users";

export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  if (!isApiRequestAllowed(req)) return NextResponse.json({ error: "请求来源不受信任" }, { status: 403 });
  if (!hasJsonContentType(req)) return NextResponse.json({ error: "请求格式无效" }, { status: 415 });
  let body: unknown;
  const maxBytes = 1024 * 1024;
  const contentLength = Number(req.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) return NextResponse.json({ error: "请求过大" }, { status: 413 });
  try {
    const reader = req.body?.getReader();
    if (!reader) return NextResponse.json({ error: "请求内容无效" }, { status: 400 });
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      total += next.value.byteLength;
      if (total > maxBytes) {
        void reader.cancel().catch(() => {});
        return NextResponse.json({ error: "请求过大" }, { status: 413 });
      }
      chunks.push(next.value);
    }
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
    body = JSON.parse(raw);
  } catch { return NextResponse.json({ error: "请求内容无效" }, { status: 400 }); }
  if (!body || typeof body !== "object" || Array.isArray(body) || !Array.isArray((body as {operations?: unknown}).operations)) {
    return NextResponse.json({ error: "归档操作无效" }, { status: 400 });
  }
  try {
    // A disconnected client may not receive the eventual result; it must retain an unknown outcome.
    const user = resolveRequestWebUser(req);
    const ops = (body as {operations: unknown[]}).operations;
    const result = user && user.role === "member"
      ? await mutateMemberArchivedSessionsAsync(user.username, ops)
      : await mutateArchivedSessionsAsync(ops);
    return result.ok ? NextResponse.json(result) : NextResponse.json(result, { status: 409 });
  } catch (error) {
    if (error instanceof TypeError || error instanceof ModelsConfigWriteError) return NextResponse.json({ error: "归档操作无效" }, { status: 400 });
    if (error instanceof ModelsConfigReadError) return NextResponse.json({ error: "归档数据无法读取，未作修改" }, { status: 409 });
    if (error instanceof Error && error.message.includes("LOCK_BUSY")) return NextResponse.json({ error: "归档服务繁忙，请重试" }, { status: 503, headers: { "Retry-After": "1" } });
    return NextResponse.json({ error: "归档操作未完成" }, { status: 500 });
  }
}
