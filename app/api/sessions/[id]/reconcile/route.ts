import { reconcileCodexUnconfirmed } from "@/lib/codex-reconcile-server";
import { CodexBridgeError } from "@/lib/execution-engines/codex-bridge-client";
import { authorizeRequestSessionAccess } from "@/lib/web-session-access";
export async function POST(request: Request, { params }: { params: Promise<{id: string}> }) {
 try {
  const sessionId = (await params).id;
  if ((await authorizeRequestSessionAccess(request, sessionId)).denied) return Response.json({ error: "Access denied" }, { status: 403 });
  const raw = await request.text();
  if (raw.length > 128) return Response.json({ error: "请求格式无效" }, { status: 400 });
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return Response.json({ error: "请求格式无效" }, { status: 400 }); }
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== 1 || (body as {action?: unknown}).action !== "reconcile") return Response.json({ error: "仅支持核对原操作" }, { status: 400 });
  return Response.json(await reconcileCodexUnconfirmed(sessionId), { headers: { "Cache-Control": "no-store" } });
 } catch (error) {
  const status = error instanceof CodexBridgeError && Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 ? error.status : 500;
  return Response.json({ error: error instanceof Error ? error.message : "核对未完成", deletionConfirmed: false }, { status, headers: { "Cache-Control": "no-store" } });
 }
}
