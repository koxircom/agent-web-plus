import { NextResponse } from "next/server";
import { getCodexSyntheticDeleteCapability } from "@/lib/execution-engines/codex-engine";
import { isSyntheticDeleteFixtureId } from "@/lib/codex-synthetic-delete-client";
import { authorizeRequestSessionAccess } from "@/lib/web-session-access";
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if ((await authorizeRequestSessionAccess(req, id)).denied) {
    return NextResponse.json({ allowed: false, sessionId: id, error: "Access denied" }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }
  const headers = { "Cache-Control": "no-store" };
  if (!isSyntheticDeleteFixtureId(id)) return NextResponse.json({ allowed: false, sessionId: id }, { headers });
  try { return NextResponse.json(await getCodexSyntheticDeleteCapability(id), { headers }); }
  catch { return NextResponse.json({ allowed: false, sessionId: id }, { status: 503, headers }); }
}
