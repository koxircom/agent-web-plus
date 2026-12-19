import { getUsagePricing, invalidateUsagePricingCache } from "@/lib/usage-pricing";
import { ensureHalfMonthlyPricingScheduler, syncModelPricingCatalog } from "@/lib/model-pricing-sync";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request) {
  try {
    ensureHalfMonthlyPricingScheduler();
    const url = typeof (req as Request | undefined)?.url === "string" ? req.url : "";
    const refresh = url ? new URL(url).searchParams.get("refresh") === "1" : false;
    if (refresh) {
      await syncModelPricingCatalog({ force: true });
      invalidateUsagePricingCache();
    }
    const pricing = await getUsagePricing();
    return Response.json(pricing, {
      headers: {
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("[usage-pricing] Failed to fetch pricing snapshot:", error);
    return Response.json(
      { error: "未能获取到有效的价格目录数据" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export async function POST() {
  try {
    const syncResult = await syncModelPricingCatalog({ force: true });
    invalidateUsagePricingCache();
    const pricing = await getUsagePricing();
    return Response.json({ ...pricing, syncResult }, {
      headers: {
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("[usage-pricing] Failed to sync pricing catalog:", error);
    return Response.json(
      { error: "刷新模型价格目录失败" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
