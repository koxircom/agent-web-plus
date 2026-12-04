import { NextResponse } from "next/server";
import { handleFeishuCallbackRequest } from "@/lib/feishu-callback-handler";

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<NextResponse> {
  return handleFeishuCallbackRequest(req);
}
