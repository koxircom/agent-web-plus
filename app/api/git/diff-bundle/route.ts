import { NextRequest, NextResponse } from "next/server";
import { resolve } from "node:path";
import { getGitDiffBundle } from "@/lib/git-delivery";
import type { GitDiffBundleScope } from "@/lib/git-delivery-logic";
import { getAllowedFileRootsForRequest, isExistingFilePathAllowed, isFilePathAllowed } from "@/lib/file-access";
import { isApiRequestAllowed } from "@/lib/request-security";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  if (!isApiRequestAllowed(req)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const rawCwd = req.nextUrl.searchParams.get("cwd")?.trim() || "";
  if (!rawCwd) {
    return NextResponse.json({ error: "Missing cwd parameter" }, { status: 400 });
  }
  const rawScope = req.nextUrl.searchParams.get("scope")?.trim() || "working";
  const scope: GitDiffBundleScope = rawScope === "branch" ? "branch" : "working";

  const cwd = resolve(rawCwd);
  const allowedRoots = await getAllowedFileRootsForRequest(req);
  if (!isFilePathAllowed(cwd, allowedRoots) || !isExistingFilePathAllowed(cwd, allowedRoots)) {
    return NextResponse.json({ error: "Access denied" }, { status: 403 });
  }

  try {
    const bundle = await getGitDiffBundle(cwd, scope);
    return NextResponse.json({ bundle });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to collect git diff bundle" },
      { status: 500 },
    );
  }
}
