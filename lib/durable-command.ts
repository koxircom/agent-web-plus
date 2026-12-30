import type {
  ConsumeContinuationResult,
  DurableRunRecord,
  DurableSessionStatus,
  RecordSubmissionAttemptInput,
  SubmissionOwnershipRecord,
  UpdateSubmissionOwnershipPatch,
} from "./durable-run-journal.ts";
import type {
  AbortDurableTaskInput,
  AbortDurableTaskResult,
  DurableCapabilitiesCounts,
  DurableCapabilitiesResponse,
  DurableDeliveryState,
  DurableSeedEntry,
  DurableSubmissionStatusResponse,
  DurableWorkerTaskGraph,
  PublicDurableWorkerStatus,
  ReloadDurableCapabilitiesOptions,
  ReloadDurableCapabilitiesResult,
  ResumeDurableWorkerResult,
  SubmitDurableTaskInput,
  SubmitDurableTaskResult,
} from "./durable-worker-client.ts";

/**
 * `/durable` slash command parser, execution option builder, and unified
 * command dispatcher (v1.8.0: routes preferentially to the out-of-process
 * `@earendil-works/pi-durable` Sidecar Worker with graceful `journal-rpc`
 * fallback).
 *
 * Designed as an isomorphic, zero-FS-import module so both server RPC handlers
 * and client composer helpers can share the exact same contract.
 */

export const DURABLE_COMMAND_NAME = "durable" as const;
export const DEFAULT_DURABLE_MAX_RESTARTS = 3;
export const DEFAULT_DURABLE_WINDOW_MS = 5 * 60 * 1_000;

export type DurableBackendKind = "journal-rpc" | "pi-durable-worker";
export type DurableStorageKind = "json-journal" | "sqlite-node" | "jsonl-node";

export interface DurableCheckpointPolicy {
  enabled: boolean;
  trigger: "turn_end" | "tool_boundary" | "manual";
}

export interface DurableAutoResumePolicy {
  enabled: boolean;
  maxRestartsInWindow: number;
  windowMs: number;
  /** Blind replay of side-effecting tools is unconditionally prohibited. */
  forbidUnsafeToolReplay: true;
}

export interface DurableWorkerReservation {
  backend: DurableBackendKind;
  storage: DurableStorageKind;
  requestId?: string;
  readOnlyProjection: boolean;
  workerEndpoint?: string;
}

export interface DurableExecutionOptions {
  mode: "durable";
  checkpoint: DurableCheckpointPolicy;
  journalEnabled: boolean;
  autoResume: DurableAutoResumePolicy;
  worker: DurableWorkerReservation;
}

export interface DurableExecutionOverrides {
  checkpointEnabled?: boolean;
  checkpointTrigger?: DurableCheckpointPolicy["trigger"];
  journalEnabled?: boolean;
  autoResumeEnabled?: boolean;
  maxRestartsInWindow?: number;
  windowMs?: number;
  backend?: DurableBackendKind;
  storage?: DurableStorageKind;
  requestId?: string;
  readOnlyProjection?: boolean;
  workerEndpoint?: string;
}

export type ParsedDurableCommand =
  | {
      kind: "run";
      raw: string;
      task: string;
      options: DurableExecutionOptions;
    }
  | {
      kind: "status";
      raw: string;
      verbose: boolean;
    }
  | {
      kind: "resume";
      raw: string;
      note?: string;
    }
  | {
      kind: "cancel";
      raw: string;
      dismiss: boolean;
      reason?: string;
    }
  | {
      kind: "reload";
      raw: string;
    }
  | {
      kind: "help";
      raw: string;
      error?: string;
    };

export interface DurableSubmissionOwnershipStore {
  recordSubmissionAttempt(input: RecordSubmissionAttemptInput): SubmissionOwnershipRecord;
  getSubmissionOwnership?(requestId: string): SubmissionOwnershipRecord | null;
  findPendingOwnershipByFingerprint(sessionId: string, fingerprint: string): SubmissionOwnershipRecord | null;
  updateSubmissionOwnership(requestId: string, patch: UpdateSubmissionOwnershipPatch): SubmissionOwnershipRecord | null;
}

export interface DurableCommandAdapter {
  getStatus(sessionId: string): DurableSessionStatus;
  resume(sessionId: string, options?: { note?: string }): ConsumeContinuationResult;
  cancel(sessionId: string, options?: { dismiss?: boolean; reason?: string }): DurableRunRecord | null;
  ownershipStore?: DurableSubmissionOwnershipStore;
}

export interface DurableRunJournalLike {
  inspectSession(sessionId: string): DurableSessionStatus;
  consumeContinuation(sessionId: string, options?: { manual?: boolean; note?: string }): ConsumeContinuationResult;
  cancelRun(sessionId: string, options?: { reason?: string }): DurableRunRecord | null;
  dismissInterruptedRun(sessionId: string, options?: { reason?: string }): DurableRunRecord | null;
  recordSubmissionAttempt?(input: RecordSubmissionAttemptInput): SubmissionOwnershipRecord;
  getSubmissionOwnership?(requestId: string): SubmissionOwnershipRecord | null;
  findPendingOwnershipByFingerprint?(sessionId: string, fingerprint: string): SubmissionOwnershipRecord | null;
  updateSubmissionOwnership?(requestId: string, patch: UpdateSubmissionOwnershipPatch): SubmissionOwnershipRecord | null;
}

export interface DurableSidecarStatusSnapshot {
  worker: PublicDurableWorkerStatus;
  taskGraph?: Pick<DurableWorkerTaskGraph, "scheduling" | "activeRuns" | "resumedCount" | "tasks">;
  capabilities?: DurableCapabilitiesResponse | null;
}

export interface DurableSidecarSubmissionReceipt {
  backend: "pi-durable-worker";
  deduplicated: boolean;
  requestId: string;
  conversationId: number;
  submissionId: number;
  taskId: number | null;
  status: string;
  baselineEntryId?: number;
}

export interface DurableSidecarCommandBridge {
  getStatus(): Promise<PublicDurableWorkerStatus>;
  getTaskGraph(sessionId?: string): Promise<DurableWorkerTaskGraph>;
  submit(input: SubmitDurableTaskInput): Promise<SubmitDurableTaskResult>;
  getSubmissionStatus?(requestId: string, sessionId?: string): Promise<DurableSubmissionStatusResponse>;
  abort(input: AbortDurableTaskInput): Promise<AbortDurableTaskResult>;
  resume(): Promise<ResumeDurableWorkerResult>;
  getCapabilities?(cwd?: string): Promise<DurableCapabilitiesResponse | null>;
  reloadCapabilities?(options?: ReloadDurableCapabilitiesOptions): Promise<ReloadDurableCapabilitiesResult>;
}

/**
 * Bridges a `DurableRunJournal` instance into the `DurableCommandAdapter`
 * interface used by `executeDurableSlashCommand()`.
 */
export function createJournalCommandAdapter(journal: DurableRunJournalLike): DurableCommandAdapter {
  const hasOwnership =
    typeof journal.recordSubmissionAttempt === "function"
    && typeof journal.findPendingOwnershipByFingerprint === "function"
    && typeof journal.updateSubmissionOwnership === "function";
  return {
    getStatus(sessionId) {
      return journal.inspectSession(sessionId);
    },
    resume(sessionId, options) {
      return journal.consumeContinuation(sessionId, {
        manual: true,
        ...(options?.note ? { note: options.note } : {}),
      });
    },
    cancel(sessionId, options) {
      if (options?.dismiss) {
        return journal.dismissInterruptedRun(sessionId, { reason: options.reason });
      }
      return journal.cancelRun(sessionId, { reason: options?.reason });
    },
    ...(hasOwnership
      ? {
          ownershipStore: {
            recordSubmissionAttempt: journal.recordSubmissionAttempt!.bind(journal),
            ...(typeof journal.getSubmissionOwnership === "function"
              ? { getSubmissionOwnership: journal.getSubmissionOwnership.bind(journal) }
              : {}),
            findPendingOwnershipByFingerprint: journal.findPendingOwnershipByFingerprint!.bind(journal),
            updateSubmissionOwnership: journal.updateSubmissionOwnership!.bind(journal),
          },
        }
      : {}),
  };
}

export type DurableCommandDispatchResult =
  | { handled: false }
  | {
      handled: true;
      action: "start_durable_run";
      task: string;
      promptMessage: string;
      options: DurableExecutionOptions;
      notice: string;
      effectiveBackend?: DurableBackendKind;
      fallbackUsed?: boolean;
      fallbackReason?: string;
      deliveryState?: DurableDeliveryState;
      sidecarSubmission?: DurableSidecarSubmissionReceipt;
    }
  | {
      handled: true;
      action: "pending_confirmation";
      task: string;
      requestId: string;
      effectiveBackend: "pi-durable-worker";
      fallbackUsed: false;
      deliveryState: "unknown";
      notice: string;
      text: string;
      reason?: string;
    }
  | {
      handled: true;
      action: "dispatch_resume";
      continuePrompt: string;
      continuationId: string;
      restartChainCount: number;
      record: DurableRunRecord;
      options: DurableExecutionOptions;
      notice: string;
      sidecarResumed?: boolean;
    }
  | {
      handled: true;
      action: "respond";
      subcommand: "status" | "resume" | "cancel" | "reload" | "help" | "run";
      ok: boolean;
      text: string;
      requestId?: string;
      effectiveBackend?: DurableBackendKind;
      fallbackUsed?: boolean;
      deliveryState?: DurableDeliveryState;
      status?: DurableSessionStatus;
      sidecar?: DurableSidecarStatusSnapshot;
      capabilities?: DurableCapabilitiesResponse | ReloadDurableCapabilitiesResult | null;
      cancelledRecord?: DurableRunRecord | null;
      workerAborted?: boolean;
    };

function parseEnvBackend(env: Record<string, string | undefined>): DurableBackendKind {
  const raw = env.PI_WEB_DURABLE_BACKEND?.trim().toLowerCase();
  if (raw === "journal-rpc" || raw === "journal" || raw === "disabled" || raw === "off") {
    return "journal-rpc";
  }
  return "pi-durable-worker";
}

function parseEnvStorage(
  env: Record<string, string | undefined>,
  backend: DurableBackendKind,
): DurableStorageKind {
  const raw = env.PI_WEB_DURABLE_STORAGE?.trim().toLowerCase();
  if (raw === "sqlite-node" || raw === "sqlite") return "sqlite-node";
  if (raw === "jsonl-node" || raw === "jsonl") return "jsonl-node";
  if (raw === "json-journal" || raw === "json") return "json-journal";
  return backend === "pi-durable-worker" ? "sqlite-node" : "json-journal";
}

/**
 * Resolves unified execution options for `/durable` runs.
 * Defaults to v1.8.0's independent `pi-durable-worker` Sidecar (SQLite WAL),
 * honoring `AGENT_WEB_DURABLE_BACKEND=journal-rpc` or `--backend=journal-rpc` to
 * fall back to the v1.7.5 atomic journal track.
 */
export function resolveDurableExecutionOptions(
  overrides: DurableExecutionOverrides = {},
  env: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {},
): DurableExecutionOptions {
  const backend = overrides.backend ?? parseEnvBackend(env);
  const storage = overrides.storage ?? parseEnvStorage(env, backend);
  const workerEndpoint = overrides.workerEndpoint ?? (env.PI_WEB_DURABLE_WORKER_ENDPOINT?.trim() || undefined);
  const maxRestartsInWindow = Math.max(
    1,
    Math.min(10, Math.floor(overrides.maxRestartsInWindow ?? DEFAULT_DURABLE_MAX_RESTARTS)),
  );
  const windowMs = Math.max(10_000, Math.floor(overrides.windowMs ?? DEFAULT_DURABLE_WINDOW_MS));

  return {
    mode: "durable",
    checkpoint: {
      enabled: overrides.checkpointEnabled ?? true,
      trigger: overrides.checkpointTrigger ?? "turn_end",
    },
    journalEnabled: overrides.journalEnabled ?? true,
    autoResume: {
      enabled: overrides.autoResumeEnabled ?? true,
      maxRestartsInWindow,
      windowMs,
      forbidUnsafeToolReplay: true,
    },
    worker: {
      backend,
      storage,
      ...(overrides.requestId ? { requestId: overrides.requestId } : {}),
      readOnlyProjection: overrides.readOnlyProjection ?? false,
      ...(workerEndpoint ? { workerEndpoint } : {}),
    },
  };
}

export function isDurableCommandText(message: string): boolean {
  const trimmed = message.trimStart();
  if (!trimmed.startsWith(`/${DURABLE_COMMAND_NAME}`)) return false;
  const next = trimmed[DURABLE_COMMAND_NAME.length + 1];
  return next === undefined || /\s/.test(next);
}

interface ParsedOptionPrefix {
  overrides: DurableExecutionOverrides;
  rest: string;
  error?: string;
}

function parseLeadingOptions(input: string): ParsedOptionPrefix {
  const overrides: DurableExecutionOverrides = {};
  let cursor = input.trimStart();

  while (cursor.startsWith("--")) {
    const match = /^(--[^\s]*)(?:\s+|$)/.exec(cursor);
    if (!match) break;
    const token = match[1];
    const remaining = cursor.slice(match[0].length);

    if (token === "--") {
      cursor = remaining;
      break;
    }
    if (token === "--no-checkpoint") {
      overrides.checkpointEnabled = false;
      cursor = remaining;
      continue;
    }
    if (token === "--no-auto-resume") {
      overrides.autoResumeEnabled = false;
      cursor = remaining;
      continue;
    }
    if (token.startsWith("--backend=")) {
      const value = token.slice("--backend=".length).toLowerCase();
      if (value === "journal-rpc" || value === "pi-durable-worker") {
        overrides.backend = value;
        cursor = remaining;
        continue;
      }
      return { overrides, rest: remaining, error: `不支持的 durable 后端：${value}` };
    }
    if (token.startsWith("--storage=")) {
      const value = token.slice("--storage=".length).toLowerCase();
      if (value === "json-journal" || value === "sqlite-node" || value === "jsonl-node") {
        overrides.storage = value;
        cursor = remaining;
        continue;
      }
      return { overrides, rest: remaining, error: `不支持的存储引擎：${value}` };
    }
    if (token.startsWith("--max-restarts=")) {
      const parsed = Number.parseInt(token.slice("--max-restarts=".length), 10);
      if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 10) {
        overrides.maxRestartsInWindow = parsed;
        cursor = remaining;
        continue;
      }
      return { overrides, rest: remaining, error: "--max-restarts 需为 1-10 的整数" };
    }
    // Unknown `--flag`: treat it as part of the user's task text.
    break;
  }

  return { overrides, rest: cursor.trim() };
}

/**
 * Parses `/durable <任务>`, `/durable status`, `/durable resume`, `/durable cancel`,
 * `/durable dismiss`, and `/durable help`. Returns `null` for non-`/durable` text.
 */
export function parseDurableCommand(
  message: string,
  env?: Record<string, string | undefined>,
): ParsedDurableCommand | null {
  if (!isDurableCommandText(message)) return null;
  const trimmed = message.trim();
  const body = trimmed.slice(DURABLE_COMMAND_NAME.length + 1).trim();

  if (!body) {
    return { kind: "help", raw: message };
  }

  if (body === "help" || body === "--help" || body === "-h") {
    return { kind: "help", raw: message };
  }

  if (body === "status" || body === "status --verbose" || body === "status -v") {
    return {
      kind: "status",
      raw: message,
      verbose: body !== "status",
    };
  }

  if (body === "reload") {
    return {
      kind: "reload",
      raw: message,
    };
  }

  if (body === "resume" || /^resume\s+/.test(body)) {
    const note = body.slice("resume".length).trim();
    return {
      kind: "resume",
      raw: message,
      ...(note ? { note } : {}),
    };
  }

  if (body === "cancel" || /^cancel\s+/.test(body)) {
    const tail = body.slice("cancel".length).trim();
    const dismiss = tail === "--dismiss" || tail.startsWith("--dismiss ");
    const reason = dismiss ? tail.slice("--dismiss".length).trim() : tail;
    return {
      kind: "cancel",
      raw: message,
      dismiss,
      ...(reason ? { reason } : {}),
    };
  }

  if (body === "dismiss" || /^dismiss\s+/.test(body)) {
    const reason = body.slice("dismiss".length).trim();
    return {
      kind: "cancel",
      raw: message,
      dismiss: true,
      ...(reason ? { reason } : {}),
    };
  }

  const parsedOptions = parseLeadingOptions(body);
  if (parsedOptions.error) {
    return {
      kind: "help",
      raw: message,
      error: parsedOptions.error,
    };
  }
  if (!parsedOptions.rest) {
    return {
      kind: "help",
      raw: message,
      error: "请提供需要持久化执行的任务内容，例如：/durable 检查并修复全部单元测试",
    };
  }

  return {
    kind: "run",
    raw: message,
    task: parsedOptions.rest,
    options: resolveDurableExecutionOptions(parsedOptions.overrides, env),
  };
}

export function formatDurableHelpText(error?: string): string {
  const lines: string[] = [];
  if (error) {
    lines.push(`参数错误：${error}`, "");
  }
  lines.push(
    "持久化长任务命令 `/durable` 用法：",
    "- `/durable <任务>`：优先路由至独立 Pi Durable Sidecar（SQLite WAL 持久化，不可用或配置 `AGENT_WEB_DURABLE_BACKEND=journal-rpc` 时自动回退至原子日志轨道）",
    "- `/durable status [--verbose]`：同时汇报 Sidecar 存活状态、能力对齐摘要、SQLite 任务图与 Journal 中断/熔断记录",
    "- `/durable reload`：热重载独立 Sidecar 的 MCP 配置并刷新规则文档与技能统计",
    "- `/durable resume [补充说明]`：手动续跑最近一次中断任务（附带防副作用重复执行指令）",
    "- `/durable cancel [--dismiss] [原因]`：取消或忽略中断任务，同时中止 Sidecar 活跃任务并阻止自动续跑",
    "- 可选前置参数：`--no-checkpoint`、`--no-auto-resume`、`--max-restarts=<1-10>`、`--backend=pi-durable-worker|journal-rpc`",
  );
  return lines.join("\n");
}

function formatTransportLabel(transport: PublicDurableWorkerStatus["transport"]): string {
  if (transport === "unix-socket") return "Unix Domain Socket";
  if (transport === "loopback-http") return "本机回环 HTTP";
  if (transport === "tcp-http") return "容器内网 HTTP";
  return "未连接";
}

export function resolveCapabilitiesCounts(
  capabilities?: DurableCapabilitiesResponse | ReloadDurableCapabilitiesResult | null,
  worker?: PublicDurableWorkerStatus,
): DurableCapabilitiesCounts | null {
  if (capabilities?.capabilities) {
    return capabilities.capabilities;
  }
  if (capabilities && ("contextFiles" in capabilities || "skills" in capabilities || "mcp" in capabilities)) {
    const contextFilesCount = Array.isArray(capabilities.contextFiles) ? capabilities.contextFiles.length : 0;
    const skillCount = Array.isArray(capabilities.skills) ? capabilities.skills.length : 0;
    const mcpServersCount = typeof capabilities.mcp?.connectedServerCount === "number"
      ? capabilities.mcp.connectedServerCount
      : (typeof capabilities.mcp?.serverCount === "number" ? capabilities.mcp.serverCount : 0);
    const mcpToolCount = typeof capabilities.mcp?.toolCount === "number" ? capabilities.mcp.toolCount : 0;
    const ext = "extensions" in capabilities ? capabilities.extensions : undefined;
    const extensionCount = typeof ext?.extensionCount === "number" ? ext.extensionCount : undefined;
    const extensionToolCount = typeof ext?.toolCount === "number" ? ext.toolCount : undefined;
    const mcpDeferred = typeof capabilities.mcp?.deferredToolCount === "number" ? capabilities.mcp.deferredToolCount : 0;
    const extDeferred = typeof ext?.deferredToolCount === "number" ? ext.deferredToolCount : 0;
    const hasDeferredMeta = typeof capabilities.mcp?.deferredToolCount === "number" || typeof ext?.deferredToolCount === "number";
    const deferredSum = mcpDeferred + extDeferred;
    const deferredToolCount = hasDeferredMeta ? deferredSum : undefined;
    const toolSearchEnabled = hasDeferredMeta ? deferredSum > 0 : undefined;
    return {
      contextFilesCount,
      skillCount,
      mcpServersCount,
      mcpToolCount,
      ...(typeof extensionCount === "number" ? { extensionCount } : {}),
      ...(typeof extensionToolCount === "number" ? { extensionToolCount } : {}),
      ...(typeof deferredToolCount === "number" ? { deferredToolCount } : {}),
      ...(typeof toolSearchEnabled === "boolean" ? { toolSearchEnabled } : {}),
    };
  }
  if (worker?.capabilities) {
    return worker.capabilities;
  }
  return null;
}

export function formatDurableCapabilitiesSummary(
  counts: DurableCapabilitiesCounts | null | undefined,
): string {
  const c = counts ?? { contextFilesCount: 0, skillCount: 0, mcpServersCount: 0, mcpToolCount: 0 };
  const base = `能力对齐：规则文档 ${c.contextFilesCount} 份 · 技能 ${c.skillCount} 个 · MCP 工具 ${c.mcpToolCount} 个`;
  const parts = [base];
  if (typeof c.extensionCount === "number" || typeof c.extensionToolCount === "number") {
    parts.push(`扩展 ${c.extensionCount ?? 0} 个 (${c.extensionToolCount ?? 0} 工具)`);
  }
  if (typeof c.deferredToolCount === "number") {
    parts.push(`按需延迟 ${c.deferredToolCount} 个${c.toolSearchEnabled ? " (tool_search 已启用)" : ""}`);
  }
  return parts.join(" · ");
}

export function formatDurableStatusText(
  status: DurableSessionStatus,
  verbose = false,
  sidecar?: DurableSidecarStatusSnapshot,
): string {
  const lines: string[] = [
    `持久化长任务状态（会话 ${status.sessionId}）：`,
  ];

  if (sidecar) {
    const w = sidecar.worker;
    if (!w.enabled) {
      lines.push("- Sidecar 后端：已回退至 journal-rpc 轨道（已禁用独立 Sidecar）");
    } else if (w.running && w.healthy) {
      const modePart = w.external ? "，模式=独立侧车容器 (External)" : "";
      lines.push(
        `- Sidecar 后端：运行中（PID=${w.pid ?? "未知"}，存储=${w.storage}，通道=${formatTransportLabel(w.transport)}${modePart}，活跃任务=${w.activeRuns}，重启恢复=${w.resumedCount}）`,
      );
    } else {
      lines.push(
        `- Sidecar 后端：未运行（${w.reason ?? "按需自动拉起"}）`,
      );
    }

    const capCounts = resolveCapabilitiesCounts(sidecar.capabilities, w);
    if (w.running && w.healthy && capCounts) {
      lines.push(`- ${formatDurableCapabilitiesSummary(capCounts)}`);
      if (verbose && sidecar.capabilities) {
        const ctxNames = (sidecar.capabilities.contextFiles ?? []).map((f) => f.name);
        if (ctxNames.length > 0) {
          lines.push(`  • 规则文档：${ctxNames.join("、")}`);
        }
        const skillNames = (sidecar.capabilities.skills ?? []).map((s) => s.name);
        if (skillNames.length > 0) {
          lines.push(`  • 已加载技能：${skillNames.join("、")}`);
        }
        const servers = sidecar.capabilities.mcp?.servers ?? [];
        if (servers.length > 0) {
          const serverDesc = servers.map((s) => {
            const defNote = typeof s.deferredToolCount === "number" && s.deferredToolCount > 0 ? `, 延迟${s.deferredToolCount}` : "";
            return `${s.name}(${s.status}, ${s.toolCount}工具${defNote})`;
          }).join("，");
          lines.push(`  • MCP 服务：${serverDesc}`);
        }
        const exts = sidecar.capabilities.extensions?.extensions ?? [];
        if (exts.length > 0) {
          const extDesc = exts.map((e) => `${e.name}(${e.status}, ${e.toolCount}工具)`).join("，");
          lines.push(`  • 桥接扩展：${extDesc}`);
        }
      }
    }

    const sessionTasks = sidecar.taskGraph?.tasks ?? [];
    if (sessionTasks.length > 0) {
      lines.push(`- SQLite 任务图（当前会话活跃任务 ${sessionTasks.length} 项）：`);
      for (const task of sessionTasks.slice(0, verbose ? 20 : 5)) {
        const phasePart = task.phase ? `/${task.phase}` : "";
        const abortPart = task.abortRequested ? "，正在中止" : "";
        const blockedPart = task.blocked ? `，阻塞=${task.blocked}` : "";
        lines.push(`  • task#${task.id} [${task.kind}] 状态=${task.status}${phasePart}${abortPart}${blockedPart}`);
      }
    } else if (w.running && w.healthy) {
      lines.push("- SQLite 任务图：当前会话无挂起任务。");
    }
  }

  lines.push(
    `- 5 分钟窗口自动续跑计数：${status.recentContinuationCount}/${status.maxRestartChain}${status.circuitOpen ? "（已熔断）" : ""}`,
  );

  if (status.activeRun) {
    lines.push(
      `- 运行中任务：runId=${status.activeRun.runId}（模式=${status.activeRun.mode}，进行中工具=${status.activeRun.inFlightTools.length}）`,
    );
  }

  if (status.interrupted) {
    const item = status.interrupted;
    lines.push(
      `- 检测到中断任务：runId=${item.record.runId}（模式=${item.record.mode}，建议动作=${item.action}）`,
      `- 状态说明：${item.reason}`,
    );
    if (item.safety.unsafeInFlightTools.length > 0) {
      const names = item.safety.unsafeInFlightTools.map((tool) => tool.toolName).join(", ");
      lines.push(`- 中断时未结算副作用工具（禁止盲目重放）：${names}`);
    }
    if (verbose && item.record.promptSummary) {
      lines.push(`- 任务摘要：${item.record.promptSummary}`);
    }
  } else if (!status.activeRun) {
    if (status.latestRun) {
      lines.push(
        `- 最近记录：runId=${status.latestRun.runId}（状态=${status.latestRun.status}，模式=${status.latestRun.mode}）`,
      );
    } else {
      lines.push("- 当前无持久化长任务记录。");
    }
  }

  return lines.join("\n");
}

/**
 * Unified synchronous server-side entry for `/durable` slash commands.
 * Non-`/durable` messages return `{ handled: false }` without touching storage.
 */
export function executeDurableSlashCommand(
  sessionId: string,
  message: string,
  adapter: DurableCommandAdapter,
  options: {
    requestId?: string;
    env?: Record<string, string | undefined>;
    sidecar?: DurableSidecarStatusSnapshot;
  } = {},
): DurableCommandDispatchResult {
  const parsed = parseDurableCommand(message, options.env);
  if (!parsed) return { handled: false };

  switch (parsed.kind) {
    case "help":
      return {
        handled: true,
        action: "respond",
        subcommand: "help",
        ok: !parsed.error,
        text: formatDurableHelpText(parsed.error),
      };

    case "status": {
      const status = adapter.getStatus(sessionId);
      return {
        handled: true,
        action: "respond",
        subcommand: "status",
        ok: true,
        text: formatDurableStatusText(status, parsed.verbose, options.sidecar),
        status,
        ...(options.sidecar ? { sidecar: options.sidecar } : {}),
      };
    }

    case "reload":
      return {
        handled: true,
        action: "respond",
        subcommand: "reload",
        ok: false,
        text: "当前仅独立 Sidecar 后端支持 `/durable reload` 热重载。",
      };

    case "cancel": {
      const record = adapter.cancel(sessionId, {
        dismiss: parsed.dismiss,
        reason: parsed.reason,
      });
      if (!record) {
        return {
          handled: true,
          action: "respond",
          subcommand: "cancel",
          ok: false,
          text: "当前会话没有活跃或待恢复的持久化长任务可取消。",
          cancelledRecord: null,
        };
      }
      const verb = parsed.dismiss ? "已忽略" : "已取消";
      return {
        handled: true,
        action: "respond",
        subcommand: "cancel",
        ok: true,
        text: `${verb}持久化任务 ${record.runId}，后续重启不再自动续跑。`,
        cancelledRecord: record,
      };
    }

    case "resume": {
      const resumed = adapter.resume(sessionId, { note: parsed.note });
      if (!resumed.ok) {
        return {
          handled: true,
          action: "respond",
          subcommand: "resume",
          ok: false,
          text: `无法续跑：${resumed.reason}`,
        };
      }
      const resolvedOptions = resolveDurableExecutionOptions(
        { requestId: options.requestId ?? resumed.continuationId },
        options.env,
      );
      return {
        handled: true,
        action: "dispatch_resume",
        continuePrompt: resumed.continuePrompt,
        continuationId: resumed.continuationId,
        restartChainCount: resumed.restartChainCount,
        record: resumed.record,
        options: resolvedOptions,
        notice: `正在续跑中断任务 ${resumed.record.runId}（已附带防重复执行指令，不会盲目重放副作用工具）。`,
      };
    }

    case "run": {
      const resolvedOptions: DurableExecutionOptions = {
        ...parsed.options,
        worker: {
          ...parsed.options.worker,
          ...(options.requestId ? { requestId: options.requestId } : {}),
        },
      };
      const checkpointLabel = resolvedOptions.checkpoint.enabled ? "已开启自动 Checkpoint" : "已关闭自动 Checkpoint";
      const resumeLabel = resolvedOptions.autoResume.enabled
        ? `自动续跑上限 ${resolvedOptions.autoResume.maxRestartsInWindow} 次/5分钟`
        : "已关闭自动续跑";
      return {
        handled: true,
        action: "start_durable_run",
        task: parsed.task,
        promptMessage: parsed.task,
        options: resolvedOptions,
        effectiveBackend: resolvedOptions.worker.backend,
        notice: `已进入持久化长任务模式（后端=${resolvedOptions.worker.backend}，${checkpointLabel}，${resumeLabel}）。`,
      };
    }
  }
}

const DEFAULT_RECONCILE_ATTEMPTS = 2;
const DEFAULT_RECONCILE_DELAY_MS = 150;

export function computeDurablePromptFingerprint(prompt: string, scope = "durable"): string {
  const normalized = `${scope}:${prompt.trim()}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `fp-${normalized.length}-${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

function generateDurableRequestId(): string {
  const rand = globalThis.crypto?.randomUUID?.();
  if (rand) return `dur-${rand}`;
  return `dur-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export type GuardedSidecarSubmitOutcome =
  | {
      kind: "accepted";
      deduplicated: boolean;
      requestId: string;
      conversationId: number;
      submissionId: number;
      taskId: number | null;
      status: string;
      baselineEntryId?: number;
    }
  | {
      kind: "not_sent";
      requestId: string;
      reason: string;
    }
  | {
      kind: "pending_confirmation";
      requestId: string;
      reason: string;
    }
  | {
      kind: "rejected";
      requestId: string;
      reason: string;
    };

export async function submitSidecarTaskGuarded(params: {
  sessionId: string;
  prompt: string;
  sidecar: Pick<DurableSidecarCommandBridge, "submit" | "getSubmissionStatus">;
  ownershipStore?: DurableSubmissionOwnershipStore | null;
  requestedRequestId?: string;
  fingerprintScope?: string;
  cwd?: string;
  whenBusy?: "steer" | "followUp" | "reject";
  model?: { provider: string; modelId: string };
  thinkingLevel?: string;
  instructions?: string;
  seedEntries?: DurableSeedEntry[];
  seedWatermarkId?: string;
  reconcileAttempts?: number;
  reconcileDelayMs?: number;
}): Promise<GuardedSidecarSubmitOutcome> {
  const fingerprint = computeDurablePromptFingerprint(
    params.prompt,
    params.fingerprintScope ?? "durable",
  );
  const existingOwnership =
    params.ownershipStore?.findPendingOwnershipByFingerprint?.(params.sessionId, fingerprint) ?? null;
  const effectiveRequestId =
    existingOwnership?.requestId
    || (typeof params.requestedRequestId === "string" && params.requestedRequestId.trim()
      ? params.requestedRequestId.trim()
      : generateDurableRequestId());
  const hadPriorPendingConfirm = existingOwnership?.state === "pending_confirm";

  let confirmedNotFoundBeforeRetry = false;
  if (existingOwnership && typeof params.sidecar.getSubmissionStatus === "function") {
    const preStatus = await params.sidecar
      .getSubmissionStatus(effectiveRequestId, params.sessionId)
      .catch(() => null);
    if (preStatus?.ok && preStatus.found) {
      params.ownershipStore?.updateSubmissionOwnership(effectiveRequestId, {
        state: "accepted",
        ...(typeof preStatus.conversationId === "number"
          ? { conversationId: preStatus.conversationId }
          : {}),
        ...(typeof preStatus.submissionId === "number"
          ? { submissionId: preStatus.submissionId }
          : {}),
      });
      return {
        kind: "accepted",
        deduplicated: true,
        requestId: effectiveRequestId,
        conversationId: preStatus.conversationId ?? existingOwnership.conversationId ?? 1,
        submissionId: preStatus.submissionId ?? existingOwnership.submissionId ?? 0,
        taskId: preStatus.taskId ?? null,
        status: preStatus.status ?? "queued",
      };
    }
    if (preStatus?.ok && !preStatus.found) {
      confirmedNotFoundBeforeRetry = true;
    }
  }

  params.ownershipStore?.recordSubmissionAttempt({
    requestId: effectiveRequestId,
    sessionId: params.sessionId,
    fingerprint,
    backend: "pi-durable-worker",
    state: existingOwnership?.state ?? "pending_confirm",
  });

  const reconcileStatus = async (): Promise<GuardedSidecarSubmitOutcome | null> => {
    if (typeof params.sidecar.getSubmissionStatus !== "function") return null;
    const attempts = Math.max(1, params.reconcileAttempts ?? DEFAULT_RECONCILE_ATTEMPTS);
    const delayMs = Math.max(0, params.reconcileDelayMs ?? DEFAULT_RECONCILE_DELAY_MS);
    for (let i = 0; i < attempts; i += 1) {
      if (i > 0 && delayMs > 0) {
        await new Promise((resolveSleep) => setTimeout(resolveSleep, delayMs));
      }
      const checked = await params.sidecar
        .getSubmissionStatus(effectiveRequestId, params.sessionId)
        .catch(() => null);
      if (checked?.ok && checked.found) {
        params.ownershipStore?.updateSubmissionOwnership(effectiveRequestId, {
          state: "accepted",
          ...(typeof checked.conversationId === "number"
            ? { conversationId: checked.conversationId }
            : {}),
          ...(typeof checked.submissionId === "number"
            ? { submissionId: checked.submissionId }
            : {}),
        });
        return {
          kind: "accepted",
          deduplicated: true,
          requestId: effectiveRequestId,
          conversationId: checked.conversationId ?? 1,
          submissionId: checked.submissionId ?? 0,
          taskId: checked.taskId ?? null,
          status: checked.status ?? "queued",
        };
      }
    }
    return null;
  };

  try {
    const submitted = await params.sidecar.submit({
      sessionId: params.sessionId,
      prompt: params.prompt,
      cwd: params.cwd,
      requestId: effectiveRequestId,
      whenBusy: params.whenBusy ?? "followUp",
      model: params.model,
      thinkingLevel: params.thinkingLevel,
      ...(typeof params.instructions === "string" ? { instructions: params.instructions } : {}),
      ...(Array.isArray(params.seedEntries) && params.seedEntries.length > 0
        ? { seedEntries: params.seedEntries }
        : {}),
      ...(params.seedWatermarkId ? { seedWatermarkId: params.seedWatermarkId } : {}),
    });

    if (submitted.ok) {
      const acceptedRequestId = submitted.requestId || effectiveRequestId;
      params.ownershipStore?.updateSubmissionOwnership(acceptedRequestId, {
        state: "accepted",
        conversationId: submitted.conversationId,
        submissionId: submitted.submissionId,
      });
      return {
        kind: "accepted",
        deduplicated: submitted.deduplicated || Boolean(existingOwnership),
        requestId: acceptedRequestId,
        conversationId: submitted.conversationId,
        submissionId: submitted.submissionId,
        taskId: submitted.taskId,
        status: submitted.status,
        ...(typeof submitted.baselineEntryId === "number"
          ? { baselineEntryId: submitted.baselineEntryId }
          : {}),
      };
    }

    if (submitted.deliveryState === "not_sent" && submitted.fallbackAllowed === true) {
      if (hadPriorPendingConfirm && !confirmedNotFoundBeforeRetry) {
        return {
          kind: "pending_confirmation",
          requestId: effectiveRequestId,
          reason: submitted.reason,
        };
      }
      params.ownershipStore?.updateSubmissionOwnership(effectiveRequestId, {
        state: "not_sent",
        backend: "journal-rpc",
      });
      return {
        kind: "not_sent",
        requestId: effectiveRequestId,
        reason: submitted.reason,
      };
    }

    if (submitted.deliveryState === "rejected") {
      params.ownershipStore?.updateSubmissionOwnership(effectiveRequestId, {
        state: "failed",
      });
      return {
        kind: "rejected",
        requestId: effectiveRequestId,
        reason: submitted.reason,
      };
    }

    const reconciled = await reconcileStatus();
    if (reconciled) return reconciled;

    return {
      kind: "pending_confirmation",
      requestId: effectiveRequestId,
      reason: submitted.reason,
    };
  } catch (error) {
    const reconciled = await reconcileStatus();
    if (reconciled) return reconciled;
    return {
      kind: "pending_confirmation",
      requestId: effectiveRequestId,
      reason: error instanceof Error ? error.message : "Sidecar 调用异常",
    };
  }
}

/**
 * Enriches a synchronous `DurableCommandDispatchResult` with live Sidecar IPC
 * routing (`pi-durable-worker` first, graceful fallback to `journal-rpc`).
 */
export async function enrichDurableDispatchWithSidecar(
  sessionId: string,
  dispatch: DurableCommandDispatchResult,
  sidecar: DurableSidecarCommandBridge | null | undefined,
  options: {
    cwd?: string;
    verbose?: boolean;
    whenBusy?: "steer" | "followUp" | "reject";
    model?: { provider: string; modelId: string };
    thinkingLevel?: string;
    instructions?: string;
    seedEntries?: DurableSeedEntry[];
    seedWatermarkId?: string;
    ownershipStore?: DurableSubmissionOwnershipStore | null;
    reconcileAttempts?: number;
    reconcileDelayMs?: number;
  } = {},
): Promise<DurableCommandDispatchResult> {
  if (!dispatch.handled || !sidecar) return dispatch;

  if (dispatch.action === "respond" && dispatch.subcommand === "status" && dispatch.status) {
    try {
      const worker = await sidecar.getStatus();
      const [taskGraph, capabilities] = worker.running && worker.healthy
        ? await Promise.all([
            sidecar.getTaskGraph(sessionId),
            sidecar.getCapabilities ? sidecar.getCapabilities(options.cwd).catch(() => null) : Promise.resolve(null),
          ])
        : [undefined, null];
      const snapshot: DurableSidecarStatusSnapshot = { worker, taskGraph, capabilities };
      return {
        ...dispatch,
        sidecar: snapshot,
        ...(capabilities ? { capabilities } : {}),
        text: formatDurableStatusText(dispatch.status, Boolean(options.verbose), snapshot),
      };
    } catch {
      return dispatch;
    }
  }

  if (dispatch.action === "respond" && dispatch.subcommand === "reload") {
    if (!sidecar.reloadCapabilities) {
      return {
        ...dispatch,
        ok: false,
        text: "当前 Sidecar 客户端未启用能力热重载接口。",
      };
    }
    try {
      const reloaded = await sidecar.reloadCapabilities({
        ...(options.cwd ? { cwd: options.cwd } : {}),
      });
      if (reloaded.ok) {
        const counts = resolveCapabilitiesCounts(reloaded);
        const summary = formatDurableCapabilitiesSummary(counts);
        return {
          ...dispatch,
          ok: true,
          capabilities: reloaded,
          text: `已热重载 Sidecar 能力配置（${summary}）。`,
        };
      }
      return {
        ...dispatch,
        ok: false,
        capabilities: reloaded,
        text: `热重载 Sidecar 能力配置失败：${reloaded.reason ?? "Sidecar 暂不可用"}`,
      };
    } catch {
      return {
        ...dispatch,
        ok: false,
        text: "热重载 Sidecar 能力配置失败：Sidecar 调用异常。",
      };
    }
  }

  if (dispatch.action === "respond" && dispatch.subcommand === "cancel") {
    try {
      const abortRes = await sidecar.abort({ sessionId });
      if (abortRes.aborted) {
        const text = dispatch.ok
          ? `${dispatch.text}（已同步中止独立 Sidecar 任务）`
          : "已中止当前会话在独立 Sidecar 中的活跃持久化任务。";
        return {
          ...dispatch,
          ok: true,
          workerAborted: true,
          text,
        };
      }
      return { ...dispatch, workerAborted: false };
    } catch {
      return { ...dispatch, workerAborted: false };
    }
  }

  if (dispatch.action === "dispatch_resume") {
    if (dispatch.options.worker.backend === "pi-durable-worker") {
      try {
        const wake = await sidecar.resume();
        if (wake.ok) {
          return {
            ...dispatch,
            sidecarResumed: true,
            notice: `${dispatch.notice}（已同步唤醒独立 Sidecar 调度器）`,
          };
        }
      } catch {
        // Sidecar wake failure must not block journal continuation.
      }
    }
    return dispatch;
  }

  if (dispatch.action === "start_durable_run") {
    if (dispatch.options.worker.backend !== "pi-durable-worker") {
      return {
        ...dispatch,
        effectiveBackend: "journal-rpc",
        fallbackUsed: false,
      };
    }
    const outcome = await submitSidecarTaskGuarded({
      sessionId,
      prompt: dispatch.task,
      sidecar,
      ownershipStore: options.ownershipStore,
      requestedRequestId: dispatch.options.worker.requestId,
      fingerprintScope: "durable",
      cwd: options.cwd,
      whenBusy: options.whenBusy ?? "followUp",
      model: options.model,
      thinkingLevel: options.thinkingLevel,
      instructions: options.instructions,
      seedEntries: options.seedEntries,
      seedWatermarkId: options.seedWatermarkId,
      reconcileAttempts: options.reconcileAttempts,
      reconcileDelayMs: options.reconcileDelayMs,
    });
    if (outcome.kind === "accepted") {
      const dedupSuffix = outcome.deduplicated ? "，幂等命中既有提交" : "";
      return {
        ...dispatch,
        effectiveBackend: "pi-durable-worker",
        fallbackUsed: false,
        deliveryState: "accepted",
        sidecarSubmission: {
          backend: "pi-durable-worker",
          deduplicated: outcome.deduplicated,
          requestId: outcome.requestId,
          conversationId: outcome.conversationId,
          submissionId: outcome.submissionId,
          taskId: outcome.taskId,
          status: outcome.status,
          ...(typeof outcome.baselineEntryId === "number"
            ? { baselineEntryId: outcome.baselineEntryId }
            : {}),
        },
        notice: `${dispatch.notice} 已同步持久化至独立 Sidecar SQLite WAL（submission=#${outcome.submissionId}${dedupSuffix}）。`,
      };
    }
    if (outcome.kind === "not_sent") {
      return {
        ...dispatch,
        effectiveBackend: "journal-rpc",
        fallbackUsed: true,
        fallbackReason: outcome.reason,
        deliveryState: "not_sent",
        notice: `独立 Sidecar 暂不可用（${outcome.reason}），已自动回退至 journal-rpc 持久化轨道继续执行。`,
      };
    }
    if (outcome.kind === "rejected") {
      return {
        handled: true,
        action: "respond",
        subcommand: "run",
        ok: false,
        requestId: outcome.requestId,
        effectiveBackend: "pi-durable-worker",
        fallbackUsed: false,
        deliveryState: "rejected",
        text: `Sidecar 拒绝了任务提交（${outcome.reason}），已阻止回退至本地执行。`,
      };
    }
    const pendingNotice = `正在确认任务状态（请求 ${outcome.requestId}），已暂停本地回退以防止重复执行`;
    return {
      handled: true,
      action: "pending_confirmation",
      task: dispatch.task,
      requestId: outcome.requestId,
      effectiveBackend: "pi-durable-worker",
      fallbackUsed: false,
      deliveryState: "unknown",
      notice: pendingNotice,
      text: pendingNotice,
      reason: outcome.reason,
    };
  }

  return dispatch;
}

/**
 * Convenience async entry that parses, dispatches against Journal, and enriches
 * with live Sidecar IPC routing in one call.
 */
export async function executeDurableSlashCommandWithSidecar(
  sessionId: string,
  message: string,
  adapter: DurableCommandAdapter,
  sidecar: DurableSidecarCommandBridge | null | undefined,
  options: {
    requestId?: string;
    cwd?: string;
    env?: Record<string, string | undefined>;
    whenBusy?: "steer" | "followUp" | "reject";
    model?: { provider: string; modelId: string };
    thinkingLevel?: string;
    instructions?: string;
    seedEntries?: DurableSeedEntry[];
    seedWatermarkId?: string;
    ownershipStore?: DurableSubmissionOwnershipStore | null;
    reconcileAttempts?: number;
    reconcileDelayMs?: number;
  } = {},
): Promise<DurableCommandDispatchResult> {
  const parsed = parseDurableCommand(message, options.env);
  if (!parsed) return { handled: false };
  const base = executeDurableSlashCommand(sessionId, message, adapter, {
    requestId: options.requestId,
    env: options.env,
  });
  return enrichDurableDispatchWithSidecar(sessionId, base, sidecar, {
    cwd: options.cwd,
    verbose: parsed.kind === "status" ? parsed.verbose : false,
    whenBusy: options.whenBusy,
    model: options.model,
    thinkingLevel: options.thinkingLevel,
    instructions: options.instructions,
    seedEntries: options.seedEntries,
    seedWatermarkId: options.seedWatermarkId,
    ownershipStore: options.ownershipStore ?? adapter.ownershipStore,
    reconcileAttempts: options.reconcileAttempts,
    reconcileDelayMs: options.reconcileDelayMs,
  });
}
