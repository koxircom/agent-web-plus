import { NextResponse } from "next/server";
import { readSessionAddonUpdates } from "@/lib/session-addon-updates";
import { readOdooAddonVersionSnapshots } from "@/lib/session-addon-versions";
import { resolveAddonLatestSources } from "@/lib/session-addon-sources";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const data = await readSessionAddonUpdates();
    const [{ production, test }, sources] = await Promise.all([
      readOdooAddonVersionSnapshots(),
      resolveAddonLatestSources(data.latestByAddon),
    ]);
    return NextResponse.json({
      ...data,
      latestVersions: production.versions,
      latestVersionsCheckedAt: production.checkedAt,
      testVersions: test.versions,
      testVersionsCheckedAt: test.checkedAt,
      latestSources: sources,
    });
  } catch {
    return NextResponse.json(
      { error: "获取插件更新状态失败 / Failed to read session addon updates" },
      { status: 500 }
    );
  }
}
