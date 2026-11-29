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

  // Best-effort non-blocking Swarm interrupted board recovery on Next.js boot.
  try {
    void getSwarmOrchestrator().recoverInterruptedBoards().catch(() => {});
  } catch {
    // Never block Next.js startup if swarm recovery fails.
  }

  // Best-effort non-blocking Sidecar wake-up on Next.js boot when persisted
  // durable SQLite WAL or runtime metadata already exists on disk.
  try {
    const durablePaths = resolveDurableRuntimePaths();
    if (existsSync(durablePaths.dbPath) || existsSync(durablePaths.runtimeFile)) {
      const client = getDurableWorkerClient();
      if (client.isEnabled()) {
        void client.ensureWorker()
          .then((status) => (status.running && status.healthy ? client.resume() : undefined))
          .catch(() => {});
      }
    }
  } catch {
    // Never block Next.js startup if durable WAL recovery fails.
  }

  // In production Next 16 answers SIGINT/SIGTERM with server.close() and waits
  // for every connection to end, without a timeout. SSE streams only end when
  // the client disconnects, so close them here or the process never exits.
  const shutdownStreams = () => {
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
