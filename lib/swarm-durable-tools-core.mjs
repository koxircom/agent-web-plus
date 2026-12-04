import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

export const SWARM_READ_BOARD_TOOL = "swarm_read_board";
export const SWARM_POST_MESSAGE_TOOL = "swarm_post_message";
export const SWARM_SPAWN_WORKER_TOOL = "swarm_spawn_worker";

const SAFE_SWARM_ID_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/;
const SAFE_WORKER_SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/;
const MENTION_RE = /(?:^|[\s(（【\[,:;，。！？])@([a-zA-Z0-9][a-zA-Z0-9_-]{0,39}|all)\b/g;
const SECRET_TOKEN_RE =
  /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|Bearer\s+[A-Za-z0-9._-]{16,}|AIza[0-9A-Za-z_-]{20,})\b/gi;
const SENSITIVE_PATH_RE = /(?:\/(?:home|Users|root|srv|var|etc|volume\d+)\/[^\s"'`]+|[A-Za-z]:\\[^\s"'`]+)/g;

const MAX_WORKERS = 12;
const DEFAULT_READ_BOARD_LIMIT = 30;
const MAX_READ_BOARD_LIMIT = 100;
const MAX_READ_BOARD_OUTPUT_CHARS = 12_000;
const MAX_READ_BOARD_SUMMARY_CHARS = 240;
const MAX_POST_MESSAGE_BODY_CHARS = 4_000;
const MAX_TASK_CHARS = 4_000;
const LOCK_STALE_MS = 10_000;

export function resolveBoardsDirFromAgentDir(agentDir) {
  const base =
    typeof agentDir === "string" && agentDir.trim()
      ? resolve(agentDir.trim())
      : resolve(
          process.env.PI_CODING_AGENT_DIR?.trim()
          || process.env.PI_AGENT_DIR?.trim()
          || join(homedir(), ".pi", "agent"),
        );
  return join(base, "state", "swarm-boards");
}

export function sanitizeDurableSwarmText(text, options = {}) {
  if (typeof text !== "string") return "";
  const preserveNewlines = options.preserveNewlines ?? true;
  let cleaned = preserveNewlines
    ? text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, " ")
    : text.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ");

  const paths = Array.isArray(options.redactPaths) ? options.redactPaths : [];
  for (const candidate of paths) {
    const trimmed = typeof candidate === "string" ? candidate.trim() : "";
    if (!trimmed || trimmed.length < 2) continue;
    cleaned = cleaned.split(trimmed).join("[path]");
    const slashVariant = trimmed.replace(/\\/g, "/");
    if (slashVariant !== trimmed) {
      cleaned = cleaned.split(slashVariant).join("[path]");
    }
  }

  cleaned = cleaned
    .replace(SECRET_TOKEN_RE, "[redacted]")
    .replace(SENSITIVE_PATH_RE, "[path]")
    .trim();

  const maxChars = options.maxChars ?? MAX_POST_MESSAGE_BODY_CHARS;
  if (cleaned.length > maxChars) {
    return `${cleaned.slice(0, Math.max(1, maxChars - 1))}…`;
  }
  return cleaned;
}

export function parseDurableSwarmMentions(text, knownWorkers = []) {
  if (typeof text !== "string" || !text.includes("@")) return [];
  const lookup = new Map();
  for (const worker of knownWorkers) {
    if (!worker || typeof worker.name !== "string") continue;
    lookup.set(worker.name.toLowerCase(), worker.name);
    if (typeof worker.id === "string") lookup.set(worker.id.toLowerCase(), worker.name);
  }
  const found = [];
  const seen = new Set();
  MENTION_RE.lastIndex = 0;
  let match;
  while ((match = MENTION_RE.exec(text)) !== null) {
    const rawToken = match[1];
    if (!rawToken) continue;
    const lower = rawToken.toLowerCase();
    const canonical = lower === "all" ? "all" : (lookup.get(lower) ?? rawToken);
    const key = canonical.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    found.push(canonical);
  }
  return found;
}

function resolveBoardFilePath(boardsDir, swarmId) {
  if (typeof swarmId !== "string" || !SAFE_SWARM_ID_RE.test(swarmId.trim())) {
    throw new Error(`Swarm ID 格式不合法：${swarmId}`);
  }
  return join(resolve(boardsDir), `${swarmId.trim()}.json`);
}

function sleepSync(ms) {
  const buf = new SharedArrayBuffer(4);
  const arr = new Int32Array(buf);
  Atomics.wait(arr, 0, 0, Math.max(1, ms));
}

function withBoardLockSync(filePath, fn) {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const lockPath = `${filePath}.lock`;
  const deadline = Date.now() + 3_000;
  let acquired = false;
  while (!acquired) {
    try {
      const fd = openSync(lockPath, "wx", 0o600);
      writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }), "utf8");
      closeSync(fd);
      acquired = true;
    } catch (err) {
      if (err?.code !== "EEXIST") throw err;
      try {
        const st = statSync(lockPath);
        if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
          unlinkSync(lockPath);
          continue;
        }
      } catch {
        // Lock removed concurrently
      }
      if (Date.now() >= deadline) {
        throw new Error(`Swarm 看板锁等待超时：${basename(filePath)}`);
      }
      sleepSync(10);
    }
  }
  try {
    return fn();
  } finally {
    try {
      unlinkSync(lockPath);
    } catch {}
  }
}

function writeAtomicSync(filePath, contents) {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const tmpPath = join(dirname(filePath), `.${basename(filePath)}-${randomUUID()}.tmp`);
  let failed = false;
  try {
    writeFileSync(tmpPath, contents, { encoding: "utf8", flag: "wx", mode: 0o600, flush: true });
    renameSync(tmpPath, filePath);
  } catch (err) {
    failed = true;
    throw err;
  } finally {
    try {
      unlinkSync(tmpPath);
    } catch (err) {
      if (err?.code !== "ENOENT" && !failed) throw err;
    }
  }
}

function readBoardRecordSync(filePath) {
  if (!existsSync(filePath)) return null;
  const raw = readFileSync(filePath, "utf8");
  const parsed = JSON.parse(raw);
  if (parsed && typeof parsed === "object" && parsed.board && typeof parsed.board === "object") {
    return {
      version: parsed.version ?? 1,
      board: parsed.board,
      runtime: parsed.runtime ?? { workerWorktreePaths: {} },
    };
  }
  if (parsed && typeof parsed === "object" && Array.isArray(parsed.workers)) {
    return {
      version: 1,
      board: parsed,
      runtime: { workerWorktreePaths: {} },
    };
  }
  return null;
}

function collectRedactPaths(record, extra = []) {
  const out = [...extra];
  if (record?.runtime?.cwd) out.push(record.runtime.cwd);
  if (record?.runtime?.workerWorktreePaths) {
    for (const p of Object.values(record.runtime.workerWorktreePaths)) {
      if (typeof p === "string" && p.trim()) out.push(p);
    }
  }
  return out;
}

export function readDurableSwarmBoard(options) {
  const filePath = resolveBoardFilePath(options.boardsDir, options.swarmId);
  const record = readBoardRecordSync(filePath);
  if (!record?.board) {
    return { ok: false, error: `未找到 Swarm 看板：${options.swarmId}` };
  }
  const board = record.board;
  const redactPaths = collectRedactPaths(record, options.redactPaths);
  const sinceSeq =
    typeof options.sinceSeq === "number" && Number.isFinite(options.sinceSeq) && options.sinceSeq >= 0
      ? Math.floor(options.sinceSeq)
      : 0;
  const limit =
    typeof options.limit === "number" && Number.isFinite(options.limit)
      ? Math.max(1, Math.min(MAX_READ_BOARD_LIMIT, Math.floor(options.limit)))
      : DEFAULT_READ_BOARD_LIMIT;

  const messages = Array.isArray(board.messages) ? board.messages : [];
  const filtered = messages.filter((m) => Number(m?.seq ?? 0) > sinceSeq);
  const sliced = filtered.slice(-limit);
  const workers = Array.isArray(board.workers) ? board.workers : [];

  const lines = [
    `Swarm 看板: ${board.id} (${board.title || board.id})`,
    `状态: ${board.status} | 后端: ${board.executionBackend ?? "durable"} | 并发上限: ${board.maxConcurrency ?? 3} | lastSeq: ${board.lastSeq ?? messages.length}`,
    `目标: ${sanitizeDurableSwarmText(board.goal, { maxChars: 600, redactPaths, preserveNewlines: false })}`,
    "",
    `成员列表 (${workers.length}):`,
  ];
  for (const w of workers) {
    const needsPart = Array.isArray(w.needs) && w.needs.length > 0 ? ` | 依赖: ${w.needs.join(",")}` : "";
    const parentPart = w.spawnedByWorkerId ? ` | 派生自: ${w.spawnedByWorkerId}` : "";
    const summaryPart = w.summary
      ? ` | 摘要: ${sanitizeDurableSwarmText(w.summary, { maxChars: MAX_READ_BOARD_SUMMARY_CHARS, redactPaths, preserveNewlines: false })}`
      : "";
    const errorPart = w.error
      ? ` | 错误: ${sanitizeDurableSwarmText(w.error, { maxChars: MAX_READ_BOARD_SUMMARY_CHARS, redactPaths, preserveNewlines: false })}`
      : "";
    lines.push(
      `- @${w.name} [id=${w.id}, role=${w.role}, status=${w.status}, outcome=${w.outcome}, isolation=${w.effectiveIsolation ?? w.isolation}${needsPart}${parentPart}]${summaryPart}${errorPart}`,
    );
  }
  lines.push("");
  lines.push(`共享消息板 (sinceSeq=${sinceSeq}, 返回 ${sliced.length}/${filtered.length} 条):`);
  if (sliced.length === 0) {
    lines.push("- （暂无匹配的新消息）");
  } else {
    for (const msg of sliced) {
      const mList = Array.isArray(msg.mentions) ? msg.mentions : [];
      const mentionPart = mList.length > 0 ? ` [@${mList.join(", @")}]` : "";
      const body = sanitizeDurableSwarmText(msg.text, { maxChars: 600, redactPaths, preserveNewlines: false });
      lines.push(`- #${msg.seq} [${msg.kind}] ${msg.from}${mentionPart}: ${body}`);
    }
  }

  return {
    ok: true,
    text: sanitizeDurableSwarmText(lines.join("\n"), { maxChars: MAX_READ_BOARD_OUTPUT_CHARS, redactPaths }),
    details: {
      swarmId: board.id,
      status: board.status,
      lastSeq: board.lastSeq ?? messages.length,
      workerCount: workers.length,
      returnedMessages: sliced.length,
    },
  };
}

export function postDurableSwarmMessage(options) {
  const filePath = resolveBoardFilePath(options.boardsDir, options.swarmId);
  return withBoardLockSync(filePath, () => {
    const record = readBoardRecordSync(filePath);
    if (!record?.board) {
      return { ok: false, error: `未找到 Swarm 看板：${options.swarmId}` };
    }
    const board = record.board;
    const redactPaths = collectRedactPaths(record, options.redactPaths);
    const cleanBody = sanitizeDurableSwarmText(String(options.body ?? ""), {
      maxChars: MAX_POST_MESSAGE_BODY_CHARS,
      redactPaths,
    });
    if (!cleanBody) {
      return { ok: false, error: "消息正文不能为空" };
    }

    const explicitMentions = Array.isArray(options.mentions)
      ? options.mentions.map((m) => String(m || "").trim().replace(/^@+/, "")).filter(Boolean)
      : [];
    const autoMentions = parseDurableSwarmMentions(cleanBody, board.workers ?? []);
    const allMentions = [];
    const seen = new Set();
    for (const m of [...explicitMentions, ...autoMentions]) {
      const k = m.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      allMentions.push(m);
    }
    const mentionPrefix = allMentions.length > 0
      ? `${allMentions.map((m) => `@${m}`).join(" ")} `
      : "";
    const composedText = mentionPrefix && !cleanBody.includes("@")
      ? `${mentionPrefix}${cleanBody}`
      : cleanBody;

    const nowIso = new Date().toISOString();
    const nextSeq = Number(board.lastSeq ?? 0) + 1;
    const message = {
      seq: nextSeq,
      from: String(options.workerName || options.workerId || "worker").trim() || "worker",
      mentions: parseDurableSwarmMentions(composedText, board.workers ?? []),
      text: sanitizeDurableSwarmText(composedText, { maxChars: MAX_POST_MESSAGE_BODY_CHARS, redactPaths }),
      createdAt: nowIso,
      kind: "update",
      ...(options.workerId ? { workerId: String(options.workerId) } : {}),
    };
    board.messages = Array.isArray(board.messages) ? board.messages : [];
    board.messages.push(message);
    board.lastSeq = nextSeq;
    board.updatedAt = nowIso;
    writeAtomicSync(filePath, `${JSON.stringify(record, null, 2)}\n`);

    return {
      ok: true,
      message,
      toolKind: options.kind || "chat",
    };
  });
}

function normalizeWorkerSlug(name, fallbackIdx) {
  const cleaned = String(name || "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  if (cleaned && SAFE_WORKER_SLUG_RE.test(cleaned)) return cleaned;
  return `worker-${fallbackIdx + 1}`;
}

export function spawnDurableSwarmWorker(options) {
  if (options.readOnly) {
    return { ok: false, error: "只读安全策略下禁止派生新的写入型子协作节点" };
  }
  const rawName = String(options.name ?? "").trim().replace(/^@+/, "");
  const taskPrompt = String(options.prompt ?? "").trim();
  if (!rawName || !taskPrompt) {
    return { ok: false, error: "name 与 prompt 不能为空" };
  }

  const filePath = resolveBoardFilePath(options.boardsDir, options.swarmId);
  return withBoardLockSync(filePath, () => {
    const record = readBoardRecordSync(filePath);
    if (!record?.board) {
      return { ok: false, error: `未找到 Swarm 看板：${options.swarmId}` };
    }
    const board = record.board;
    const workers = Array.isArray(board.workers) ? board.workers : [];
    if (workers.length >= MAX_WORKERS) {
      return { ok: false, error: `单个 Swarm 最多支持 ${MAX_WORKERS} 个 Worker` };
    }

    const redactPaths = collectRedactPaths(record, options.redactPaths);
    const slug = normalizeWorkerSlug(rawName, workers.length);
    if (workers.some((w) => String(w.id).toLowerCase() === slug.toLowerCase() || String(w.name).toLowerCase() === rawName.toLowerCase())) {
      return { ok: false, error: `Worker 名称冲突：${rawName}` };
    }

    const byKey = new Map();
    for (const w of workers) {
      byKey.set(String(w.id).toLowerCase(), String(w.id));
      byKey.set(String(w.name).toLowerCase(), String(w.id));
    }
    const rawDeps = Array.isArray(options.dependsOn) ? options.dependsOn : [];
    const normalizedNeeds = [];
    for (const d of rawDeps) {
      const k = String(d ?? "").trim().replace(/^@+/, "").toLowerCase();
      if (!k) continue;
      const targetId = byKey.get(k);
      if (!targetId) {
        return { ok: false, error: `前置依赖节点不存在：${d}` };
      }
      if (!normalizedNeeds.includes(targetId)) normalizedNeeds.push(targetId);
    }

    const isolation = options.isolation === "shared" || options.isolation === "worktree"
      ? options.isolation
      : (board.defaultIsolation === "shared" ? "shared" : "worktree");
    const role = String(options.role || rawName).trim().slice(0, 80) || rawName;
    const nowIso = new Date().toISOString();
    const cleanTask = sanitizeDurableSwarmText(taskPrompt, { maxChars: MAX_TASK_CHARS, redactPaths });

    const newWorker = {
      id: slug,
      name: rawName.slice(0, 40),
      role,
      task: cleanTask,
      status: "waiting",
      outcome: "pending",
      needs: normalizedNeeds,
      onUpstreamFailure: "skip",
      isolation,
      gateRepairs: 0,
      maxGateRepairs: 1,
      executionBackend: board.executionBackend ?? "durable",
      ...(options.parentWorkerId ? { spawnedByWorkerId: String(options.parentWorkerId) } : {}),
      ...(typeof options.profile === "string" && options.profile.trim() ? { profile: options.profile.trim() } : {}),
      updatedAt: nowIso,
    };

    const newTask = {
      id: `task-${slug}`,
      workerId: slug,
      title: `${newWorker.name}: ${newWorker.role}`,
      description: cleanTask,
      status: "pending",
      needs: [...normalizedNeeds],
      assignee: newWorker.name,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    board.workers = [...workers, newWorker];
    board.tasks = [...(Array.isArray(board.tasks) ? board.tasks : []), newTask];
    board.messages = Array.isArray(board.messages) ? board.messages : [];
    const nextSeq = Number(board.lastSeq ?? 0) + 1;
    const callerLabel = options.parentWorkerName || options.parentWorkerId || "worker";
    const sysText = `动态派生协作节点 @${newWorker.name}（角色：${newWorker.role}，隔离：${newWorker.isolation}${normalizedNeeds.length ? `，依赖：${normalizedNeeds.join(", ")}` : ""}，发起方：@${callerLabel}）。`;
    board.messages.push({
      seq: nextSeq,
      from: "coordinator",
      mentions: [newWorker.name],
      text: sanitizeDurableSwarmText(sysText, { maxChars: MAX_POST_MESSAGE_BODY_CHARS, redactPaths }),
      createdAt: nowIso,
      kind: "system",
      workerId: newWorker.id,
    });
    board.lastSeq = nextSeq;
    board.updatedAt = nowIso;

    writeAtomicSync(filePath, `${JSON.stringify(record, null, 2)}\n`);
    return { ok: true, worker: newWorker, seq: nextSeq };
  });
}

export function summarizeDurableEntriesUsage(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return null;
  let input = 0;
  let output = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let totalTokens = 0;
  let costSum = 0;
  let hasCost = false;
  let steps = 0;

  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const msg = Array.isArray(entry.model) ? entry.model[0] : (entry.message && typeof entry.message === "object" ? entry.message : null);
    if (!msg || typeof msg !== "object") continue;
    if (msg.role !== "assistant" && entry.kind !== "pi.assistant") continue;
    const u = msg.usage;
    if (!u || typeof u !== "object") continue;
    const uIn = typeof u.input === "number" && Number.isFinite(u.input) ? u.input : 0;
    const uOut = typeof u.output === "number" && Number.isFinite(u.output) ? u.output : 0;
    const uCr = typeof u.cacheRead === "number" && Number.isFinite(u.cacheRead) ? u.cacheRead : 0;
    const uCw = typeof u.cacheWrite === "number" && Number.isFinite(u.cacheWrite) ? u.cacheWrite : 0;
    const uTot = typeof u.totalTokens === "number" && Number.isFinite(u.totalTokens)
      ? u.totalTokens
      : uIn + uOut + uCr + uCw;
    input += uIn;
    output += uOut;
    cacheRead += uCr;
    cacheWrite += uCw;
    totalTokens += uTot;
    steps += 1;
    const cObj = u.cost && typeof u.cost === "object" ? u.cost : null;
    const cVal = cObj && typeof cObj.total === "number" && Number.isFinite(cObj.total) && cObj.total >= 0
      ? cObj.total
      : (typeof u.cost === "number" && Number.isFinite(u.cost) && u.cost >= 0 ? u.cost : null);
    if (cVal !== null) {
      costSum += cVal;
      hasCost = true;
    }
  }

  if (totalTokens <= 0 && steps === 0) return null;
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    totalTokens: totalTokens || input + output + cacheRead + cacheWrite,
    cost: hasCost ? costSum : null,
    steps,
  };
}
