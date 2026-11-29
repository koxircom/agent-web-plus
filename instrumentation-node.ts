import { logConnectionLifecycle } from "@/lib/connection-diagnostics-server";
import { startCodexAttentionMonitor, stopCodexAttentionMonitor } from "@/lib/codex-attention-monitor";
import { startSshForwardSupervisor, stopSshForwardSupervisor } from "@/lib/ssh-forward-supervisor";
import { startLocalCodexSupervisor, stopLocalCodexSupervisor } from "@/lib/local-codex-supervisor";
import { configureHttpDispatcherFromSettings } from "@/lib/http-dispatcher";
import { closeAllAgentEventStreams } from "@/lib/agent-event-stream";
import { getAgentDirSafe, startLockHandoffDispatcher, stopLockHandoffDispatcher } from "@/lib/lock-handoff-dispatcher";
import { startWorkgroupReportDispatcher, stopWorkgroupReportDispatchers } from "@/lib/workgroup-report-extension";

export function registerNodeInstrumentation(): void {
  logConnectionLifecycle("service_start");
  configureHttpDispatcherFromSettings();
  startLockHandoffDispatcher();
  try { startWorkgroupReportDispatcher(getAgentDirSafe()); }
  catch { console.error("[pi-web] workgroup reports unavailable; no automatic delivery will be attempted"); }
  startCodexAttentionMonitor();
  startSshForwardSupervisor();
  startLocalCodexSupervisor();

  // In production Next 16 answers SIGINT/SIGTERM with server.close() and waits
  // for every connection to end, without a timeout. SSE streams only end when
  // the client disconnects, so close them here or the process never exits.
  const shutdownStreams = () => {
    logConnectionLifecycle("service_stop");
    closeAllAgentEventStreams();
    void stopLockHandoffDispatcher();
    void stopWorkgroupReportDispatchers();
    void stopCodexAttentionMonitor();
    void stopSshForwardSupervisor();
    void stopLocalCodexSupervisor();
  };
  process.on("SIGINT", shutdownStreams);
  process.on("SIGTERM", shutdownStreams);
}
