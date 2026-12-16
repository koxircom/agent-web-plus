import { decodeCodexSessionId } from "@/lib/codex-connection-session-id";
import { isAcpSessionId } from "@/lib/execution-engines/acp-session-id";
import { isCodexSessionId } from "@/lib/execution-engine-settings";
import { handleToolResultRequest } from "@/lib/session-tool-result-service";
import { authorizeRequestSessionAccess } from "@/lib/web-session-access";

export async function GET(req: Request, { params }: { params: Promise<{ id: string; entryId: string }> }): Promise<Response> {
  const { id, entryId } = await params;
  if ((await authorizeRequestSessionAccess(req, id)).denied) {
    return Response.json({ error: "Access denied" }, { status: 403 });
  }
  if (isAcpSessionId(id)) {
    try {
      const { getAcpRuntime } = await import("@/lib/execution-engines/acp-engine");
      const runtime = await getAcpRuntime(id);
      const idxMatch = /^acp-(\d+)$/.exec(entryId);
      const idx = idxMatch ? Number(idxMatch[1]) : -1;
      const messages = runtime.getMessages();
      const msg = idx >= 0 && idx < messages.length ? messages[idx] : undefined;
      if (!msg || msg.role !== "toolResult") {
        return Response.json({ error: "Tool result not found" }, { status: 404 });
      }
      const revision = new URL(req.url).searchParams.get("revision") || "acp";
      return Response.json({ entryId, revision, result: msg }, { headers: { "Cache-Control": "private, no-store" } });
    } catch (error) {
      return Response.json({ error: (error as Error).message }, { status: 502 });
    }
  }
  if (isCodexSessionId(id)) {
    const revision = new URL(req.url).searchParams.get("revision") || "";
    if (!/^[0-9a-f]{32}\.[0-9a-f]{24}-[0-9]+$/.test(entryId) || !/^[0-9a-f]{24}$/.test(revision)) return Response.json({ error: "工具详情标识不正确" }, { status: 400 });
    const [epoch, key] = entryId.split(".");
    try {
      const { codexBridgeJson } = await import("@/lib/execution-engines/codex-bridge-client");
      const { rowText } = await import("@/lib/execution-engines/codex-engine");
      const source = decodeCodexSessionId(id);
      const detail = await codexBridgeJson(`/api/sessions/${source.threadId}/detail?${new URLSearchParams({ key: entryId, offset: "0", version: revision })}`,
        undefined, source.connectionId !== "legacy" ? { connectionId: source.connectionId } : undefined);
      if (detail.version !== revision) return Response.json({ error: "工具结果已更新，请刷新会话" }, { status: 409 });
      const text = await rowText(id, epoch, { key, turnId: "", order: 0, version: revision, role: "activity", text: detail.text, truncated: detail.next !== null });
      return Response.json({ entryId, revision, result: { role: "toolResult", toolCallId: key, content: [{ type: "text", text }] } }, { headers: { "Cache-Control": "private, no-store" } });
    } catch (error) { return Response.json({ error: (error as Error).message }, { status: 502 }); }
  }
  return handleToolResultRequest(req, { id, entryId });
}
