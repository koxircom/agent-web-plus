"use strict";
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const readline = require("node:readline");
const crypto = require("node:crypto");
const core = require("./usage-ledger-core.js");
const {
  resolveAgentDir,
  resolveDefaultScriptsDir,
  resolveUsagePathsForLedger,
  acquireUsageLock,
  releaseUsageLock,
} = require("./usage-storage-paths.cjs");

const hash = value => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");

function atomicWrite(file, value) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  try {
    const fd = fs.openSync(tmp, "w", 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(value), "utf8");
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch (_) {}
    throw err;
  }
  if (process.platform === "win32") {
    return;
  }
  try {
    const dirFd = fs.openSync(dir, "r");
    try {
      fs.fsyncSync(dirFd);
    } finally {
      fs.closeSync(dirFd);
    }
  } catch (e) {
    const code = e && e.code;
    const ignorable = ["EINVAL", "EISDIR", "ENOTSUP", "EOPNOTSUPP", "EPERM", "EBADF"];
    if (!code || !ignorable.includes(code)) {
      throw e;
    }
  }
}

function atomicWriteIfChanged(file, value) {
  const content = JSON.stringify(value);
  if (fs.existsSync(file)) {
    try {
      const existing = fs.readFileSync(file, "utf8");
      if (existing === content) {
        return false;
      }
    } catch (_) {}
  }
  atomicWrite(file, value);
  return true;
}

function deepClone(val) {
  if (val === null || typeof val !== "object") {
    return val;
  }
  if (Array.isArray(val)) {
    const copy = new Array(val.length);
    for (let i = 0; i < val.length; i++) {
      copy[i] = deepClone(val[i]);
    }
    return copy;
  }
  const copy = {};
  for (const k of Object.keys(val)) {
    copy[k] = deepClone(val[k]);
  }
  return copy;
}

function deepValueEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null || typeof a !== "object") {
    return typeof a === "number" && typeof b === "number" && Number.isNaN(a) && Number.isNaN(b);
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepValueEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
    if (!deepValueEqual(a[k], b[k])) return false;
  }
  return true;
}

function normalizeStateForComparison(state) {
  if (!state || typeof state !== "object") return state;
  const copy = deepClone(state);
  if (copy.sources && typeof copy.sources === "object") {
    for (const src of Object.keys(copy.sources)) {
      if (copy.sources[src] && typeof copy.sources[src] === "object") {
        delete copy.sources[src].scannedAt;
      }
    }
  }
  if (copy.sessions && typeof copy.sessions === "object") {
    for (const sid of Object.keys(copy.sessions)) {
      const sess = copy.sessions[sid];
      if (sess && typeof sess === "object" && sess.ingestion && typeof sess.ingestion === "object") {
        delete sess.ingestion.scannedAt;
      }
    }
  }
  return copy;
}

function normalizeLedgerForComparison(ledger) {
  if (!ledger || typeof ledger !== "object") return ledger;
  const copy = deepClone(ledger);
  delete copy.generatedAt;
  delete copy.snapshotId;
  if (copy.sources && typeof copy.sources === "object") {
    for (const src of Object.keys(copy.sources)) {
      if (copy.sources[src] && typeof copy.sources[src] === "object") {
        delete copy.sources[src].scannedAt;
      }
    }
  }
  if (copy.sessions && typeof copy.sessions === "object") {
    for (const sid of Object.keys(copy.sessions)) {
      const sess = copy.sessions[sid];
      if (sess && typeof sess === "object" && sess.ingestion && typeof sess.ingestion === "object") {
        delete sess.ingestion.scannedAt;
      }
    }
  }
  return copy;
}

function isStateBusinessEqual(a, b) {
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const normA = normalizeStateForComparison(a);
  const normB = normalizeStateForComparison(b);
  return deepValueEqual(normA, normB);
}

function isLedgerBusinessEqual(a, b) {
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const normA = normalizeLedgerForComparison(a);
  const normB = normalizeLedgerForComparison(b);
  return deepValueEqual(normA, normB);
}

function acquireLock(lockFile) {
  return acquireUsageLock(lockFile, { timeoutMs: 8000 });
}

function releaseLock(lockFile, fd = null) {
  releaseUsageLock(lockFile, fd);
}

function statToken(file) {
  try {
    const st = fs.statSync(file);
    return `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
  } catch (_) {
    return null;
  }
}

function readState(file) {
  if (!fs.existsSync(file)) return { version: 2, events: {}, sessions: {}, sources: {} };
  const state = JSON.parse(fs.readFileSync(file, "utf8"));
  if (state.version !== 2 || !state.events) throw new Error(`Invalid private state: ${file}`);
  return state;
}

function readStateWithToken(file) {
  const token = statToken(file);
  if (!token) {
    return { existed: false, token: null, state: { version: 2, events: {}, sessions: {}, sources: {} } };
  }
  const state = JSON.parse(fs.readFileSync(file, "utf8"));
  if (state.version !== 2 || !state.events) throw new Error(`Invalid private state: ${file}`);
  return { existed: true, token: statToken(file) || token, state };
}

function peekSessionHeader(file) {
  let fd = null;
  try {
    const st = fs.statSync(file);
    fd = fs.openSync(file, "r");
    const buf = Buffer.allocUnsafe(4096);
    const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
    if (bytesRead <= 0) return { stat: st, header: null };
    const slice = buf.subarray(0, bytesRead);
    const nl = slice.indexOf(10);
    const firstLine = (nl >= 0 ? slice.subarray(0, nl) : slice).toString("utf8").trim();
    if (!firstLine) return { stat: st, header: null };
    const parsed = JSON.parse(firstLine);
    if (parsed && parsed.type === "session" && typeof parsed.id === "string" && parsed.id) {
      return { stat: st, header: parsed };
    }
    return { stat: st, header: null };
  } catch (err) {
    if (err && err.code === "ENOENT") return { disappeared: true, stat: null, header: null };
    return { stat: null, header: null };
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch (_) {}
    }
  }
}

function isNonEventStateBusinessEqual(a, b) {
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const normMeta = (s) => normalizeStateForComparison({
    version: s.version,
    sessions: s.sessions || {},
    sources: s.sources || {},
  });
  return deepValueEqual(normMeta(a), normMeta(b));
}

function scanFiles(dir) {
  // Only the explicit session business directory; never scan NAS runtime dirs.
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(d => d.isDirectory() ? scanFiles(path.join(dir, d.name)) : d.isFile() && d.name.endsWith(".jsonl") ? [path.join(dir, d.name)] : []);
}

function usageValues(usage, count = 1) {
  const n = key => {
    const v = usage?.[key] ?? 0;
    if (!Number.isSafeInteger(v) || v < 0) throw new Error(`Invalid usage field ${key}`);
    return v;
  };
  const v = { ...core.empty(), inputTokens: n("input"), outputTokens: n("output"), cacheReadTokens: n("cacheRead"), cacheWriteTokens: n("cacheWrite"), records: count };
  v.totalTokens = v.inputTokens + v.outputTokens + v.cacheReadTokens + v.cacheWriteTokens;
  const cost = typeof usage?.cost === "number" ? usage.cost : usage?.cost?.total;
  if (cost != null && (!Number.isFinite(cost) || cost < 0)) throw new Error("Invalid SDK cost");
  v.costNano = Math.round((cost || 0) * 1e9);
  v.unpricedTokens = cost > 0 ? 0 : v.totalTokens;
  v.missingUsage = usage ? 0 : count;
  return v;
}

function modelOf(m, fallback = {}) {
  return { provider: m.provider || fallback.provider || "unknown", model: m.responseModel || m.model || fallback.model || "unknown" };
}

function resolveSystemModel(explicit = {}, lastAssistant = {}, current = {}) {
  const explicitModel = explicit.responseModel || explicit.model || explicit.modelId;
  if (explicitModel && explicitModel !== "unknown") {
    return {
      provider: explicit.provider || "unknown",
      model: explicitModel,
    };
  }
  if (lastAssistant && lastAssistant.model && lastAssistant.model !== "unknown") {
    return {
      provider: lastAssistant.provider || "unknown",
      model: lastAssistant.model,
    };
  }
  if (current && current.model && current.model !== "unknown") {
    return {
      provider: current.provider || "unknown",
      model: current.model,
    };
  }
  return {
    provider: explicit.provider || "unknown",
    model: "unknown",
  };
}

function messageKey(m, fallbackKey) {
  return hash(["message", m.timestamp || fallbackKey, m.provider, m.responseModel || m.model, m.responseId, m.content, m.usage]);
}

function putEvent(state, event) {
  const old = state.events[event.key];
  if (!old) {
    state.events[event.key] = { ...event };
    return;
  }

  const a = core.fields.map(k => old[k] || 0);
  const b = core.fields.map(k => event[k] || 0);
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    throw new Error(`Conflicting usage event ${event.key}`);
  }

  if (event.role === "subagent" && old.role !== "subagent") {
    state.events[event.key] = { ...old, ...event };
    return;
  }

  let next = null;
  const ensureCopy = () => (next || (next = { ...old }));

  if (old.timestamp == null && event.timestamp != null) {
    const target = ensureCopy();
    target.timestamp = event.timestamp;
    target.day = core.day(event.timestamp);
  }

  if ((!old.model || old.model === "unknown") && event.model && event.model !== "unknown") {
    const target = ensureCopy();
    target.model = event.model;
    if (event.provider && event.provider !== "unknown") {
      target.provider = event.provider;
    } else if (!old.provider || old.provider === "unknown") {
      target.provider = event.provider || "unknown";
    }
  }

  if (event.controllerResolved) {
    if (
      !old.controllerResolved ||
      old.controllerModel !== event.controllerModel ||
      old.controllerProvider !== event.controllerProvider
    ) {
      const target = ensureCopy();
      target.controllerModel = event.controllerModel;
      target.controllerProvider = event.controllerProvider;
      target.controllerResolved = true;
    }
  } else if (event.controllerModel && !old.controllerModel) {
    const target = ensureCopy();
    target.controllerModel = event.controllerModel;
    target.controllerProvider = event.controllerProvider;
  }

  if (next) {
    state.events[event.key] = next;
  }
}

function extractToolCalls(m) {
  const calls = new Map();
  if (Array.isArray(m?.toolCalls)) {
    for (const tc of m.toolCalls) {
      if (tc?.id) calls.set(tc.id, { id: tc.id, name: tc.name || "" });
    }
  }
  if (Array.isArray(m?.content)) {
    for (const part of m.content) {
      if (part?.id && (part.type === "toolCall" || part.type === "tool_call" || part.type === "toolUse" || part.type === "tool_use")) {
        calls.set(part.id, { id: part.id, name: part.name || "" });
      }
    }
  }
  return Array.from(calls.values());
}

const FORK_PROVENANCE_TYPE = "pi-web:fork-provenance";

async function scanSession(file, state, source, audit, options = {}) {
  let sessionId, current = {}, lastAssistant = {}, lineNo = 0, lastEntryId = null;
  let statBefore;
  try { statBefore = fs.statSync(file); }
  catch (error) {
    if (error.code === "ENOENT" && options.skipDisappeared === true) {
      audit.disappearedFiles = (audit.disappearedFiles || 0) + 1;
      return null;
    }
    throw error;
  }
  const initialPartial = audit.partialLines;
  const initialAssistant = audit.assistant || 0;
  const initialSubagentResults = audit.subagentResults || 0;
  const initialSystem = audit.system || 0;
  const initialMalformed = audit.malformedLines || 0;
  const initialAggregateOnly = audit.aggregateOnlyTasks || 0;
  const initialSamplesLen = Array.isArray(audit.malformedSamples) ? audit.malformedSamples.length : 0;
  const pendingToolCalls = new Set();
  const pendingSubagentCalls = new Set();
  const abandonedToolCalls = new Set();
  const toolCallControllers = new Map();
  let hasSessionHeader = false;
  let hasParentSession = false;
  let hasUnaccountedNestedUsage = false;

  let forkProvenance = null;
  const inheritedEntryIds = new Set();
  const entryOrigins = new Map();
  let parentSessionId = null;
  const deferredEmits = [];

  function applyProvenance(data) {
    if (!data || typeof data !== "object") return;
    forkProvenance = data;
    if (data.parentSessionId && typeof data.parentSessionId === "string") {
      parentSessionId = data.parentSessionId;
    }
    if (Array.isArray(data.inheritedEntryIds)) {
      for (const id of data.inheritedEntryIds) {
        if (typeof id === "string" && id) inheritedEntryIds.add(id);
      }
    }
    if (data.entryOrigins && typeof data.entryOrigins === "object") {
      for (const [id, orig] of Object.entries(data.entryOrigins)) {
        if (orig && typeof orig.sessionId === "string") {
          entryOrigins.set(id, orig);
        }
      }
    }
  }

  // Stage events until the whole session is parsed so a malformed line or
  // conflict never leaves partially committed usage events in the shared state.
  const stagedEvents = [];
  function emitEvent(event) {
    stagedEvents.push(event);
    if (options.touchedSessionIds instanceof Set && event && event.sessionId) {
      options.touchedSessionIds.add(event.sessionId);
    }
  }

  function flushDeferredEmits() {
    while (deferredEmits.length > 0) {
      const emit = deferredEmits.shift();
      emit();
    }
  }

  function scheduleOrEmit(emitFn) {
    if (hasParentSession) {
      deferredEmits.push(emitFn);
    } else {
      emitFn();
    }
  }

  const stream = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  let pending = null;
  async function processLine(line, final = false) {
    lineNo++;
    if (!line.trim()) return;
    let e;
    try { e = JSON.parse(line); }
    catch (err) {
      if (final) { audit.partialLines++; return; }
      // One corrupted line (e.g. a NUL-filled line left by an interrupted
      // write) must not invalidate the whole ledger snapshot. Skip it, keep an
      // auditable count plus a bounded sample, and continue scanning.
      audit.malformedLines = (audit.malformedLines || 0) + 1;
      if (!Array.isArray(audit.malformedSamples)) audit.malformedSamples = [];
      if (audit.malformedSamples.length < 5) audit.malformedSamples.push(`${path.basename(file)}:${lineNo}`);
      console.warn(`[usage] Skipped malformed session line ${path.basename(file)}:${lineNo}`);
      return;
    }
    if (e.type === "session") {
      sessionId = e.id;
      if (!sessionId) throw new Error("Session header missing id");
      hasSessionHeader = true;
      hasParentSession = Boolean(e.parentSession);
      const old = state.sessions[sessionId] || {};
      state.sessions[sessionId] = {
        ...old,
        id: sessionId,
        title: old.title || (e.name || sessionId.slice(0, 12)),
        sources: [...new Set([...(old.sources || []), source])],
        availableOn: [...new Set([...(old.availableOn || []), source])],
      };
      if (options.touchedSessionIds instanceof Set && sessionId) {
        options.touchedSessionIds.add(sessionId);
      }
      return;
    }
    if (!hasSessionHeader || !sessionId) throw new Error("Missing session header");
    if (e.id) lastEntryId = e.id;
    if (e.type === "session_info" && e.name) state.sessions[sessionId].title = e.name;
    if (e.type === "model_change") current = { provider: e.provider, model: e.modelId };
    if (e.type === "custom" && e.customType === FORK_PROVENANCE_TYPE) {
      applyProvenance(e.data);
      return;
    }
    const eTs = (typeof e.timestamp === "number" ? e.timestamp : (e.timestamp ? Date.parse(e.timestamp) : null)) || null;
    const base = { sessionId, source, day: core.day(eTs || e.timestamp) };
    const m = e.message;
    if (e.type === "message" && m?.role === "user") {
      if (pendingToolCalls.size > 0) {
        for (const id of pendingToolCalls) abandonedToolCalls.add(id);
        pendingToolCalls.clear();
      }
    } else if (e.type === "message" && m?.role === "assistant") {
      lastAssistant = modelOf(m, current);
      const mTs = (typeof m.timestamp === "number" ? m.timestamp : (m.timestamp ? Date.parse(m.timestamp) : null)) || null;
      const eventTs = mTs || eTs;
      const tcCalls = extractToolCalls(m);
      const isExplicitStop = (m.stopReason === "stop" || m.stopReason === "end_turn") && tcCalls.length === 0;
      if (isExplicitStop && pendingToolCalls.size > 0) {
        for (const id of pendingToolCalls) abandonedToolCalls.add(id);
        pendingToolCalls.clear();
      }
      for (const tc of tcCalls) {
        toolCallControllers.set(tc.id, lastAssistant);
        if (tc.name === "subagent") {
          pendingSubagentCalls.add(tc.id);
        } else {
          pendingToolCalls.add(tc.id);
        }
      }

      const assistantModel = { ...lastAssistant };
      const entryId = e.id;
      const msgUsage = m.usage;
      const msgContent = m.content;
      const msgTimestamp = m.timestamp;
      const msgProvider = m.provider;
      const msgResponseModel = m.responseModel || m.model;
      const msgResponseId = m.responseId;

      scheduleOrEmit(() => {
        const isInherited = Boolean(entryId && inheritedEntryIds.has(entryId));
        const origin = isInherited
          ? (entryOrigins.get(entryId) || (parentSessionId ? { sessionId: parentSessionId } : null))
          : null;
        const targetSid = origin?.sessionId || sessionId;
        const targetBase = { sessionId: targetSid, source, day: core.day(eventTs || eTs) };
        const eventKey = hash([
          "message",
          msgTimestamp || [targetSid, entryId],
          msgProvider,
          msgResponseModel,
          msgResponseId,
          msgContent,
          msgUsage,
        ]);

        emitEvent({
          ...targetBase,
          ...assistantModel,
          ...usageValues(msgUsage),
          timestamp: eventTs,
          day: core.day(eventTs),
          key: eventKey,
          role: "main",
          messageCount: 1,
        });
        if (!isInherited) {
          audit.assistant++;
        }
      });
    } else if (e.type === "message" && m?.role === "toolResult") {
      if (m.toolCallId) {
        pendingToolCalls.delete(m.toolCallId);
        pendingSubagentCalls.delete(m.toolCallId);
        abandonedToolCalls.delete(m.toolCallId);
      }
      if (m.toolName === "subagent" && Array.isArray(m.details?.results)) {
        const entryId = e.id;
        const toolCallId = m.toolCallId;
        const detailsResults = m.details.results;
        const ctrlInfo = (toolCallId && toolCallControllers.get(toolCallId)) || null;
        const ctrlModel = ctrlInfo ? ctrlInfo.model : "";
        const ctrlProvider = ctrlInfo ? ctrlInfo.provider : "";
        const controllerResolved = Boolean(ctrlInfo);
        const lastAssocAssistant = { ...lastAssistant };

        scheduleOrEmit(() => {
          const isInherited = Boolean(entryId && inheritedEntryIds.has(entryId));
          const origin = isInherited
            ? (entryOrigins.get(entryId) || (parentSessionId ? { sessionId: parentSessionId } : null))
            : null;
          const targetSid = origin?.sessionId || sessionId;
          const targetBase = { sessionId: targetSid, source, day: core.day(eTs || e.timestamp) };
          const seenResults = new Set();

          for (const [i, r] of detailsResults.entries()) {
            const taskKey = hash(["task", toolCallId || entryId, i, r.agent, r.step]);
            if (seenResults.has(taskKey)) continue;
            seenResults.add(taskKey);
            const parts = String(r.model || "unknown").split("/");
            const fallback = {
              provider: parts.length > 1 ? parts.shift() : "unknown",
              model: parts.join("/"),
            };
            const rawMsgs = Array.isArray(r.messages) ? r.messages : [];
            for (const rawMsg of rawMsgs) {
              if (!rawMsg || typeof rawMsg !== "object" || !rawMsg.role) {
                audit.unknownWrappers = (audit.unknownWrappers || 0) + 1;
              }
              if (rawMsg && typeof rawMsg === "object" && rawMsg.role !== "assistant" && rawMsg.usage) {
                const u = rawMsg.usage;
                const uTokens = usageValues(u).totalTokens;
                if (uTokens > 0) {
                  if (!audit.unaccountedNestedUsage) audit.unaccountedNestedUsage = { count: 0, tokens: 0 };
                  audit.unaccountedNestedUsage.count++;
                  audit.unaccountedNestedUsage.tokens += uTokens;
                  hasUnaccountedNestedUsage = true;
                }
              }
            }
            const messages = rawMsgs.filter((x) => x && x.role === "assistant");
            const totals = messages.reduce((a, x) => core.add(a, usageValues(x.usage)), core.empty());
            const declared = usageValues(r.usage);
            if (messages.length) {
              for (const k of ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "costNano"]) {
                if (Math.abs(totals[k] - declared[k]) > (k === "costNano" ? messages.length : 0)) {
                  throw new Error(`Subagent detail mismatch ${k}: ${taskKey}`);
                }
              }
              if (r.usage?.turns != null && messages.length !== r.usage.turns) {
                throw new Error(`Subagent turn mismatch: ${taskKey}`);
              }
              for (const [j, child] of messages.entries()) {
                const childTs =
                  (typeof child.timestamp === "number"
                    ? child.timestamp
                    : child.timestamp
                      ? Date.parse(child.timestamp)
                      : null) || eTs;
                emitEvent({
                  ...targetBase,
                  ...modelOf(child, fallback),
                  controllerModel: ctrlModel,
                  controllerProvider: ctrlProvider,
                  controllerResolved,
                  ...usageValues(child.usage),
                  key: messageKey(child, [taskKey, j]),
                  role: "subagent",
                  agent: r.agent || "unknown",
                  taskKey,
                  timestamp: childTs,
                  day: core.day(childTs),
                  messageCount: 1,
                });
              }
            } else {
              emitEvent({
                ...targetBase,
                ...fallback,
                controllerModel: ctrlModel,
                controllerProvider: ctrlProvider,
                controllerResolved,
                ...declared,
                key: `${taskKey}:aggregate`,
                role: "subagent",
                agent: r.agent || "unknown",
                taskKey,
                timestamp: eTs,
                day: core.day(eTs),
                messageCount: r.usage?.turns ?? 0,
              });
              if (declared.totalTokens && !isInherited) audit.aggregateOnlyTasks++;
            }
            const actual = messages[0] ? modelOf(messages[0], fallback) : fallback;
            emitEvent({
              ...targetBase,
              ...actual,
              controllerModel: ctrlModel,
              controllerProvider: ctrlProvider,
              controllerResolved,
              ...core.empty(),
              key: taskKey,
              role: "subagent",
              agent: r.agent || "unknown",
              taskKey,
              timestamp: eTs,
              day: core.day(eTs),
              calls: 1,
            });
            if (!isInherited) {
              audit.subagentResults++;
            }
          }
        });
      } else if (m.usage) {
        const ctrlInfo = (m.toolCallId && toolCallControllers.get(m.toolCallId)) || null;
        const ctxAssistant = ctrlInfo || lastAssistant;
        const sysModel = resolveSystemModel(
          { provider: m?.provider || e.provider, model: m?.responseModel || m?.model || e.responseModel || e.model },
          ctxAssistant,
          current,
        );
        const entryId = e.id;
        const entryTs = e.timestamp;
        const toolResultUsage = m.usage;

        scheduleOrEmit(() => {
          const isInherited = Boolean(entryId && inheritedEntryIds.has(entryId));
          const origin = isInherited
            ? (entryOrigins.get(entryId) || (parentSessionId ? { sessionId: parentSessionId } : null))
            : null;
          const targetSid = origin?.sessionId || sessionId;
          const targetBase = { sessionId: targetSid, source, day: core.day(eTs || entryTs) };

          emitEvent({
            ...targetBase,
            ...sysModel,
            ...usageValues(toolResultUsage),
            timestamp: eTs,
            day: core.day(eTs),
            key: hash(["system", entryId, entryTs, toolResultUsage]),
            role: "system",
          });
          if (!isInherited) {
            audit.system++;
          }
        });
      }
    } else if ((e.type === "compaction" || e.type === "branch_summary") && e.usage) {
      const explicit = {
        provider: e.provider || m?.provider,
        model: e.responseModel || e.model || e.modelId || m?.responseModel || m?.model,
      };
      const sysModel = resolveSystemModel(explicit, lastAssistant, current);
      const entryId = e.id;
      const entryTs = e.timestamp;
      const compUsage = e.usage;

      scheduleOrEmit(() => {
        const isInherited = Boolean(entryId && inheritedEntryIds.has(entryId));
        const origin = isInherited
          ? (entryOrigins.get(entryId) || (parentSessionId ? { sessionId: parentSessionId } : null))
          : null;
        const targetSid = origin?.sessionId || sessionId;
        const targetBase = { sessionId: targetSid, source, day: core.day(eTs || entryTs) };

        emitEvent({
          ...targetBase,
          ...sysModel,
          ...usageValues(compUsage),
          timestamp: eTs,
          day: core.day(eTs),
          key: hash(["system", entryId, entryTs, compUsage]),
          role: "system",
        });
        if (!isInherited) {
          audit.system++;
        }
      });
    }
  }
  for await (const line of stream) {
    if (pending !== null) await processLine(pending);
    pending = line;
  }
  if (pending !== null) await processLine(pending, true);

  flushDeferredEmits();

  if (!hasSessionHeader || !sessionId) {
    throw new Error(`Empty or missing session header: ${path.basename(file)}`);
  }

  // Reject conflicting events (including duplicates inside this file) before
  // mutating state, then commit atomically.
  const seenStaged = new Map();
  for (const event of stagedEvents) {
    const old = seenStaged.get(event.key) || state.events[event.key];
    if (old) {
      const a = core.fields.map((k) => old[k] || 0);
      const b = core.fields.map((k) => event[k] || 0);
      if (JSON.stringify(a) !== JSON.stringify(b)) {
        throw new Error(`Conflicting usage event ${event.key}`);
      }
    }
    if (!seenStaged.has(event.key)) seenStaged.set(event.key, event);
  }
  const eventJournal = Array.isArray(options.eventJournal) ? options.eventJournal : null;
  for (const event of stagedEvents) {
    if (eventJournal) {
      const existing = state.events[event.key];
      eventJournal.push(existing
        ? { key: event.key, snapshot: { ...existing } }
        : { key: event.key, created: true });
    }
    putEvent(state, event);
  }

  let statAfter = null;
  try {
    if (fs.existsSync(file)) {
      statAfter = fs.statSync(file);
    }
  } catch (e) {
    statAfter = null;
  }

  const filePartialLines = audit.partialLines - initialPartial;

  const isSessionQuiet = Boolean(
    statAfter &&
    statBefore.mtimeMs === statAfter.mtimeMs &&
    statBefore.size === statAfter.size &&
    (options.sealForDelete === true ||
     (Array.isArray(options.runningSessionIds) && !options.runningSessionIds.includes(sessionId)) ||
     (Date.now() - statAfter.mtimeMs > 15000))
  );

  if (isSessionQuiet && (pendingToolCalls.size > 0 || pendingSubagentCalls.size > 0)) {
    for (const id of pendingToolCalls) abandonedToolCalls.add(id);
    for (const id of pendingSubagentCalls) abandonedToolCalls.add(id);
    pendingToolCalls.clear();
    pendingSubagentCalls.clear();
  }

  audit.pendingSubagentCalls = (audit.pendingSubagentCalls || 0) + pendingSubagentCalls.size;
  audit.abandonedToolCalls = (audit.abandonedToolCalls || 0) + abandonedToolCalls.size;
  const complete = Boolean(
    statAfter &&
    statBefore.mtimeMs === statAfter.mtimeMs &&
    statBefore.size === statAfter.size &&
    filePartialLines === 0 &&
    pendingToolCalls.size === 0 &&
    pendingSubagentCalls.size === 0 &&
    !hasUnaccountedNestedUsage
  );
  if (sessionId && state.sessions[sessionId]) {
    state.sessions[sessionId].ingestion = {
      source,
      scannedAt: new Date().toISOString(),
      mtimeMs: statAfter ? statAfter.mtimeMs : null,
      size: statAfter ? statAfter.size : null,
      lastEntryId,
      pendingToolCalls: pendingToolCalls.size,
      pendingSubagentCalls: pendingSubagentCalls.size,
      abandonedToolCalls: abandonedToolCalls.size,
      complete,
      fileAudit: {
        assistant: (audit.assistant || 0) - initialAssistant,
        subagentResults: (audit.subagentResults || 0) - initialSubagentResults,
        system: (audit.system || 0) - initialSystem,
        malformedLines: (audit.malformedLines || 0) - initialMalformed,
        malformedSamples: Array.isArray(audit.malformedSamples)
          ? audit.malformedSamples.slice(initialSamplesLen, initialSamplesLen + 5)
          : [],
        aggregateOnlyTasks: (audit.aggregateOnlyTasks || 0) - initialAggregateOnly,
        abandonedToolCalls: abandonedToolCalls.size,
      },
    };
  }

  const effectiveStat = statAfter || statBefore;
  const fingerprint = {
    sessionId,
    filePath: file,
    ino: effectiveStat ? effectiveStat.ino : null,
    dev: effectiveStat ? effectiveStat.dev : null,
    mtimeMs: effectiveStat ? effectiveStat.mtimeMs : null,
    size: effectiveStat ? effectiveStat.size : null,
  };
  if (options && options.sessionFingerprints instanceof Map && sessionId) {
    options.sessionFingerprints.set(sessionId, fingerprint);
  }
  return fingerprint;
}

function mergeStates(states) {
  const out = { version: 2, events: {}, sessions: {}, sources: {} };
  for (const s of states) {
    Object.assign(out.sources, s.sources);
    for (const e of Object.values(s.events)) putEvent(out, e);
    for (const [id, rec] of Object.entries(s.sessions)) {
      const old = out.sessions[id];
      out.sessions[id] = {
        ...rec,
        sources: [...new Set([...(old?.sources || []), ...rec.sources])],
        availableOn: [...new Set([...(old?.availableOn || []), ...rec.availableOn])],
        ingestion: rec.ingestion || old?.ingestion,
      };
    }
  }
  return out;
}

const DEFAULT_COST_BASIS = "SDK记录值优先，非实际账单；SDK 零费率按 Pi SDK 模型目录基准精确补价，未知模型保持未定价";

function buildBucketsFromEvents(eventsList) {
  const bucketsMap = new Map();
  for (const rawE of eventsList) {
    let e = rawE;
    if ((e.costNano || 0) === 0 && (e.totalTokens || 0) > 0) {
      const c = core.canonicalModel(e.model, e.provider, e.role);
      const rate = core.STANDARD_RATES[c.key];
      if (rate) {
        const estUsd = ((e.inputTokens || 0) * rate[0] +
                        (e.outputTokens || 0) * rate[1] +
                        (e.cacheReadTokens || 0) * rate[2] +
                        (e.cacheWriteTokens || 0) * rate[3]) / 1e6;
        e = {
          ...rawE,
          costNano: Math.round(estUsd * 1e9),
          unpricedTokens: 0,
        };
      }
    }
    const key = JSON.stringify([e.sessionId, e.day, e.role, e.provider, e.model, e.agent || "", e.controllerModel || ""]);
    if (!bucketsMap.has(key)) {
      bucketsMap.set(key, {
        ...core.empty(),
        sessionId: e.sessionId,
        day: e.day,
        role: e.role,
        provider: e.provider,
        model: e.model,
        agent: e.agent || "",
        controllerModel: e.controllerModel || "",
        _events: [],
      });
    }
    const b = bucketsMap.get(key);
    core.add(b, e);
    b._events.push(e);
  }
  const buckets = [];
  for (const b of bucketsMap.values()) {
    const events = b._events;
    delete b._events;
    events.sort((x, y) => {
      const xt = (typeof x.timestamp === "number" && Number.isFinite(x.timestamp)) ? x.timestamp : null;
      const yt = (typeof y.timestamp === "number" && Number.isFinite(y.timestamp)) ? y.timestamp : null;
      if (xt !== null && yt !== null) return xt - yt;
      if (xt !== null) return -1;
      if (yt !== null) return 1;
      return 0;
    });
    b.timeline = events.map(e => {
      const ts = (typeof e.timestamp === "number" && Number.isFinite(e.timestamp)) ? e.timestamp : null;
      return [ts, ...core.fields.map(k => e[k] || 0)];
    });
    buckets.push(b);
  }
  return buckets;
}

function isLedgerSnapshotValid(ledger) {
  if (!ledger || typeof ledger !== "object") return false;
  if (ledger.version !== 2) return false;
  if (!ledger.sessions || typeof ledger.sessions !== "object") return false;
  if (!ledger.sources || typeof ledger.sources !== "object") return false;
  if (!Array.isArray(ledger.buckets)) return false;
  try {
    core.validate(ledger);
    const expectedSnapshotId = hash([ledger.sources, ledger.sessions, ledger.buckets]).slice(0, 16);
    return ledger.snapshotId === expectedSnapshotId;
  } catch (_) {
    return false;
  }
}

function patchLedgerForSessions(existingLedger, state, touchedSessionIds) {
  if (!isLedgerSnapshotValid(existingLedger)) {
    throw new Error("Existing ledger snapshot is invalid or incomplete");
  }
  const touched = touchedSessionIds instanceof Set ? touchedSessionIds : new Set(touchedSessionIds || []);
  const keptBuckets = existingLedger.buckets.filter(b => !touched.has(b.sessionId));
  const touchedEvents = [];
  for (const e of Object.values(state.events)) {
    if (touched.has(e.sessionId)) touchedEvents.push(e);
  }
  const updatedBuckets = buildBucketsFromEvents(touchedEvents);
  const unverifiedLegacy = Array.isArray(existingLedger.unverifiedLegacy)
    ? existingLedger.unverifiedLegacy.filter(s => s && !state.sessions[s.id])
    : [];
  const ledger = {
    version: 2,
    generatedAt: new Date().toISOString(),
    timezone: existingLedger.timezone || "Asia/Shanghai",
    costBasis: existingLedger.costBasis || DEFAULT_COST_BASIS,
    sources: state.sources,
    sessions: state.sessions,
    buckets: [...keptBuckets, ...updatedBuckets],
    unverifiedLegacy,
  };
  const a = core.aggregate(ledger);
  ledger.totals = Object.fromEntries(core.fields.map(k => [k, a[k]]));
  ledger.snapshotId = hash([ledger.sources, ledger.sessions, ledger.buckets]).slice(0, 16);
  core.validate(ledger);
  return ledger;
}

function buildLedger(state, legacy = null) {
  const buckets = buildBucketsFromEvents(Object.values(state.events));
  const unverifiedLegacy = Object.values(legacy?.unverifiedLegacy || legacy?.sessions || {}).filter(s => !state.sessions[s.id]).map(s => ({ id: s.id, title: s.title, totalTokens: s.totalTokens || 0, reason: "旧账本汇总无原始记录；未并入可核验总计" }));
  const ledger = { version: 2, generatedAt: new Date().toISOString(), timezone: "Asia/Shanghai", costBasis: DEFAULT_COST_BASIS, sources: state.sources, sessions: state.sessions, buckets, unverifiedLegacy };
  const a = core.aggregate(ledger);
  ledger.totals = Object.fromEntries(core.fields.map(k => [k, a[k]]));
  ledger.snapshotId = hash([ledger.sources, ledger.sessions, ledger.buckets]).slice(0, 16);
  core.validate(ledger);
  return ledger;
}

async function generateUsageLedger(options = {}) {
  const agentDir = resolveAgentDir();
  const scriptsDir = resolveDefaultScriptsDir();
  const resolvedPaths = resolveUsagePathsForLedger(options, scriptsDir);
  const source = resolvedPaths.source;
  const stateFile = resolvedPaths.stateFile;
  const outputFile = resolvedPaths.outputFile;
  const lockFile = resolvedPaths.lockFile;
  const root = options.sessionsRoot || process.env.PI_SESSIONS_DIR || path.join(agentDir, "sessions");

  // 1. 扫描前读取 baseState 快照并在锁外进行 candidate 扫描（events 采用 Copy-On-Write 避免 90MB+ 深拷贝）
  const { existed: baseStateExisted, token: baseStateToken, state: baseState } = readStateWithToken(stateFile);
  const candidateState = {
    version: 2,
    events: { ...baseState.events },
    sessions: deepClone(baseState.sessions || {}),
    sources: deepClone(baseState.sources || {}),
  };

  for (const s of Object.values(candidateState.sessions)) {
    if (Array.isArray(s.availableOn)) {
      s.availableOn = s.availableOn.filter(x => x !== source);
    }
  }

  const audit = { assistant: 0, subagentResults: 0, system: 0, partialLines: 0, malformedLines: 0, malformedSamples: [], aggregateOnlyTasks: 0, abandonedToolCalls: 0, pendingSubagentCalls: 0 };
  const files = scanFiles(root);
  const colleagueRoot = options.colleagueSessionsRoot !== undefined
    ? options.colleagueSessionsRoot
    : (!options.sessionsRoot ? path.join(agentDir, "colleague-sessions") : null);
  if (colleagueRoot && fs.existsSync(colleagueRoot) && colleagueRoot !== root) {
    try {
      const colleagueFiles = scanFiles(colleagueRoot);
      files.push(...colleagueFiles);
    } catch (_) {}
  }
  files.sort();

  const filePeeks = new Map();
  const headerIdCounts = new Map();
  for (const file of files) {
    const peek = peekSessionHeader(file);
    filePeeks.set(file, peek);
    if (peek.header && peek.header.id) {
      headerIdCounts.set(peek.header.id, (headerIdCounts.get(peek.header.id) || 0) + 1);
    }
  }

  const sessionFingerprints = new Map();
  const touchedSessionIds = new Set();
  for (const file of files) {
    const peek = filePeeks.get(file);
    if (peek && peek.disappeared) {
      audit.disappearedFiles = (audit.disappearedFiles || 0) + 1;
      continue;
    }
    const sid = peek && peek.header ? peek.header.id : null;
    const st = peek ? peek.stat : null;
    const baseRec = sid ? baseState.sessions?.[sid] : null;
    const baseIng = baseRec?.ingestion;
    const canFastSkip = Boolean(
      sid &&
      st &&
      headerIdCounts.get(sid) === 1 &&
      baseIng &&
      baseIng.source === source &&
      baseIng.complete === true &&
      baseIng.size === st.size &&
      baseIng.mtimeMs === st.mtimeMs &&
      baseIng.fileAudit &&
      typeof baseIng.fileAudit === "object"
    );

    if (canFastSkip) {
      const rec = candidateState.sessions[sid];
      if (rec) {
        rec.sources = [...new Set([...(rec.sources || []), source])];
        rec.availableOn = [...new Set([...(rec.availableOn || []), source])];
      }
      const fa = baseIng.fileAudit;
      audit.assistant += fa.assistant || 0;
      audit.subagentResults += fa.subagentResults || 0;
      audit.system += fa.system || 0;
      audit.malformedLines = (audit.malformedLines || 0) + (fa.malformedLines || 0);
      if (Array.isArray(fa.malformedSamples) && fa.malformedSamples.length > 0) {
        for (const sample of fa.malformedSamples) {
          if (audit.malformedSamples.length >= 5) break;
          audit.malformedSamples.push(sample);
        }
      }
      audit.aggregateOnlyTasks += fa.aggregateOnlyTasks || 0;
      audit.abandonedToolCalls += fa.abandonedToolCalls || 0;
      sessionFingerprints.set(sid, {
        sessionId: sid,
        filePath: file,
        ino: st.ino,
        dev: st.dev,
        mtimeMs: st.mtimeMs,
        size: st.size,
      });
      continue;
    }

    try {
      const fp = await scanSession(file, candidateState, source, audit, {
        ...options,
        skipDisappeared: true,
        sessionFingerprints,
        touchedSessionIds,
      });
      if (fp && fp.sessionId) {
        sessionFingerprints.set(fp.sessionId, fp);
        touchedSessionIds.add(fp.sessionId);
      }
    } catch (error) {
      // A completed delete may remove a listed file before its stream opens.
      // Keep already accounted events, but never mask malformed data or I/O errors.
      if (error.code !== "ENOENT") throw error;
      audit.disappearedFiles = (audit.disappearedFiles || 0) + 1;
    }
  }
  candidateState.sources[source] = { scannedAt: new Date().toISOString(), fileCount: files.length, audit };

  if (typeof options.__onAfterScanOutsideLock === "function") {
    await options.__onAfterScanOutsideLock();
  }

  // options.write === false 时不获取写锁，可 read 原子快照 + scan，不写回 state
  if (options.write === false) {
    const ledger = buildLedger(candidateState);
    console.log(`[usage] ${source}: ${files.length} files, ${Object.keys(candidateState.events).length} retained events; ${ledger.totals.totalTokens} tokens (read-only)`);
    return { state: candidateState, ledger };
  }

  // 2. Commit 阶段：获取短写锁，若磁盘 state 未被并发进程修改则直接复用 baseState，避免重复解析 90MB+ JSON
  const lockFd = acquireLock(lockFile);
  try {
    const currentToken = statToken(stateFile);
    let oldState = null;
    let latestState;
    if (baseStateExisted && currentToken && currentToken === baseStateToken) {
      oldState = baseState;
      latestState = baseState;
    } else if (!currentToken) {
      oldState = null;
      latestState = { version: 2, events: {}, sessions: {}, sources: {} };
    } else {
      latestState = readState(stateFile);
      oldState = latestState;
    }

    const finalState = {
      version: 2,
      events: { ...latestState.events },
      sessions: {},
      sources: {
        ...(latestState.sources || {}),
        [source]: candidateState.sources[source],
      },
    };

    // 1. 仅合并有变化或新增的 events（Copy-On-Write 引用相等时 O(1) 跳过）
    let mutatedEventCount = 0;
    for (const [key, candEvent] of Object.entries(candidateState.events)) {
      const baseEvent = baseState.events?.[key];
      if (candEvent !== baseEvent && (!baseEvent || !deepValueEqual(candEvent, baseEvent))) {
        const beforeRef = finalState.events[key];
        putEvent(finalState, candEvent);
        if (finalState.events[key] !== beforeRef) {
          mutatedEventCount++;
          if (candEvent && candEvent.sessionId) touchedSessionIds.add(candEvent.sessionId);
        }
      }
    }

    // 2. 逐 session 合并：检查 observedpath 真实 lstat same，坚决杜绝复活 sealdelete 已 unlink 的 candidate.availableOn
    const allSessionIds = new Set([
      ...Object.keys(baseState.sessions || {}),
      ...Object.keys(latestState.sessions || {}),
      ...Object.keys(candidateState.sessions || {}),
    ]);

    for (const sid of allSessionIds) {
      const baseRec = baseState.sessions?.[sid] || null;
      const latestRec = latestState.sessions?.[sid] || null;
      const candidateRec = candidateState.sessions?.[sid] || null;

      // 检查当前 source 对应 session 文件的真实存活指纹 (lstat same)
      let sessionLive = false;
      const fp = sessionFingerprints.get(sid);
      if (fp && fp.filePath) {
        try {
          const liveStat = fs.lstatSync(fp.filePath);
          if (liveStat.isFile()) {
            if (fp.ino != null && liveStat.ino != null) {
              sessionLive = (liveStat.ino === fp.ino && liveStat.dev === fp.dev);
            } else {
              sessionLive = true;
            }
          }
        } catch (_) {
          sessionLive = false;
        }
      }

      const isLatestSameAsBase = deepValueEqual(latestRec, baseRec);

      if (isLatestSameAsBase && candidateRec) {
        // 无并发修改，accept 候选，但必须根据 sessionLive 修正 availableOn，不能复活已被 unlink 的 session
        const accepted = deepClone(candidateRec);
        const availSet = new Set(accepted.availableOn || []);
        if (sessionLive) {
          availSet.add(source);
        } else {
          availSet.delete(source);
        }
        accepted.availableOn = Array.from(availSet);
        finalState.sessions[sid] = accepted;
      } else if (latestRec) {
        // 并发修改（如 seal-worker 写入 complete=true），latest 赢！
        const merged = deepClone(latestRec);
        if (candidateRec) {
          merged.sources = [...new Set([...(latestRec.sources || []), ...(candidateRec.sources || [])])];
          if (!merged.title && candidateRec.title) {
            merged.title = candidateRec.title;
          }
        }

        const availableSet = new Set(latestRec.availableOn || []);
        if (sessionLive) {
          availableSet.add(source);
        } else {
          availableSet.delete(source);
        }
        merged.availableOn = Array.from(availableSet);

        finalState.sessions[sid] = merged;
      } else if (candidateRec) {
        const accepted = deepClone(candidateRec);
        const availSet = new Set(accepted.availableOn || []);
        if (sessionLive) {
          availSet.add(source);
        } else {
          availSet.delete(source);
        }
        accepted.availableOn = Array.from(availSet);
        finalState.sessions[sid] = accepted;
      }
    }

    let oldLedger = null;
    if (fs.existsSync(outputFile)) {
      try {
        oldLedger = JSON.parse(fs.readFileSync(outputFile, "utf8"));
      } catch (_) {
        oldLedger = null;
      }
    }

    const sameEventKeyCount = Boolean(
      oldState &&
      mutatedEventCount === 0 &&
      Object.keys(finalState.events).length === Object.keys(oldState.events).length
    );
    const isStateEqual = Boolean(
      oldState &&
      (sameEventKeyCount
        ? isNonEventStateBusinessEqual(finalState, oldState)
        : isStateBusinessEqual(finalState, oldState))
    );
    if (isStateEqual) {
      for (const src of Object.keys(oldState.sources || {})) {
        if (finalState.sources[src] && oldState.sources[src]?.scannedAt) {
          finalState.sources[src].scannedAt = oldState.sources[src].scannedAt;
        }
      }
      for (const sid of Object.keys(oldState.sessions || {})) {
        if (finalState.sessions[sid]?.ingestion && oldState.sessions[sid]?.ingestion?.scannedAt) {
          finalState.sessions[sid].ingestion.scannedAt = oldState.sessions[sid].ingestion.scannedAt;
        }
      }
      if (oldState === latestState && oldLedger && isLedgerSnapshotValid(oldLedger)) {
        console.log(`[usage] ${source}: ${files.length} files, ${Object.keys(finalState.events).length} retained events; ${oldLedger.totals.totalTokens} tokens (unchanged)`);
        return { state: finalState, ledger: oldLedger };
      }
    }

    let ledger = null;
    const noRemovedSessions = Boolean(
      oldLedger &&
      oldLedger.sessions &&
      Object.keys(oldLedger.sessions).every((sid) => Boolean(finalState.sessions[sid]))
    );
    if (oldLedger && noRemovedSessions && touchedSessionIds.size > 0 && touchedSessionIds.size <= 32) {
      try {
        ledger = patchLedgerForSessions(oldLedger, finalState, touchedSessionIds);
      } catch (_) {
        ledger = null;
      }
    }
    if (!ledger) {
      ledger = buildLedger(finalState);
    }
    let canReuseOldLedger = false;
    if (isStateEqual && oldLedger) {
      try {
        core.validate(oldLedger);
        const expectedOldSnapshotId = hash([oldLedger.sources, oldLedger.sessions, oldLedger.buckets]).slice(0, 16);
        if (oldLedger.snapshotId === expectedOldSnapshotId && isLedgerBusinessEqual(ledger, oldLedger)) {
          canReuseOldLedger = true;
        }
      } catch (_) {
        canReuseOldLedger = false;
      }
    }

    if (canReuseOldLedger) {
      ledger.generatedAt = oldLedger.generatedAt;
      ledger.snapshotId = oldLedger.snapshotId;
    }

    atomicWriteIfChanged(stateFile, finalState);
    atomicWriteIfChanged(outputFile, ledger);

    console.log(`[usage] ${source}: ${files.length} files, ${Object.keys(finalState.events).length} retained events; ${ledger.totals.totalTokens} tokens`);
    return { state: finalState, ledger };
  } finally {
    releaseLock(lockFile, lockFd);
  }
}

if (require.main === module) {
  const args = process.argv.slice(2), options = {};
  for (let i = 0; i < args.length; i += 2) {
    const key = ({ "--source": "source", "--state": "stateFile", "--output": "outputFile", "--sessions": "sessionsRoot" })[args[i]];
    if (!key || !args[i + 1]) throw new Error(`Invalid argument ${args[i]}`);
    options[key] = args[i + 1];
  }
  generateUsageLedger(options).catch(e => { console.error(e); process.exitCode = 1; });
}

module.exports = {
  generateUsageLedger,
  scanSession,
  mergeStates,
  buildLedger,
  buildBucketsFromEvents,
  patchLedgerForSessions,
  isLedgerSnapshotValid,
  usageValues,
  messageKey,
  atomicWrite,
  atomicWriteIfChanged,
  readState,
  putEvent,
  isStateBusinessEqual,
  isLedgerBusinessEqual,
};
