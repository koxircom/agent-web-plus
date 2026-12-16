import {
  SWARM_DEFAULT_CONCURRENCY,
  SWARM_MAX_CONCURRENCY,
  SWARM_MIN_CONCURRENCY,
  type SwarmBoard,
  type SwarmBoardSummary,
  type SwarmExecutionBackend,
  type SwarmIsolationMode,
  type SwarmMessage,
  type SwarmWorker,
} from "./swarm-types.ts";

/**
 * Pure isomorphic `/swarm` slash-command parser and async dispatcher.
 * Zero Node.js / FS imports so both server RPC handlers and UI helpers
 * can share the exact same command grammar.
 */

export const SWARM_COMMAND_NAME = "swarm" as const;

export interface SwarmStartCommandOptions {
  maxConcurrency: number;
  isolation: SwarmIsolationMode;
  executionBackend?: SwarmExecutionBackend;
  chain?: string;
  gateCommand?: string;
  gateExpect?: string;
  workers?: string[];
  autoPlan?: boolean;
}

export type ParsedSwarmCommand =
  | {
      kind: "start";
      raw: string;
      goal: string;
      options: SwarmStartCommandOptions;
    }
  | {
      kind: "status";
      raw: string;
      swarmId?: string;
    }
  | {
      kind: "stop";
      raw: string;
      swarmId?: string;
      reason?: string;
    }
  | {
      kind: "resume";
      raw: string;
      swarmId?: string;
    }
  | {
      kind: "steer";
      raw: string;
      swarmId?: string;
      worker: string;
      instruction: string;
    }
  | {
      kind: "help";
      raw: string;
      error?: string;
    };

export interface SwarmCommandContext {
  sessionId: string;
  cwd?: string;
}

export interface SwarmCommandAdapter {
  startSwarm(params: {
    sessionId: string;
    cwd?: string;
    goal: string;
    maxConcurrency: number;
    isolation: SwarmIsolationMode;
    executionBackend?: SwarmExecutionBackend;
    chain?: string;
    gateCommand?: string;
    gateExpect?: string;
    workers?: string[];
    autoPlan?: boolean;
  }): Promise<SwarmBoard>;
  getStatus(params: {
    sessionId: string;
    swarmId?: string;
  }): Promise<{
    board: SwarmBoard | null;
    boards: SwarmBoardSummary[];
  }>;
  stopSwarm(params: {
    sessionId: string;
    swarmId?: string;
    reason?: string;
  }): Promise<{
    board: SwarmBoard | null;
    stoppedWorkers: string[];
  }>;
  resumeSwarm?(params: {
    sessionId: string;
    swarmId?: string;
  }): Promise<{
    board: SwarmBoard | null;
  }>;
  steerWorker(params: {
    sessionId: string;
    swarmId?: string;
    worker: string;
    instruction: string;
  }): Promise<{
    board: SwarmBoard;
    worker: SwarmWorker;
    message: SwarmMessage;
    deliveredToRuntime: boolean;
  }>;
}

export type SwarmCommandDispatchResult =
  | { handled: false }
  | {
      handled: true;
      subcommand: "start" | "status" | "stop" | "resume" | "steer" | "help";
      ok: boolean;
      text: string;
      swarm?: SwarmBoard | null;
      swarms?: SwarmBoardSummary[];
    };

function hasAsciiPathBoundaryBefore(text: string, index: number): boolean {
  if (index <= 0) return false;
  return /[a-zA-Z0-9._/:-]/.test(text[index - 1]);
}

function isInsideBackticks(text: string, targetIndex: number): boolean {
  let inFence: { marker: string; size: number } | null = null;
  let inlineTicks = 0;
  let i = 0;
  while (i < targetIndex) {
    const atLineStart = i === 0 || text[i - 1] === "\n";
    if (atLineStart && inlineTicks === 0) {
      const nl = text.indexOf("\n", i);
      const lineEnd = nl === -1 ? text.length : nl + 1;
      const line = text.slice(i, lineEnd);
      const fenceMatch = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)/.exec(line);
      if (inFence) {
        if (new RegExp(`^ {0,3}${inFence.marker}{${inFence.size},}[ \\t\\r\\n]*$`).test(line)) {
          inFence = null;
        }
        i = lineEnd;
        continue;
      }
      if (fenceMatch) {
        const marker = fenceMatch[1][0];
        const info = fenceMatch[2] ?? "";
        if (marker !== "`" || !info.includes("`")) {
          inFence = { marker, size: fenceMatch[1].length };
          i = lineEnd;
          continue;
        }
      }
    }
    if (!inFence && text[i] === "`") {
      let count = 0;
      while (i + count < text.length && text[i + count] === "`") count += 1;
      if (inlineTicks === 0) {
        inlineTicks = count;
      } else if (inlineTicks === count) {
        inlineTicks = 0;
      }
      i += count;
      continue;
    }
    i += 1;
  }
  return Boolean(inFence) || inlineTicks > 0;
}

function extractTrailingSwarmCommand(
  message: string,
): { goal: string; options: SwarmStartCommandOptions } | null {
  if (typeof message !== "string") return null;
  const trimmedStart = message.trimStart();
  const cmdLower = `/${SWARM_COMMAND_NAME}`;
  if (trimmedStart.toLowerCase().startsWith(cmdLower)) {
    const next = trimmedStart[cmdLower.length];
    if (next === undefined || /\s/.test(next)) return null;
  }

  const re = new RegExp(`/${SWARM_COMMAND_NAME}(?=$|\\s)`, "gi");
  let lastValidIndex = -1;
  let match: RegExpExecArray | null;
  while ((match = re.exec(message)) !== null) {
    lastValidIndex = match.index;
  }
  if (lastValidIndex < 0) return null;
  if (hasAsciiPathBoundaryBefore(message, lastValidIndex)) return null;
  if (isInsideBackticks(message, lastValidIndex)) return null;

  const goal = message.slice(0, lastValidIndex).trim();
  if (!goal) return null;

  const after = message.slice(lastValidIndex + cmdLower.length).trim();
  if (!after) {
    return {
      goal,
      options: { maxConcurrency: SWARM_DEFAULT_CONCURRENCY, isolation: "worktree" },
    };
  }
  const parsedSuffix = parseStartOptions(after);
  if (parsedSuffix.error || parsedSuffix.rest.length > 0) return null;
  return { goal, options: parsedSuffix.options };
}

export function isSwarmCommandText(message: string): boolean {
  if (typeof message !== "string") return false;
  const trimmed = message.trimStart();
  if (trimmed.toLowerCase().startsWith(`/${SWARM_COMMAND_NAME}`)) {
    const next = trimmed[SWARM_COMMAND_NAME.length + 1];
    return next === undefined || /\s/.test(next);
  }
  return extractTrailingSwarmCommand(message) !== null;
}

export function isBareSwarmCommandText(message: string): boolean {
  return typeof message === "string" && message.trim().toLowerCase() === `/${SWARM_COMMAND_NAME}`;
}

/**
 * Consume one shell-like argument token from the start of `input`,
 * supporting single/double quoted strings for flag values (e.g. `--gate "npm run test"`).
 */
function consumeToken(input: string): { value: string; rest: string; error?: string } | null {
  const trimmed = input.trimStart();
  if (!trimmed) return null;

  const first = trimmed[0];
  if (first === '"' || first === "'") {
    const quote = first;
    let out = "";
    let i = 1;
    while (i < trimmed.length) {
      const ch = trimmed[i];
      if (quote === '"' && ch === "\\" && i + 1 < trimmed.length) {
        out += trimmed[i + 1];
        i += 2;
        continue;
      }
      if (ch === quote) {
        return { value: out, rest: trimmed.slice(i + 1) };
      }
      out += ch;
      i += 1;
    }
    return { value: out, rest: "", error: `引号未闭合：${quote}` };
  }

  const match = /^(\S+)([\s\S]*)$/.exec(trimmed);
  if (!match) return null;
  return { value: match[1], rest: match[2] };
}

function parseConcurrencyValue(rawValue: string): { ok: true; value: number } | { ok: false; error: string } {
  const parsed = Number(rawValue);
  if (
    !Number.isInteger(parsed)
    || parsed < SWARM_MIN_CONCURRENCY
    || parsed > SWARM_MAX_CONCURRENCY
  ) {
    return {
      ok: false,
      error: `并发数必须为 ${SWARM_MIN_CONCURRENCY}–${SWARM_MAX_CONCURRENCY} 之间的整数，收到：${rawValue}`,
    };
  }
  return { ok: true, value: parsed };
}

function parseIsolationValue(rawValue: string): { ok: true; value: SwarmIsolationMode } | { ok: false; error: string } {
  const lower = rawValue.trim().toLowerCase();
  if (lower === "worktree" || lower === "shared") {
    return { ok: true, value: lower };
  }
  return {
    ok: false,
    error: `隔离模式仅支持 worktree 或 shared，收到：${rawValue}`,
  };
}

function parseWorkerList(rawValue: string): string[] {
  return rawValue
    .split(/[,，]+/)
    .map((s) => s.trim().replace(/^@+/, ""))
    .filter(Boolean);
}

function parseStartOptions(input: string): {
  options: SwarmStartCommandOptions;
  rest: string;
  escaped: boolean;
  error?: string;
} {
  const options: SwarmStartCommandOptions = {
    maxConcurrency: SWARM_DEFAULT_CONCURRENCY,
    isolation: "worktree",
  };
  let cursor = input.trimStart();
  let escaped = false;

  while (cursor.startsWith("-")) {
    const tok = consumeToken(cursor);
    if (!tok) break;
    if (tok.error) {
      return { options, rest: "", escaped, error: tok.error };
    }
    const token = tok.value;

    if (token === "--") {
      cursor = tok.rest.trimStart();
      escaped = true;
      break;
    }

    if (token === "--shared") {
      options.isolation = "shared";
      cursor = tok.rest.trimStart();
      continue;
    }
    if (token === "--worktree") {
      options.isolation = "worktree";
      cursor = tok.rest.trimStart();
      continue;
    }
    if (token === "--auto") {
      options.autoPlan = true;
      cursor = tok.rest.trimStart();
      continue;
    }
    if (token === "--no-auto") {
      options.autoPlan = false;
      cursor = tok.rest.trimStart();
      continue;
    }
    if (token === "--durable") {
      options.executionBackend = "durable";
      cursor = tok.rest.trimStart();
      continue;
    }
    if (token === "--subagent" || token === "--no-durable") {
      options.executionBackend = "subagent";
      cursor = tok.rest.trimStart();
      continue;
    }

    if (token === "--chain") {
      const next = consumeToken(tok.rest);
      if (!next || next.error || !next.value.trim()) {
        return { options, rest: "", escaped, error: next?.error ?? "--chain 缺少流水线模板名称" };
      }
      options.chain = next.value.trim();
      cursor = next.rest.trimStart();
      continue;
    }
    if (token.startsWith("--chain=")) {
      const val = token.slice("--chain=".length).trim();
      if (!val) return { options, rest: "", escaped, error: "--chain 缺少流水线模板名称" };
      options.chain = val;
      cursor = tok.rest.trimStart();
      continue;
    }

    if (token === "-c" || token === "--concurrency") {
      const next = consumeToken(tok.rest);
      if (!next || next.error) {
        return { options, rest: "", escaped, error: next?.error ?? `${token} 缺少并发数参数` };
      }
      const parsed = parseConcurrencyValue(next.value);
      if (!parsed.ok) return { options, rest: "", escaped, error: parsed.error };
      options.maxConcurrency = parsed.value;
      cursor = next.rest.trimStart();
      continue;
    }
    if (token.startsWith("--concurrency=")) {
      const parsed = parseConcurrencyValue(token.slice("--concurrency=".length));
      if (!parsed.ok) return { options, rest: "", escaped, error: parsed.error };
      options.maxConcurrency = parsed.value;
      cursor = tok.rest.trimStart();
      continue;
    }

    if (token === "--isolation") {
      const next = consumeToken(tok.rest);
      if (!next || next.error) {
        return { options, rest: "", escaped, error: next?.error ?? "--isolation 缺少隔离模式参数" };
      }
      const parsed = parseIsolationValue(next.value);
      if (!parsed.ok) return { options, rest: "", escaped, error: parsed.error };
      options.isolation = parsed.value;
      cursor = next.rest.trimStart();
      continue;
    }
    if (token.startsWith("--isolation=")) {
      const parsed = parseIsolationValue(token.slice("--isolation=".length));
      if (!parsed.ok) return { options, rest: "", escaped, error: parsed.error };
      options.isolation = parsed.value;
      cursor = tok.rest.trimStart();
      continue;
    }

    if (token === "--gate") {
      const next = consumeToken(tok.rest);
      if (!next || next.error || !next.value.trim()) {
        return { options, rest: "", escaped, error: next?.error ?? "--gate 缺少校验命令" };
      }
      options.gateCommand = next.value.trim();
      cursor = next.rest.trimStart();
      continue;
    }
    if (token.startsWith("--gate=")) {
      const val = token.slice("--gate=".length).trim();
      if (!val) return { options, rest: "", escaped, error: "--gate 缺少校验命令" };
      options.gateCommand = val;
      cursor = tok.rest.trimStart();
      continue;
    }

    if (token === "--expect") {
      const next = consumeToken(tok.rest);
      if (!next || next.error || !next.value.trim()) {
        return { options, rest: "", escaped, error: next?.error ?? "--expect 缺少输出断言" };
      }
      options.gateExpect = next.value.trim();
      cursor = next.rest.trimStart();
      continue;
    }
    if (token.startsWith("--expect=")) {
      const val = token.slice("--expect=".length).trim();
      if (!val) return { options, rest: "", escaped, error: "--expect 缺少输出断言" };
      options.gateExpect = val;
      cursor = tok.rest.trimStart();
      continue;
    }

    if (token === "--workers" || token === "-w") {
      const next = consumeToken(tok.rest);
      if (!next || next.error) {
        return { options, rest: "", escaped, error: next?.error ?? `${token} 缺少 Worker 列表` };
      }
      const workers = parseWorkerList(next.value);
      if (workers.length === 0) {
        return { options, rest: "", escaped, error: `${token} 至少需要指定 1 个 Worker 名称` };
      }
      options.workers = workers;
      cursor = next.rest.trimStart();
      continue;
    }
    if (token.startsWith("--workers=")) {
      const workers = parseWorkerList(token.slice("--workers=".length));
      if (workers.length === 0) {
        return { options, rest: "", escaped, error: "--workers 至少需要指定 1 个 Worker 名称" };
      }
      options.workers = workers;
      cursor = tok.rest.trimStart();
      continue;
    }

    // Stop consuming flags if unknown option encountered
    return { options, rest: "", escaped, error: `未知的 /swarm 参数：${token}` };
  }

  return { options, rest: cursor.trim(), escaped };
}

export function parseSwarmCommand(raw: string): ParsedSwarmCommand | null {
  if (!isSwarmCommandText(raw)) return null;
  const trailing = extractTrailingSwarmCommand(raw);
  if (trailing) {
    return {
      kind: "start",
      raw,
      goal: trailing.goal,
      options: trailing.options,
    };
  }
  const trimmed = raw.trim();
  const afterName = trimmed.slice(`/${SWARM_COMMAND_NAME}`.length).trim();

  if (!afterName) {
    return { kind: "help", raw };
  }

  const first = consumeToken(afterName);
  if (!first) {
    return { kind: "help", raw };
  }
  if (first.error) {
    return { kind: "help", raw, error: first.error };
  }

  const sub = first.value.toLowerCase();
  const rest = first.rest.trim();

  if (sub === "help" || sub === "--help" || sub === "-h") {
    return { kind: "help", raw };
  }

  if (sub === "status") {
    if (!rest) return { kind: "status", raw };
    const idTok = consumeToken(rest);
    if (!idTok || idTok.error) {
      return { kind: "help", raw, error: idTok?.error ?? "无效的 status 参数" };
    }
    return { kind: "status", raw, swarmId: idTok.value };
  }

  if (sub === "stop") {
    if (!rest) return { kind: "stop", raw };
    const idTok = consumeToken(rest);
    if (!idTok || idTok.error) {
      return { kind: "help", raw, error: idTok?.error ?? "无效的 stop 参数" };
    }
    const reason = idTok.rest.trim();
    return {
      kind: "stop",
      raw,
      swarmId: idTok.value,
      ...(reason ? { reason } : {}),
    };
  }

  if (sub === "resume") {
    if (!rest) return { kind: "resume", raw };
    const idTok = consumeToken(rest);
    if (!idTok || idTok.error) {
      return { kind: "help", raw, error: idTok?.error ?? "无效的 resume 参数" };
    }
    return {
      kind: "resume",
      raw,
      swarmId: idTok.value,
    };
  }

  if (sub === "steer") {
    let cursor = rest;
    let swarmId: string | undefined;

    if (cursor.startsWith("--id=") || cursor.startsWith("--swarm=")) {
      const tok = consumeToken(cursor);
      if (tok && !tok.error) {
        swarmId = tok.value.slice(tok.value.indexOf("=") + 1).trim() || undefined;
        cursor = tok.rest.trim();
      }
    } else if (cursor.startsWith("--id ") || cursor.startsWith("--swarm ")) {
      const flagTok = consumeToken(cursor);
      const valTok = flagTok ? consumeToken(flagTok.rest) : null;
      if (!valTok || valTok.error || !valTok.value.trim()) {
        return { kind: "help", raw, error: "缺少 Swarm ID，用法：/swarm steer [--id <swarmId>] <worker> <指令>" };
      }
      swarmId = valTok.value.trim();
      cursor = valTok.rest.trim();
    }

    const workerTok = consumeToken(cursor);
    if (!workerTok || workerTok.error) {
      return { kind: "help", raw, error: "缺少目标 Worker 与纠偏指令，用法：/swarm steer <worker> <指令>" };
    }
    const worker = workerTok.value.replace(/^@+/, "").trim();
    const instruction = workerTok.rest.trim();
    if (!worker) {
      return { kind: "help", raw, error: "目标 Worker 名称不能为空" };
    }
    if (!instruction) {
      return { kind: "help", raw, error: "缺少纠偏指令，用法：/swarm steer <worker> <指令>" };
    }
    return {
      kind: "steer",
      raw,
      ...(swarmId ? { swarmId } : {}),
      worker,
      instruction,
    };
  }

  const parsedOptions = parseStartOptions(afterName);
  if (parsedOptions.error) {
    return { kind: "help", raw, error: parsedOptions.error };
  }
  if (!parsedOptions.rest) {
    return { kind: "help", raw, error: "请提供协作目标描述，例如：/swarm 并行补齐后端接口与单测" };
  }

  return {
    kind: "start",
    raw,
    goal: parsedOptions.rest,
    options: parsedOptions.options,
  };
}

export function formatSwarmHelpText(error?: string): string {
  const lines: string[] = [];
  if (error) {
    lines.push(`参数错误：${error}`);
    lines.push("");
  }
  lines.push("原生 /swarm 多 Agent 协作命令用法：");
  lines.push("- `/swarm <目标>`：创建并启动多 Agent 协作任务（默认自动只读侦察拆解，支持 `--durable`、`--auto` / `--no-auto`、`--chain feature|audit|parallel-fix`、`--concurrency 1-6`、`--isolation worktree|shared`、`--gate \"<命令>\"`、`--expect \"<断言>\"`、`--workers a,b`）");
  lines.push("- `/swarm status [id]`：查看当前或指定 Swarm 协作看板状态");
  lines.push("- `/swarm resume [id]`：从断点恢复执行已中断或未完成的 Swarm 协作看板");
  lines.push("- `/swarm stop [id]`：中止当前或指定 Swarm 的全部运行中 Worker");
  lines.push("- `/swarm steer <worker> <指令>`：向指定 Worker 发送中途纠偏指令并记录到共享消息板");
  lines.push("- `/swarm help`：显示此帮助信息");
  return lines.join("\n");
}

const BOARD_STATUS_LABELS: Record<SwarmBoard["status"], string> = {
  idle: "待启动",
  planning: "规划中",
  running: "运行中",
  interrupted: "已中断·可恢复",
  completed: "已完成",
  partial: "部分完成",
  failed: "失败",
  aborted: "已中止",
};

const WORKER_STATUS_LABELS: Record<SwarmWorker["status"], string> = {
  waiting: "等待中",
  working: "运行中",
  waiting_decision: "待拍板",
  done: "已完成",
  blocked: "已阻断",
  failed: "失败",
  aborted: "已中止",
  skipped: "已跳过",
};

export function formatSwarmStatusSummary(board: SwarmBoard): string {
  const header = `Swarm 看板 ${board.id}｜状态：${BOARD_STATUS_LABELS[board.status]}｜并发：${board.maxConcurrency}｜Worker：${board.workers.length}`;
  const workerLines = board.workers.map((w) => {
    const branchPart = w.worktreeBranch ? ` [${w.worktreeBranch}]` : "";
    const gatePart = w.gateResult ? `｜门禁:${w.gateResult.status}` : "";
    return `- ${w.name} (${w.role}): ${WORKER_STATUS_LABELS[w.status]} / outcome=${w.outcome}${branchPart}${gatePart}`;
  });
  return [header, `目标：${board.goal}`, ...workerLines].join("\n");
}

export async function executeSwarmSlashCommand(
  context: SwarmCommandContext,
  rawMessage: string,
  adapter: SwarmCommandAdapter,
): Promise<SwarmCommandDispatchResult> {
  const parsed = parseSwarmCommand(rawMessage);
  if (!parsed) return { handled: false };

  if (parsed.kind === "help") {
    return {
      handled: true,
      subcommand: "help",
      ok: !parsed.error,
      text: formatSwarmHelpText(parsed.error),
    };
  }

  try {
    if (parsed.kind === "start") {
      const board = await adapter.startSwarm({
        sessionId: context.sessionId,
        cwd: context.cwd,
        goal: parsed.goal,
        maxConcurrency: parsed.options.maxConcurrency,
        isolation: parsed.options.isolation,
        ...(parsed.options.executionBackend ? { executionBackend: parsed.options.executionBackend } : {}),
        ...(parsed.options.chain ? { chain: parsed.options.chain } : {}),
        ...(parsed.options.gateCommand ? { gateCommand: parsed.options.gateCommand } : {}),
        ...(parsed.options.gateExpect ? { gateExpect: parsed.options.gateExpect } : {}),
        ...(parsed.options.workers ? { workers: parsed.options.workers } : {}),
        ...(parsed.options.autoPlan !== undefined ? { autoPlan: parsed.options.autoPlan } : {}),
      });
      return {
        handled: true,
        subcommand: "start",
        ok: true,
        swarm: board,
        text: `已启动 Swarm 协作看板 ${board.id}（${board.workers.length} 个 Worker，并发上限 ${board.maxConcurrency}）。\n${formatSwarmStatusSummary(board)}`,
      };
    }

    if (parsed.kind === "status") {
      const result = await adapter.getStatus({
        sessionId: context.sessionId,
        swarmId: parsed.swarmId,
      });
      if (result.board) {
        return {
          handled: true,
          subcommand: "status",
          ok: true,
          swarm: result.board,
          swarms: result.boards,
          text: formatSwarmStatusSummary(result.board),
        };
      }
      if (result.boards.length === 0) {
        return {
          handled: true,
          subcommand: "status",
          ok: true,
          swarm: null,
          swarms: [],
          text: "当前暂无 Swarm 协作看板。可使用 `/swarm <目标>` 创建新的协作任务。",
        };
      }
      const listLines = result.boards
        .slice(0, 8)
        .map((b) => `- ${b.id}：${b.title}（${BOARD_STATUS_LABELS[b.status]}，${b.completedWorkers}/${b.workerCount} 通过）`);
      return {
        handled: true,
        subcommand: "status",
        ok: true,
        swarm: null,
        swarms: result.boards,
        text: `当前共有 ${result.boards.length} 个 Swarm 看板：\n${listLines.join("\n")}`,
      };
    }

    if (parsed.kind === "stop") {
      const result = await adapter.stopSwarm({
        sessionId: context.sessionId,
        swarmId: parsed.swarmId,
        reason: parsed.reason,
      });
      if (!result.board) {
        return {
          handled: true,
          subcommand: "stop",
          ok: false,
          swarm: null,
          text: parsed.swarmId
            ? `未找到指定的 Swarm 看板：${parsed.swarmId}`
            : "当前没有正在运行的 Swarm 协作任务。",
        };
      }
      return {
        handled: true,
        subcommand: "stop",
        ok: true,
        swarm: result.board,
        text: `已中止 Swarm 看板 ${result.board.id}（受影响 Worker：${result.stoppedWorkers.length} 个）。`,
      };
    }

    if (parsed.kind === "resume") {
      if (!adapter.resumeSwarm) {
        return {
          handled: true,
          subcommand: "resume",
          ok: false,
          text: "当前运行环境暂不支持通过斜杠命令恢复 Swarm，请在右侧协作看板点击「恢复执行」。",
        };
      }
      const resumed = await adapter.resumeSwarm({
        sessionId: context.sessionId,
        swarmId: parsed.swarmId,
      });
      if (!resumed.board) {
        return {
          handled: true,
          subcommand: "resume",
          ok: false,
          swarm: null,
          text: parsed.swarmId
            ? `未找到可恢复的 Swarm 看板：${parsed.swarmId}`
            : "当前没有可恢复的 Swarm 协作看板。",
        };
      }
      return {
        handled: true,
        subcommand: "resume",
        ok: true,
        swarm: resumed.board,
        text: `已从断点恢复 Swarm 协作看板 ${resumed.board.id}（第 ${resumed.board.resumeCount ?? 1} 次续跑）。\n${formatSwarmStatusSummary(resumed.board)}`,
      };
    }

    // steer
    const steered = await adapter.steerWorker({
      sessionId: context.sessionId,
      swarmId: parsed.swarmId,
      worker: parsed.worker,
      instruction: parsed.instruction,
    });
    const deliveryNote = steered.deliveredToRuntime
      ? "已实时送达运行中 Worker 并写入共享消息板"
      : "已记录至共享消息板（Worker 当前未处于运行态）";
    return {
      handled: true,
      subcommand: "steer",
      ok: true,
      swarm: steered.board,
      text: `已向 @${steered.worker.name} 发送纠偏指令（#${steered.message.seq}，${deliveryNote}）。`,
    };
  } catch (error) {
    return {
      handled: true,
      subcommand: parsed.kind,
      ok: false,
      text: error instanceof Error ? error.message : String(error),
    };
  }
}
