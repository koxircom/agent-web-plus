import { isAcpSessionId } from "@/lib/execution-engines/acp-session-id";
import { isCodexSessionId } from "@/lib/execution-engine-settings";
import { fetchCodexSubagents } from "@/lib/execution-engines/codex-subagents";
import { authorizeRequestSessionAccess } from "@/lib/web-session-access";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  if ((await authorizeRequestSessionAccess(req, id)).denied) {
    return Response.json({ error: "Access denied" }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }
  const url = new URL(req.url);
  const agentId = url.searchParams.get("id");
  if (isAcpSessionId(id)) {
    try {
      const { getAcpSubagents } = await import("@/lib/execution-engines/acp-engine");
      const result = await getAcpSubagents(id, agentId);
      return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
    } catch (error) {
      const status = error && typeof error === "object" && "status" in error ? Number(error.status) : 502;
      const message = error instanceof Error ? error.message : "子智能体记录暂时无法读取，请稍后重试";
      return Response.json(
        { error: message },
        { status: status >= 400 && status <= 599 ? status : 502, headers: { "Cache-Control": "no-store" } },
      );
    }
  }
  if (!isCodexSessionId(id)) {
    return Response.json(
      { error: "当前会话不支持 Codex 原生子智能体" },
      { status: 404, headers: { "Cache-Control": "no-store" } }
    );
  }

  try {
    const result = await fetchCodexSubagents(id, agentId, req.signal);
    return Response.json(result, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    const status =
      error && typeof error === "object" && "status" in error
        ? Number(error.status)
        : 502;
    const message =
      error instanceof Error ? error.message : "子智能体记录暂时无法读取，请稍后重试";
    return Response.json(
      { error: message },
      {
        status: status >= 400 && status <= 599 ? status : 502,
        headers: { "Cache-Control": "no-store" },
      }
    );
  }
}

export async function POST() {
  return Response.json(
    { error: "子智能体面板仅支持只读查看" },
    { status: 405, headers: { Allow: "GET", "Cache-Control": "no-store" } }
  );
}

export async function PUT() {
  return Response.json(
    { error: "子智能体面板仅支持只读查看" },
    { status: 405, headers: { Allow: "GET", "Cache-Control": "no-store" } }
  );
}

export async function DELETE() {
  return Response.json(
    { error: "子智能体面板仅支持只读查看" },
    { status: 405, headers: { Allow: "GET", "Cache-Control": "no-store" } }
  );
}
