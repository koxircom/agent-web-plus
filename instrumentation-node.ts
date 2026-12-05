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
import { startWorkgroupReportDispatcher, stopWorkgroupReportDispatchers } from "@/lib/workgroup-report-extension";
import { startRuntimeTelemetry, stopRuntimeTelemetry } from "@/lib/runtime-telemetry";
import { startUsageLimitRecoveryWorker, stopUsageLimitRecoveryWorker } from "@/lib/usage-limit-recovery";
import { startIdleCompactionService, stopIdleCompactionService } from "@/lib/idle-compaction";
import { getSwarmOrchestrator } from "@/lib/swarm-orchestrator";
import { warmAuthProvidersCache } from "@/lib/auth-providers-cache";

export function registerNodeInstrumentation(): void {
  applyCodemodeWorkerDefault();
  logConnectionLifecycle("service_start");
  configureHttpDispatcherFromSettings();
  startRuntimeTelemetry();
  startLockHandoffDispatcher();
  try { startWorkgroupReportDispatcher(getAgentDirSafe()); }
  catch { console.error("[pi-web] workgroup reports unavailable; no automatic delivery will be attempted"); }
  startUsageLimitRecoveryWorker();
  startIdleCompactionService();
  startCodexAttentionMonitor();
  startSshForwardSupervisor();
  startLocalCodexSupervisor();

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

  // In production Next 16 answers SIGINT/SIGTERM with server.close() and waits
  // for every connection to end, without a timeout. SSE streams only end when
  // the client disconnects, so close them here or the process never exits.
  // Non-blocking background warmup for ModelRuntime + /api/auth/providers after boot.
  const authWarmTimer = setTimeout(() => {
    void warmAuthProvidersCache().catch(() => {});
  }, 1500);
  authWarmTimer.unref();

  const shutdownStreams = () => {
    clearTimeout(authWarmTimer);
    logConnectionLifecycle("service_stop");
    closeAllAgentEventStreams();
    stopRuntimeTelemetry();
    stopUsageLimitRecoveryWorker();
    stopIdleCompactionService();
    void stopLockHandoffDispatcher();
    void stopWorkgroupReportDispatchers();
    void stopCodexAttentionMonitor();
    void stopSshForwardSupervisor();
    void stopLocalCodexSupervisor();
  };
  process.on("SIGINT", shutdownStreams);
  process.on("SIGTERM", shutdownStreams);
}
