import { NextResponse } from "next/server";
import { getCodexSyntheticDeleteCapability } from "@/lib/execution-engines/codex-engine";
import { isSyntheticDeleteFixtureId } from "@/lib/codex-synthetic-delete-client";
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const headers = { "Cache-Control": "no-store" };
  if (!isSyntheticDeleteFixtureId(id)) return NextResponse.json({ allowed: false, sessionId: id }, { headers });
  try { return NextResponse.json(await getCodexSyntheticDeleteCapability(id), { headers }); }
  catch { return NextResponse.json({ allowed: false, sessionId: id }, { status: 503, headers }); }
}
