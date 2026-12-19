import { parseCodexUsageScope, ScopedUsageError } from "@/lib/usage-ledger-scoped";
import type { UsageLedgerMode } from "@/lib/usage-ledger-service";
import { readUsageLedgerResponse } from "@/lib/usage-ledger-worker";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function modeForError(error: unknown): UsageLedgerMode {
  const markedMode = (error as { mode?: unknown } | null)?.mode;
  if (markedMode === "legacy-central" || markedMode === "native-local") return markedMode;
  return process.env.PI_USAGE_DATA_DIR?.trim() ? "legacy-central" : "native-local";
}

function responseHeaders(mode: UsageLedgerMode) {
  return {
    "Cache-Control": "no-store",
    "X-Pi-Usage-Mode": mode,
    "Vary": "Accept-Encoding",
  };
}

async function respond(refresh = false, request?: Request) {
  try {
    const scopedConnection = request ? parseCodexUsageScope(request.url) : null;
    if (scopedConnection) {
      return Response.json({ error: "Codex 统计已停用，请使用官方账号统计", code: "CODEX_USAGE_DISABLED" }, { status: 410, headers: { "Cache-Control": "no-store" } });
    }
    const { body, mode, status } = await readUsageLedgerResponse(refresh);
    // Worker thread already merges pricing + acpUsage + engineStatus.acp before
    // encoding once, avoiding multi-MB JSON re-parse/re-stringify on the event loop.
    // The HTTP server owns content encoding; precompressed bodies would be
    // transformed again by Next and cannot be decoded by browsers.
    return new Response(body, { status, headers: { ...responseHeaders(mode), "Content-Type": "application/json" } });
  } catch (error) {
    console.error("[usage-ledger] Snapshot request failed:", error);
    const mode = modeForError(error);
    const status = error instanceof ScopedUsageError ? error.status : 503;
    return Response.json(
      { error: "未能获取到有效的账本快照数据" },
      { status, headers: responseHeaders(mode) },
    );
  }
}

/** Read the validated central snapshot, or create the native instance snapshot once when absent. */
export async function GET(request: Request) {
  return respond(false, request);
}

/** Native mode explicitly regenerates; central mode leaves its existing aggregator untouched. */
export async function POST(request: Request) {
  return respond(true, request);
}
