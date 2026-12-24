#!/usr/bin/env node
/**
 * Independent Pi Durable Sidecar Worker (`bin/awp-durable-worker.mjs`).
 *
 * Runs strictly out-of-process from Next.js to satisfy `@earendil-works/pi-durable`'s
 * single-writer SQLite WAL storage ownership constraint, fault isolation, and
 * cross-restart task persistence (`Harness.open` + `harness.resume()`).
 *
 * IPC security:
 * - Prefers a `0o600` Unix Domain Socket (`<data-dir>/durable/worker.sock`) on POSIX
 *   when path length fits within OS `sun_path` limits.
 * - Falls back on Windows (or explicit `--transport=tcp` / long temp paths) to
 *   `127.0.0.1` on an OS-assigned ephemeral port (`port: 0`), never binding any
 *   non-loopback interface.
 * - Generates a fresh cryptographic Bearer token per startup, stored atomically
 *   with `0o600` permissions in `<data-dir>/durable/worker-runtime.json`.
 * - Enforces single-writer SQLite ownership via atomic `O_EXCL` PID lock
 *   (`<data-dir>/durable/worker.lock`).
 */

import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { getAgentDir, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { arr, int, lit, obj, opt, str, union } from "@earendil-works/pi-schema";
import {
  AssistantEntry,
  ConversationBusy,
  createRegistry,
  defineDoc,
  defineExtension,
  defineTask,
  defineTool,
  Harness,
  hook,
  LiveDoc,
  ReadOnlySession,
  ROOT_CONVERSATION_ID,
  ToolResultEntry,
  ToolTask,
  UserEntry,
} from "@earendil-works/pi-durable";
import {
  evaluateToolCallSafety,
  NO_UI_CONFIRM_BLOCK_REASON,
  readToolSafetyPolicySync,
} from "../lib/tool-safety-policy-core.mjs";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { CodingTools } from "@earendil-works/pi-durable/tools";
import {
  createAwpParityExtension,
  createDurableMcpBridge,
  createDurableToolSearchExtension,
  invalidateDurablePromptContextCache,
  RESERVED_BUILTIN_TOOL_NAMES,
  resolveDurableAgentDir,
} from "../lib/durable-parity-bridge.mjs";
import { createDurableExtensionBridge } from "../lib/durable-extension-bridge.mjs";
import {
  postDurableSwarmMessage,
  readDurableSwarmBoard,
  resolveBoardsDirFromAgentDir,
  spawnDurableSwarmWorker,
} from "../lib/swarm-durable-tools-core.mjs";

const WORKER_VERSION = 1;
const DURABLE_SDK_VERSION = (() => {
  try {
    const pkgPath = fileURLToPath(new URL("../node_modules/@earendil-works/pi-durable/package.json", import.meta.url));
    const parsed = JSON.parse(readFileSync(pkgPath, "utf8"));
    return typeof parsed?.version === "string" && parsed.version.trim() ? parsed.version.trim() : null;
  } catch {
    return null;
  }
})();
const MAX_JSON_BODY_BYTES = 4 * 1024 * 1024;
const MAX_PROMPT_SUMMARY_CHARS = 200;
const MAX_STORED_SUBMISSIONS = 500;
const MAX_DEFER_MS = 24 * 60 * 60 * 1_000;
const MAX_UNIX_SOCKET_PATH_BYTES = 96;
const SSE_KEEPALIVE_MS = 25_000;
const CONVERSATION_STREAM_HEARTBEAT_MS = 20_000;
const FAUX_PROVIDER_NAME = "faux-durable";
const FAUX_MODEL_ID = "faux-durable-1";

// ---------------------------------------------------------------------------
// Durable schema definitions (persisted inside SQLite WAL alongside Harness)
// ---------------------------------------------------------------------------

const AwpDeferredDispatchTask = defineTask({
  name: "awp.durable.deferred_dispatch",
  version: 1,
  initial: () => ({ phase: "sleep" }),
  phases: {
    sleep: async (task, runtime, context) => {
      const wakeAt =
        typeof task.input?.wakeAt === "number" && Number.isFinite(task.input.wakeAt)
          ? task.input.wakeAt
          : runtime.now();
      if (wakeAt <= runtime.now()) {
        await runtime.commit(
          () => ({ status: "running", checkpoint: { phase: "dispatch" } }),
          context,
        );
        return;
      }
      await runtime.sleepUntil(wakeAt, { phase: "dispatch" }, context);
    },
    dispatch: async (task, runtime, context) => {
      const now = runtime.now();
      await runtime.commit(
        () => ({
          status: "terminal",
          outcome: {
            status: "completed",
            result: {
              sessionId: String(task.input?.sessionId ?? "root"),
              requestId: String(task.input?.requestId ?? ""),
              dispatchedAt: now,
            },
          },
        }),
        context,
      );
    },
  },
  abort: (_task, runtime, context) =>
    runtime.commit(
      () => ({ status: "terminal", outcome: { status: "aborted" } }),
      context,
    ),
});

export function createAwpToolSafetyPolicyExtension(options = {}) {
  const agentDir = options.agentDir;
  const readOnlyConversationIds = options.readOnlyConversationIds;
  return defineExtension({
    name: "awp-tool-safety-policy",
    hooks: [
      hook(ToolTask, {
        beforeTool(call, api) {
          const convReadOnly = Boolean(
            api?.conversationId != null && readOnlyConversationIds?.has?.(api.conversationId),
          );
          const policy = readToolSafetyPolicySync(agentDir);
          const effectiveMode = convReadOnly ? "read_only" : policy.mode;
          if (effectiveMode === "auto") return undefined;
          const decision = evaluateToolCallSafety(
            effectiveMode,
            String(call?.name ?? ""),
            call?.arguments && typeof call.arguments === "object" && !Array.isArray(call.arguments)
              ? call.arguments
              : null,
            undefined,
          );
          if (decision.decision === "block") {
            return { block: decision.reason };
          }
          if (decision.decision === "confirm") {
            return { block: NO_UI_CONFIRM_BLOCK_REASON };
          }
          return undefined;
        },
      }),
    ],
  });
}

const AwpDurableExtension = defineExtension({
  name: "awp-durable",
  tasks: [AwpDeferredDispatchTask],
});

const AwpSessionRegistryDoc = defineDoc({
  kind: "awp.durable.session_registry",
  version: 1,
  scope: "session",
  initial: () => ({
    bySessionId: {},
    byConversationId: {},
    submissionsByRequestId: {},
    syncBySessionId: {},
    readOnlyByConversationId: {},
    cwdByConversationId: {},
    swarmByConversationId: {},
  }),
  checkpointWhen: () => true,
});

// ---------------------------------------------------------------------------
// CLI & path helpers
// ---------------------------------------------------------------------------

function resolveDefaultDataDir(env = process.env) {
  const explicit = env.PI_WEB_DURABLE_DATA_DIR?.trim();
  if (explicit) return resolve(explicit);
  const agentDir =
    env.PI_CODING_AGENT_DIR?.trim()
    || env.PI_AGENT_DIR?.trim()
    || join(homedir(), ".pi", "agent");
  return resolve(agentDir);
}

export function parseWorkerCliArgs(argv = process.argv.slice(2), env = process.env) {
  let dataDir = resolveDefaultDataDir(env);
  let explicitAgentDir = undefined;
  let dbPath = env.PI_WEB_DURABLE_SQLITE_PATH?.trim() || undefined;
  let socketPath = env.PI_WEB_DURABLE_SOCKET_PATH?.trim() || undefined;
  let transport = (env.PI_WEB_DURABLE_TRANSPORT?.trim().toLowerCase() || "auto");
  let host = env.PI_WEB_DURABLE_BIND_HOST?.trim() || undefined;
  let advertiseHost = env.PI_WEB_DURABLE_ADVERTISE_HOST?.trim() || undefined;
  let port = undefined;
  if (env.PI_WEB_DURABLE_PORT?.trim()) {
    const parsedPort = Number.parseInt(env.PI_WEB_DURABLE_PORT.trim(), 10);
    if (Number.isInteger(parsedPort) && parsedPort >= 0 && parsedPort <= 65535) {
      port = parsedPort;
    }
  }
  let idleTimeoutMs = Number.parseInt(env.PI_WEB_DURABLE_IDLE_TIMEOUT_MS || "0", 10);
  if (!Number.isFinite(idleTimeoutMs) || idleTimeoutMs < 0) idleTimeoutMs = 0;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--data-dir" && argv[i + 1]) {
      dataDir = resolve(argv[++i]);
    } else if (arg.startsWith("--data-dir=")) {
      dataDir = resolve(arg.slice("--data-dir=".length));
    } else if (arg === "--agent-dir" && argv[i + 1]) {
      explicitAgentDir = resolve(argv[++i]);
      dataDir = explicitAgentDir;
    } else if (arg.startsWith("--agent-dir=")) {
      explicitAgentDir = resolve(arg.slice("--agent-dir=".length));
      dataDir = explicitAgentDir;
    } else if (arg === "--db-path" && argv[i + 1]) {
      dbPath = resolve(argv[++i]);
    } else if (arg.startsWith("--db-path=")) {
      dbPath = resolve(arg.slice("--db-path=".length));
    } else if (arg === "--socket-path" && argv[i + 1]) {
      socketPath = resolve(argv[++i]);
    } else if (arg.startsWith("--socket-path=")) {
      socketPath = resolve(arg.slice("--socket-path=".length));
    } else if (arg === "--transport" && argv[i + 1]) {
      transport = argv[++i].trim().toLowerCase();
    } else if (arg.startsWith("--transport=")) {
      transport = arg.slice("--transport=".length).trim().toLowerCase();
    } else if (arg === "--host" && argv[i + 1]) {
      host = argv[++i].trim();
    } else if (arg.startsWith("--host=")) {
      host = arg.slice("--host=".length).trim();
    } else if (arg === "--advertise-host" && argv[i + 1]) {
      advertiseHost = argv[++i].trim();
    } else if (arg.startsWith("--advertise-host=")) {
      advertiseHost = arg.slice("--advertise-host=".length).trim();
    } else if (arg === "--port" && argv[i + 1]) {
      const parsed = Number.parseInt(argv[++i], 10);
      if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535) port = parsed;
    } else if (arg.startsWith("--port=")) {
      const parsed = Number.parseInt(arg.slice("--port=".length), 10);
      if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535) port = parsed;
    } else if (arg === "--idle-timeout-ms" && argv[i + 1]) {
      const parsed = Number.parseInt(argv[++i], 10);
      if (Number.isFinite(parsed) && parsed >= 0) idleTimeoutMs = parsed;
    } else if (arg.startsWith("--idle-timeout-ms=")) {
      const parsed = Number.parseInt(arg.slice("--idle-timeout-ms=".length), 10);
      if (Number.isFinite(parsed) && parsed >= 0) idleTimeoutMs = parsed;
    }
  }

  const durableDir = basename(dataDir) === "durable" ? dataDir : join(dataDir, "durable");
  const normalizedTransport = transport === "tcp" || transport === "unix" ? transport : "auto";
  const hasExplicitTcpFlag = Boolean(host || advertiseHost || port !== undefined);

  return {
    dataDir,
    ...(explicitAgentDir ? { agentDir: explicitAgentDir } : {}),
    durableDir,
    dbPath: dbPath || join(durableDir, "sessions.sqlite"),
    socketPath: socketPath || join(durableDir, "worker.sock"),
    runtimeFile: join(durableDir, "worker-runtime.json"),
    lockFile: join(durableDir, "worker.lock"),
    transport: normalizedTransport === "auto" && hasExplicitTcpFlag ? "tcp" : normalizedTransport,
    host: host || "127.0.0.1",
    port: port ?? 0,
    ...(advertiseHost ? { advertiseHost } : {}),
    idleTimeoutMs,
  };
}

function writePrivateAtomicSync(filePath, contents) {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tempPath = join(dir, `.${basename(filePath)}-${randomUUID()}.tmp`);
  let failed = false;
  try {
    writeFileSync(tempPath, contents, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
      flush: true,
    });
    renameSync(tempPath, filePath);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    try {
      unlinkSync(tempPath);
    } catch (error) {
      if (error?.code !== "ENOENT" && !failed) {
        throw error;
      }
    }
  }
}

const IN_PROCESS_LOCK_SYMBOL = Symbol.for("awp.durable.inProcessLocks");

function getInProcessLockMap() {
  const g = globalThis;
  if (!g[IN_PROCESS_LOCK_SYMBOL]) {
    g[IN_PROCESS_LOCK_SYMBOL] = new Map();
  }
  return g[IN_PROCESS_LOCK_SYMBOL];
}

export function isLockOwnerProcessAlive(pid, options = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  const selfPid = options.selfPid ?? process.pid;
  const lockFile = options.lockFile;
  if (pid === selfPid) {
    if (!lockFile) return false;
    const held = getInProcessLockMap().get(lockFile);
    return Boolean(held && held.pid === selfPid);
  }

  let killOk = false;
  try {
    (options.killFn ?? process.kill)(pid, 0);
    killOk = true;
  } catch (error) {
    killOk = error?.code === "EPERM";
  }
  if (!killOk) return false;

  const platform = options.platform ?? process.platform;
  if (platform === "linux") {
    const procRoot = options.procRoot ?? "/proc";
    const statusPath = `${procRoot}/${pid}/status`;
    try {
      const statusText = readFileSync(statusPath, "utf8");
      const tgidMatch = /^Tgid:\s*(\d+)/m.exec(statusText);
      if (tgidMatch && Number.parseInt(tgidMatch[1], 10) !== pid) {
        // Thread LWP (e.g. next-server libuv/V8 worker thread) inside a restarted container.
        return false;
      }
      const stateMatch = /^State:\s*([A-Z])/m.exec(statusText);
      if (stateMatch && stateMatch[1] === "Z") {
        return false;
      }
    } catch {
      // Fall back if proc status is restricted or transiently unavailable.
    }

    const cmdlinePath = `${procRoot}/${pid}/cmdline`;
    try {
      const cmdline = readFileSync(cmdlinePath, "utf8").replace(/\0+/g, " ").trim();
      if (cmdline && !cmdline.includes("awp-durable-worker")) {
        return false;
      }
    } catch {
      // Ignore unreadable cmdline.
    }
  }

  return true;
}

function probeHealthEndpoint({ socketPath, host, port, token, timeoutMs = 800 }) {
  return new Promise((resolveProbe) => {
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    const req = http.request(
      socketPath
        ? { socketPath, path: "/health", method: "GET", headers }
        : { host, port, path: "/health", method: "GET", headers },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          if (res.statusCode === 200) {
            try {
              const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
              if (data && data.ok === true) {
                resolveProbe({
                  alive: true,
                  instanceId: typeof data.instanceId === "string" ? data.instanceId : null,
                });
                return;
              }
            } catch {
              // Non-JSON 200 is not a valid worker health response.
            }
          } else if (res.statusCode === 401) {
            // An active worker with a different Bearer token is already serving.
            resolveProbe({ alive: true, instanceId: null });
            return;
          }
          resolveProbe({ alive: false, instanceId: null });
        });
      },
    );
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error("health_probe_timeout"));
    });
    req.on("error", () => {
      resolveProbe({ alive: false, instanceId: null });
    });
    req.end();
  });
}

export async function probeExistingWorkerHealth({ runtimeFile, socketPath, timeoutMs = 800 } = {}) {
  let descriptor = null;
  if (runtimeFile && existsSync(runtimeFile)) {
    try {
      descriptor = JSON.parse(readFileSync(runtimeFile, "utf8"));
    } catch {
      descriptor = null;
    }
  }

  if (descriptor && typeof descriptor === "object") {
    const token = typeof descriptor.token === "string" ? descriptor.token : undefined;
    const descInstanceId = typeof descriptor.instanceId === "string" ? descriptor.instanceId : null;
    if (descriptor.transport === "unix-socket" && typeof descriptor.socketPath === "string" && descriptor.socketPath) {
      const probe = await probeHealthEndpoint({
        socketPath: descriptor.socketPath,
        token,
        timeoutMs,
      });
      if (probe.alive) {
        return { alive: true, instanceId: probe.instanceId ?? descInstanceId };
      }
    } else if (
      (descriptor.transport === "loopback-http" || descriptor.transport === "tcp-http" || descriptor.transport === "http")
      && typeof descriptor.host === "string"
      && descriptor.host
      && Number.isInteger(descriptor.port)
      && descriptor.port > 0
    ) {
      const probe = await probeHealthEndpoint({
        host: descriptor.host === "0.0.0.0" ? "127.0.0.1" : descriptor.host,
        port: descriptor.port,
        token,
        timeoutMs,
      });
      if (probe.alive) {
        return { alive: true, instanceId: probe.instanceId ?? descInstanceId };
      }
    }
  }

  if (socketPath && existsSync(socketPath)) {
    const probe = await probeHealthEndpoint({ socketPath, timeoutMs });
    if (probe.alive) {
      return probe;
    }
  }

  return { alive: false, instanceId: null };
}

function readLockSnapshot(lockFile) {
  try {
    const raw = readFileSync(lockFile, "utf8");
    const digest = hashDigest(raw);
    try {
      const parsed = JSON.parse(raw);
      return { exists: true, raw, digest, parsed: parsed && typeof parsed === "object" ? parsed : null };
    } catch {
      return { exists: true, raw, digest, parsed: null };
    }
  } catch (err) {
    if (err?.code === "ENOENT") {
      return { exists: false, raw: null, digest: null, parsed: null };
    }
    return { exists: true, raw: null, digest: null, parsed: null };
  }
}

function sleepLockMs(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

export async function acquireWorkerLock(lockFile, instanceId, options = {}) {
  mkdirSync(dirname(lockFile), { recursive: true, mode: 0o700 });
  const selfPid = options.selfPid ?? process.pid;
  const probeFn = options.probeHealthFn ?? probeExistingWorkerHealth;
  const aliveFn = options.isProcessAliveFn ?? isLockOwnerProcessAlive;
  const reclaimMutexDir = `${lockFile}.reclaim-lock`;
  const reclaimMetaFile = join(reclaimMutexDir, "owner.json");
  const reclaimMutexTtlMs = Math.max(50, options.reclaimMutexTtlMs ?? 10_000);
  const reclaimWaitMs = Math.max(200, options.reclaimWaitMs ?? 5_000);
  const corruptLockGraceMs = Math.max(0, options.corruptLockGraceMs ?? 2_000);
  let highestObservedEpoch = 0;

  const tryCreate = (epoch) => {
    const fd = openSync(lockFile, "wx", 0o600);
    try {
      const payload = JSON.stringify({
        pid: selfPid,
        instanceId,
        epoch,
        startedAt: Date.now(),
      }) + "\n";
      writeFileSync(fd, payload, "utf8");
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  };

  const makeLockHandle = (epoch) => {
    getInProcessLockMap().set(lockFile, { instanceId, pid: selfPid, epoch });
    const assertOwnership = () => {
      const snap = readLockSnapshot(lockFile);
      const parsed = snap.parsed;
      if (
        !snap.exists
        || !parsed
        || parsed.instanceId !== instanceId
        || parsed.pid !== selfPid
        || parsed.epoch !== epoch
      ) {
        const lost = new Error(
          `Worker lock ownership lost (expected instanceId=${instanceId}, pid=${selfPid}, epoch=${epoch})`,
        );
        lost.code = "WORKER_LOCK_LOST";
        lost.expected = { instanceId, pid: selfPid, epoch };
        lost.actual = parsed ?? null;
        throw lost;
      }
    };
    return {
      epoch,
      assertOwnership,
      release() {
        const locks = getInProcessLockMap();
        const held = locks.get(lockFile);
        if (held && held.instanceId === instanceId && held.pid === selfPid && held.epoch === epoch) {
          locks.delete(lockFile);
        }
        try {
          const raw = readFileSync(lockFile, "utf8");
          const parsed = JSON.parse(raw);
          if (
            parsed?.instanceId === instanceId
            && parsed?.pid === selfPid
            && parsed?.epoch === epoch
          ) {
            unlinkSync(lockFile);
          }
        } catch {
          // Already removed or owned by another instance.
        }
      },
    };
  };

  const acquireReclaimMutex = async () => {
    const deadline = Date.now() + reclaimWaitMs;
    const reclaimToken = randomUUID();
    while (true) {
      try {
        mkdirSync(reclaimMutexDir, { mode: 0o700 });
        try {
          writeFileSync(
            reclaimMetaFile,
            JSON.stringify({ pid: selfPid, instanceId, token: reclaimToken, createdAt: Date.now() }) + "\n",
            "utf8",
          );
        } catch {
          // Best-effort diagnostic metadata inside mutex dir.
        }
        return () => {
          try {
            let owned = false;
            try {
              const meta = JSON.parse(readFileSync(reclaimMetaFile, "utf8"));
              owned = meta?.token === reclaimToken;
            } catch {
              owned = false;
            }
            if (!owned) return;
            try {
              unlinkSync(reclaimMetaFile);
            } catch {
              // ignore
            }
            try {
              rmdirSync(reclaimMutexDir);
            } catch {
              // If non-empty or already replaced, only remove if token still matches.
              try {
                const meta = JSON.parse(readFileSync(reclaimMetaFile, "utf8"));
                if (meta?.token === reclaimToken) {
                  rmSync(reclaimMutexDir, { recursive: true, force: true });
                }
              } catch {
                // ignore
              }
            }
          } catch {
            // ignore
          }
        };
      } catch (err) {
        if (err?.code !== "EEXIST") throw err;
        let isStale = false;
        try {
          const st = statSync(reclaimMutexDir);
          isStale = Date.now() - st.mtimeMs > reclaimMutexTtlMs;
        } catch (statErr) {
          if (statErr?.code === "ENOENT") continue;
        }
        if (isStale) {
          const staleTempDir = `${reclaimMutexDir}.stale-${selfPid}-${randomUUID().slice(0, 8)}`;
          try {
            renameSync(reclaimMutexDir, staleTempDir);
            rmSync(staleTempDir, { recursive: true, force: true });
            continue;
          } catch {
            // Another contender reclaimed or removed it first; retry.
          }
        }
        if (Date.now() >= deadline) {
          const conflict = new Error("Timed out waiting for durable worker lock reclaim mutex");
          conflict.code = "WORKER_LOCK_HELD";
          throw conflict;
        }
        await sleepLockMs(15 + Math.floor(Math.random() * 20));
      }
    }
  };

  const verifyInactiveOwner = async (snap) => {
    const existing = snap.parsed;
    const existingPid = existing && Number.isInteger(existing.pid) ? existing.pid : null;
    if (existingPid !== null) {
      if (existingPid === selfPid) {
        // Container PID-1 restart (or PID collision across containers):
        // Never reject from /proc/1/cmdline self-check; probe /health on existing socket/endpoint first.
        const probe = await probeFn({
          runtimeFile: options.runtimeFile,
          socketPath: options.socketPath,
        });
        if (probe.alive && (!probe.instanceId || probe.instanceId !== instanceId)) {
          const conflict = new Error(
            `Another awp-durable-worker instance is already active (pid=${existingPid})`,
          );
          conflict.code = "WORKER_LOCK_HELD";
          conflict.ownerPid = existingPid;
          throw conflict;
        }
      } else {
        const processAlive = aliveFn(existingPid, {
          lockFile,
          selfPid,
          platform: options.platform,
          procRoot: options.procRoot,
          killFn: options.killFn,
        });
        if (processAlive) {
          const conflict = new Error(
            `Another awp-durable-worker instance is already active (pid=${existingPid})`,
          );
          conflict.code = "WORKER_LOCK_HELD";
          conflict.ownerPid = existingPid;
          throw conflict;
        }
        // Even when local PID check is false (e.g. separate container PID namespace sharing volume),
        // confirm via /health probe before reclaiming.
        const probe = await probeFn({
          runtimeFile: options.runtimeFile,
          socketPath: options.socketPath,
        });
        if (probe.alive && (!probe.instanceId || probe.instanceId !== instanceId)) {
          const conflict = new Error(
            `Another awp-durable-worker instance is already active (instanceId=${probe.instanceId ?? "unknown"})`,
          );
          conflict.code = "WORKER_LOCK_HELD";
          conflict.ownerPid = existingPid;
          throw conflict;
        }
      }
      return;
    }

    // Corrupted or partially written lock file: confirm via /health and grace window.
    const probe = await probeFn({
      runtimeFile: options.runtimeFile,
      socketPath: options.socketPath,
    });
    if (probe.alive) {
      const conflict = new Error("Another awp-durable-worker instance is already active");
      conflict.code = "WORKER_LOCK_HELD";
      throw conflict;
    }
    let stale = true;
    try {
      const st = statSync(lockFile);
      stale = Date.now() - st.mtimeMs > corruptLockGraceMs;
    } catch {
      stale = true;
    }
    if (!stale) {
      const conflict = new Error("Durable worker lock is currently being initialized");
      conflict.code = "WORKER_LOCK_HELD";
      throw conflict;
    }
  };

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const initialEpoch = Math.max(1, highestObservedEpoch + 1);
    try {
      tryCreate(initialEpoch);
      return makeLockHandle(initialEpoch);
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;

      const inProcHeld = getInProcessLockMap().get(lockFile);
      if (inProcHeld && inProcHeld.pid === selfPid) {
        const conflict = new Error(
          `Another awp-durable-worker instance is already active in-process (pid=${selfPid})`,
        );
        conflict.code = "WORKER_LOCK_HELD";
        conflict.ownerPid = selfPid;
        throw conflict;
      }

      const preSnapshot = readLockSnapshot(lockFile);
      if (Number.isInteger(preSnapshot.parsed?.epoch) && preSnapshot.parsed.epoch > highestObservedEpoch) {
        highestObservedEpoch = preSnapshot.parsed.epoch;
      }

      const releaseMutex = await acquireReclaimMutex();
      try {
        const inProcHeldInside = getInProcessLockMap().get(lockFile);
        if (inProcHeldInside && inProcHeldInside.pid === selfPid) {
          const conflict = new Error(
            `Another awp-durable-worker instance is already active in-process (pid=${selfPid})`,
          );
          conflict.code = "WORKER_LOCK_HELD";
          conflict.ownerPid = selfPid;
          throw conflict;
        }

        const insideSnapshot = readLockSnapshot(lockFile);
        if (
          Number.isInteger(insideSnapshot.parsed?.epoch)
          && insideSnapshot.parsed.epoch > highestObservedEpoch
        ) {
          highestObservedEpoch = insideSnapshot.parsed.epoch;
        }

        if (!insideSnapshot.exists) {
          const nextEpoch = Math.max(1, highestObservedEpoch + 1);
          try {
            tryCreate(nextEpoch);
            return makeLockHandle(nextEpoch);
          } catch (createErr) {
            if (createErr?.code !== "EEXIST") throw createErr;
            continue;
          }
        }

        // Re-verify owner is inactive using the authoritative inside-mutex snapshot
        // (whether it matched preSnapshot or another contender changed it before we got the mutex).
        await verifyInactiveOwner(insideSnapshot);

        const prevEpoch =
          Number.isInteger(insideSnapshot.parsed?.epoch) && insideSnapshot.parsed.epoch > 0
            ? insideSnapshot.parsed.epoch
            : 0;
        const nextEpoch = Math.max(highestObservedEpoch + 1, prevEpoch + 1);

        try {
          unlinkSync(lockFile);
        } catch (unlinkErr) {
          if (unlinkErr?.code !== "ENOENT") throw unlinkErr;
        }
        if (options.socketPath && existsSync(options.socketPath)) {
          try {
            unlinkSync(options.socketPath);
          } catch {
            // Ignore stale socket cleanup errors.
          }
        }

        try {
          tryCreate(nextEpoch);
          return makeLockHandle(nextEpoch);
        } catch (createErr) {
          if (createErr?.code !== "EEXIST") throw createErr;
        }
      } finally {
        releaseMutex();
      }
    }
  }

  const conflict = new Error("Failed to acquire durable worker single-writer lock");
  conflict.code = "WORKER_LOCK_HELD";
  throw conflict;
}

// ---------------------------------------------------------------------------
// Auth & sanitization helpers
// ---------------------------------------------------------------------------

function hashDigest(value) {
  return createHash("sha256").update(value, "utf8").digest();
}

function isValidBearerAuth(req, expectedTokenHash) {
  const header = req.headers.authorization;
  if (typeof header !== "string") return false;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  if (!match) return false;
  return timingSafeEqual(hashDigest(match[1]), expectedTokenHash);
}

function truncateSummary(text, maxLen = MAX_PROMPT_SUMMARY_CHARS) {
  if (typeof text !== "string") return "";
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1)}…`;
}

function readJsonBody(req) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > MAX_JSON_BODY_BYTES) {
        rejectBody(Object.assign(new Error("Request body exceeds maximum allowed size"), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) {
        resolveBody({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          rejectBody(Object.assign(new Error("JSON body must be an object"), { statusCode: 400 }));
          return;
        }
        resolveBody(parsed);
      } catch {
        rejectBody(Object.assign(new Error("Invalid JSON body"), { statusCode: 400 }));
      }
    });
    req.on("error", (err) => rejectBody(err));
  });
}

function sendJson(res, statusCode, payload) {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function sanitizeJsonValue(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

function normalizeUserContentForDurable(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const out = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "text" && typeof block.text === "string") {
      out.push({ type: "text", text: block.text });
    } else if (block.type === "image") {
      if (typeof block.data === "string" && typeof block.mimeType === "string") {
        out.push({ type: "image", data: block.data, mimeType: block.mimeType });
      } else if (
        block.source
        && typeof block.source === "object"
        && typeof block.source.data === "string"
        && typeof block.source.media_type === "string"
      ) {
        out.push({ type: "image", data: block.source.data, mimeType: block.source.media_type });
      }
    }
  }
  return out;
}

function normalizeSeedEntryDraft(item) {
  if (!item || typeof item !== "object") return null;
  const rawMessage = item.message && typeof item.message === "object" ? item.message : item;
  const role = rawMessage.role;
  const sourceId =
    typeof item.entryId === "string" && item.entryId.trim()
      ? item.entryId.trim()
      : (typeof item.id === "string" && item.id.trim() ? item.id.trim() : null);
  const timestamp =
    typeof rawMessage.timestamp === "number" && Number.isFinite(rawMessage.timestamp)
      ? rawMessage.timestamp
      : Date.now();

  if (role === "user") {
    const content = normalizeUserContentForDurable(rawMessage.content);
    return {
      sourceId,
      entry: {
        kind: UserEntry.kind,
        model: [{ role: "user", content, timestamp }],
      },
    };
  }
  if (role === "assistant") {
    const clean = sanitizeJsonValue(rawMessage);
    if (!clean || typeof clean !== "object") return null;
    return {
      sourceId,
      entry: {
        kind: AssistantEntry.kind,
        model: [clean],
      },
    };
  }
  if (role === "toolResult") {
    const clean = sanitizeJsonValue(rawMessage);
    if (!clean || typeof clean !== "object") return null;
    return {
      sourceId,
      entry: {
        kind: ToolResultEntry.kind,
        model: [clean],
        data: { diagnostics: [] },
      },
    };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Task graph projection & worker core
// ---------------------------------------------------------------------------

function normalizeTaskNode(node, byConversationId) {
  const convId = node.conversationId;
  const sessionId =
    byConversationId[String(convId)]
    ?? (convId === ROOT_CONVERSATION_ID ? "root" : null);
  const state = node.state || { status: "pending" };
  return {
    id: node.id,
    kind: node.kind,
    conversationId: convId,
    sessionId,
    owner: node.owner ?? null,
    background: Boolean(node.background),
    abortRequested: Boolean(node.abortRequested),
    status: state.status ?? "pending",
    ...(typeof state.phase === "string" ? { phase: state.phase } : {}),
    ...(typeof state.until === "number" ? { until: state.until } : {}),
    ...(node.blocked ? { blocked: String(node.blocked) } : {}),
  };
}

export async function buildModelsRuntime(env = process.env, explicitAgentDir = undefined) {
  let fauxDefaultModel = null;

  if (env.PI_WEB_DURABLE_FAUX_PROVIDER === "1") {
    const models = builtinModels();
    const delayMsRaw = Number.parseInt(env.PI_WEB_DURABLE_FAUX_DELAY_MS || "0", 10);
    const delayMs = Number.isFinite(delayMsRaw) && delayMsRaw > 0 ? Math.min(delayMsRaw, 30_000) : 0;
    const faux = fauxProvider({
      provider: FAUX_PROVIDER_NAME,
      models: [{ id: FAUX_MODEL_ID, name: "Faux Durable Test Model" }],
    });
    const nextResponse = async (_ctx, options) => {
      if (delayMs > 0) {
        await new Promise((resolveDelay, rejectDelay) => {
          const timer = setTimeout(resolveDelay, delayMs);
          if (options?.signal) {
            const onAbort = () => {
              clearTimeout(timer);
              rejectDelay(new DOMException("Aborted", "AbortError"));
            };
            if (options.signal.aborted) {
              onAbort();
              return;
            }
            options.signal.addEventListener("abort", onAbort, { once: true });
          }
        });
      }
      faux.appendResponses([nextResponse]);
      return fauxAssistantMessage("durable-sidecar-faux-ok");
    };
    faux.setResponses([nextResponse]);
    models.setProvider(faux.provider);
    fauxDefaultModel = { provider: FAUX_PROVIDER_NAME, modelId: FAUX_MODEL_ID };
    return { models, modelRuntime: null, fauxDefaultModel };
  }

  const agentDir =
    explicitAgentDir
    || env.PI_CODING_AGENT_DIR?.trim()
    || env.PI_AGENT_DIR?.trim()
    || getAgentDir();

  const modelRuntime = await ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath: join(agentDir, "models.json"),
    modelsStorePath: join(agentDir, "models-store.json"),
    allowModelNetwork: false,
  });

  return { models: modelRuntime, modelRuntime, fauxDefaultModel: null };
}

export async function startDurableWorker(config = parseWorkerCliArgs()) {
  const instanceId = randomUUID();
  const startedAt = Date.now();
  const envToken = process.env.PI_WEB_DURABLE_TOKEN?.trim();
  const token = envToken || randomBytes(32).toString("hex");
  const expectedTokenHash = hashDigest(token);

  mkdirSync(config.durableDir, { recursive: true, mode: 0o700 });
  const lock = await acquireWorkerLock(config.lockFile, instanceId, {
    runtimeFile: config.runtimeFile,
    socketPath: config.socketPath,
  });

  const agentDir = config.agentDir || resolveDurableAgentDir(process.env);
  let storage = null;
  let harness = null;
  let registry = null;
  let mcpBridge = null;
  let extensionBridge = null;
  let toolSearchExtension = null;
  let awpSafetyExtension = null;
  let awpSwarmExtension = null;
  const readOnlyConversationIds = new Set();
  const swarmContextByConversationId = new Map();
  let cachedCapabilityCounts = null;
  let modelRuntime = null;
  let graphObservation = null;
  let server = null;
  let keepaliveTimer = null;
  let idleTimer = null;
  let shuttingDown = false;
  let boundTransport = "loopback-http";
  let boundAddress = null;
  let latestGraph = { tasks: {} };
  let resumedCount = 0;

  const sseClients = new Set();
  const streamDetachers = new Set();
  const recentReports = [];

  function getCapabilitiesPayload(cwd) {
    const baseSnapshot = mcpBridge
      ? mcpBridge.getCapabilitiesSnapshot(cwd)
      : {
          contextFiles: [],
          skills: [],
          mcp: {
            disabled: false,
            serverCount: 0,
            connectedServerCount: 0,
            configuredServerCount: 0,
            toolCount: 0,
            deferredToolCount: 0,
            servers: [],
          },
          counts: {
            contextFilesCount: 0,
            skillCount: 0,
            mcpServersCount: 0,
            mcpToolCount: 0,
            deferredToolCount: 0,
          },
        };
    const extStatus = extensionBridge
      ? extensionBridge.getExtensionsStatus()
      : {
          disabled: false,
          extensionCount: 0,
          toolCount: 0,
          deferredToolCount: 0,
          extensions: [],
        };
    const mergedCounts = {
      contextFilesCount: baseSnapshot.counts.contextFilesCount,
      skillCount: baseSnapshot.counts.skillCount,
      mcpServersCount: baseSnapshot.counts.mcpServersCount,
      mcpToolCount: baseSnapshot.counts.mcpToolCount,
      extensionCount: extStatus.extensionCount,
      extensionToolCount: extStatus.toolCount,
      deferredToolCount: (baseSnapshot.counts.deferredToolCount ?? 0) + extStatus.deferredToolCount,
      toolSearchEnabled: Boolean(toolSearchExtension),
    };
    const snapshot = {
      contextFiles: baseSnapshot.contextFiles,
      skills: baseSnapshot.skills,
      mcp: baseSnapshot.mcp,
      extensions: extStatus,
      counts: mergedCounts,
    };
    if (!cwd) {
      cachedCapabilityCounts = snapshot.counts;
    }
    return snapshot;
  }

  function recordReport(report) {
    const entry = {
      at: Date.now(),
      kind: String(report?.kind ?? "unknown"),
      reason: typeof report?.reason === "string" ? report.reason : undefined,
      taskId: typeof report?.task?.id === "number" ? report.task.id : undefined,
    };
    recentReports.push(entry);
    if (recentReports.length > 50) recentReports.shift();
    broadcastSse("report", entry);
  }

  function broadcastSse(eventName, data, sessionFilter = null) {
    if (sseClients.size === 0) return;
    const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of sseClients) {
      if (sessionFilter && client.sessionId && client.sessionId !== sessionFilter) {
        continue;
      }
      try {
        if (!client.res.writableEnded) {
          client.res.write(payload);
        }
      } catch {
        sseClients.delete(client);
      }
    }
  }

  async function readRegistryDoc() {
    if (!harness) {
      return {
        bySessionId: {},
        byConversationId: {},
        submissionsByRequestId: {},
        syncBySessionId: {},
      };
    }
    const snap = await harness.snapshot(AwpSessionRegistryDoc, BACKGROUND_CONTEXT);
    return {
      bySessionId: snap?.bySessionId ?? {},
      byConversationId: snap?.byConversationId ?? {},
      submissionsByRequestId: snap?.submissionsByRequestId ?? {},
      syncBySessionId: snap?.syncBySessionId ?? {},
      readOnlyByConversationId: snap?.readOnlyByConversationId ?? {},
      cwdByConversationId: snap?.cwdByConversationId ?? {},
      swarmByConversationId: snap?.swarmByConversationId ?? {},
    };
  }

  async function resolveSwarmContextForConversation(conversationId) {
    const cidNum = Number(conversationId);
    if (Number.isInteger(cidNum) && swarmContextByConversationId.has(cidNum)) {
      return swarmContextByConversationId.get(cidNum);
    }
    const reg = await readRegistryDoc();
    const stored = reg.swarmByConversationId?.[String(conversationId)];
    if (stored && typeof stored === "object" && stored.swarmId) {
      const normalized = {
        swarmId: String(stored.swarmId),
        workerId: String(stored.workerId || "worker"),
        workerName: String(stored.workerName || stored.workerId || "worker"),
        readOnly: Boolean(stored.readOnly) || readOnlyConversationIds.has(cidNum),
        boardsDir: String(stored.boardsDir || resolveBoardsDirFromAgentDir(agentDir)),
      };
      if (Number.isInteger(cidNum)) swarmContextByConversationId.set(cidNum, normalized);
      return normalized;
    }
    const sid = reg.byConversationId?.[String(conversationId)];
    if (typeof sid === "string") {
      const match = /^swarm:([a-z0-9][a-z0-9_-]{1,63}):([a-zA-Z0-9][a-zA-Z0-9_-]{0,39})$/.exec(sid.trim());
      if (match) {
        const inferred = {
          swarmId: match[1],
          workerId: match[2],
          workerName: match[2],
          readOnly: readOnlyConversationIds.has(cidNum),
          boardsDir: resolveBoardsDirFromAgentDir(agentDir),
        };
        if (Number.isInteger(cidNum)) swarmContextByConversationId.set(cidNum, inferred);
        return inferred;
      }
    }
    return null;
  }

  function createAwpSwarmToolsExtension() {
    const readBoardTool = defineTool({
      name: "swarm_read_board",
      label: "读取 Swarm 协作看板",
      description: "读取当前 Swarm 看板状态、成员进度与最近共享消息板记录。",
      parameters: obj({
        sinceSeq: opt(int()),
        limit: opt(int()),
      }),
      replay: "safe",
      async execute(args, api) {
        const swarmCtx = await resolveSwarmContextForConversation(api?.conversationId);
        if (!swarmCtx) {
          return {
            output: [{ type: "text", text: "当前会话未绑定 Swarm 协作看板，无法读取协作板" }],
            isError: true,
          };
        }
        const res = readDurableSwarmBoard({
          boardsDir: swarmCtx.boardsDir,
          swarmId: swarmCtx.swarmId,
          sinceSeq: typeof args?.sinceSeq === "number" ? args.sinceSeq : 0,
          limit: typeof args?.limit === "number" ? args.limit : undefined,
        });
        if (!res.ok) {
          return { output: [{ type: "text", text: res.error }], isError: true };
        }
        return { output: [{ type: "text", text: res.text }], details: res.details };
      },
    });

    const postMessageTool = defineTool({
      name: "swarm_post_message",
      label: "发送 Swarm 协作消息",
      description: "向当前 Swarm 共享消息板发送进度同步、交接或请示消息（支持 @worker 与 @all）。",
      parameters: obj({
        body: str(),
        mentions: opt(arr(str())),
        kind: opt(union([lit("chat"), lit("status"), lit("handoff"), lit("decision_request")])),
      }),
      replay: "unsafe",
      async execute(args, api) {
        const swarmCtx = await resolveSwarmContextForConversation(api?.conversationId);
        if (!swarmCtx) {
          return {
            output: [{ type: "text", text: "当前会话未绑定 Swarm 协作看板，无法发送消息" }],
            isError: true,
          };
        }
        const res = postDurableSwarmMessage({
          boardsDir: swarmCtx.boardsDir,
          swarmId: swarmCtx.swarmId,
          workerId: swarmCtx.workerId,
          workerName: swarmCtx.workerName,
          body: args?.body,
          mentions: Array.isArray(args?.mentions) ? args.mentions : undefined,
          kind: args?.kind,
        });
        if (!res.ok) {
          return { output: [{ type: "text", text: res.error }], isError: true };
        }
        return {
          output: [{ type: "text", text: `已发送消息 #${res.message.seq} 至 Swarm 共享消息板。` }],
          details: { seq: res.message.seq, mentions: res.message.mentions },
        };
      },
    });

    const spawnWorkerTool = defineTool({
      name: "swarm_spawn_worker",
      label: "派生 Swarm 子协作节点",
      description: "在当前 Swarm 看板动态派生一个新的下游协作 Worker（仅非只读节点可用）。",
      parameters: obj({
        name: str(),
        role: opt(str()),
        prompt: str(),
        dependsOn: opt(arr(str())),
        profile: opt(str()),
        isolation: opt(union([lit("worktree"), lit("shared")])),
      }),
      replay: "unsafe",
      async execute(args, api) {
        const swarmCtx = await resolveSwarmContextForConversation(api?.conversationId);
        if (!swarmCtx) {
          return {
            output: [{ type: "text", text: "当前会话未绑定 Swarm 协作看板，无法派生节点" }],
            isError: true,
          };
        }
        const isRo = Boolean(swarmCtx.readOnly) || readOnlyConversationIds.has(Number(api?.conversationId));
        const res = spawnDurableSwarmWorker({
          boardsDir: swarmCtx.boardsDir,
          swarmId: swarmCtx.swarmId,
          parentWorkerId: swarmCtx.workerId,
          parentWorkerName: swarmCtx.workerName,
          readOnly: isRo,
          name: args?.name,
          role: args?.role,
          prompt: args?.prompt,
          dependsOn: Array.isArray(args?.dependsOn) ? args.dependsOn : undefined,
          profile: args?.profile,
          isolation: args?.isolation,
        });
        if (!res.ok) {
          return { output: [{ type: "text", text: res.error }], isError: true };
        }
        return {
          output: [{ type: "text", text: `已派生新协作节点 @${res.worker.name}（id=${res.worker.id}），已加入调度队列。` }],
          details: { workerId: res.worker.id, workerName: res.worker.name, seq: res.seq },
        };
      },
    });

    return defineExtension({
      name: "awp-swarm-tools",
      tools: [readBoardTool, postMessageTool, spawnWorkerTool],
    });
  }

  async function findExistingConversation(sessionId) {
    const normalizedSessionId =
      typeof sessionId === "string" && sessionId.trim() ? sessionId.trim() : "";
    if (!normalizedSessionId) return null;

    const reg = await readRegistryDoc();
    const convId =
      reg.bySessionId?.[normalizedSessionId]
      ?? (normalizedSessionId === "root" ? ROOT_CONVERSATION_ID : undefined);
    if (typeof convId !== "number") return null;

    const conv = await harness.conversation(convId, BACKGROUND_CONTEXT);
    if (!conv) return null;
    return {
      sessionId: normalizedSessionId,
      conversation: conv,
      sync: reg.syncBySessionId?.[normalizedSessionId] ?? null,
    };
  }

  async function scanEntriesAfter(conversation, afterEntryId = 0) {
    const items = [];
    let cursor;
    const query = {
      order: "ascending",
      ...(afterEntryId > 0 ? { minEntryId: afterEntryId + 1 } : {}),
    };
    do {
      const page = await conversation.entries(query, 256, cursor, BACKGROUND_CONTEXT);
      items.push(...page.items);
      cursor = page.next;
    } while (cursor !== undefined);
    return items;
  }

  async function getLatestEntryId(conversation, scannedEntries = []) {
    if (scannedEntries.length > 0) {
      return scannedEntries[scannedEntries.length - 1].id;
    }
    const latestPage = await conversation.entries({ order: "descending" }, 1, undefined, BACKGROUND_CONTEXT);
    return latestPage.items[0]?.id ?? 0;
  }

  async function buildTaskGraphPayload(filterSessionId = null) {
    const [inspection, reg] = await Promise.all([
      harness.inspect(BACKGROUND_CONTEXT),
      readRegistryDoc(),
    ]);
    const byConv = reg.byConversationId || {};
    const graphTasks = Object.values(latestGraph.tasks || {}).map((node) =>
      normalizeTaskNode(node, byConv),
    );
    // Merge any task visible in inspect() not yet reflected in observer
    const seenTaskIds = new Set(graphTasks.map((t) => t.id));
    for (const t of graphTasks) {
      if (t.conversationId != null) {
        const cidKey = String(t.conversationId);
        if (reg.cwdByConversationId?.[cidKey]) {
          t.cwd = reg.cwdByConversationId[cidKey];
        }
        if (readOnlyConversationIds.has(t.conversationId) || reg.readOnlyByConversationId?.[cidKey] === true) {
          t.readOnly = true;
        }
      }
    }
    for (const item of inspection.tasks || []) {
      const rec = item.record;
      if (!seenTaskIds.has(rec.id)) {
        const convId = rec.conversationId;
        graphTasks.push({
          id: rec.id,
          kind: rec.kind,
          conversationId: convId,
          sessionId: byConv[String(convId)] ?? (convId === ROOT_CONVERSATION_ID ? "root" : null),
          ...(reg.cwdByConversationId?.[String(convId)] ? { cwd: reg.cwdByConversationId[String(convId)] } : {}),
          ...((readOnlyConversationIds.has(convId) || reg.readOnlyByConversationId?.[String(convId)] === true) ? { readOnly: true } : {}),
          owner: null,
          background: Boolean(rec.background),
          abortRequested: Boolean(rec.abortRequested),
          status: item.state?.kind === "blocked" ? "pending" : (item.state?.kind ?? "pending"),
          ...(item.state?.kind === "sleeping" && typeof item.state.until === "number"
            ? { until: item.state.until }
            : {}),
          ...(item.state?.kind === "blocked" ? { blocked: item.state.reason } : {}),
        });
      }
    }

    const filteredTasks = filterSessionId
      ? graphTasks.filter((t) => t.sessionId === filterSessionId)
      : graphTasks;

    const activeSubmissions = (inspection.submissions || [])
      .map((sub) => {
        const convId = sub.conversationId;
        const sid = byConv[String(convId)] ?? (convId === ROOT_CONVERSATION_ID ? "root" : null);
        return {
          id: sub.id,
          requestId: sub.requestId ?? null,
          conversationId: convId,
          sessionId: sid,
          ...(reg.cwdByConversationId?.[String(convId)] ? { cwd: reg.cwdByConversationId[String(convId)] } : {}),
          status: sub.status,
          type: sub.type,
        };
      })
      .filter((sub) => !filterSessionId || sub.sessionId === filterSessionId);

    const recentSubmissions = Object.values(reg.submissionsByRequestId || {})
      .filter((entry) => !filterSessionId || entry.sessionId === filterSessionId)
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
      .slice(0, 30);

    return {
      ok: true,
      scheduling: inspection.scheduling,
      resumedCount,
      activeRuns: graphTasks.length,
      tasks: filteredTasks,
      submissions: activeSubmissions,
      recentSubmissions,
    };
  }

  let fauxDefaultModel = null;

  async function applyConversationConfig(conversation, options = {}) {
    const change = {};
    if (typeof options.cwd === "string" && options.cwd.trim()) {
      change.cwd = options.cwd.trim();
    }
    if (
      options.model
      && typeof options.model.provider === "string"
      && typeof options.model.modelId === "string"
      && options.model.provider.trim()
      && options.model.modelId.trim()
    ) {
      const provider = options.model.provider.trim();
      const modelId = options.model.modelId.trim();
      if (modelRuntime && !modelRuntime.getModel(provider, modelId)) {
        try {
          await modelRuntime.refresh({ allowNetwork: false });
        } catch {
          // Best-effort refresh before configuring.
        }
      }
      change.model = { provider, modelId };
    } else if (fauxDefaultModel) {
      const currentAgent = await conversation.agent(BACKGROUND_CONTEXT);
      if (!currentAgent.model) {
        change.model = fauxDefaultModel;
      }
    }
    if (typeof options.thinkingLevel === "string" && options.thinkingLevel.trim()) {
      const normalizedThinking = options.thinkingLevel.trim();
      if (normalizedThinking === "max" || normalizedThinking === "ultra") {
        change.thinkingLevel = "xhigh";
      } else if (["off", "minimal", "low", "medium", "high", "xhigh"].includes(normalizedThinking)) {
        change.thinkingLevel = normalizedThinking;
      }
    }
    if (typeof options.instructions === "string") {
      const trimmed = options.instructions.trim();
      if (trimmed) {
        change.instructions = options.instructions;
      }
    }
    const currentAgent = await conversation.agent(BACKGROUND_CONTEXT);
    const missingExtensions = [];
    if (toolSearchExtension && !currentAgent.extensions.some((ext) => ext.name === toolSearchExtension.name)) {
      missingExtensions.push(toolSearchExtension);
    }
    if (extensionBridge) {
      const awpExtensions = extensionBridge.buildExtension();
      if (!currentAgent.extensions.some((ext) => ext.name === awpExtensions.name)) {
        missingExtensions.push(awpExtensions);
      }
    }
    if (awpSafetyExtension && !currentAgent.extensions.some((ext) => ext.name === awpSafetyExtension.name)) {
      missingExtensions.push(awpSafetyExtension);
    }
    if (awpSwarmExtension && !currentAgent.extensions.some((ext) => ext.name === awpSwarmExtension.name)) {
      missingExtensions.push(awpSwarmExtension);
    }
    if (missingExtensions.length > 0) {
      change.extensions = { add: missingExtensions };
    }
    if (Object.keys(change).length > 0) {
      await conversation.configure(change, BACKGROUND_CONTEXT);
    }
  }

  const conversationResolveInFlight = new Map();

  async function resolveConversationForSession(sessionId, options = {}) {
    const normalizedSessionId =
      typeof sessionId === "string" && sessionId.trim() ? sessionId.trim() : "root";

    const inflight = conversationResolveInFlight.get(normalizedSessionId);
    if (inflight) {
      const resolved = await inflight;
      await applyConversationConfig(resolved.conversation, options);
      return resolved;
    }

    const work = (async () => {
      if (normalizedSessionId === "root") {
        const rootConv = await harness.root(BACKGROUND_CONTEXT);
        await applyConversationConfig(rootConv, options);
        await harness.commit(async (tx) => {
          const draft = await tx.doc(AwpSessionRegistryDoc);
          draft.bySessionId.root = rootConv.id;
          draft.byConversationId[String(rootConv.id)] = "root";
          draft.syncBySessionId ??= {};
          draft.syncBySessionId.root ??= {
            conversationId: rootConv.id,
            lastSeededEntryId: null,
            lastMirroredEntryId: 0,
          };
        }, BACKGROUND_CONTEXT);
        return { sessionId: "root", conversation: rootConv };
      }

      const reg = await readRegistryDoc();
      const existingConvId = reg.bySessionId?.[normalizedSessionId];
      if (typeof existingConvId === "number") {
        const existing = await harness.conversation(existingConvId, BACKGROUND_CONTEXT);
        if (existing) {
          await applyConversationConfig(existing, options);
          return { sessionId: normalizedSessionId, conversation: existing };
        }
      }

      const created = await harness.createConversation(
        { ownership: { kind: "ownerless" } },
        BACKGROUND_CONTEXT,
      );
      await applyConversationConfig(created, options);
      await harness.commit(async (tx) => {
        const draft = await tx.doc(AwpSessionRegistryDoc);
        draft.bySessionId[normalizedSessionId] = created.id;
        draft.byConversationId[String(created.id)] = normalizedSessionId;
        draft.syncBySessionId ??= {};
        draft.syncBySessionId[normalizedSessionId] ??= {
          conversationId: created.id,
          lastSeededEntryId: null,
          lastMirroredEntryId: 0,
        };
      }, BACKGROUND_CONTEXT);
      return { sessionId: normalizedSessionId, conversation: created };
    })();

    conversationResolveInFlight.set(normalizedSessionId, work);
    try {
      return await work;
    } finally {
      if (conversationResolveInFlight.get(normalizedSessionId) === work) {
        conversationResolveInFlight.delete(normalizedSessionId);
      }
    }
  }

  function touchIdleTimer() {
    if (!config.idleTimeoutMs || config.idleTimeoutMs <= 0) return;
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(async () => {
      if (shuttingDown) return;
      try {
        const activeCount = Object.keys(latestGraph.tasks || {}).length;
        if (activeCount === 0 && sseClients.size === 0 && streamDetachers.size === 0) {
          await shutdown("idle_timeout");
        } else {
          touchIdleTimer();
        }
      } catch {
        touchIdleTimer();
      }
    }, config.idleTimeoutMs);
    idleTimer.unref();
  }

  async function handleRequest(req, res) {
    touchIdleTimer();

    if (!isValidBearerAuth(req, expectedTokenHash)) {
      sendJson(res, 401, { ok: false, error: "Unauthorized" });
      return;
    }

    const url = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = url.pathname;

    if (req.method === "GET" && pathname === "/health") {
      const inspection = await harness.inspect(BACKGROUND_CONTEXT);
      const activeTaskCount = Math.max(
        Object.keys(latestGraph.tasks || {}).length,
        inspection.tasks.length,
      );
      const capabilities = cachedCapabilityCounts ?? getCapabilitiesPayload().counts;
      sendJson(res, 200, {
        ok: true,
        instanceId,
        durableVersion: DURABLE_SDK_VERSION,
        pid: process.pid,
        uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
        startedAt,
        storage: "sqlite-wal",
        transport: boundTransport,
        scheduling: inspection.scheduling,
        activeRuns: activeTaskCount,
        resumedCount,
        sseClients: sseClients.size + streamDetachers.size,
        capabilities,
      });
      return;
    }

    if (req.method === "GET" && pathname === "/capabilities") {
      const cwdParam = url.searchParams.get("cwd")?.trim() || undefined;
      const cap = getCapabilitiesPayload(cwdParam);
      sendJson(res, 200, {
        ok: true,
        contextFiles: cap.contextFiles,
        skills: cap.skills,
        mcp: cap.mcp,
        extensions: cap.extensions,
        capabilities: cap.counts,
      });
      return;
    }

    if (req.method === "POST" && pathname === "/reload-capabilities") {
      invalidateDurablePromptContextCache();
      const body = await readJsonBody(req);
      const cwdParam = typeof body.cwd === "string" && body.cwd.trim() ? body.cwd.trim() : undefined;
      const trustedCwds = Array.isArray(body.trustedCwds)
        ? body.trustedCwds.filter((v) => typeof v === "string" && v.trim())
        : undefined;
      if (mcpBridge) {
        await mcpBridge.reload({ cwd: cwdParam, trustedCwds });
        if (registry) {
          registry.install(mcpBridge.buildExtension());
        }
      }
      if (extensionBridge) {
        const mcpToolNames = new Set(mcpBridge ? mcpBridge.buildExtension().tools.map((t) => t.name) : []);
        await extensionBridge.reload({ mcpToolNames });
        if (registry) {
          registry.install(extensionBridge.buildExtension());
        }
      }
      const cap = getCapabilitiesPayload(cwdParam);
      cachedCapabilityCounts = cap.counts;
      sendJson(res, 200, {
        ok: true,
        reloaded: true,
        contextFiles: cap.contextFiles,
        skills: cap.skills,
        mcp: cap.mcp,
        extensions: cap.extensions,
        capabilities: cap.counts,
      });
      return;
    }

    if (req.method === "GET" && pathname === "/task-graph") {
      const sessionFilter = url.searchParams.get("sessionId")?.trim() || null;
      const payload = await buildTaskGraphPayload(sessionFilter);
      sendJson(res, 200, payload);
      return;
    }

    if (req.method === "POST" && pathname === "/shutdown") {
      const inspection = await harness.inspect(BACKGROUND_CONTEXT);
      const activeTaskCount = Math.max(
        Object.keys(latestGraph.tasks || {}).length,
        inspection.tasks.length,
      );
      if (activeTaskCount > 0) {
        sendJson(res, 409, { ok: false, error: "Durable worker has active tasks", activeRuns: activeTaskCount });
        return;
      }
      sendJson(res, 200, { ok: true, shuttingDown: true });
      setTimeout(() => {
        void shutdown("api_shutdown").finally(() => process.exit(0));
      }, 60);
      return;
    }

    if (req.method === "POST" && pathname === "/reload-models") {
      if (modelRuntime && typeof modelRuntime.refresh === "function") {
        await modelRuntime.refresh({ allowNetwork: false });
        sendJson(res, 200, {
          ok: true,
          refreshed: true,
          providers: modelRuntime.getProviders().map((p) => p.id),
          error: modelRuntime.getError() ?? null,
        });
      } else {
        sendJson(res, 200, {
          ok: true,
          refreshed: false,
          providers: fauxDefaultModel ? [FAUX_PROVIDER_NAME] : [],
          error: null,
        });
      }
      return;
    }

    if (req.method === "GET" && pathname === "/conversations/state") {
      const sessionId = url.searchParams.get("sessionId")?.trim();
      if (!sessionId) {
        sendJson(res, 400, { ok: false, error: "sessionId is required" });
        return;
      }
      const afterRaw = Number.parseInt(url.searchParams.get("afterEntryId") || "0", 10);
      const afterEntryId = Number.isFinite(afterRaw) && afterRaw > 0 ? afterRaw : 0;

      const found = await findExistingConversation(sessionId);
      if (!found) {
        sendJson(res, 200, {
          ok: true,
          exists: false,
          sessionId,
          conversationId: null,
          active: false,
          live: null,
          entries: [],
          latestEntryId: 0,
          runFailure: null,
        });
        return;
      }

      const [liveSnap, entries] = await Promise.all([
        harness.snapshot(LiveDoc, found.conversation.id, BACKGROUND_CONTEXT).catch(() => undefined),
        scanEntriesAfter(found.conversation, afterEntryId),
      ]);

      // Prefer watching or reading LiveDoc via conversation.watch fallback if snapshot failed.
      let live = liveSnap;
      if (live === undefined) {
        const viewWatch = await found.conversation.watch(BACKGROUND_CONTEXT, { min: 1, max: 1 });
        live = viewWatch.value?.docs?.["pi.live"] ?? {};
        await viewWatch.stop().catch(() => {});
      }

      const latestEntryId = await getLatestEntryId(found.conversation, entries);
      sendJson(res, 200, {
        ok: true,
        exists: true,
        sessionId: found.sessionId,
        conversationId: found.conversation.id,
        active: Boolean(live?.run),
        live: live ?? {},
        entries,
        latestEntryId,
        runFailure: live?.runFailure ?? null,
      });
      return;
    }

    if (req.method === "GET" && pathname === "/conversations/stream") {
      const sessionId = url.searchParams.get("sessionId")?.trim();
      if (!sessionId) {
        sendJson(res, 400, { ok: false, error: "sessionId is required" });
        return;
      }
      const afterRaw = Number.parseInt(url.searchParams.get("afterEntryId") || "0", 10);
      const afterEntryId = Number.isFinite(afterRaw) && afterRaw > 0 ? afterRaw : 0;

      const found = await findExistingConversation(sessionId);
      if (!found) {
        sendJson(res, 404, { ok: false, error: "Conversation not found" });
        return;
      }

      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });

      let closed = false;
      let earlyDisconnected = false;
      const markEarlyDisconnect = () => {
        earlyDisconnected = true;
      };
      req.once("close", markEarlyDisconnect);
      res.once("close", markEarlyDisconnect);

      const watchWindow = afterEntryId > 0
        ? { from: afterEntryId + 1, min: 100, max: 200 }
        : { min: 50, max: 100 };
      const watch = await found.conversation.watch(BACKGROUND_CONTEXT, watchWindow);
      if (earlyDisconnected || req.destroyed || res.destroyed || res.writableEnded) {
        void watch.stop().catch(() => {});
        return;
      }

      let gapEntries = [];
      const firstView = watch.value;
      const firstMinId = firstView.entries?.[0]?.id;
      if (typeof firstMinId === "number" && firstMinId > afterEntryId + 1) {
        const allMissing = await scanEntriesAfter(found.conversation, afterEntryId);
        gapEntries = allMissing.filter((e) => e.id < firstMinId);
      } else if ((!firstView.entries || firstView.entries.length === 0) && firstView.before && firstView.before > afterEntryId) {
        gapEntries = await scanEntriesAfter(found.conversation, afterEntryId);
      }
      if (earlyDisconnected || req.destroyed || res.destroyed || res.writableEnded) {
        void watch.stop().catch(() => {});
        return;
      }

      let lastSentEntryId = afterEntryId;
      let heartbeatTimer = null;

      const emitView = (view, extraEntries = []) => {
        if (closed || res.writableEnded || res.destroyed) return;
        const combined = extraEntries.length > 0
          ? [...extraEntries, ...(view.entries ?? [])]
          : (view.entries ?? []);
        const incrementalEntries = [];
        for (const entry of combined) {
          if (entry && typeof entry.id === "number" && entry.id > lastSentEntryId) {
            incrementalEntries.push(entry);
            lastSentEntryId = entry.id;
          }
        }
        let latestEntryId = lastSentEntryId;
        if (typeof view.before === "number" && view.before > latestEntryId) {
          latestEntryId = view.before;
        }
        const live = view.docs?.["pi.live"] ?? {};
        const payload = {
          sessionId: found.sessionId,
          conversationId: found.conversation.id,
          active: Boolean(live?.run),
          live,
          entries: incrementalEntries,
          latestEntryId,
          runFailure: live?.runFailure ?? null,
        };
        try {
          res.write(`event: view\ndata: ${JSON.stringify(payload)}\n\n`);
        } catch {
          detach();
        }
      };

      const detach = () => {
        if (closed) return;
        closed = true;
        if (heartbeatTimer) {
          clearInterval(heartbeatTimer);
          heartbeatTimer = null;
        }
        streamDetachers.delete(detach);
        void watch.stop().catch(() => {});
        if (!res.writableEnded) {
          try {
            res.end();
          } catch {
            // Ignore close errors.
          }
        }
      };

      req.off("close", markEarlyDisconnect);
      res.off("close", markEarlyDisconnect);
      streamDetachers.add(detach);
      req.on("close", detach);
      req.on("error", detach);
      res.on("close", detach);

      heartbeatTimer = setInterval(() => {
        if (closed || res.writableEnded || res.destroyed) {
          detach();
          return;
        }
        try {
          res.write(": keepalive\n\n");
        } catch {
          detach();
        }
      }, CONVERSATION_STREAM_HEARTBEAT_MS);
      heartbeatTimer.unref();

      emitView(firstView, gapEntries);

      watch.start(async (call) => {
        if (closed || res.writableEnded) return;
        if (call.kind === "value") {
          emitView(call.value);
        } else if (call.kind === "failed") {
          try {
            res.write(
              `event: error\ndata: ${JSON.stringify({ message: String(call.error ?? "watch_failed") })}\n\n`,
            );
          } catch {
            detach();
          }
        }
      });

      void watch.closed.then(() => {
        if (!closed) detach();
      }).catch(() => {
        if (!closed) detach();
      });

      return;
    }

    if (req.method === "GET" && pathname === "/events") {
      const sessionFilter = url.searchParams.get("sessionId")?.trim() || null;
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });
      const client = { res, sessionId: sessionFilter };
      sseClients.add(client);
      req.on("close", () => {
        sseClients.delete(client);
      });
      req.on("error", () => {
        sseClients.delete(client);
      });
      const snapshot = await buildTaskGraphPayload(sessionFilter);
      if (!res.writableEnded) {
        res.write(`event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`);
      }
      return;
    }

    if (req.method === "GET" && pathname === "/submissions/status") {
      const requestId = url.searchParams.get("requestId")?.trim() || "";
      if (!requestId) {
        sendJson(res, 400, { ok: false, error: "requestId is required" });
        return;
      }
      const sessionIdParam = url.searchParams.get("sessionId")?.trim() || null;
      const reg = await readRegistryDoc();
      const meta = reg.submissionsByRequestId?.[requestId] ?? null;
      const metaMatchesSession = Boolean(
        meta && (!sessionIdParam || !meta.sessionId || meta.sessionId === sessionIdParam),
      );

      let resolvedSessionId = sessionIdParam ?? (meta?.sessionId ?? null);
      let conversation = null;
      if (sessionIdParam) {
        const foundConv = await findExistingConversation(sessionIdParam);
        if (foundConv) {
          conversation = foundConv.conversation;
          resolvedSessionId = foundConv.sessionId;
        } else if (metaMatchesSession && typeof meta?.conversationId === "number") {
          conversation = await harness.conversation(meta.conversationId, BACKGROUND_CONTEXT).catch(() => null);
        }
      } else if (meta && typeof meta.conversationId === "number") {
        conversation = await harness.conversation(meta.conversationId, BACKGROUND_CONTEXT).catch(() => null);
      } else if (meta?.sessionId) {
        const foundConv = await findExistingConversation(meta.sessionId);
        if (foundConv) {
          conversation = foundConv.conversation;
          resolvedSessionId = foundConv.sessionId;
        }
      }

      let existingSub = null;
      if (conversation) {
        existingSub = await harness.commit(
          (tx) => tx.submissionByRequest(conversation.id, requestId),
          BACKGROUND_CONTEXT,
        );
      } else if (!sessionIdParam) {
        // Fallback scan of registered conversations when sessionId was omitted and registry meta missed.
        for (const [sidKey, convIdVal] of Object.entries(reg.bySessionId || {})) {
          if (typeof convIdVal !== "number") continue;
          const candidateConv = await harness.conversation(convIdVal, BACKGROUND_CONTEXT).catch(() => null);
          if (!candidateConv) continue;
          const subHit = await harness.commit(
            (tx) => tx.submissionByRequest(candidateConv.id, requestId),
            BACKGROUND_CONTEXT,
          );
          if (subHit) {
            conversation = candidateConv;
            existingSub = subHit;
            resolvedSessionId = sidKey;
            break;
          }
        }
      }

      let active = false;
      let latestEntryId = 0;
      let assistantText;

      if (conversation) {
        const liveSnap = await harness.snapshot(LiveDoc, conversation.id, BACKGROUND_CONTEXT).catch(() => undefined);
        let live = liveSnap;
        if (live === undefined) {
          const viewWatch = await conversation.watch(BACKGROUND_CONTEXT, { min: 1, max: 1 }).catch(() => null);
          if (viewWatch) {
            live = viewWatch.value?.docs?.["pi.live"] ?? {};
            await viewWatch.stop().catch(() => {});
          }
        }
        active = Boolean(live?.run);
        latestEntryId = await getLatestEntryId(conversation);
      }

      const found = Boolean(existingSub || metaMatchesSession);
      if (!found) {
        sendJson(res, 200, {
          ok: true,
          found: false,
          requestId,
          sessionId: resolvedSessionId,
          conversationId: conversation?.id ?? null,
          submissionId: null,
          taskId: null,
          status: null,
          active,
          latestEntryId,
          settled: false,
        });
        return;
      }

      const subStatus = existingSub?.status ?? (metaMatchesSession ? meta?.status : null) ?? "queued";
      const settled =
        subStatus === "done"
        || subStatus === "unanswered"
        || subStatus === "completed"
        || subStatus === "failed";

      if (conversation && settled) {
        const extractText = (entry) => {
          const msg = entry?.model?.[0];
          if (!msg || (entry.kind !== "pi.assistant" && msg.role !== "assistant")) return "";
          if (typeof msg.content === "string") return msg.content;
          if (Array.isArray(msg.content)) {
            return msg.content
              .filter((b) => b && typeof b === "object" && b.type === "text" && typeof b.text === "string")
              .map((b) => b.text)
              .join("");
          }
          return "";
        };
        if (typeof existingSub?.answer === "number") {
          const page = await conversation
            .entries(
              { minEntryId: existingSub.answer, maxEntryId: existingSub.answer },
              1,
              undefined,
              BACKGROUND_CONTEXT,
            )
            .catch(() => null);
          const text = extractText(page?.items?.[0]);
          if (text) assistantText = text;
        }
        if (!assistantText) {
          const recentPage = await conversation
            .entries({ order: "descending" }, 10, undefined, BACKGROUND_CONTEXT)
            .catch(() => null);
          for (const item of recentPage?.items ?? []) {
            const text = extractText(item);
            if (text) {
              assistantText = text;
              break;
            }
          }
        }
      }

      sendJson(res, 200, {
        ok: true,
        found: true,
        requestId,
        sessionId:
          resolvedSessionId
          ?? (conversation ? reg.byConversationId?.[String(conversation.id)] ?? null : null)
          ?? (metaMatchesSession ? meta?.sessionId ?? null : null),
        conversationId: conversation?.id ?? (metaMatchesSession ? meta?.conversationId ?? null : null),
        submissionId: existingSub?.id ?? (metaMatchesSession ? meta?.submissionId ?? null : null),
        taskId: metaMatchesSession ? (meta?.taskId ?? null) : null,
        status: subStatus,
        active,
        latestEntryId,
        settled,
        ...(assistantText ? { assistantText } : {}),
      });
      return;
    }

    if (req.method === "POST" && pathname === "/submissions") {
      const body = await readJsonBody(req);
      const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
      if (!prompt) {
        sendJson(res, 400, { ok: false, error: "prompt is required" });
        return;
      }

      const whenBusy =
        body.whenBusy === "steer" || body.whenBusy === "followUp" || body.whenBusy === "reject"
          ? body.whenBusy
          : "followUp";
      const requestId =
        typeof body.requestId === "string" && body.requestId.trim()
          ? body.requestId.trim().slice(0, 128)
          : `awp-${randomUUID()}`;
      const deferMsRaw = typeof body.deferMs === "number" && Number.isFinite(body.deferMs)
        ? Math.floor(body.deferMs)
        : 0;
      const deferMs = deferMsRaw > 0 ? Math.min(deferMsRaw, MAX_DEFER_MS) : 0;

      const regBefore = await readRegistryDoc();
      const existingMeta = regBefore.submissionsByRequestId?.[requestId];

      const { sessionId, conversation } = await resolveConversationForSession(body.sessionId, {
        cwd: typeof body.cwd === "string" ? body.cwd : undefined,
        model: body.model && typeof body.model === "object" ? body.model : undefined,
        thinkingLevel: typeof body.thinkingLevel === "string" ? body.thinkingLevel : undefined,
        instructions: typeof body.instructions === "string" ? body.instructions : undefined,
      });

      const subReadOnly = body.readOnly === true;
      const subCwd = typeof body.cwd === "string" && body.cwd.trim() ? body.cwd.trim() : null;
      const rawSwarmCtx = body.swarmContext && typeof body.swarmContext === "object" && !Array.isArray(body.swarmContext)
        ? body.swarmContext
        : null;
      const cleanSwarmCtx = rawSwarmCtx && typeof rawSwarmCtx.swarmId === "string" && rawSwarmCtx.swarmId.trim()
        ? {
            swarmId: rawSwarmCtx.swarmId.trim(),
            workerId: typeof rawSwarmCtx.workerId === "string" && rawSwarmCtx.workerId.trim() ? rawSwarmCtx.workerId.trim() : "worker",
            workerName: typeof rawSwarmCtx.workerName === "string" && rawSwarmCtx.workerName.trim() ? rawSwarmCtx.workerName.trim() : (typeof rawSwarmCtx.workerId === "string" && rawSwarmCtx.workerId.trim() ? rawSwarmCtx.workerId.trim() : "worker"),
            readOnly: subReadOnly || rawSwarmCtx.readOnly === true,
            boardsDir: typeof rawSwarmCtx.boardsDir === "string" && rawSwarmCtx.boardsDir.trim()
              ? rawSwarmCtx.boardsDir.trim()
              : resolveBoardsDirFromAgentDir(agentDir),
          }
        : null;
      if (cleanSwarmCtx) {
        swarmContextByConversationId.set(conversation.id, cleanSwarmCtx);
      }
      if (subReadOnly || subCwd || cleanSwarmCtx) {
        if (subReadOnly) readOnlyConversationIds.add(conversation.id);
        await harness.commit(async (tx) => {
          const draft = await tx.doc(AwpSessionRegistryDoc);
          if (subReadOnly) {
            draft.readOnlyByConversationId ??= {};
            draft.readOnlyByConversationId[String(conversation.id)] = true;
          }
          if (subCwd) {
            draft.cwdByConversationId ??= {};
            draft.cwdByConversationId[String(conversation.id)] = subCwd;
          }
          if (cleanSwarmCtx) {
            draft.swarmByConversationId ??= {};
            draft.swarmByConversationId[String(conversation.id)] = cleanSwarmCtx;
          }
        }, BACKGROUND_CONTEXT);
      }

      const existingSub = await harness.commit(
        (tx) => tx.submissionByRequest(conversation.id, requestId),
        BACKGROUND_CONTEXT,
      );

      const seedEntriesRaw = Array.isArray(body.seedEntries) ? body.seedEntries : [];
      const seedWatermarkId =
        typeof body.seedWatermarkId === "string" && body.seedWatermarkId.trim()
          ? body.seedWatermarkId.trim()
          : null;
      const existingSync = regBefore.syncBySessionId?.[sessionId];
      let baselineEntryId = existingSync?.lastMirroredEntryId ?? 0;

      if (
        !existingSub
        && seedEntriesRaw.length > 0
        && (!seedWatermarkId || existingSync?.lastSeededEntryId !== seedWatermarkId)
      ) {
        let seededAny = false;
        for (const rawItem of seedEntriesRaw) {
          const normalizedSeed = normalizeSeedEntryDraft(rawItem);
          if (!normalizedSeed) continue;
          const seedReqId = normalizedSeed.sourceId
            ? `awp-seed:${sessionId}:${normalizedSeed.sourceId}`
            : undefined;
          await conversation.submit(
            {
              type: "write",
              entry: normalizedSeed.entry,
              ...(seedReqId ? { requestId: seedReqId } : {}),
            },
            BACKGROUND_CONTEXT,
          );
          seededAny = true;
        }
        if (seededAny) {
          const seededLatestId = await getLatestEntryId(conversation);
          if (seededLatestId > baselineEntryId) {
            baselineEntryId = seededLatestId;
          }
        }
        await harness.commit(async (tx) => {
          const draft = await tx.doc(AwpSessionRegistryDoc);
          draft.syncBySessionId ??= {};
          const prevSync = draft.syncBySessionId[sessionId] ?? {
            conversationId: conversation.id,
            lastSeededEntryId: null,
            lastMirroredEntryId: 0,
          };
          draft.syncBySessionId[sessionId] = {
            ...prevSync,
            conversationId: conversation.id,
            lastSeededEntryId: seedWatermarkId ?? prevSync.lastSeededEntryId,
            lastMirroredEntryId: Math.max(prevSync.lastMirroredEntryId ?? 0, baselineEntryId),
          };
        }, BACKGROUND_CONTEXT);
      }

      const submission = await conversation.submit(
        {
          type: "input",
          content: prompt,
          requestId,
          whenBusy,
        },
        BACKGROUND_CONTEXT,
      );

      const deduplicated = Boolean(
        (existingSub && existingSub.id === submission.id)
        || (existingMeta && existingMeta.submissionId === submission.id),
      );
      let taskId = existingMeta?.taskId ?? null;

      if (!deduplicated && deferMs > 0) {
        const wakeAt = Date.now() + deferMs;
        taskId = await conversation.commit(
          (tx) =>
            tx.createTask(
              AwpDeferredDispatchTask,
              {
                sessionId,
                requestId,
                wakeAt,
              },
              { ownership: { kind: "conversation" } },
            ),
          BACKGROUND_CONTEXT,
        );
      }

      const subRecord = await submission.status(BACKGROUND_CONTEXT);

      await harness.commit(async (tx) => {
        const draft = await tx.doc(AwpSessionRegistryDoc);
        draft.submissionsByRequestId[requestId] = {
          requestId,
          submissionId: submission.id,
          conversationId: conversation.id,
          sessionId,
          promptSummary: truncateSummary(prompt),
          whenBusy,
          taskId,
          status: subRecord.status,
          createdAt: existingMeta?.createdAt ?? Date.now(),
          updatedAt: Date.now(),
        };
        const keys = Object.keys(draft.submissionsByRequestId);
        if (keys.length > MAX_STORED_SUBMISSIONS) {
          keys
            .sort(
              (a, b) =>
                (draft.submissionsByRequestId[a]?.createdAt || 0)
                - (draft.submissionsByRequestId[b]?.createdAt || 0),
            )
            .slice(0, keys.length - MAX_STORED_SUBMISSIONS)
            .forEach((oldKey) => {
              delete draft.submissionsByRequestId[oldKey];
            });
        }
      }, BACKGROUND_CONTEXT);

      const result = {
        ok: true,
        deduplicated,
        requestId,
        sessionId,
        conversationId: conversation.id,
        submissionId: submission.id,
        taskId,
        status: subRecord.status,
        baselineEntryId,
      };
      broadcastSse("submission", result, sessionId);
      sendJson(res, 200, result);
      return;
    }

    if (req.method === "POST" && pathname === "/abort") {
      const body = await readJsonBody(req);
      const results = {
        ok: true,
        aborted: false,
        taskResult: null,
        submissionResult: null,
        conversationAborted: false,
      };

      if (typeof body.taskId === "number" && Number.isInteger(body.taskId)) {
        results.taskResult = await harness.abortTask(body.taskId, BACKGROUND_CONTEXT);
        results.aborted = true;
      }

      const submissionOnly = body.submissionOnly === true;
      if (typeof body.submissionId === "number" && Number.isInteger(body.submissionId)) {
        const convId =
          typeof body.conversationId === "number" && Number.isInteger(body.conversationId)
            ? body.conversationId
            : undefined;
        results.submissionResult = await harness.abortSubmission(
          body.submissionId,
          BACKGROUND_CONTEXT,
          convId,
        );
        results.aborted = results.aborted || results.submissionResult === "aborted";
      }

      const targetSessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
      if (!submissionOnly && (targetSessionId || (typeof body.conversationId === "number" && Number.isInteger(body.conversationId)))) {
        const reg = await readRegistryDoc();
        const convId =
          typeof body.conversationId === "number" && Number.isInteger(body.conversationId)
            ? body.conversationId
            : targetSessionId === "root"
              ? ROOT_CONVERSATION_ID
              : reg.bySessionId?.[targetSessionId];

        if (typeof convId === "number") {
          const conv = await harness.conversation(convId, BACKGROUND_CONTEXT);
          if (conv) {
            await conv.abort(BACKGROUND_CONTEXT, {
              background: Boolean(body.includeBackground),
            });
            results.conversationAborted = true;
            results.aborted = true;
          }
        }
      }

      if (submissionOnly) {
        if (results.aborted) {
          broadcastSse(
            "submission",
            {
              sessionId: targetSessionId || null,
              submissionId: typeof body.submissionId === "number" ? body.submissionId : null,
              status: "unanswered",
              reason: "aborted",
              at: Date.now(),
            },
            targetSessionId || null,
          );
        }
      } else {
        broadcastSse(
          "abort",
          {
            sessionId: targetSessionId || null,
            aborted: results.aborted,
            at: Date.now(),
          },
          targetSessionId || null,
        );
      }
      sendJson(res, 200, results);
      return;
    }

    if (req.method === "POST" && pathname === "/resume") {
      harness.resume();
      const inspection = await harness.inspect(BACKGROUND_CONTEXT);
      sendJson(res, 200, {
        ok: true,
        scheduling: inspection.scheduling,
        activeRuns: Math.max(Object.keys(latestGraph.tasks || {}).length, inspection.tasks.length),
        resumedCount,
      });
      return;
    }

    sendJson(res, 404, { ok: false, error: "Not found" });
  }

  async function shutdown(reason = "signal") {
    if (shuttingDown) return;
    shuttingDown = true;

    if (keepaliveTimer) clearInterval(keepaliveTimer);
    if (idleTimer) clearTimeout(idleTimer);

    for (const detach of [...streamDetachers]) {
      try {
        detach();
      } catch {
        // Ignore stream detach errors during shutdown.
      }
    }
    streamDetachers.clear();

    for (const client of sseClients) {
      try {
        client.res.end();
      } catch {
        // Ignore broken pipes during shutdown.
      }
    }
    sseClients.clear();

    if (graphObservation) {
      try {
        graphObservation.detach();
      } catch {
        // Ignore detach errors during shutdown.
      }
      graphObservation = null;
    }

    if (server) {
      await new Promise((resolveClose) => {
        try {
          server.close(() => resolveClose());
        } catch {
          resolveClose();
        }
      });
      server = null;
    }

    if (harness) {
      try {
        await harness.close(BACKGROUND_CONTEXT);
      } catch {
        // Best-effort close.
      }
      harness = null;
    }

    if (mcpBridge) {
      try {
        await mcpBridge.close();
      } catch {
        // Best-effort close of MCP transports.
      }
      mcpBridge = null;
    }
    extensionBridge = null;
    toolSearchExtension = null;

    if (modelRuntime && typeof modelRuntime.settleCredentialWrites === "function") {
      try {
        await modelRuntime.settleCredentialWrites();
      } catch {
        // Best-effort settle OAuth credential writes before exit.
      }
    }

    if (storage) {
      try {
        await storage.close();
      } catch {
        // Best-effort SQLite checkpoint + close.
      }
      storage = null;
    }

    // Remove runtime metadata & socket ONLY if this instance still owns them.
    let ownsRuntime = false;
    try {
      const raw = readFileSync(config.runtimeFile, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed?.instanceId === instanceId && parsed?.pid === process.pid) {
        ownsRuntime = true;
        unlinkSync(config.runtimeFile);
      }
    } catch {
      // Already cleaned up.
    }

    if (ownsRuntime && boundTransport === "unix-socket" && config.socketPath) {
      try {
        unlinkSync(config.socketPath);
      } catch {
        // Ignore if already removed.
      }
    }

    lock.release();
    if (reason !== "api_close") {
      process.exitCode = 0;
    }
  }

  try {
    const built = await buildModelsRuntime(process.env, agentDir);
    modelRuntime = built.modelRuntime ?? null;
    fauxDefaultModel = built.fauxDefaultModel;

    const awpParityExtension = createAwpParityExtension({ agentDir });
    mcpBridge = createDurableMcpBridge({ agentDir, env: process.env });
    await mcpBridge.reload();

    const mcpToolNames = new Set(mcpBridge.buildExtension().tools.map((t) => t.name));
    extensionBridge = createDurableExtensionBridge({
      agentDir,
      env: process.env,
      reservedToolNames: RESERVED_BUILTIN_TOOL_NAMES,
    });
    await extensionBridge.reload({ mcpToolNames });

    toolSearchExtension = createDurableToolSearchExtension();
    awpSafetyExtension = createAwpToolSafetyPolicyExtension({ agentDir, readOnlyConversationIds });
    awpSwarmExtension = createAwpSwarmToolsExtension();

    registry = createRegistry();
    registry.install(CodingTools);
    registry.install(AwpDurableExtension);
    registry.install(awpParityExtension);
    registry.install(awpSafetyExtension);
    registry.install(awpSwarmExtension);
    registry.install(mcpBridge.buildExtension());
    registry.install(extensionBridge.buildExtension());
    registry.install(toolSearchExtension);
    cachedCapabilityCounts = getCapabilitiesPayload().counts;

    storage = await openNodeSqliteStorage(config.dbPath);
    harness = await Harness.open(
      storage,
      {
        models: built.models,
        registry,
        env: ({ cwd }) => (cwd ? new NodeExecutionEnv({ cwd }) : undefined),
        onReport: recordReport,
      },
      BACKGROUND_CONTEXT,
    );

    // Ensure root conversation exists and inspect pending work BEFORE calling resume().
    await harness.root(BACKGROUND_CONTEXT);
    const startupReg = await readRegistryDoc();
    for (const [convKey, ro] of Object.entries(startupReg.readOnlyByConversationId || {})) {
      if (ro === true) {
        const cid = Number(convKey);
        if (Number.isInteger(cid)) readOnlyConversationIds.add(cid);
      }
    }
    for (const [convKey, sc] of Object.entries(startupReg.swarmByConversationId || {})) {
      const cid = Number(convKey);
      if (Number.isInteger(cid) && sc && typeof sc === "object" && sc.swarmId) {
        swarmContextByConversationId.set(cid, sc);
      }
    }
    const beforeResume = await harness.inspect(BACKGROUND_CONTEXT);
    resumedCount = beforeResume.tasks.length + beforeResume.submissions.length;

    graphObservation = await harness.observeTaskGraph(
      {
        advance(call) {
          if (call.kind === "value") {
            latestGraph = call.value;
            void buildTaskGraphPayload()
              .then((payload) => broadcastSse("task_graph", payload))
              .catch(() => {});
          }
        },
        end() {
          // Observer ended with harness close.
        },
      },
      BACKGROUND_CONTEXT,
    );
    latestGraph = graphObservation.value;

    // Auto-resume persisted durable tasks/submissions from SQLite WAL.
    harness.resume();

    server = http.createServer((req, res) => {
      void handleRequest(req, res).catch((error) => {
        if (error instanceof ConversationBusy) {
          sendJson(res, 409, { ok: false, error: "Conversation is busy" });
          return;
        }
        if (error instanceof ReadOnlySession) {
          sendJson(res, 403, { ok: false, error: "Durable storage is read-only" });
          return;
        }
        const statusCode =
          typeof error?.statusCode === "number" && error.statusCode >= 400 && error.statusCode < 600
            ? error.statusCode
            : 500;
        const message =
          statusCode < 500 && typeof error?.message === "string"
            ? error.message
            : "Internal durable worker error";
        sendJson(res, statusCode, { ok: false, error: message });
      });
    });

    const canUseUnixSocket =
      process.platform !== "win32"
      && config.transport !== "tcp"
      && Buffer.byteLength(config.socketPath, "utf8") <= MAX_UNIX_SOCKET_PATH_BYTES;

    if (canUseUnixSocket) {
      if (existsSync(config.socketPath)) {
        try {
          unlinkSync(config.socketPath);
        } catch {
          // Will fall back to loopback TCP if unlink fails.
        }
      }
      try {
        await new Promise((resolveListen, rejectListen) => {
          server.once("error", rejectListen);
          server.listen(config.socketPath, () => {
            server.off("error", rejectListen);
            resolveListen();
          });
        });
        try {
          chmodSync(config.socketPath, 0o600);
        } catch {
          // Best-effort on filesystems without POSIX chmod.
        }
        boundTransport = "unix-socket";
        boundAddress = { socketPath: config.socketPath };
      } catch (unixError) {
        if (config.transport === "unix") throw unixError;
        // Fallback to loopback HTTP ephemeral port.
        boundTransport = "loopback-http";
      }
    }

    if (boundTransport === "loopback-http" || boundTransport === "tcp-http") {
      const bindHost = config.host || "127.0.0.1";
      const bindPort = Number.isInteger(config.port) && config.port >= 0 ? config.port : 0;
      await new Promise((resolveListen, rejectListen) => {
        server.once("error", rejectListen);
        server.listen(bindPort, bindHost, () => {
          server.off("error", rejectListen);
          resolveListen();
        });
      });
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        throw new Error("Failed to bind HTTP port for durable worker");
      }
      const advertiseHost =
        config.advertiseHost
        || (bindHost === "0.0.0.0" || bindHost === "::" ? "127.0.0.1" : bindHost);
      const normalizedAdv = advertiseHost.trim().toLowerCase();
      const isLoopback = normalizedAdv === "127.0.0.1" || normalizedAdv === "localhost" || normalizedAdv === "::1";
      boundTransport = isLoopback ? "loopback-http" : "tcp-http";
      boundAddress = { host: advertiseHost, port: addr.port };
    }

    const runtimeDescriptor = {
      version: WORKER_VERSION,
      durableVersion: DURABLE_SDK_VERSION,
      instanceId,
      pid: process.pid,
      epoch: lock.epoch,
      startedAt,
      storage: "sqlite-wal",
      transport: boundTransport,
      ...(boundTransport === "unix-socket"
        ? { socketPath: boundAddress.socketPath }
        : { host: boundAddress.host, port: boundAddress.port }),
      token,
    };

    lock.assertOwnership();
    writePrivateAtomicSync(
      config.runtimeFile,
      JSON.stringify(runtimeDescriptor, null, 2) + "\n",
    );

    keepaliveTimer = setInterval(() => {
      try {
        if (!existsSync(config.durableDir) || !existsSync(config.lockFile)) {
          throw new Error("orphaned_data_dir");
        }
        lock.assertOwnership();
      } catch (err) {
        const reason = err?.code === "WORKER_LOCK_LOST" ? "lock_lost" : "orphaned_data_dir";
        void shutdown(reason).finally(() => {
          process.exit(0);
        });
        return;
      }
      for (const client of sseClients) {
        try {
          if (!client.res.writableEnded) {
            client.res.write(": keepalive\n\n");
          }
        } catch {
          sseClients.delete(client);
        }
      }
    }, SSE_KEEPALIVE_MS);
    keepaliveTimer.unref();

    touchIdleTimer();

    return {
      instanceId,
      pid: process.pid,
      transport: boundTransport,
      address: boundAddress,
      runtimeFile: config.runtimeFile,
      dbPath: config.dbPath,
      resumedCount,
      shutdown: () => shutdown("api_close"),
    };
  } catch (error) {
    await shutdown("startup_error");
    throw error;
  }
}

const isMainModule =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  let activeWorker = null;
  const handleSignal = (signal) => {
    if (!activeWorker) {
      process.exit(0);
    }
    void activeWorker.shutdown(signal).finally(() => {
      process.exit(0);
    });
  };

  process.on("SIGINT", () => handleSignal("SIGINT"));
  process.on("SIGTERM", () => handleSignal("SIGTERM"));

  startDurableWorker()
    .then((worker) => {
      activeWorker = worker;
    })
    .catch((error) => {
      if (error?.code === "WORKER_LOCK_HELD") {
        process.stderr.write(`[awp-durable-worker] ${error.message}\n`);
        process.exit(10);
      }
      process.stderr.write(
        `[awp-durable-worker] startup failed: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      process.exit(1);
    });
}
