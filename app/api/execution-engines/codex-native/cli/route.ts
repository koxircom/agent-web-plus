import { getCodexCliReleaseStatus, startCodexCliInstallJob } from "@/lib/execution-engines/codex-cli-updater";
import { isApiRequestAllowed } from "@/lib/request-security";
import { resolveRequestWebUser } from "@/lib/web-users";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!isApiRequestAllowed(request)) {
    return Response.json({ error: "请求来源不受信任" }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }
  const webUser = resolveRequestWebUser(request);
  const canManage = !webUser || webUser.role === "admin";
  const { searchParams } = new URL(request.url);
  const localOnly = searchParams.get("localOnly") === "1" || searchParams.get("localOnly") === "true";
  const force = searchParams.get("force") === "1" || searchParams.get("force") === "true";
  const status = await getCodexCliReleaseStatus({ localOnly, force });
  return Response.json(
    { ...status, canManage },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(request: Request) {
  if (!isApiRequestAllowed(request)) {
    return Response.json({ error: "请求来源不受信任" }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }
  const webUser = resolveRequestWebUser(request);
  if (webUser?.role === "member") {
    return Response.json({ error: "仅管理员可安装或更新内置 Codex CLI" }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }
  try {
    const job = await startCodexCliInstallJob();
    return Response.json(
      { ...job.status, canManage: true },
      { status: job.accepted ? 202 : 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const status = error && typeof error === "object" && "status" in error
      ? Number((error as { status?: unknown }).status)
      : 502;
    return Response.json(
      { error: error instanceof Error ? error.message : "安装或更新内置 Codex CLI 失败" },
      { status: status >= 400 && status <= 599 ? status : 502, headers: { "Cache-Control": "no-store" } },
    );
  }
}
