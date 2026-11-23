import { readCodexReconcileCapability } from "@/lib/codex-reconcile-server";
import { CodexBridgeError } from "@/lib/execution-engines/codex-bridge-client";
export const dynamic = "force-dynamic";
export async function GET(_request: Request, { params }: { params: Promise<{id: string}> }) {
 try { return Response.json(await readCodexReconcileCapability((await params).id), { headers: { "Cache-Control": "no-store" } }); }
 catch (error) {
  const status = error instanceof CodexBridgeError && Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 ? error.status : 500;
  return Response.json({ allowed: false, error: error instanceof Error ? error.message : "暂不可核对" }, { status, headers: { "Cache-Control": "no-store" } });
 }
}
