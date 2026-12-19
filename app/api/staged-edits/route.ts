import { NextRequest, NextResponse } from "next/server";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import {
  acceptStagedEdit,
  getStagedEditProposal,
  listPendingStagedEdits,
  rejectStagedEdit,
} from "@/lib/staged-edit-store";
import { authorizeRequestSessionAccess, canUserAccessSession } from "@/lib/web-session-access";
import { resolveEffectiveUserPermissionsForUser, resolveRequestWebUser } from "@/lib/web-users";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  if (!isApiRequestAllowed(request)) {
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  }
  const sessionId = request.nextUrl.searchParams.get("sessionId")?.trim() || undefined;
  if (sessionId) {
    const auth = await authorizeRequestSessionAccess(request, sessionId);
    if (auth.denied) {
      return NextResponse.json({ error: "无权查看该会话的暂存变更" }, { status: 403 });
    }
  }
  const proposals = listPendingStagedEdits(sessionId);
  if (!sessionId) {
    const webUser = resolveRequestWebUser(request);
    if (webUser?.role === "member") {
      const visible = [];
      for (const proposal of proposals) {
        if (await canUserAccessSession(proposal.sessionId, webUser, proposal.cwd)) {
          visible.push(proposal);
        }
      }
      return NextResponse.json({ proposals: visible });
    }
  }
  return NextResponse.json({ proposals });
}

export async function POST(request: Request) {
  if (!isApiRequestAllowed(request)) {
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  }
  if (!hasJsonContentType(request)) {
    return NextResponse.json({ error: "Content-Type must be application/json" }, { status: 415 });
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Expected JSON object" }, { status: 400 });
  }
  const { id, action, reason } = body as { id?: unknown; action?: unknown; reason?: unknown };
  if (typeof id !== "string" || !id.trim()) {
    return NextResponse.json({ error: "id is required" }, { status: 400 });
  }
  if (action !== "accept" && action !== "reject") {
    return NextResponse.json({ error: "action must be 'accept' or 'reject'" }, { status: 400 });
  }

  const proposal = getStagedEditProposal(id.trim());
  if (!proposal) {
    return NextResponse.json({ error: "未找到对应的暂存变更单" }, { status: 404 });
  }

  const auth = await authorizeRequestSessionAccess(request, proposal.sessionId, proposal.cwd);
  if (auth.denied) {
    return NextResponse.json({ error: "无权操作该会话的暂存变更" }, { status: 403 });
  }
  if (action === "accept" && auth.user?.role === "member") {
    const effective = resolveEffectiveUserPermissionsForUser(auth.user);
    if (!effective.permissions.allowFileWrite || !effective.permissions.allowWriteTools) {
      return NextResponse.json({ error: "当前账号无权应用文件修改" }, { status: 403 });
    }
  }

  try {
    const resolution = action === "accept"
      ? await acceptStagedEdit(proposal.id)
      : rejectStagedEdit(
          proposal.id,
          typeof reason === "string" && reason.trim() ? reason.trim().slice(0, 300) : undefined,
        );
    const status = resolution.status === "conflict" ? 409 : 200;
    return NextResponse.json(resolution, { status });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}
