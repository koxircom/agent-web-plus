import { NextResponse } from "next/server";
import { getDurableUpdateStatus } from "@/lib/durable-update";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const cachedOnly = searchParams.get("cachedOnly") === "1" || searchParams.get("cachedOnly") === "true";
  const force = searchParams.get("force") === "1" || searchParams.get("force") === "true";

  const status = await getDurableUpdateStatus({ cachedOnly, force });
  return NextResponse.json(status, {
    headers: { "Cache-Control": "no-store" },
  });
}
