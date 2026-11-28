import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/** The running server's build version, independent of upstream release checks. */
export function GET() {
  return NextResponse.json(
    { version: process.env.NEXT_PUBLIC_APP_VERSION ?? "0.0.0" },
    { headers: { "Cache-Control": "no-store" } },
  );
}
