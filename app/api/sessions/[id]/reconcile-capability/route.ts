import { readCodexReconcileCapability } from "@/lib/codex-reconcile-server";
import { CodexBridgeError } from "@/lib/execution-engines/codex-bridge-client";
import { isAcpSessionId } from "@/lib/execution-engines/acp-session-id";
import { authorizeRequestSessionAccess } from "@/lib/web-session-access";
export const dynamic = "force-dynamic";
export async function GET(request: Request, { params }: { params: Promise<{id: string}> }) {
 try {
  const sessionId = (await params).id;
  if ((await authorizeRequestSessionAccess(request, sessionId)).denied) return Response.json({ allowed: false, error: "Access denied" }, { status: 403, headers: { "Cache-Control": "no-store" } });
  if (isAcpSessionId(sessionId)) return Response.json({ allowed: false, sessionId }, { headers: { "Cache-Control": "no-store" } });
  return Response.json(await readCodexReconcileCapability(sessionId), { headers: { "Cache-Control": "no-store" } });
 }
 catch (error) {
  const status = error instanceof CodexBridgeError && Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 ? error.status : 500;
  return Response.json({ allowed: false, error: error instanceof Error ? error.message : "暂不可核对" }, { status, headers: { "Cache-Control": "no-store" } });
 }
}
