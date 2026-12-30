"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const {
  scanSession,
  readState,
  buildLedger,
  patchLedgerForSessions,
  isLedgerSnapshotValid,
  atomicWrite,
} = require("./generate-usage-ledger.js");
const {
  resolveAgentDir,
  resolveDefaultScriptsDir,
  resolveUsagePathsForLedger,
  acquireUsageLock,
  releaseUsageLock,
} = require("./usage-storage-paths.cjs");

const GUARD_VERSION = 1;

function getHash(filePath) {
  const hash = crypto.createHash("sha256");
  const content = fs.readFileSync(filePath);
  hash.update(content);
  return hash.digest("hex");
}

function acquireLock(lockFile, timeoutMs = 8000, extraData = {}) {
  return acquireUsageLock(lockFile, { timeoutMs, extraData });
}

function releaseLock(lockFile, fd = null) {
  releaseUsageLock(lockFile, fd);
}

function parseFirstLineJson(filePath) {
  const fd = fs.openSync(filePath, "r");
  try {
    const buf = Buffer.alloc(16384);
    const bytesRead = fs.readSync(fd, buf, 0, 16384, 0);
    const str = buf.toString("utf8", 0, bytesRead);
    const newlineIdx = str.indexOf("\n");
    const firstLine = newlineIdx !== -1 ? str.slice(0, newlineIdx) : str;
    return JSON.parse(firstLine.trim());
  } finally {
    fs.closeSync(fd);
  }
}

async function main() {
  let rawInput = "";
  try {
    const chunks = [];
    for await (const chunk of process.stdin) {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    }
    rawInput = Buffer.concat(chunks).toString("utf8");
  } catch (err) {
    console.error("[pi-usage-seal-worker] Failed to read from stdin:", err.message);
    process.exit(1);
  }

  let payload;
  try {
    payload = JSON.parse(rawInput);
  } catch (err) {
    console.error("[pi-usage-seal-worker] Invalid JSON input:", err.message);
    process.exit(1);
  }

  const agentDir = resolveAgentDir();
  const scriptsDir = resolveDefaultScriptsDir();
  const resolvedPaths = resolveUsagePathsForLedger(payload, scriptsDir);
  const source = resolvedPaths.source;
  const stateFile = resolvedPaths.stateFile;
  const outputFile = resolvedPaths.outputFile;
  const lockFile = resolvedPaths.lockFile;
  const defaultSessionsRoot = process.env.PI_SESSIONS_DIR || path.join(agentDir, "sessions");
  const sessionsRoot = path.resolve(payload.sessionsRoot || defaultSessionsRoot);

  if (!fs.existsSync(sessionsRoot)) {
    console.error(`[pi-usage-seal-worker] sessionsRoot not found: ${sessionsRoot}`);
    process.exit(1);
  }
  const realSessionsRoot = fs.realpathSync(sessionsRoot);

  let rawTargets = payload.targets;
  if (!rawTargets) rawTargets = [];
  if (!Array.isArray(rawTargets)) {
    if (typeof rawTargets === "object" && rawTargets !== null) {
      rawTargets = Object.entries(rawTargets).map(([sessionId, p]) => ({ sessionId, path: p }));
    } else {
      console.error("[pi-usage-seal-worker] Invalid targets format");
      process.exit(1);
    }
  }

  if (rawTargets.length === 0) {
    process.stdout.write(JSON.stringify({ ok: true, version: GUARD_VERSION, targets: {} }));
    process.exit(0);
  }

  const failures = {};
  const failTarget = (sessionId, message) => {
    if (!failures[sessionId]) failures[sessionId] = message;
    console.error(`[pi-usage-seal-worker] Target failed (${sessionId}): ${message}`);
  };
  const outputOk = (targets) => {
    const payloadOut = { ok: true, version: GUARD_VERSION, targets };
    if (Object.keys(failures).length > 0) payloadOut.failures = failures;
    process.stdout.write(JSON.stringify(payloadOut));
  };

  // Group targets by their top-level delete unit. All targets in a group are
  // sealed atomically: if one member fails, no member of that group is returned
  // as sealed. Groups are isolated from each other so one corrupt session does
  // not fail unrelated sessions in the same request.
  const groupMembers = new Map();
  const groupBySession = new Map();
  for (const t of rawTargets) {
    if (!t.sessionId || typeof t.sessionId !== "string") {
      console.error("[pi-usage-seal-worker] Missing or invalid target sessionId");
      process.exit(1);
    }
    if (groupBySession.has(t.sessionId)) continue;
    const group = typeof t.group === "string" && t.group ? t.group : "__all__";
    groupBySession.set(t.sessionId, group);
    if (!groupMembers.has(group)) groupMembers.set(group, []);
    groupMembers.get(group).push(t.sessionId);
  }
  const failGroup = (group, message) => {
    for (const sid of groupMembers.get(group) || []) {
      if (!failures[sid]) failures[sid] = message;
    }
    console.error(`[pi-usage-seal-worker] Group failed (${group}): ${message}`);
  };
  const propagateGroupFailures = () => {
    for (const [group, members] of groupMembers) {
      const failed = members.find((sid) => failures[sid]);
      if (failed) failGroup(group, failures[failed]);
    }
  };

  // 1. 严格校验所有待封存文件的路径合法性、符号链接及首行 session id。
  const validTargets = [];
  for (const t of rawTargets) {
    if (failures[t.sessionId]) continue;
    if (!t.path || typeof t.path !== "string") {
      failTarget(t.sessionId, "Missing or invalid target path");
      continue;
    }

    const resolvedPath = path.resolve(t.path);

    // 拒绝叶子符号链接
    let lstat;
    try {
      lstat = fs.lstatSync(resolvedPath);
    } catch (e) {
      failTarget(t.sessionId, `Cannot lstat target ${resolvedPath}: ${e.message}`);
      continue;
    }
    if (lstat.isSymbolicLink()) {
      failTarget(t.sessionId, `Leaf symbolic link rejected: ${resolvedPath}`);
      continue;
    }
    if (!lstat.isFile()) {
      failTarget(t.sessionId, `Target is not a regular file: ${resolvedPath}`);
      continue;
    }

    // 校验必须在受控 sessionsRoot 内，严禁路径穿越
    let realPath;
    try {
      realPath = fs.realpathSync(resolvedPath);
    } catch (e) {
      failTarget(t.sessionId, `Cannot resolve realpath of ${resolvedPath}: ${e.message}`);
      continue;
    }
    const relative = path.relative(realSessionsRoot, realPath);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
      failTarget(t.sessionId, `Target outside sessionsRoot: ${resolvedPath} (not in ${realSessionsRoot})`);
      continue;
    }

    // 校验首行 session header ID
    let header;
    try {
      header = parseFirstLineJson(resolvedPath);
    } catch (e) {
      failTarget(t.sessionId, `Failed to parse session header of ${resolvedPath}: ${e.message}`);
      continue;
    }
    if (header.type !== "session" || header.id !== t.sessionId) {
      failTarget(t.sessionId, `Session header mismatch for ${resolvedPath}: expected ${t.sessionId}, got ${header?.id}`);
      continue;
    }
    validTargets.push({ ...t, group: groupBySession.get(t.sessionId) });
  }

  propagateGroupFailures();
  const activeTargets = validTargets.filter((t) => !failures[t.sessionId]);
  if (activeTargets.length === 0) {
    outputOk({});
    process.exit(0);
  }

  // 2. 独占锁竞争
  const ownerRequestToken =
    typeof payload.lockOwnerToken === "string" && payload.lockOwnerToken.trim()
      ? payload.lockOwnerToken.trim()
      : typeof payload.ownerRequestToken === "string" && payload.ownerRequestToken.trim()
        ? payload.ownerRequestToken.trim()
        : null;
  const lockTimeoutMs = typeof payload.lockTimeoutMs === "number" ? payload.lockTimeoutMs : 8000;
  let lockFd = null;
  try {
    const extraData = ownerRequestToken ? { ownerRequestToken } : {};
    lockFd = acquireLock(lockFile, lockTimeoutMs, extraData);
  } catch (err) {
    console.error(`[pi-usage-seal-worker] Failed to acquire lock ${lockFile}: ${err.message}`);
    process.exit(1);
  }

  let locked = true;
  const sealForDelete = payload.sealForDelete !== undefined ? Boolean(payload.sealForDelete) : true;
  try {
    const preTargets = [];
    for (const t of activeTargets) {
      try {
        const resolvedPath = path.resolve(t.path);
        const statBefore = fs.statSync(resolvedPath);
        const shaBefore = getHash(resolvedPath);
        preTargets.push({
          sessionId: t.sessionId,
          group: t.group,
          resolvedPath,
          statBefore,
          shaBefore,
        });
      } catch (e) {
        failTarget(t.sessionId, `Cannot read target ${t.path}: ${e.message}`);
      }
    }
    propagateGroupFailures();
    const runnableTargets = preTargets.filter((pre) => !failures[pre.sessionId]);

    if (runnableTargets.length === 0) {
      releaseLock(lockFile, lockFd);
      locked = false;
      lockFd = null;
      outputOk({});
      process.exit(0);
    }

    let existingLedger = null;
    if (fs.existsSync(outputFile)) {
      try {
        const parsedLedger = JSON.parse(fs.readFileSync(outputFile, "utf8"));
        if (isLedgerSnapshotValid(parsedLedger)) {
          existingLedger = parsedLedger;
        }
      } catch (_) {
        existingLedger = null;
      }
    }

    const canSkipReseal =
      Boolean(existingLedger) &&
      fs.existsSync(stateFile) &&
      runnableTargets.every((pre) => {
        const ing = existingLedger.sessions?.[pre.sessionId]?.ingestion;
        return (
          ing &&
          ing.complete === true &&
          ing.source === source &&
          ing.mtimeMs === pre.statBefore.mtimeMs &&
          ing.size === pre.statBefore.size
        );
      });

    if (canSkipReseal) {
      const fingerprints = {};
      const byGroup = new Map();
      for (const pre of runnableTargets) {
        if (!byGroup.has(pre.group)) byGroup.set(pre.group, []);
        byGroup.get(pre.group).push(pre);
      }
      for (const [group, members] of byGroup) {
        const groupFingerprints = {};
        let groupError = null;
        for (const pre of members) {
          try {
            const statAfter = fs.statSync(pre.resolvedPath);
            const shaAfter = getHash(pre.resolvedPath);
            if (pre.shaBefore !== shaAfter) {
              throw new Error(`File hash changed during seal check: ${pre.resolvedPath}`);
            }
            if (
              pre.statBefore.dev !== statAfter.dev ||
              pre.statBefore.ino !== statAfter.ino ||
              pre.statBefore.size !== statAfter.size ||
              pre.statBefore.mtimeMs !== statAfter.mtimeMs
            ) {
              throw new Error(`File stat changed during seal check: ${pre.resolvedPath}`);
            }
            groupFingerprints[pre.sessionId] = {
              path: pre.resolvedPath,
              sha256: pre.shaBefore,
              dev: pre.statBefore.dev,
              ino: pre.statBefore.ino,
              size: pre.statBefore.size,
              mtimeMs: pre.statBefore.mtimeMs,
            };
          } catch (e) {
            groupError = e && e.message ? e.message : String(e);
            break;
          }
        }
        if (groupError) {
          failGroup(group, groupError);
          continue;
        }
        Object.assign(fingerprints, groupFingerprints);
      }

      releaseLock(lockFile, lockFd);
      locked = false;
      lockFd = null;

      outputOk(fingerprints);
      process.exit(0);
    }

    const state = readState(stateFile);
    const fingerprints = {};
    const touchedSessionIds = new Set();
    const byGroup = new Map();
    for (const pre of runnableTargets) {
      if (!byGroup.has(pre.group)) byGroup.set(pre.group, []);
      byGroup.get(pre.group).push(pre);
    }

    for (const [group, members] of byGroup) {
      if (failures[members[0].sessionId]) continue;
      const rollbacks = [];
      let groupError = null;
      const groupFingerprints = {};
      const groupTouched = new Set();

      for (const pre of members) {
        const resolvedPath = pre.resolvedPath;
        const statBefore = pre.statBefore;
        const shaBefore = pre.shaBefore;
        const sessionKey = pre.sessionId;
        const beforeSession = state.sessions[sessionKey] !== undefined
          ? JSON.parse(JSON.stringify(state.sessions[sessionKey]))
          : undefined;
        const eventJournal = [];
        const localTouched = new Set();
        rollbacks.push({ sessionKey, beforeSession, eventJournal });
        try {
          const audit = { assistant: 0, subagentResults: 0, system: 0, partialLines: 0, aggregateOnlyTasks: 0 };
          await scanSession(resolvedPath, state, source, audit, {
            sealForDelete,
            touchedSessionIds: localTouched,
            eventJournal,
          });

          const statAfter = fs.statSync(resolvedPath);
          const shaAfter = getHash(resolvedPath);

          // 核验前后 sha256 与 stat 指纹
          if (shaBefore !== shaAfter) {
            throw new Error(`File hash changed during seal scan: ${resolvedPath}`);
          }
          if (
            statBefore.dev !== statAfter.dev ||
            statBefore.ino !== statAfter.ino ||
            statBefore.size !== statAfter.size ||
            statBefore.mtimeMs !== statAfter.mtimeMs
          ) {
            throw new Error(`File stat changed during seal scan: ${resolvedPath}`);
          }

          // 要求 ingestion.complete === true（无挂起 toolCalls，无未结算嵌套使用，无截断行）
          const sessionRec = state.sessions[sessionKey];
          if (!sessionRec || !sessionRec.ingestion || sessionRec.ingestion.complete !== true) {
            throw new Error(`Session ingestion incomplete or pending tool calls: ${sessionKey} in ${resolvedPath}`);
          }

          groupFingerprints[sessionKey] = {
            path: resolvedPath,
            sha256: shaBefore,
            dev: statBefore.dev,
            ino: statBefore.ino,
            size: statBefore.size,
            mtimeMs: statBefore.mtimeMs,
          };
          for (const sid of localTouched) groupTouched.add(sid);
        } catch (e) {
          groupError = e && e.message ? e.message : String(e);
          break;
        }
      }

      if (groupError) {
        // Roll back every member of the failed group in reverse order.
        for (let idx = rollbacks.length - 1; idx >= 0; idx--) {
          const { sessionKey, beforeSession, eventJournal } = rollbacks[idx];
          if (beforeSession === undefined) delete state.sessions[sessionKey];
          else state.sessions[sessionKey] = beforeSession;
          for (let j = eventJournal.length - 1; j >= 0; j--) {
            const entry = eventJournal[j];
            if (entry.created) delete state.events[entry.key];
            else state.events[entry.key] = entry.snapshot;
          }
        }
        failGroup(group, groupError);
        continue;
      }

      Object.assign(fingerprints, groupFingerprints);
      for (const sid of groupTouched) touchedSessionIds.add(sid);
    }

    if (Object.keys(fingerprints).length === 0) {
      releaseLock(lockFile, lockFd);
      locked = false;
      lockFd = null;
      outputOk({});
      process.exit(0);
    }

    // 增量更新受影响会话账本（无效时自动回退全量重建）并原子持久化
    let ledger = null;
    if (existingLedger) {
      try {
        ledger = patchLedgerForSessions(existingLedger, state, touchedSessionIds);
      } catch (_) {
        ledger = null;
      }
    }
    if (!ledger) {
      ledger = buildLedger(state);
    }
    atomicWrite(stateFile, state);
    atomicWrite(outputFile, ledger);

    releaseLock(lockFile, lockFd);
    locked = false;
    lockFd = null;

    outputOk(fingerprints);
    process.exit(0);
  } catch (err) {
    if (locked) {
      releaseLock(lockFile, lockFd);
      locked = false;
      lockFd = null;
    }
    console.error(`[pi-usage-seal-worker] Seal failed: ${err.message}`);
    process.exit(1);
  }
}

main().catch(err => {
  console.error("[pi-usage-seal-worker] Unexpected error:", err);
  process.exit(1);
});
