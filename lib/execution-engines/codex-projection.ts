import type { AgentMessage, AssistantMessage, ImageContent, SessionInfo } from "../types";
import type {SessionUsageSnapshot} from "../session-usage";

export interface CodexRequest {
  id: string | number; method: string; supported: boolean;
  // Native request parameters vary by approval and user-input method.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  params: Record<string, any>;
}
/** Match native dialog identities without exposing question text in sidebar polling. */
export function projectCodexPendingRequests(requests: CodexRequest[]) {
  return requests.flatMap(request => {
    const id = "codex-request:" + request.id;
    if (request.supported && ["item/tool/requestUserInput", "tool/requestUserInput", "bridge/requestUserInputAsync"].includes(request.method)) {
      return (request.params.questions || []).map((question: { id: string }) => ({ id: id + ":" + question.id, method: "input" }));
    }
    if (request.supported && ["item/commandExecution/requestApproval", "item/fileChange/requestApproval", "item/permissions/requestApproval"].includes(request.method)) {
      return [{ id, method: "select" }];
    }
    // Unsupported native actions still need attention in their originating client.
    return [{ id, method: "confirm" }];
  });
}
export interface CodexRow {
  key: string; requestId?: string; nativeSubmissionId?: string; deliveryConfirmed?: boolean; turnId: string; order: number; version: string; role: string;
  /** Opaque native handoff identity; only present on a confirmed user echo. */
  nativeTurnId?: string; connectionGeneration?: string;
  kind?: string; status?: string; title?: string; text: string; truncated?: boolean; turnStatus?: string;
  attachments?: { name?: string; type?: string; uploadId?: string; desktopId?: string; inlineId?: string; path?: string }[];
  timestamp?: number | string;
  editable?: boolean; forkable?: boolean;
}
export interface CodexComposerState {
  revision?: number;
  version: 1; mode: "normal" | "plan" | "goal"; capabilities: { goal: boolean; plan: boolean };
  goal?: string; goalKnown?: boolean; paused?: boolean; goalStatus?: string;
  goalIdentity?: { objective: string; createdAt?: number | null };
  goalElapsedMs?: number; goalActiveSinceMs?: number;
}
export interface CodexMeta {
  queueRevision?: { epoch: string; sequence: number };
  syncObservation?: { source: string; observedAt: number | null; live: boolean; cached: boolean; authoritativeRuntime: boolean };
  nativeSettingsSnapshot?: { version: number; threadId: string; ready: boolean };
  taskTiming?: { taskId: string; startedAt: number } | null;
  composerState?: CodexComposerState;
  id: string; title: string; cwd: string; model?: string | null; provider?: string; effort?: string;
  status: string; connected: boolean; sequence: number;
  submissions?: { id: string; nativeSubmissionId?: string; clientRequestId?: string; text: string; status: string; mode?: string; error?: string }[];
  requests?: CodexRequest[]; historyComplete?: boolean; userMessageCount?: number;
  contextUsage?: {usedTokens:number;contextWindow:number|null;cached?:boolean}|null;
  tokenUsage?: {inputTokens:number;cachedInputTokens:number;outputTokens:number;reasoningOutputTokens?:number;totalTokens:number}|null;
}
export interface CodexPage {
  epoch: string; sequence: number; rows: CodexRow[]; before?: string; hasMore?: boolean;
  reset?: boolean; meta: CodexMeta;
}
/** Project both GET and SSE through Pi's existing composer-status contract. */
export function projectCodexComposer(meta: CodexMeta): CodexComposerState {
  const state = meta.composerState;
  if (!state || state.version !== 1 || !["normal", "plan", "goal"].includes(state.mode)) {
    return { version: 1, mode: "normal", capabilities: { goal: false, plan: false } };
  }
  return { ...state, capabilities: { goal: state.capabilities?.goal === true, plan: state.capabilities?.plan === true } };
}
export function codexRuntimeVerified(status: string | undefined): boolean {
  return status === "active" || status === "idle";
}
export function codexComposerStatuses(meta: CodexMeta, sessionId?: string) {
  const proof=meta.nativeSettingsSnapshot;
  const observation=meta.syncObservation;
  const stamp=observation?.observedAt;
  const observed=typeof stamp==="number" && Number.isFinite(stamp) && stamp>0 && stamp<=8.64e15
    ? new Date(stamp).toISOString() : null;
  const source=observation?.source==="saved_history" ? "已保存历史" :
    observation?.source==="native_snapshot" ? "原生快照缓存" : "来源未核实";
  const unknownText=observation
    ? `运行状态未核实：${source}${observed ? "；观察于 "+observed : ""}，正在等待实时状态。`
    : "运行状态未核实：当前仅有历史记录，正在等待实时状态。";
  const rawMetaThreadId = typeof meta.id === "string" && meta.id.includes(":")
    ? meta.id.slice(meta.id.lastIndexOf(":") + 1)
    : meta.id;
  const threadMatches = Boolean(proof?.threadId && (proof.threadId === meta.id || proof.threadId === rawMetaThreadId));
  const nativeSettings={version:1,sessionId:sessionId??null,mode:!("nativeSettingsSnapshot" in meta)?"legacy-server-validated":"snapshot-required",ready:Boolean(sessionId && meta.connected===true && proof?.version===1 && threadMatches && proof.ready===true)};
  return [{ key: "composer-modes", text: JSON.stringify({...projectCodexComposer(meta),nativeSettings}) },
    { key: "codex-live-status", text: codexRuntimeVerified(meta.status) ? "" : unknownText }];
}
/** A configured remote workspace is selectable; "/" is the virtual root. */
export function projectCodexDirectories(projects: { name: string; cwd: string }[], path?: string | null) {
  const selected = projects.find(project => project.cwd === path);
  return { path: selected?.cwd || "", parentPath: selected ? "/" : null,
    directories: selected ? [] : projects.map(project => ({ name: project.name, path: project.cwd })) };
}
export const codexProjectKey = (cwd: string) => "codex:" + cwd;
export const publicCodexId = (id: string) => "codex:" + id;
/** Native input includes cached input; Pi's shared counters store it separately. */
export function projectCodexUsage(meta:CodexMeta):SessionUsageSnapshot {
  const valid=(n:unknown):n is number=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=0;
  const ctx=meta.contextUsage,raw=meta.tokenUsage;
  const window=ctx&&valid(ctx.contextWindow)&&ctx.contextWindow>0?ctx.contextWindow:0;
  const contextUsage=ctx&&valid(ctx.usedTokens)?{tokens:ctx.usedTokens,contextWindow:window,percent:window?ctx.usedTokens/window*100:null}:null;
  const tokens=raw&&[raw.inputTokens,raw.outputTokens,raw.totalTokens,raw.cachedInputTokens].every(valid)&&raw.cachedInputTokens<=raw.inputTokens
    ?{input:raw.inputTokens-raw.cachedInputTokens,output:raw.outputTokens,cacheRead:raw.cachedInputTokens,cacheWrite:0,total:raw.totalTokens}:null;
  return {contextUsage,tokens};
}
export function normalizeCodexTimestamp(value: unknown): number | undefined {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return undefined;
    return value < 100_000_000_000 ? Math.round(value * 1000) : Math.round(value);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    if (/^\d+$/.test(trimmed)) {
      const num = Number(trimmed);
      if (!Number.isFinite(num) || num <= 0) return undefined;
      return num < 100_000_000_000 ? Math.round(num * 1000) : Math.round(num);
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
  }
  return undefined;
}
export function assistantText(meta: CodexMeta, text: string, timestamp?: unknown): AssistantMessage {
  const ts = normalizeCodexTimestamp(timestamp);
  return { role: "assistant", content: [{ type: "text", text }],
           model: meta.model || "Codex", provider: "codex", stopReason: meta.status === "active" ? undefined : "stop",
           ...(ts !== undefined ? { timestamp: ts } : {}) };
}
function codexImages(row: CodexRow, meta: CodexMeta): ImageContent[] {
  return (row.attachments || []).flatMap(attachment => {
    if (attachment.type !== "localImage" && attachment.type !== "image") return [];
    const query = new URLSearchParams({ thread: meta.id });
    if (attachment.uploadId) query.set("upload", attachment.uploadId);
    else if (attachment.desktopId) query.set("desktop", attachment.desktopId);
    else if (attachment.inlineId) query.set("inline", attachment.inlineId);
    else return [];
    return [{ type: "image" as const, source: { type: "url" as const,
      url: `/api/execution-engines/codex-image?${query}` } }];
  });
}
export function projectCodexRow(row: CodexRow, meta: CodexMeta, epoch?: string): AgentMessage[] {
  const ts = normalizeCodexTimestamp(row.timestamp);
  const timeProp = ts !== undefined ? { timestamp: ts } : {};
  if (row.role === "user") {
    const content: import("../types").UserMessage["content"] = [{ type: "text", text: row.text }];
    content.push(...codexImages(row, meta));
    return [{ role: "user", content, ...(row.forkable !== undefined ? { forkable: row.forkable } : {}), ...timeProp }];
  }
  if (row.role === "assistant") return [assistantText(meta, row.text, row.timestamp)];
  if (row.role === "activity" && row.kind === "reasoning") return [{ ...assistantText(meta, "", row.timestamp), content: [{ type: "thinking", thinking: row.text }] }];
  if (row.role === "activity") {
    const name = row.kind === "commandExecution" ? "bash" : "codex_tool";
    return [{ ...assistantText(meta, "", row.timestamp), content: [{ type: "toolCall", toolCallId: row.key,
              toolName: name, input: { command: row.text, description: row.title || "Codex 工具" } }] },
            { role: "toolResult", toolCallId: row.key, toolName: name,
              content: [{ type: "text", text: row.text }, ...codexImages(row, meta)], inProgress: row.status === "inProgress", isError: row.status === "failed",
              ...(row.truncated && epoch ? { deferredResult: { entryId: `${epoch}.${row.key}`, revision: row.version } } : {}),
              ...timeProp }];
  }
  return [{ role: "custom", customType: "codex", display: true, content: row.text, ...timeProp }];
}
export function projectCodexPage(page: CodexPage, id: string, resolveAttempt?: (row: CodexRow) => string | null) {
  const messages: AgentMessage[] = [], entryIds: string[] = [];
  const promptEntryIds: Record<string, string> = {}, promptEntryAttempts: Record<string, string> = {};
  const last = page.rows.at(-1);
  for (const row of page.rows) {
    // The active assistant belongs to the existing native SSE snapshot. Putting
    // it in saved context as well would render the same bubble twice on resume.
    if (row === last && row.role === "assistant" && row.turnStatus === "inProgress" && page.meta.status === "active") continue;
    const clientAttemptId = row.role === "user" && row.requestId ? resolveAttempt?.(row) : null;
    if (row.requestId && clientAttemptId) { promptEntryIds[row.requestId] = row.key + ":0"; promptEntryAttempts[row.requestId] = clientAttemptId; }
    const projected = projectCodexRow(row, page.meta, page.epoch);
    projected.forEach((message, i) => { messages.push(message); entryIds.push(row.key + ":" + i); });
  }
  return {
    sessionId: id, filePath: id, header: { type: "session", id, cwd: page.meta.cwd, timestamp: new Date().toISOString() },
    sessionName: page.meta.title, totalActiveMs: 0, tree: [], treeFormat: "summary" as const,
    // Codex projects a linear timeline, not a Pi branch tree. A moving tail
    // must not cancel an in-flight ancestor page as a branch switch.
    leafId: null,
    snapshotRevision: page.meta.status === "active" ? null : `codex:${page.epoch}:${page.sequence}`,
    navigationTotalTurns: page.meta.userMessageCount,
    usage: projectCodexUsage(page.meta),
    promptEntryIds, promptEntryAttempts, executionEngine: "codex", capabilities: { branch: false, compact: false, tools: false },
    context: { messages, entryIds, oldestEntryId: page.before || null,
      hasMore: Boolean(page.hasMore || page.meta.historyComplete === false), thinkingLevel: page.meta.effort === "none" ? "off" : (page.meta.effort || "high"),
      model: { provider: "codex", modelId: page.meta.model || "Codex" } },
  };
}
export function projectCodexSession(row: { id: string; title: string; cwd: string; path?: string; updatedAt?: number; recency?: number; projectRoot?: string; projectKey?: string; configKey?: string }): SessionInfo {
  const modified = new Date(typeof row.recency === "number" && Number.isFinite(row.recency) && row.recency > 0
    ? row.recency : row.updatedAt ? row.updatedAt * 1000 : Date.now()).toISOString();
  const root = row.projectRoot || row.cwd;
  const key = codexProjectKey(root);
  return { id: publicCodexId(row.id), path: row.path || publicCodexId(row.id), cwd: row.cwd,
    name: row.title, firstMessage: row.title, created: modified, modified, messageCount: 0,
    ...(typeof row.updatedAt === "number" && Number.isFinite(row.updatedAt) && row.updatedAt > 0 && row.updatedAt <= 8_640_000_000_000
      ? { nativeUpdatedAt: new Date(row.updatedAt * 1000).toISOString() } : {}),
    detailsPending: true, projectRoot: root, projectKey: key,
    ...(typeof row.projectKey === "string" && row.projectKey ? { codexWorkspaceKey: row.projectKey } : {}) };
}
