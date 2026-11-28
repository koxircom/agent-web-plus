import { decodeCodexSessionId } from "@/lib/codex-connection-session-id";
import { codexBridgeRequest } from "@/lib/execution-engines/codex-bridge-client";
import { codexImagePath } from "@/lib/execution-engines/codex-image-path";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const url = new URL(request.url);
  const thread = url.searchParams.get("thread");
  let nativeThread = thread, connectionId: string | undefined;
  if (thread?.startsWith("codex:")) {
    try {
      const decoded = decodeCodexSessionId(thread);
      nativeThread = decoded.threadId;
      if (decoded.connectionId !== "legacy") connectionId = decoded.connectionId;
    } catch {
      return Response.json({ error: "图片会话来源不正确" }, { status: 400 });
    }
  }
  const path = codexImagePath(nativeThread, url.searchParams.get("upload"), url.searchParams.get("desktop"), url.searchParams.get("inline"));
  if (!path) return Response.json({ error: "图片标识不正确" }, { status: 400 });
  try {
    const result = await codexBridgeRequest(path, undefined, connectionId ? { connectionId } : undefined);
    return new Response(result.body, { headers: {
      "Content-Type": result.headers.get("Content-Type") || "application/octet-stream",
      "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
    } });
  } catch (error) { return Response.json({ error: (error as Error).message }, { status: 502 }); }
}
