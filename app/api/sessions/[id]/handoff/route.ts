import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { randomUUID } from "crypto";
import { existsSync, mkdirSync, writeFileSync } from "fs";
import { dirname } from "path";
import { NextResponse } from "next/server";
import { isAcpSessionId } from "@/lib/execution-engines/acp-session-id";
import { allowFileRoot } from "@/lib/file-access";
import { getRpcSession, startRpcSession } from "@/lib/rpc-manager";
import { resolveBranchSettingsFromChain, sessionEntryToMetadata } from "@/lib/session-context";
import {
  cacheSessionPath,
  invalidateSessionListCache,
  openSessionManager,
  resolveSessionPath,
} from "@/lib/session-reader";
import { readSessionToolSelection } from "@/lib/session-tool-selection";
import { readSubagentSessionResources } from "@/lib/subagent-session-snapshot";
import {
  applyThreadHandoffOverrides,
  buildThreadHandoffPackage,
  extractHandoffMetadata,
  formatThreadHandoffPrompt,
  HANDOFF_CUSTOM_TYPE,
  type ThreadHandoffOverrides,
} from "@/lib/thread-handoff";
import type { SessionEntry } from "@/lib/types";
import {
  isModelAllowedByPermissions,
  READ_ONLY_AGENT_TOOLS,
  WRITE_AGENT_TOOLS,
} from "@/lib/web-permissions";
import { authorizeRequestSessionAccess } from "@/lib/web-session-access";
import { recordSessionOwner } from "@/lib/web-session-owners";
import { isCwdAllowedForUser, resolveEffectiveUserPermissionsForUser } from "@/lib/web-users";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const THINKING_LEVELS = new Set<ThinkingLevel>(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

function isCodexSessionId(id: string): boolean {
  return id === "codex" || id.startsWith("codex:");
}

async function loadSourceSessionData(id: string, req?: Request): Promise<{
  entries: SessionEntry[];
  leafId: string | null;
  cwd: string;
  sessionName?: string;
  sourceEngine: "pi" | "codex" | "acp";
  liveModel: { provider: string; modelId: string } | null;
  liveThinkingLevel?: string;
} | null> {
  if (isAcpSessionId(id)) {
    const { readAcpSession } = await import("@/lib/execution-engines/acp-engine");
    const acpData = await readAcpSession(id, req);
    if (!acpData?.context || !acpData?.header) return null;
    const baseIds = acpData.context.entryIds;
    const entries = acpData.context.messages.map((message, i) => ({
      type: "message",
      id: baseIds[i] ?? `acp-${i}`,
      parentId: i === 0 ? null : (baseIds[i - 1] ?? `acp-${i - 1}`),
      timestamp: new Date((message as { timestamp?: number }).timestamp || Date.now()).toISOString(),
      message,
    })) as unknown as SessionEntry[];
    return {
      entries,
      leafId: entries.length > 0 ? entries[entries.length - 1]!.id : null,
      cwd: acpData.header.cwd ?? "",
      sessionName: acpData.sessionName ?? undefined,
      sourceEngine: "acp",
      liveModel: null,
    };
  }

  if (isCodexSessionId(id)) {
    const { readCodexSession } = await import("@/lib/execution-engines/codex-engine");
    const codexData = await readCodexSession(id, req);
    if (!codexData?.context || !codexData?.header) return null;
    const baseIds = codexData.context.entryIds;
    const entries = codexData.context.messages.map((message, i) => ({
      type: "message",
      id: baseIds[i] ?? `codex-${i}`,
      parentId: i === 0 ? null : (baseIds[i - 1] ?? `codex-${i - 1}`),
      timestamp: new Date((message as { timestamp?: number }).timestamp || Date.now()).toISOString(),
      message,
    })) as unknown as SessionEntry[];
    return {
      entries,
      leafId: entries.length > 0 ? entries[entries.length - 1]!.id : null,
      cwd: codexData.header.cwd ?? "",
      sessionName: codexData.sessionName ?? undefined,
      sourceEngine: "codex",
      liveModel: null,
    };
  }

  const rpc = getRpcSession(id);
  const liveRpc = rpc?.isAlive() ? rpc : undefined;
  if (liveRpc) {
    const sm = liveRpc.inner.sessionManager;
    const liveModel = liveRpc.inner.model
      ? { provider: liveRpc.inner.model.provider, modelId: liveRpc.inner.model.id }
      : null;
    const liveThinking = liveRpc.inner.agent.state?.thinkingLevel;
    return {
      entries: sm.getEntries() as unknown as SessionEntry[],
      leafId: sm.getLeafId(),
      cwd: liveRpc.cwd || sm.getCwd() || "",
      sessionName: sm.getSessionName(),
      sourceEngine: "pi",
      liveModel,
      liveThinkingLevel: typeof liveThinking === "string" ? liveThinking : undefined,
    };
  }

  const filePath = await resolveSessionPath(id);
  if (!filePath) return null;
  const sm = openSessionManager(filePath);
  return {
    entries: sm.getEntries() as unknown as SessionEntry[],
    leafId: sm.getLeafId(),
    cwd: sm.getHeader()?.cwd ?? "",
    sessionName: sm.getSessionName(),
    sourceEngine: "pi",
    liveModel: null,
  };
}

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    if ((await authorizeRequestSessionAccess(req, id)).denied) {
      return NextResponse.json({ error: "Access denied" }, { status: 403, headers: { "Cache-Control": "no-store" } });
    }

    const source = await loadSourceSessionData(id, req);
    if (!source) {
      return NextResponse.json({ error: "Session not found" }, { status: 404, headers: { "Cache-Control": "no-store" } });
    }

    const sourceMetadata = extractHandoffMetadata(source.entries);
    const searchParams = new URL(req.url).searchParams;
    if (searchParams.get("meta") === "1") {
      return NextResponse.json(
        { ok: true, sessionId: id, sourceMetadata },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    const focus = searchParams.get("focus") ?? undefined;
    const pkg = buildThreadHandoffPackage({
      sourceSessionId: id,
      sourceTitle: source.sessionName,
      sourceEngine: source.sourceEngine,
      cwd: source.cwd,
      entries: source.entries,
      leafId: source.leafId,
      focus,
      model: source.liveModel,
    });

    return NextResponse.json(
      {
        ok: true,
        sessionId: id,
        sourceEngine: source.sourceEngine,
        preview: pkg.summary,
        handoffPrompt: pkg.handoffPrompt,
        suggestedTitle: pkg.suggestedTitle,
        sourceMetadata,
        portableContext: pkg.portableContext,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "读取会话交接上下文失败" },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const { user: webUser, denied } = await authorizeRequestSessionAccess(req, id);
    if (denied) {
      return NextResponse.json({ error: "Access denied" }, { status: 403, headers: { "Cache-Control": "no-store" } });
    }

    let body: { focus?: unknown; title?: unknown; overrides?: unknown } = {};
    try {
      const raw = await req.text();
      if (raw.trim()) {
        const parsed = JSON.parse(raw) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return NextResponse.json({ error: "请求体必须是 JSON 对象" }, { status: 400, headers: { "Cache-Control": "no-store" } });
        }
        body = parsed as { focus?: unknown; title?: unknown; overrides?: unknown };
      }
    } catch {
      return NextResponse.json({ error: "请求 JSON 格式无效" }, { status: 400, headers: { "Cache-Control": "no-store" } });
    }

    const focus = typeof body.focus === "string" ? body.focus.trim() : undefined;
    const requestedTitle = typeof body.title === "string" ? body.title.trim() : undefined;
    const overrides = body.overrides && typeof body.overrides === "object" && !Array.isArray(body.overrides)
      ? (body.overrides as ThreadHandoffOverrides)
      : undefined;

    const source = await loadSourceSessionData(id, req);
    if (!source) {
      return NextResponse.json({ error: "Session not found" }, { status: 404, headers: { "Cache-Control": "no-store" } });
    }
    if (!source.cwd || !existsSync(source.cwd)) {
      return NextResponse.json(
        { error: `工作目录不可用：${source.cwd || "(空)"}` },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (webUser?.role === "member" && !isCwdAllowedForUser(source.cwd, webUser)) {
      return NextResponse.json({ error: "当前账号无权在该目录创建交接会话" }, { status: 403, headers: { "Cache-Control": "no-store" } });
    }

    const byId = new Map(source.entries.map((entry) => [entry.id, entry]));
    const leafEntry = source.leafId ? byId.get(source.leafId) : source.entries[source.entries.length - 1];
    const branchSettings = resolveBranchSettingsFromChain(
      leafEntry ? sessionEntryToMetadata(leafEntry) : undefined,
      (node) => (node.parentId ? (() => {
        const parent = byId.get(node.parentId);
        return parent ? sessionEntryToMetadata(parent) : undefined;
      })() : undefined),
    );

    let inheritedModel = source.liveModel ?? branchSettings.model;
    const rawThinking = source.liveThinkingLevel ?? branchSettings.thinkingLevel;
    const inheritedThinkingLevel = rawThinking && THINKING_LEVELS.has(rawThinking as ThinkingLevel)
      ? (rawThinking as ThinkingLevel)
      : undefined;

    let effectiveToolNames = readSubagentSessionResources(source.entries)?.tools ?? readSessionToolSelection(source.entries);
    if (webUser?.role === "member") {
      const effective = resolveEffectiveUserPermissionsForUser(webUser);
      if (inheritedModel && !effective.allModels && !isModelAllowedByPermissions({ id: inheritedModel.modelId, provider: inheritedModel.provider }, effective)) {
        inheritedModel = null;
      }
      if (!effective.permissions.allowWriteTools) {
        effectiveToolNames = Array.isArray(effectiveToolNames)
          ? effectiveToolNames.filter((name) => !WRITE_AGENT_TOOLS.has(name))
          : [...READ_ONLY_AGENT_TOOLS];
      }
    }

    const builtPkg = buildThreadHandoffPackage({
      sourceSessionId: id,
      sourceTitle: source.sessionName,
      sourceEngine: source.sourceEngine,
      cwd: source.cwd,
      entries: source.entries,
      leafId: source.leafId,
      focus,
      model: inheritedModel,
    });
    // 前端弹窗允许删掉提炼噪声，此处以覆盖值重建 prompt，保证用户编辑真正生效。
    const pkg = overrides
      ? (() => {
          const summary = applyThreadHandoffOverrides(builtPkg.summary, overrides);
          return { ...builtPkg, summary, handoffPrompt: formatThreadHandoffPrompt(summary, focus) };
        })()
      : builtPkg;
    const finalTitle = requestedTitle || pkg.suggestedTitle;

    const tempKey = `__handoff__${randomUUID()}`;
    const { session, realSessionId } = await startRpcSession(tempKey, "", source.cwd, {
      ...(effectiveToolNames ? { toolNames: effectiveToolNames } : {}),
      ...(inheritedModel ? { initialModel: inheritedModel, allowInitialModelFallback: true } : {}),
      ...(inheritedThinkingLevel ? { thinkingLevel: inheritedThinkingLevel } : {}),
      ...(webUser ? { webUser } : {}),
    });

    if (webUser) recordSessionOwner(realSessionId, webUser.username);
    allowFileRoot(source.cwd);

    const manager = (session.inner as unknown as {
      sessionManager?: {
        getSessionFile?: () => string | undefined;
        getHeader?: () => unknown;
        getEntries?: () => unknown[];
        appendCustomEntry?: (customType: string, data?: unknown) => unknown;
        appendSessionInfo?: (name: string) => unknown;
        flushed?: boolean;
      };
    })?.sessionManager;

    if (typeof manager?.appendCustomEntry === "function") {
      manager.appendCustomEntry(HANDOFF_CUSTOM_TYPE, pkg.metadata);
    }
    if (typeof manager?.appendSessionInfo === "function") {
      manager.appendSessionInfo(finalTitle);
    }

    const sessionFile = session.sessionFile || manager?.getSessionFile?.() || "";
    if (sessionFile) {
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
    }
    invalidateSessionListCache();

    const stateModel = session.inner.model
      ? { provider: session.inner.model.provider, modelId: session.inner.model.id }
      : inheritedModel;

    return NextResponse.json(
      {
        ok: true,
        sessionId: realSessionId,
        title: finalTitle,
        handoffPrompt: pkg.handoffPrompt,
        sourceSessionId: id,
        handoffFromSessionId: pkg.metadata.handoffFromSessionId,
        handoffFromTitle: pkg.metadata.handoffFromTitle,
        cwd: source.cwd,
        engine: "pi",
        sourceEngine: source.sourceEngine,
        model: stateModel,
        summary: pkg.summary,
        portableContext: pkg.portableContext,
      },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "创建交接会话失败" },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
