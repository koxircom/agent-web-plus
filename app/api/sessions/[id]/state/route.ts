import { isCodexSessionId } from "@/lib/execution-engine-settings";
import { isNativeCodexSessionId } from "@/lib/codex-connection-session-id";
import { isAcpSessionId } from "@/lib/execution-engines/acp-session-id";
import { NextResponse } from "next/server";
import { getRpcSession } from "@/lib/rpc-manager";
import { resolveSessionPath } from "@/lib/session-reader";
import { authorizeRequestSessionAccess } from "@/lib/web-session-access";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if ((await authorizeRequestSessionAccess(req, id)).denied) {
    return NextResponse.json({ error: "Access denied" }, { status: 403 });
  }
  const url = new URL(req.url);
  const isExtensionUiQuery = url.searchParams.has("extensionUi");

  if (isAcpSessionId(id)) {
    try {
      const { readAcpSessionStateFast } = await import("@/lib/execution-engines/acp-engine");
      return NextResponse.json(await readAcpSessionStateFast(id, isExtensionUiQuery));
    } catch (error) {
      const status = error && typeof error === "object" && "status" in error ? Number(error.status) : 502;
      return NextResponse.json(
        { error: error instanceof Error ? error.message : String(error) },
        { status: status >= 400 && status <= 599 ? status : 502 },
      );
    }
  }
  if (isNativeCodexSessionId(id)) {
    try {
      const { readNativeCodexSessionStateFast } = await import("@/lib/execution-engines/codex-native-engine");
      return NextResponse.json(await readNativeCodexSessionStateFast(id, isExtensionUiQuery));
    } catch (error) {
      const status = error && typeof error === "object" && "status" in error ? Number(error.status) : 502;
      return NextResponse.json(
        { error: error instanceof Error ? error.message : String(error) },
        { status: status >= 400 && status <= 599 ? status : 502 },
      );
    }
  }
  if (isCodexSessionId(id)) {
    try {
    const runtime = await (await import("@/lib/execution-engines/codex-engine")).getCodexRuntime(id);
    if (isExtensionUiQuery) {
      await runtime.send({ type: "get_state" });
      return NextResponse.json({
        running: runtime.isStreaming,
        runtimeAlive: runtime.isAlive(),
        pendingExtensionUiRequests: runtime.pendingRequests?.() ?? [],
      });
    }
    const state = await runtime.send({ type: "get_state" });
    return Response.json({ running: runtime.isStreaming, runtimeAlive: runtime.isAlive(), state });
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "codex_safety_paused") {
        return NextResponse.json({ error: error.message, code: "codex_safety_paused", dispatched: false, retryable: false }, { status: 409 });
      }
      throw error;
    }
  }
  try {
    const rpc = getRpcSession(id);
    if (isExtensionUiQuery) {
      if (rpc?.isAlive()) {
        return NextResponse.json({
          running: rpc.isRunning(),
          runtimeAlive: true,
          pendingExtensionUiRequests: rpc.getPendingExtensionUiRequests(),
        });
      }
      if (!await resolveSessionPath(id)) {
        return NextResponse.json({ error: "Session not found" }, { status: 404 });
      }
      return NextResponse.json({
        running: false,
        runtimeAlive: false,
        pendingExtensionUiRequests: [],
      });
    }

    if (rpc?.isAlive()) {
      const state = await rpc.send({ type: "get_state" });
      return NextResponse.json({ running: rpc.isRunning(), runtimeAlive: true, state });
    }

    if (!await resolveSessionPath(id)) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }
    return NextResponse.json({ running: false, runtimeAlive: false });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
