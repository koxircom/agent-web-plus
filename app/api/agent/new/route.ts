import { CodexBridgeError } from "@/lib/execution-engines/codex-bridge-client";
import { resolveExecutionEngine } from "@/lib/execution-engine-context";
import { readExecutionEngineSettings } from "@/lib/execution-engine-settings";
import { NextResponse } from "next/server";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { existsSync, mkdirSync, writeFileSync } from "fs";
import { isRemoteAcpSettings, isWindowsDrivePath } from "@/lib/cwd-os";
import { readAcpSettings } from "@/lib/execution-engines/acp-settings";
import { dirname } from "path";
import { randomUUID } from "crypto";
import { allowFileRoot } from "@/lib/file-access";
import { recordSessionOwner } from "@/lib/web-session-owners";
import {
  READ_ONLY_AGENT_TOOLS,
  WRITE_AGENT_TOOLS,
} from "@/lib/web-permissions";
import { authorizeRpcCommand } from "@/lib/rpc/rpc-command-policy";
import { isCwdAllowedForUser, resolveEffectiveUserPermissionsForUser, resolveRequestWebUser } from "@/lib/web-users";
import { cacheSessionPath, invalidateSessionListCache } from "@/lib/session-reader";
import { startRpcSession } from "@/lib/rpc-manager";
import { getPromptReceipt, isPromptCoordinationUncertain, runPromptDelivery, validPromptRequestId } from "@/lib/prompt-delivery";

const THINKING_LEVELS = new Set<ThinkingLevel>(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

function parseThinkingLevel(value: unknown): ThinkingLevel | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string" && THINKING_LEVELS.has(value as ThinkingLevel)) {
    return value as ThinkingLevel;
  }
  throw new Error(`Invalid thinking level: ${String(value)}`);
}
// POST /api/agent/new  body: { cwd: string; type: string; message?: string; ... }
// Spawns a brand-new pi session. Most calls immediately send the first command;
// type:"ensure_session" only creates the runtime so clients can query commands.
// Returns pi's real session id plus the model/thinking state selected at startup.
export async function POST(req: Request) {
  let commandType: string | undefined;
  let promptAccepted = false;
  let promptRequestId: string | undefined;
  let createdSessionId: string | undefined;
  try {
    const body = await req.json() as { cwd?: string; [key: string]: unknown };
    const { cwd, engine: requestedEngine, connectionId, ...command } = body;
    const webUser = resolveRequestWebUser(req);
    const memberEffective = webUser?.role === "member" ? resolveEffectiveUserPermissionsForUser(webUser) : null;
    const authDecision = authorizeRpcCommand(command, {
      role: webUser?.role ?? null,
      effectivePermissions: memberEffective,
      isNewSession: true,
    });
    if (!authDecision.allowed) {
      return NextResponse.json({ error: authDecision.error }, { status: authDecision.status });
    }
    if (webUser?.role === "member") {
      const trimmedCwd = typeof cwd === "string" ? cwd.trim() : "";
      if (!trimmedCwd || !isCwdAllowedForUser(trimmedCwd, webUser)) {
        return NextResponse.json({ error: "当前账号无权在该目录创建会话" }, { status: 403 });
      }
    }
    if (connectionId !== undefined && (typeof connectionId !== "string" || !connectionId.trim() || requestedEngine === "pi" || requestedEngine === "acp")) {
      return NextResponse.json({ error: "Codex connectionId 无效或与 engine 冲突" }, { status: 400 });
    }
    const engine = resolveExecutionEngine(connectionId ? "codex" : requestedEngine, (await readExecutionEngineSettings()).defaultEngine);
    if (engine === "acp") {
      if (connectionId !== undefined) {
        return NextResponse.json({ error: "connectionId 仅支持 Codex" }, { status: 400 });
      }
      const remoteWinCwd = process.platform !== "win32" && typeof cwd === "string" && isWindowsDrivePath(cwd) && isRemoteAcpSettings(await readAcpSettings());
      if (!cwd || typeof cwd !== "string" || (!remoteWinCwd && !existsSync(cwd))) {
        return NextResponse.json({ error: !cwd || typeof cwd !== "string" ? "cwd is required" : `Directory does not exist: ${cwd}` }, { status: 400 });
      }
      const created = await (await import("@/lib/execution-engines/acp-engine")).createAcpSession(cwd, command);
      if (webUser && typeof created.sessionId === "string") recordSessionOwner(created.sessionId, webUser.username);
      if (!remoteWinCwd) allowFileRoot(cwd);
      invalidateSessionListCache();
      return Response.json(created);
    }
    if (engine === "codex") {
      const created = await (await import("@/lib/execution-engines/codex-engine")).createCodexSession(String(cwd || ""), command, connectionId as string | undefined);
      if (webUser && typeof created?.sessionId === "string") recordSessionOwner(created.sessionId, webUser.username);
      return Response.json(created);
    }
    commandType = typeof command.type === "string" ? command.type : undefined;
    if (commandType === "prompt") {
      if (command.requestId !== undefined && !validPromptRequestId(command.requestId)) throw new Error("Invalid prompt request ID");
      promptRequestId = command.requestId as string | undefined ?? randomUUID();
      command.requestId = promptRequestId;
    }

    if (!cwd || typeof cwd !== "string") {
      return NextResponse.json({
        error: "cwd is required",
        ...(commandType === "prompt"
          ? { code: "prompt_rejected", accepted: false }
          : {}),
      }, { status: 400 });
    }
    if (process.platform !== "win32" && isWindowsDrivePath(cwd)) {
      return NextResponse.json({
        error: `当前执行引擎不支持 Windows 路径：${cwd}`,
        ...(commandType === "prompt"
          ? { code: "prompt_rejected", accepted: false }
          : {}),
      }, { status: 400 });
    }
    if (!existsSync(cwd)) {
      return NextResponse.json({
        error: `Directory does not exist: ${cwd}`,
        ...(commandType === "prompt"
          ? { code: "prompt_rejected", accepted: false }
          : {}),
      }, { status: 400 });
    }

    // Use a one-time key so startRpcSession's lock doesn't conflict with real session ids
    const { provider, modelId, toolNames, thinkingLevel, persist, sessionName, ...promptCommand } = command as { provider?: string; modelId?: string; toolNames?: string[]; thinkingLevel?: unknown; persist?: unknown; sessionName?: unknown; [key: string]: unknown };
    if ((provider && !modelId) || (!provider && modelId)) {
      throw new Error("provider and modelId must be provided together");
    }
    const explicitThinkingLevel = parseThinkingLevel(thinkingLevel);

    // Must be unique per request: startRpcSession coalesces concurrent callers
    // that share a key onto one session. Date.now() (ms resolution) collides for
    // requests in the same millisecond, merging two new sessions into one.
    let effectiveToolNames = toolNames;
    if (authDecision.forceReadOnlyTools) {
      effectiveToolNames = Array.isArray(toolNames)
        ? toolNames.filter((name) => !WRITE_AGENT_TOOLS.has(name))
        : [...READ_ONLY_AGENT_TOOLS];
    }

    const tempKey = `__new__${randomUUID()}`;
    const { session, realSessionId } = await startRpcSession(tempKey, "", cwd, {
      ...(effectiveToolNames ? { toolNames: effectiveToolNames } : {}),
      ...(provider && modelId ? { initialModel: { provider, modelId } } : {}),
      ...(explicitThinkingLevel ? { thinkingLevel: explicitThinkingLevel } : {}),
      ...(webUser ? { webUser } : {}),
    });
    createdSessionId = realSessionId;
    if (webUser) recordSessionOwner(realSessionId, webUser.username);

    // Keep the files-route allowed-roots cache (see app/api/files/[...path]/route.ts)
    // in sync so the new cwd is immediately readable via /api/files. Without this,
    // a file request under a brand-new cwd would 403 for up to the cache TTL.
    allowFileRoot(cwd);
    invalidateSessionListCache();

    if (promptCommand.type === "ensure_session") {
      const manager = (session.inner as unknown as {
        sessionManager?: {
          getSessionFile?: () => string | undefined;
          getHeader?: () => unknown;
          getEntries?: () => unknown[];
          appendSessionInfo?: (name: string) => unknown;
          flushed?: boolean;
        };
      })?.sessionManager;
      const sessionFile = session.sessionFile || manager?.getSessionFile?.() || "";

      if (persist === true && sessionFile) {
        const trimmedName = typeof sessionName === "string" ? sessionName.trim() : "";
        if (trimmedName && typeof manager?.appendSessionInfo === "function") {
          manager.appendSessionInfo(trimmedName);
        }
        if (!existsSync(sessionFile)) {
          const header = manager?.getHeader?.();
          if (header) {
            mkdirSync(dirname(sessionFile), { recursive: true });
            const entries = manager?.getEntries?.() ?? [];
            const content = [header, ...entries].map((entry) => JSON.stringify(entry)).join("\n") + "\n";
            writeFileSync(sessionFile, content, { encoding: "utf8", flag: "wx" });
          }
        }
        if (manager && typeof manager === "object") {
          manager.flushed = true;
        }
        cacheSessionPath(realSessionId, sessionFile);
        invalidateSessionListCache();
      }

      // The runtime already has its identity and initial model. Extension hooks
      // remain gated by send(prompt); querying full state here would wait for them.
      const state = { model: session.inner.model, thinkingLevel: session.inner.agent.state?.thinkingLevel ?? "off" };
      return NextResponse.json({
        success: true,
        sessionId: realSessionId,
        sessionFile,
        data: null,
        model: state.model
          ? { provider: state.model.provider, modelId: state.model.id }
          : null,
        thinkingLevel: state.thinkingLevel,
      });
    }

    const state = await session.send({ type: "get_state" }) as {
      model?: { id: string; provider: string };
      thinkingLevel?: string;
    };


    const result = promptRequestId
      ? await runPromptDelivery(realSessionId, promptRequestId, promptCommand, () => session.send(promptCommand))
      : await session.send(promptCommand);
    promptAccepted = promptCommand.type === "prompt";

    return NextResponse.json({
      success: true,
      sessionId: realSessionId,
      data: result,
      ...(promptRequestId ? { requestId: promptRequestId, receipt: getPromptReceipt(realSessionId, promptRequestId) } : {}),
      model: state.model
        ? { provider: state.model.provider, modelId: state.model.id }
        : null,
      thinkingLevel: state.thinkingLevel,
    });
  } catch (error) {
    if (error instanceof CodexBridgeError) return NextResponse.json({ error: error.message, ...(error.code ? { code: error.code } : {}) }, { status: error.status });
    if (error && typeof error === "object" && (error as { name?: unknown }).name === "AcpBridgeError" && "status" in error) {
      const acpErr = error as { message?: unknown; code?: unknown; status?: unknown };
      return NextResponse.json({ error: String(acpErr.message || "ACP error"), ...(typeof acpErr.code === "string" ? { code: acpErr.code } : {}) }, { status: Number(acpErr.status) || 502 });
    }
    if (error instanceof RangeError) return NextResponse.json({ error: error.message, code: "engine_invalid" }, { status: 400 });
    const receipt = createdSessionId && promptRequestId ? getPromptReceipt(createdSessionId, promptRequestId) : null;
    const uncertain = isPromptCoordinationUncertain(error) || Boolean(receipt && !["unknown", "rejected"].includes(receipt.status));
    return NextResponse.json({
      error: error instanceof Error ? error.message : String(error),
      ...(createdSessionId && promptRequestId ? { sessionId: createdSessionId, requestId: promptRequestId } : {}),
      ...(commandType === "prompt" && !promptAccepted
        ? { code: uncertain ? "prompt_uncertain" : "prompt_rejected", ...(uncertain ? {} : { accepted: false }) }
        : {}),
    }, { status: 500 });
  }
}
