import { NextResponse } from "next/server";
import type { DurableVersionStatus } from "@/lib/api-types";
import { getDurableUpdateStatus } from "@/lib/durable-update";
import { isApiRequestAllowed } from "@/lib/request-security";
import { getRuntimeUpgradeProgress, inspectAwpRuntimeLayout, startRuntimePackageUpgrade } from "@/lib/runtime-self-updater";
import { resolveRequestWebUser } from "@/lib/web-users";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const webUser = resolveRequestWebUser(request);
  const canManage = !webUser || webUser.role === "admin";
  const { searchParams } = new URL(request.url);
  const cachedOnly = searchParams.get("cachedOnly") === "1" || searchParams.get("cachedOnly") === "true";
  const force = searchParams.get("force") === "1" || searchParams.get("force") === "true";

  const status = await getDurableUpdateStatus({ cachedOnly, force });
  const layout = inspectAwpRuntimeLayout();
  return NextResponse.json(
    {
      ...status,
      installMode: layout.installMode,
      canUpgrade: layout.sdkCanUpgrade,
      upgradeBlockedReason: layout.sdkUpgradeBlockedReason,
      canManage,
      upgradeProgress: getRuntimeUpgradeProgress("durable"),
    } satisfies DurableVersionStatus,
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(request: Request) {
  if (!isApiRequestAllowed(request)) {
    return NextResponse.json({ error: "请求来源不受信任" }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }
  const webUser = resolveRequestWebUser(request);
  if (webUser?.role === "member") {
    return NextResponse.json({ error: "仅管理员可升级 Pi Durable 核心" }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }
  try {
    const progress = startRuntimePackageUpgrade("durable");
    return NextResponse.json({ started: true, upgradeProgress: progress }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const status = error && typeof error === "object" && "status" in error
      ? Number((error as { status?: unknown }).status)
      : 502;
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Pi Durable 核心升级失败" },
      { status: status >= 400 && status <= 599 ? status : 502, headers: { "Cache-Control": "no-store" } },
    );
  }
}
