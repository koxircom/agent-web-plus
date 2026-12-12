import { NextResponse } from "next/server";
import {
  isValidShareToken,
  readSessionShare,
  revokeSessionShare,
} from "@/lib/session-share-store";
import { isAnyAuthEnabled, resolveRequestWebUser } from "@/lib/web-users";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  try {
    const { token } = await params;
    if (!isValidShareToken(token)) {
      return NextResponse.json(
        { error: "分享链接不存在、已过期或已撤销" },
        { status: 404, headers: { "Cache-Control": "private, no-store" } },
      );
    }

    const snapshot = readSessionShare(token);
    if (!snapshot) {
      return NextResponse.json(
        { error: "分享链接不存在、已过期或已撤销" },
        { status: 404, headers: { "Cache-Control": "private, no-store" } },
      );
    }

    return NextResponse.json(
      { ok: true, share: snapshot },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "读取分享快照失败" },
      { status: 500, headers: { "Cache-Control": "private, no-store" } },
    );
  }
}

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  try {
    const authEnabled = isAnyAuthEnabled(process.env.PI_WEB_PASSWORD);
    const webUser = resolveRequestWebUser(req);
    if (authEnabled && !webUser) {
      return NextResponse.json(
        { error: "Authentication required" },
        { status: 401, headers: { "Cache-Control": "no-store" } },
      );
    }

    const { token } = await params;
    if (!isValidShareToken(token)) {
      return NextResponse.json(
        { error: "分享链接不存在" },
        { status: 404, headers: { "Cache-Control": "no-store" } },
      );
    }

    const existing = readSessionShare(token, { includeInactive: true });
    if (!existing) {
      return NextResponse.json(
        { error: "分享链接不存在" },
        { status: 404, headers: { "Cache-Control": "no-store" } },
      );
    }

    if (webUser?.role === "member" && existing.createdBy !== webUser.username) {
      return NextResponse.json(
        { error: "仅创建者或管理员可撤销此分享链接" },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
    }

    revokeSessionShare(token);
    return NextResponse.json(
      { ok: true, token, revoked: true },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "撤销分享链接失败" },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
