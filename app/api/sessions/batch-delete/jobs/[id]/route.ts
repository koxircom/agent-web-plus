import { NextResponse } from "next/server";
import { deleteJobErrorStatus, getSessionDeleteJobs } from "@/lib/session-delete-jobs";
import { canUserAccessBatchDeleteJob } from "@/lib/web-access-guards";
import { resolveRequestWebUser } from "@/lib/web-users";
export const dynamic = "force-dynamic";
export async function GET(req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const id = (await context.params).id;
    const user = resolveRequestWebUser(req);
    if (user && !canUserAccessBatchDeleteJob(id, user)) {
      return NextResponse.json({ error: "Access denied" }, { status: 403, headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.json(getSessionDeleteJobs().get(id), { headers: { "Cache-Control": "no-store" } });
  }
  catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : "删除任务状态暂时无法核对" }, { status: deleteJobErrorStatus(error, 503) }); }
}
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const id = (await context.params).id;
    const user = resolveRequestWebUser(req);
    if (user && !canUserAccessBatchDeleteJob(id, user)) {
      return NextResponse.json({ error: "Access denied" }, { status: 403, headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.json(getSessionDeleteJobs().cancel(id), { headers: { "Cache-Control": "no-store" } });
  }
  catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : "取消结果暂时无法核对" }, { status: deleteJobErrorStatus(error, 503) }); }
}
