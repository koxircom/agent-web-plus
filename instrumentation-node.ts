import { existsSync } from "node:fs";
import { applyCodemodeWorkerDefault } from "@/lib/codemode-workers";
import { logConnectionLifecycle } from "@/lib/connection-diagnostics-server";
import { startCodexAttentionMonitor, stopCodexAttentionMonitor } from "@/lib/codex-attention-monitor";
import { startSshForwardSupervisor, stopSshForwardSupervisor } from "@/lib/ssh-forward-supervisor";
import { startLocalCodexSupervisor, stopLocalCodexSupervisor } from "@/lib/local-codex-supervisor";
import { configureHttpDispatcherFromSettings } from "@/lib/http-dispatcher";
import { closeAllAgentEventStreams } from "@/lib/agent-event-stream";
import { getDurableWorkerClient, resolveDurableRuntimePaths } from "@/lib/durable-worker-client";
import { getAgentDirSafe, startLockHandoffDispatcher, stopLockHandoffDispatcher } from "@/lib/lock-handoff-dispatcher";
import { startCollaborationDispatcher, stopCollaborationDispatcher } from "@/lib/collaboration-runtime";
import { disposeAllAcpRuntimes } from "@/lib/execution-engines/acp-engine";
import { startWorkgroupReportDispatcher, stopWorkgroupReportDispatchers } from "@/lib/workgroup-report-extension";
import {
  resetRuntimeTelemetryWindowIfNoStalls,
  startRuntimeTelemetry,
  stopRuntimeTelemetry,
} from "@/lib/runtime-telemetry";
import { warmExtensionCacheForCwd } from "@/lib/extension-cache-warmer";
import { startUsageLimitRecoveryWorker, stopUsageLimitRecoveryWorker } from "@/lib/usage-limit-recovery";
import { startIdleCompactionService, stopIdleCompactionService } from "@/lib/idle-compaction";
import { getSwarmOrchestrator } from "@/lib/swarm-orchestrator";
import { warmAuthProvidersCache } from "@/lib/auth-providers-cache";
import { hasWarmNativeCodexCaches, warmNativeCodexDiscoveryCaches } from "@/lib/execution-engines/codex-native-engine";
import { getLspToolchainStatus } from "@/lib/lsp-toolchain";
import { getCachedModelsCwds } from "@/lib/models-cache";
import { warmPiModelsForCwds } from "@/lib/pi-models-loader";
import { warmSkillsForCwds } from "@/lib/skills-service";
import { startSessionSearchIndexWarmup } from "@/lib/session-search-index-warmup";
import { readUsageLedgerResponse } from "@/lib/usage-ledger-worker";
import { listAllSessions, listSessionSummaries } from "@/lib/session-reader";
import { findPromptDeliveryHashesWithAcceptedQueue, recoverInterruptedPiPromptsOnBoot } from "@/lib/prompt-delivery";
import { getRpcSession } from "@/lib/rpc-manager";
import { getBackgroundSupervisorRegistry } from "@/lib/background-supervisor";
import { getGlobalSingleton } from "@/lib/global-registry";

const NODE_INSTRUMENTATION_KEY = Symbol.for("pi-web.nodeInstrumentationRegistered.v1");

function bridgeAgentWebEnvAliases(): void {
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith("AGENT_WEB_") || value === undefined) continue;
    const legacyKey = `PI_WEB_${key.slice("AGENT_WEB_".length)}`;
    if (!process.env[legacyKey]) process.env[legacyKey] = value;
  }
}

export function registerNodeInstrumentation(): void {
  bridgeAgentWebEnvAliases();
  const marker = getGlobalSingleton<{ registered: boolean }>(NODE_INSTRUMENTATION_KEY, () => ({ registered: false }));
  if (marker.registered) return;
  marker.registered = true;

  applyCodemodeWorkerDefault();
  logConnectionLifecycle("service_start");
  configureHttpDispatcherFromSettings();

  const supervisors = getBackgroundSupervisorRegistry();
  supervisors
    .register({
      name: "runtime-telemetry",
      start: () => startRuntimeTelemetry(),
      stop: () => stopRuntimeTelemetry(),
    })
    .register({
      name: "lock-handoff-dispatcher",
      start: () => startLockHandoffDispatcher(),
      stop: () => stopLockHandoffDispatcher(),
    })
    .register({
      name: "collaboration-dispatcher",
      start: () => startCollaborationDispatcher(),
      stop: () => stopCollaborationDispatcher(),
      startupFailureMessage: "[pi-web] collaboration dispatcher unavailable",
    })
    .register({
      name: "workgroup-report-dispatcher",
      start: () => startWorkgroupReportDispatcher(getAgentDirSafe()),
      stop: () => stopWorkgroupReportDispatchers(),
      startupFailureMessage: "[pi-web] workgroup reports unavailable; no automatic delivery will be attempted",
    })
    .register({
      name: "usage-limit-recovery",
      start: () => startUsageLimitRecoveryWorker(),
      stop: () => stopUsageLimitRecoveryWorker(),
    })
    .register({
      name: "idle-compaction",
      start: () => startIdleCompactionService(),
      stop: () => stopIdleCompactionService(),
    })
    .register({
      name: "codex-attention-monitor",
      start: () => startCodexAttentionMonitor(),
      stop: () => stopCodexAttentionMonitor(),
    })
    .register({
      name: "ssh-forward-supervisor",
      start: () => startSshForwardSupervisor(),
      stop: () => stopSshForwardSupervisor(),
    })
    .register({
      name: "local-codex-supervisor",
      start: () => startLocalCodexSupervisor(),
      stop: () => stopLocalCodexSupervisor(),
    })
    .register({
      name: "acp-runtimes",
      start: () => {},
      stop: () => disposeAllAcpRuntimes(),
    })
    .register({
      name: "agent-event-streams",
      start: () => {},
      stop: () => closeAllAgentEventStreams(),
    });

  supervisors.startAll();

  // Best-effort non-blocking Sidecar wake-up first, then auto-resume interrupted Swarm boards.
  const runSwarmAutoResume = () => {
    try {
      void getSwarmOrchestrator().autoResumeInterruptedBoards().catch(() => {});
    } catch {
      // Never block Next.js startup if swarm recovery fails.
    }
  };

  try {
    const durablePaths = resolveDurableRuntimePaths();
    const client = getDurableWorkerClient();
    if ((existsSync(durablePaths.dbPath) || existsSync(durablePaths.runtimeFile)) && client.isEnabled()) {
      void client.ensureWorker()
        .then((status) => (status.running && status.healthy ? client.resume() : undefined))
        .catch(() => {})
        .finally(() => {
          runSwarmAutoResume();
        });
    } else {
      runSwarmAutoResume();
    }
  } catch {
    runSwarmAutoResume();
  }

  const yieldToEventLoop = (ms = 60) => new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

  // Non-blocking in-memory warmup & keep-warm for AuthProviders, Pi /api/models,
  // Skills, LSP, Native Codex discovery, SessionSearchIndex, and UsageLedger.
  // Executed strictly sequentially on cold boot with generous event-loop yields
  // so NAS I/O bursts never overlap or trigger >2000ms event-loop stalls.
  let catalogWarmInFlight = false;
  const runCatalogWarmup = async (reason: "boot" | "keepwarm") => {
    if (catalogWarmInFlight || process.env.NODE_ENV === "test" || process.env.PI_WEB_CATALOG_WARMUP_DISABLED === "1") {
      return;
    }
    catalogWarmInFlight = true;
    try {
      if (reason === "boot") {
        await warmAuthProvidersCache().catch(() => {});
        await yieldToEventLoop(180);
      }
      const defaultWarmRoots = (process.env.PI_WEB_WARMUP_CWDS || "/workspace/work,/workspace/odoo")
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
      const recentSessionCwds: string[] = [];
      if (reason === "boot" || getCachedModelsCwds().length === 0) {
        const summaries = await listSessionSummaries().catch(() => []);
        for (const s of summaries) {
          if (s?.cwd && !recentSessionCwds.includes(s.cwd)) {
            recentSessionCwds.push(s.cwd);
            if (recentSessionCwds.length >= 4) break;
          }
        }
        await yieldToEventLoop(80);
      }
      const candidateCwds: string[] = [
        ...getCachedModelsCwds(),
        ...recentSessionCwds,
        ...defaultWarmRoots,
        process.cwd(),
      ];
      await warmPiModelsForCwds(candidateCwds, 4);
      await yieldToEventLoop(120);
      await warmSkillsForCwds(candidateCwds, 4);
      await yieldToEventLoop(120);
      if (reason === "boot") {
        try {
          getLspToolchainStatus();
        } catch {
          // Best-effort LSP binary version cache warmup.
        }
        await yieldToEventLoop(80);
      }
      const preferredCwd = recentSessionCwds.find((dir) => existsSync(dir))
        || defaultWarmRoots.find((dir) => existsSync(dir))
        || process.cwd();
      if (reason === "boot" || !hasWarmNativeCodexCaches()) {
        await warmNativeCodexDiscoveryCaches(preferredCwd).catch((err) => {
          console.warn("[pi-web] Codex catalog warmup skipped:", err instanceof Error ? err.message : "unavailable");
        });
      }
      if (reason === "boot") {
        await yieldToEventLoop(180);
        try {
          startSessionSearchIndexWarmup({ source: "startup", listSessions: () => listAllSessions() });
        } catch (error) {
          console.error("[pi-web] session search index warmup unavailable:", error instanceof Error ? error.message : String(error));
        }
        await yieldToEventLoop(180);
        await readUsageLedgerResponse(false).catch(() => {});
        await yieldToEventLoop(120);
        await warmExtensionCacheForCwd(preferredCwd, getAgentDirSafe()).catch(() => {});
        await yieldToEventLoop(60);
        resetRuntimeTelemetryWindowIfNoStalls();
      }
    } catch (err) {
      console.warn("[pi-web] catalog warmup failed:", err instanceof Error ? err.message : "unexpected error");
    } finally {
      catalogWarmInFlight = false;
    }
  };

  const catalogWarmTimer = setTimeout(() => {
    void runCatalogWarmup("boot");
  }, 2500);
  catalogWarmTimer.unref();

  const catalogKeepWarmInterval = setInterval(() => {
    void runCatalogWarmup("keepwarm");
    if (process.env.NODE_ENV !== "test" && process.env.PI_WEB_CATALOG_WARMUP_DISABLED !== "1") {
      void warmAuthProvidersCache().catch(() => {});
      void readUsageLedgerResponse(false).catch(() => {});
    }
  }, 210_000);
  catalogKeepWarmInterval.unref();

  // Non-blocking boot recovery for accepted steer/followUp receipts whose
  // previous runtime process exited before entering the transcript.
  // Disabled via PI_WEB_PROMPT_BOOT_RECOVERY=0 or in test runtimes.
  const promptBootRecoveryTimer = setTimeout(() => {
    if (process.env.PI_WEB_PROMPT_BOOT_RECOVERY === "0" || process.env.NODE_ENV === "test") return;
    void (async () => {
      try {
        const candidateHashes = findPromptDeliveryHashesWithAcceptedQueue();
        if (candidateHashes.length === 0) return;
        const sessions = await listAllSessions();
        const result = recoverInterruptedPiPromptsOnBoot({
          candidateHashes,
          sessions,
          includeLegacyUnowned: true,
          isActive: (sid, requestId) => {
            const live = getRpcSession(sid);
            return Boolean(live?.isAlive() && live.isPromptRequestActive(requestId));
          },
        });
        if (result.recoveredCount > 0) {
          console.info(
            `[pi-web] recovered ${result.recoveredCount} interrupted queued prompt(s) across ${result.recoveredSessions.length} session(s) as runtime_exit`,
          );
        }
      } catch (error) {
        console.error("[pi-web] prompt boot recovery failed:", error instanceof Error ? error.message : String(error));
      }
    })();
  }, 1500);
  promptBootRecoveryTimer.unref();

  // In production Next 16 answers SIGINT/SIGTERM with server.close() and waits
  // for every connection to end, without a timeout. SSE streams only end when
  // the client disconnects, so stop all registered supervisors & close streams here.
  const shutdownStreams = () => {
    clearTimeout(catalogWarmTimer);
    clearInterval(catalogKeepWarmInterval);
    clearTimeout(promptBootRecoveryTimer);
    logConnectionLifecycle("service_stop");
    void supervisors.stopAll();
  };
  process.on("SIGINT", shutdownStreams);
  process.on("SIGTERM", shutdownStreams);
}
