import { withConnectionDiagnostics } from "@/lib/connection-diagnostics-server";
import { isCodexSessionId } from "@/lib/execution-engine-settings";
import { isNativeCodexSessionId } from "@/lib/codex-connection-session-id";
import { isAcpSessionId } from "@/lib/execution-engines/acp-session-id";
import { createAgentEventStream } from "@/lib/agent-event-stream";
import { isValidLivenessHolder } from "@/lib/session-liveness";
import { describeStreamClient } from "@/lib/stream-client";
import { handleAgentEventBatchRequest } from "@/lib/native-event-batch";
import { resolveSessionPath } from "@/lib/session-reader";
import { getRpcSession, startRpcSession } from "@/lib/rpc-manager";
import { authorizeRequestSessionAccess } from "@/lib/web-session-access";

export const dynamic = "force-dynamic";

// GET /api/agent/[id]/events - SSE stream of agent events, or short-batch poll with ?format=batch
async function handleGet(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  if (req.signal.aborted) return new Response(null, { status: 204 });
  const auth = await authorizeRequestSessionAccess(req, id);
  if (auth.denied) {
    return new Response("Access denied", { status: 403 });
  }
  const searchParams = new URL(req.url).searchParams;
  const isBatch = searchParams.get("format") === "batch";
  const holderParam = searchParams.get("holder");
  const holder = isValidLivenessHolder(holderParam) ? holderParam : null;

  if (isAcpSessionId(id)) {
    const sessionPromise = import("@/lib/execution-engines/acp-engine").then((m) => m.getAcpEventStreamSession(id));
    if (isBatch) {
      return handleAgentEventBatchRequest(req, id, () => sessionPromise);
    }
    return new Response(createAgentEventStream(req, id, sessionPromise, { holder, ...describeStreamClient(req.headers) }), {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        "Connection": "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  }

  if (isNativeCodexSessionId(id)) {
    const sessionPromise = import("@/lib/execution-engines/codex-native-engine").then((m) => m.getNativeCodexEventStreamSession(id));
    if (isBatch) {
      return handleAgentEventBatchRequest(req, id, () => sessionPromise);
    }
    return new Response(createAgentEventStream(req, id, sessionPromise, { holder, ...describeStreamClient(req.headers) }), {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        "Connection": "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  }

  if (isCodexSessionId(id)) {
    const sessionPromise = import("@/lib/execution-engines/codex-engine").then(m => m.getCodexRuntime(id));
    if (isBatch) {
      return handleAgentEventBatchRequest(req, id, () => sessionPromise);
    }
    return new Response(createAgentEventStream(req, id, sessionPromise, { holder, ...describeStreamClient(req.headers) }), { headers: {
      "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive", "X-Accel-Buffering": "no",
    } });
  }

  // Fast path: already-running session
  const session = getRpcSession(id);
  let sessionPromise;
  if (session?.isAlive()) {
    sessionPromise = Promise.resolve(session);
  } else {
    const filePath = await resolveSessionPath(id);
    if (!filePath) {
      return new Response("Session not found", { status: 404 });
    }
    if (req.signal.aborted) return new Response(null, { status: 204 });
    sessionPromise = startRpcSession(id, filePath, undefined, auth.user ? { webUser: auth.user } : undefined).then((result) => result.session);
  }

  if (isBatch) {
    return handleAgentEventBatchRequest(req, id, () => sessionPromise);
  }

  const stream = createAgentEventStream(req, id, sessionPromise, { holder, ...describeStreamClient(req.headers) });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return withConnectionDiagnostics(request, () => handleGet(request, context));
}
