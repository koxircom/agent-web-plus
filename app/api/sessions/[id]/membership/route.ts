import { isCodexSessionId } from "@/lib/execution-engine-settings";
import { authorizeRequestSessionAccess } from "@/lib/web-session-access";

/** A missing capability or transport failure is never proof of deletion. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if ((await authorizeRequestSessionAccess(req, id)).denied) {
    return Response.json({ error: "Access denied" }, { status: 403 });
  }
  if (!isCodexSessionId(id)) return Response.json({ error: "不支持该会话类型" }, { status: 400 });
  try {
    const { codexSessionMembership } = await import("@/lib/execution-engines/codex-engine");
    return Response.json(await codexSessionMembership(id, req.signal), { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    const status = error && typeof error === "object" && "status" in error ? Number(error.status) : 503;
    return Response.json({ error: "会话状态暂时无法核对" }, { status: status === 404 ? 503 : status >= 400 && status <= 599 ? status : 503 });
  }
}
