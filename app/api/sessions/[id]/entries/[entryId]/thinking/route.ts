import { decodeCodexSessionId } from "@/lib/codex-connection-session-id";
import { NextResponse } from "next/server";
import { isAcpSessionId } from "@/lib/execution-engines/acp-session-id";
import { getSessionEntries, resolveSessionPath } from "@/lib/session-reader";
import { authorizeRequestSessionAccess } from "@/lib/web-session-access";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string; entryId: string }> },
) {
  const { id, entryId } = await params;
  if ((await authorizeRequestSessionAccess(req, id)).denied) {
    return NextResponse.json({ error: "Access denied" }, { status: 403 });
  }
  if (id === "codex" || id.startsWith("codex:")) {
    try { decodeCodexSessionId(id); }
    catch { return NextResponse.json({ error: "Codex 会话标识格式不正确" }, { status: 400 }); }
    return NextResponse.json({ error: "此 Codex 会话入口尚不支持该操作" }, { status: 501 });
  }
  const blockIndexParam = new URL(req.url).searchParams.get("blockIndex");
  const blockIndex = blockIndexParam === null ? Number.NaN : Number(blockIndexParam);
  if (!Number.isSafeInteger(blockIndex) || blockIndex < 0) {
    return NextResponse.json({ error: "Valid blockIndex is required" }, { status: 400 });
  }

  try {
    if (isAcpSessionId(id)) {
      const { getAcpRuntime } = await import("@/lib/execution-engines/acp-engine");
      const runtime = await getAcpRuntime(id);
      const idxMatch = /^acp-(\d+)$/.exec(entryId);
      const idx = idxMatch ? Number(idxMatch[1]) : -1;
      const messages = runtime.getMessages();
      const msg = idx >= 0 && idx < messages.length ? messages[idx] : undefined;
      if (!msg || msg.role !== "assistant") {
        return NextResponse.json({ error: "Assistant message not found" }, { status: 404 });
      }
      const block = msg.content[blockIndex];
      if (!block || block.type !== "thinking") {
        return NextResponse.json({ error: "Thinking block not found" }, { status: 404 });
      }
      return NextResponse.json({ thinking: block.thinking });
    }
    const filePath = await resolveSessionPath(id);
    if (!filePath) return NextResponse.json({ error: "Session not found" }, { status: 404 });

    // SessionManager-backed parsing preserves the SDK's malformed-line tolerance.
    const entry = getSessionEntries(filePath).find((candidate) => candidate.id === entryId);
    if (!entry || entry.type !== "message" || entry.message.role !== "assistant") {
      return NextResponse.json({ error: "Assistant message not found" }, { status: 404 });
    }

    const block = entry.message.content[blockIndex];
    if (!block || block.type !== "thinking") {
      return NextResponse.json({ error: "Thinking block not found" }, { status: 404 });
    }

    return NextResponse.json({ thinking: block.thinking });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
