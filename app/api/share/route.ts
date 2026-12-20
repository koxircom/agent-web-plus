import { NextResponse } from "next/server";
import { isAcpSessionId } from "@/lib/execution-engines/acp-session-id";
import { getRpcSession } from "@/lib/rpc-manager";
import { openSessionManager, resolveSessionPath } from "@/lib/session-reader";
import {
  createSessionShare,
  isValidShareExpiryOption,
  listSessionShares,
  toShareSummary,
  type ShareExpiryOption,
} from "@/lib/session-share-store";
import type { SessionEntry } from "@/lib/types";
import { authorizeRequestSessionAccess } from "@/lib/web-session-access";
import { isAnyAuthEnabled, resolveRequestWebUser } from "@/lib/web-users";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isCodexSessionId(id: string): boolean {
  return id === "codex" || id.startsWith("codex:");
}

function deriveFallbackTitle(entries: readonly SessionEntry[], sessionId: string): string {
  for (const entry of entries) {
    if (entry.type !== "message" || entry.message.role !== "user") continue;
    const content = entry.message.content;
    const text = typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content
            .filter((b): b is { type: "text"; text: string } => Boolean(b) && b.type === "text" && typeof b.text === "string")
            .map((b) => b.text)
            .join(" ")
        : "";
    const firstLine = text.trim().split(/\r?\n/)[0]?.trim();
    if (firstLine) {
      return firstLine.length > 60 ? `${firstLine.slice(0, 60)}…` : firstLine;
    }
  }
  return sessionId;
}

export async function GET(req: Request) {
  try {
    const authEnabled = isAnyAuthEnabled(process.env.PI_WEB_PASSWORD);
    const webUser = resolveRequestWebUser(req);
    if (authEnabled && !webUser) {
      return NextResponse.json({ error: "Authentication required" }, { status: 401, headers: { "Cache-Control": "no-store" } });
    }

    const sessionId = new URL(req.url).searchParams.get("sessionId")?.trim() || undefined;
    if (sessionId && (await authorizeRequestSessionAccess(req, sessionId)).denied) {
      return NextResponse.json({ error: "Access denied" }, { status: 403, headers: { "Cache-Control": "no-store" } });
    }

    const shares = listSessionShares({
      ...(sessionId ? { sessionId } : {}),
      ...(webUser?.role === "member" ? { createdBy: webUser.username } : {}),
    });

    return NextResponse.json(
      { ok: true, shares },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "读取分享链接列表失败" },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export async function POST(req: Request) {
  try {
    const authEnabled = isAnyAuthEnabled(process.env.PI_WEB_PASSWORD);
    const webUser = resolveRequestWebUser(req);
    if (authEnabled && !webUser) {
      return NextResponse.json({ error: "Authentication required" }, { status: 401, headers: { "Cache-Control": "no-store" } });
    }

    let body: { sessionId?: unknown; expiresIn?: unknown; title?: unknown };
    try {
      const parsed = await req.json() as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return NextResponse.json({ error: "请求体必须是 JSON 对象" }, { status: 400, headers: { "Cache-Control": "no-store" } });
      }
      body = parsed as { sessionId?: unknown; expiresIn?: unknown; title?: unknown };
    } catch {
      return NextResponse.json({ error: "请求 JSON 格式无效" }, { status: 400, headers: { "Cache-Control": "no-store" } });
    }

    const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
    if (!sessionId) {
      return NextResponse.json({ error: "sessionId 不能为空" }, { status: 400, headers: { "Cache-Control": "no-store" } });
    }
    if ((await authorizeRequestSessionAccess(req, sessionId)).denied) {
      return NextResponse.json({ error: "Access denied" }, { status: 403, headers: { "Cache-Control": "no-store" } });
    }
    if (isCodexSessionId(sessionId)) {
      return NextResponse.json({ error: "Codex 会话暂不支持只读分享" }, { status: 501, headers: { "Cache-Control": "no-store" } });
    }

    let expiresIn: ShareExpiryOption = "7d";
    if (body.expiresIn !== undefined) {
      if (!isValidShareExpiryOption(body.expiresIn)) {
        return NextResponse.json({ error: "expiresIn 仅支持 24h / 7d / never" }, { status: 400, headers: { "Cache-Control": "no-store" } });
      }
      expiresIn = body.expiresIn;
    }

    const rpc = getRpcSession(sessionId);
    const liveRpc = rpc?.isAlive() ? rpc : undefined;
    let entries: SessionEntry[];
    let leafId: string | null;
    let cwd: string;
    let sessionName: string | undefined;

    if (isAcpSessionId(sessionId)) {
      const { readAcpSession } = await import("@/lib/execution-engines/acp-engine");
      const acpData = await readAcpSession(sessionId);
      if (!acpData.context || !acpData.header) {
        return NextResponse.json({ error: "Session not found" }, { status: 404, headers: { "Cache-Control": "no-store" } });
      }
      const baseIds = acpData.context.entryIds;
      entries = acpData.context.messages.map((message, i) => ({
        type: "message",
        id: baseIds[i] ?? `acp-${i}`,
        parentId: i === 0 ? null : (baseIds[i - 1] ?? `acp-${i - 1}`),
        timestamp: new Date((message as { timestamp?: number }).timestamp || Date.now()).toISOString(),
        message,
      })) as unknown as SessionEntry[];
      leafId = entries.length > 0 ? entries[entries.length - 1]!.id : null;
      cwd = acpData.header.cwd ?? "";
      sessionName = acpData.sessionName;
    } else if (liveRpc) {
      const sm = liveRpc.inner.sessionManager;
      entries = sm.getEntries() as unknown as SessionEntry[];
      leafId = sm.getLeafId();
      cwd = liveRpc.cwd || sm.getCwd() || "";
      sessionName = sm.getSessionName();
    } else {
      const filePath = await resolveSessionPath(sessionId);
      if (!filePath) {
        return NextResponse.json({ error: "Session not found" }, { status: 404, headers: { "Cache-Control": "no-store" } });
      }
      const sm = openSessionManager(filePath);
      entries = sm.getEntries() as unknown as SessionEntry[];
      leafId = sm.getLeafId();
      cwd = sm.getHeader()?.cwd ?? "";
      sessionName = sm.getSessionName();
    }

    const requestedTitle = typeof body.title === "string" ? body.title.trim() : "";
    const title = requestedTitle || sessionName?.trim() || deriveFallbackTitle(entries, sessionId);

    const snapshot = createSessionShare({
      sessionId,
      title,
      cwd,
      entries,
      leafId,
      expiresIn,
      createdBy: webUser?.username ?? null,
    });

    return NextResponse.json(
      {
        ok: true,
        share: toShareSummary(snapshot),
        urlPath: `/share/${snapshot.token}`,
      },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "创建只读分享链接失败" },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
