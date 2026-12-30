import { CodexBridgeError } from "@/lib/execution-engines/codex-bridge-client";
import { withConnectionDiagnostics } from "@/lib/connection-diagnostics-server";
import type { BrowserTabAppearance } from "@/lib/browser-tab-appearance";
import { readAgentWebSettings, normalizeBrowserTabTitle } from "@/lib/browser-tab-title";
import { readExecutionEngineSettings } from "@/lib/execution-engine-settings";
import { NextResponse } from "next/server";
import { beginTrackedHttpRequest } from "@/lib/runtime-telemetry";
import { getSessionListVersion } from "@/lib/session-reader";
import { filterRunningStatusPayloadForUser } from "@/lib/web-session-access";
import { resolveRequestWebUser } from "@/lib/web-users";
import {
  getLocalMemoryMaintenanceSnapshot,
  getCompletionNotificationSuppressedRpcSessionIds,
  getRpcProjectStatusSnapshot,
  getRpcWaitingSessionsSnapshot,
} from "@/lib/rpc-manager";

export const dynamic = "force-dynamic";

// GET /api/agent/running - Lightweight snapshot for visible-tab polling.
async function handleGet(request: Request) {
  const params = new URL(request.url).searchParams;
  const requestedEngine = params.get("engine");
  if (params.get("scope") === "local-memory") {
    if (requestedEngine !== "pi" || params.has("connectionId")) return Response.json({error:"local-memory scope requires pi without connectionId"},{status:400});
    return Response.json(getLocalMemoryMaintenanceSnapshot(),{headers:{"Cache-Control":"no-store"}});
  }
  const rawConnectionId = params.get("connectionId");
  if (rawConnectionId !== null && !rawConnectionId.trim()) return NextResponse.json({ error: "connectionId 无效" }, { status: 400 });
  const connectionId = rawConnectionId || undefined;
  if (connectionId && (requestedEngine === "pi" || requestedEngine === "acp")) {
    return NextResponse.json({ error: "connectionId 仅支持 Codex" }, { status: 400 });
  }
  const engine = connectionId ? "codex" : requestedEngine === "pi" || requestedEngine === "codex" || requestedEngine === "acp" ? requestedEngine : (await readExecutionEngineSettings()).defaultEngine;
  // Shared transport, independent errors: malformed title settings must not
  // turn a healthy task-status response into an outage.
  let titleFields: { browserTitle?: { version: number; revision: number; title: string; customTitle: string; appearance?: BrowserTabAppearance | null }; browserTitleError?: string };
  try {
    const { settings } = await readAgentWebSettings();
    titleFields = { browserTitle: { version: settings.version, revision: settings.revision, title: settings.title, customTitle: normalizeBrowserTabTitle(settings.title), ...(settings.tabAppearance ? {appearance: settings.tabAppearance} : {}) } };
  } catch {
    titleFields = { browserTitleError: "Failed to read browser title settings" };
  }
  if (engine === "acp") {
    const acpMod = await import("@/lib/execution-engines/acp-engine");
    const rawAcpPayload = {
      ...acpMod.getAcpProjectStatusSnapshot(),
      ...titleFields,
      sessionListVersion: getSessionListVersion(),
      completionNotificationSuppressedSessionIds: [],
    };
    return NextResponse.json(await filterRunningStatusPayloadForUser(rawAcpPayload, resolveRequestWebUser(request)), {
      headers: { "Cache-Control": "no-store" },
    });
  }
  if (engine === "codex") {
    try {
      const status = await (await import("@/lib/execution-engines/codex-engine")).codexRunningStatus(request.signal, connectionId);
      const filtered = await filterRunningStatusPayloadForUser({ ...status, ...titleFields }, resolveRequestWebUser(request));
      return Response.json(filtered, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      if (request.signal.aborted || (error instanceof Error && error.name === "AbortError")) return new Response(null, { status: 204 });
      const status = error instanceof CodexBridgeError && Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 ? error.status : 500;
      return Response.json({ error: error instanceof Error ? error.message : "Codex status unavailable" },
        { status, headers: { "Cache-Control": "no-store" } });
    }
  }
  // Kick off the async Odoo LAN waiting lookup before running the synchronous
  // status snapshot so its network wait overlaps with local sampling.
  const waitingPromise = getRpcWaitingSessionsSnapshot().catch(() => ({
    sessions: {},
    authorityAvailable: false,
  }));
  const piStatusSnapshot = getRpcProjectStatusSnapshot();
  const waitingResult = await waitingPromise;
  const user = resolveRequestWebUser(request);
  const rawPayload = {
    ...piStatusSnapshot,
    ...titleFields,
    sessionListVersion: getSessionListVersion(),
    completionNotificationSuppressedSessionIds: getCompletionNotificationSuppressedRpcSessionIds(),
    collaborationWaitingSessions: waitingResult.sessions,
    collaborationAuthorityAvailable: waitingResult.authorityAvailable,
  };
  const payload = await filterRunningStatusPayloadForUser(rawPayload, user);
  return NextResponse.json(payload, { headers: { "Cache-Control": "no-store" } });
}

export async function GET(request: Request) {
  const endTrack = beginTrackedHttpRequest("GET /api/agent/running");
  try {
    return await withConnectionDiagnostics(request, () => handleGet(request));
  } finally {
    endTrack();
  }
}
