import { NextResponse } from "next/server";
import { getRpcSession } from "@/lib/rpc-manager";
import { renewSessionLivenessLeases } from "@/lib/session-liveness";
import { hasUnsettledSubagentRun } from "@/lib/subagent-runtime";

// POST /api/agent/[id]/lease - Renew selected-session SSE leases.
export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const renewed = renewSessionLivenessLeases(id);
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
