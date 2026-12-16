import { NextResponse } from "next/server";
import { isAcpSessionId } from "@/lib/execution-engines/acp-session-id";
import { getRpcSession } from "@/lib/rpc-manager";
import { renewSessionLivenessLeases } from "@/lib/session-liveness";
import { hasUnsettledSubagentRun } from "@/lib/subagent-runtime";
import { authorizeRequestSessionAccess } from "@/lib/web-session-access";

// POST /api/agent/[id]/lease - Renew selected-session SSE leases.
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if ((await authorizeRequestSessionAccess(req, id)).denied) {
    return NextResponse.json({ error: "Access denied" }, { status: 403 });
  }
  const renewed = renewSessionLivenessLeases(id);
  if (isAcpSessionId(id)) {
    const { peekAcpRuntime } = await import("@/lib/execution-engines/acp-engine");
    const runtime = peekAcpRuntime(id);
    return NextResponse.json({
      success: true,
      renewed,
      running: Boolean(runtime?.isRunning()),
      awaitingInput: Boolean(runtime && runtime.getPendingExtensionUiRequests().length > 0),
      subagentsActive: Boolean(runtime && runtime.getSubagents().some((s) => s.status === "running")),
    }, { headers: { "Cache-Control": "no-store" } });
  }
  const session = getRpcSession(id);
  const alive = Boolean(session?.isAlive());
  if (alive && typeof session!.renewIdleTimer === "function") session!.renewIdleTimer();
  return NextResponse.json({
    success: true,
    renewed,
    running: alive && session!.isRunning(),
    awaitingInput: alive && (typeof session!.isAwaitingInput === "function" ? session!.isAwaitingInput() : false),
    subagentsActive: hasUnsettledSubagentRun(id),
  }, { headers: { "Cache-Control": "no-store" } });
}
