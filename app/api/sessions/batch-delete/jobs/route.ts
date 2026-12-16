import { decodeCodexSessionId } from "@/lib/codex-connection-session-id";
import { decodeAcpSessionId } from "@/lib/execution-engines/acp-session-id";
import { NextResponse } from "next/server";
import { DeleteJobError, deleteJobErrorStatus, getSessionDeleteJobs, validateDeleteJob } from "@/lib/session-delete-jobs";
import { canUserAccessBatchDeleteJob, canUserAccessSession, recordBatchDeleteJobOwner } from "@/lib/web-session-access";
import { resolveRequestWebUser } from "@/lib/web-users";

export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try { body = await req.json(); }
  catch { return NextResponse.json({ error: "无效的删除任务请求", accepted: false }, { status: 400 }); }
  try {
    if (!body || typeof body !== "object") throw new DeleteJobError("无效的删除任务请求");
    validateDeleteJob(body.id, body.ids);
    const user = resolveRequestWebUser(req);
    if (Array.isArray(body.ids)) {
      for (const id of body.ids) {
        if (typeof id === "string" && user && user.role === "member" && !(await canUserAccessSession(id, user))) {
          return NextResponse.json({ error: "无权删除他人的会话", accepted: false }, { status: 403 });
        }
        if (typeof id === "string" && (id === "acp" || id.startsWith("acp:"))) {
          try { decodeAcpSessionId(id); }
          catch { return NextResponse.json({ error: "Antigravity ACP 会话标识格式不正确", accepted: false }, { status: 400 }); }
          continue;
        }
        if (typeof id !== "string" || (id !== "codex" && !id.startsWith("codex:"))) continue;
        try { decodeCodexSessionId(id); }
        catch { return NextResponse.json({ error: "Codex 会话标识格式不正确", accepted: false }, { status: 400 }); }
      }
    }
    const data = getSessionDeleteJobs().create(body.id as string, body.ids);
    if (user && !user.isLegacyAdmin && typeof data.id === "string") {
      recordBatchDeleteJobOwner(data.id, user.username);
    }
    return NextResponse.json(data, { status: 202, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const status = deleteJobErrorStatus(error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "删除任务创建结果待核对",
      ...([400, 409].includes(status) ? { accepted: false } : {}) }, { status });
  }
}
export async function GET(req: Request) {
  try {
    const user = resolveRequestWebUser(req);
    const jobs = getSessionDeleteJobs().list();
    const visibleJobs = user && user.role === "member"
      ? jobs.filter((job) => canUserAccessBatchDeleteJob(String(job.id ?? ""), user))
      : jobs;
    return NextResponse.json({ jobs: visibleJobs }, { headers: { "Cache-Control": "no-store" } });
  }
  catch { return NextResponse.json({ error: "删除任务状态暂时无法核对" }, { status: 503 }); }
}
