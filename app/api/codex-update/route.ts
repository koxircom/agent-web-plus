import { getCodexCliReleaseStatus, triggerCodexCliUpgrade } from "@/lib/codex-update";

export const dynamic = "force-dynamic";

const CONNECTION_ID_RE = /^cc_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function isValidConnectionId(connectionId: string | null | undefined): boolean {
  return connectionId === undefined || connectionId === null || connectionId === "legacy" || CONNECTION_ID_RE.test(connectionId);
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const localOnlyParam = searchParams.get("localOnly");
  const localOnly = localOnlyParam === "1" || localOnlyParam === "true";
  const connectionId = searchParams.get("connectionId");
  if (!isValidConnectionId(connectionId)) {
    return Response.json({ error: "Codex 连接标识无效" }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  return Response.json(await getCodexCliReleaseStatus({ localOnly, ...(connectionId === null ? {} : { connectionId }) }), {
    headers: { "Cache-Control": "no-store" },
  });
}

export async function POST(request: Request) {
  let body: { connectionId?: unknown } = {};
  try {
    const raw = await request.text();
    if (raw.trim()) {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return Response.json({ error: "请求体格式无效" }, { status: 400, headers: { "Cache-Control": "no-store" } });
      }
      body = parsed as { connectionId?: unknown };
    }
  } catch {
    return Response.json({ error: "请求体 JSON 解析失败" }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  const connectionId = typeof body.connectionId === "string" ? body.connectionId : body.connectionId === null ? null : undefined;
  if (body.connectionId !== undefined && body.connectionId !== null && typeof body.connectionId !== "string") {
    return Response.json({ error: "Codex 连接标识无效" }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  if (!isValidConnectionId(connectionId)) {
    return Response.json({ error: "Codex 连接标识无效" }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  try {
    const status = await triggerCodexCliUpgrade({ ...(connectionId ? { connectionId } : {}) });
    return Response.json(status, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const status =
      error && typeof error === "object" && "status" in error && typeof (error as { status: unknown }).status === "number"
        ? Number((error as { status: number }).status)
        : 502;
    const message = error instanceof Error && error.message ? error.message : "触发 Codex CLI 升级失败";
    return Response.json(
      { error: message },
      { status: status >= 400 && status <= 599 ? status : 502, headers: { "Cache-Control": "no-store" } },
    );
  }
}
