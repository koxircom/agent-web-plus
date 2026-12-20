import { NextResponse } from "next/server";
import { isApiRequestAllowed } from "@/lib/request-security";
import { isAnyAuthEnabled, resolveRequestWebUser } from "@/lib/web-users";
import { getWorkbuddyModelLocks } from "@/lib/workbuddy-model-locks";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!isApiRequestAllowed(req)) {
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  }
  if (isAnyAuthEnabled(process.env.PI_WEB_PASSWORD) && !resolveRequestWebUser(req)) {
    return NextResponse.json(
      { error: "Unauthorized" },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }
  const forceRefresh = new URL(req.url).searchParams.get("refresh") === "1";
  const snapshot = await getWorkbuddyModelLocks({ forceRefresh });
  return NextResponse.json(
    {
      ok: true,
      fetchedAt: snapshot.fetchedAt,
      source: "workbuddy2api",
      configured: snapshot.configured,
      locks: snapshot.locks,
      ...(snapshot.status === "error" ? { degraded: true } : {}),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
