import "server-only";
import { readExecutionEngineSettings } from "./execution-engine-settings";
import { LEGACY_CODEX_CONNECTION_ID, readCodexConnectionRegistry } from "./codex-connection-registry";
import { codexAttentionNotificationsEnabled, notifyCodexAttention } from "./codex-attention-notifications";
import type { CodexRequest } from "./execution-engines/codex-projection";

type PendingSession = { sessionId: string; title?: string; requests: CodexRequest[] };
type MonitorOptions = {
  enabled?: () => Promise<boolean>;
  read?: (signal: AbortSignal) => Promise<PendingSession[]>;
  notify?: typeof notifyCodexAttention;
};

/** Observe live pending state on the server; never open a thread or send a model message. */
export function createCodexAttentionMonitor(options: MonitorOptions = {}) {
  let active: Promise<void> | null = null;
  const controller = new AbortController();
  const isLegacyBridgeEnabled = async () => {
    try {
      const registry = await readCodexConnectionRegistry();
      const legacy = registry.connections.find((item) => item.id === LEGACY_CODEX_CONNECTION_ID);
      if (legacy && legacy.enabled === false) return false;
    } catch {
      // Missing or unreadable registry falls back to legacy execution-engines setting.
    }
    return true;
  };
  const enabled = options.enabled ?? (async () => (await readExecutionEngineSettings()).codex.enabled && await isLegacyBridgeEnabled() && await codexAttentionNotificationsEnabled());
  const read = options.read ?? (async signal => (await import("./execution-engines/codex-engine")).readCodexAttentionSnapshot(signal));
  const notify = options.notify ?? notifyCodexAttention;
  const tick = () => active ||= (async () => {
    if (controller.signal.aborted || !await enabled()) return;
    const sessions = await read(controller.signal);
    if (controller.signal.aborted) return;
    for (const session of sessions) for (const request of session.requests) {
      const questions = request.supported && Array.isArray(request.params.questions) ? request.params.questions : [];
      // The durable notification ledger owns deduplication. Re-observing a
      // pending request also recovers failures before its first POST reservation.
      notify({ sessionId: session.sessionId,
        requestId: String(request.id), kind: questions.length ? "question" : "manual-action" });
    }
  })().finally(() => { active = null; });
  return { tick, stop: async () => { controller.abort(); await active?.catch(() => {}); } };
}

const key = Symbol.for("agent-web:codex-attention-monitor");
type RunningMonitor = { triggerSoon: () => void; stop: () => Promise<void> };
const globals = globalThis as unknown as Record<symbol, RunningMonitor | undefined>;
const CODEX_ATTENTION_BOOT_GRACE_MS = 45_000;
const EXPECTED_DISCONNECTED_RE = /codex_connection_required|not connected|ECONNREFUSED|ECONNRESET|EPIPE|EHOSTUNREACH|ETIMEDOUT|ENOENT|AbortError|aborted|socket|fetch failed|未连接|无法连接|不可用|不可达|未配置|超时/i;

export function isExpectedCodexDisconnectedError(error: unknown): boolean {
  const record = error && typeof error === "object" ? (error as { code?: unknown; message?: unknown }) : undefined;
  const code = typeof record?.code === "string" ? record.code : "";
  const msg = error instanceof Error
    ? error.message
    : typeof record?.message === "string"
      ? record.message
      : String(error ?? "");
  return EXPECTED_DISCONNECTED_RE.test(code) || EXPECTED_DISCONNECTED_RE.test(msg);
}

export function startCodexAttentionMonitor(): void {
  if (globals[key]) return;
  const monitor = createCodexAttentionMonitor();
  const startedAt = Date.now();
  let stopped = false, warned = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let triggerTimer: ReturnType<typeof setTimeout> | undefined;
  const run = async () => {
    try { await monitor.tick(); warned = false; }
    catch (error) {
      const inGrace = Date.now() - startedAt < CODEX_ATTENTION_BOOT_GRACE_MS;
      if (!warned && !stopped && !inGrace && !isExpectedCodexDisconnectedError(error)) {
        console.warn("Codex 飞书待处理通知暂时无法读取，将在下次检查恢复。");
        warned = true;
      }
    }
    finally { if (!stopped) { timer = setTimeout(run, 15_000); timer.unref(); } }
  };
  const triggerSoon = () => {
    if (stopped || triggerTimer) return;
    triggerTimer = setTimeout(() => {
      triggerTimer = undefined;
      if (!stopped) void monitor.tick().catch(() => {});
    }, 500);
    triggerTimer.unref();
  };
  globals[key] = {
    triggerSoon,
    stop: async () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      if (triggerTimer) clearTimeout(triggerTimer);
      await monitor.stop();
      delete globals[key];
    },
  };
  void run();
}
export function triggerCodexAttentionCheck(): void {
  globals[key]?.triggerSoon();
}
export async function stopCodexAttentionMonitor(): Promise<void> { await globals[key]?.stop(); }
