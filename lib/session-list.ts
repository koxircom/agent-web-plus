import { readExecutionEngineSettings } from "./execution-engine-settings";
import { attachSessionProjectInfo, getSessionListVersion, listAllSessions, listSessionSummaries, mergeSessionLists } from "./session-reader";
import { getCompletionNotificationSuppressedRpcSessionIds, getRpcSessionInfos, getRunningRpcSessionIds } from "./rpc-manager";
import { reconcileListedSubagentSessions } from "./subagent-session-snapshot";
export { reconcileListedSubagentSessions };

/** One reader for the initial page and subsequent sidebar refreshes. */
export async function readSessionList(options: { summary?: boolean; force?: boolean; engine?: "pi" | "codex" | "acp" } = {}) {
  const effectiveEngine = options.engine ?? (await readExecutionEngineSettings()).defaultEngine;
  if (effectiveEngine === "codex") {
    return (await import("./execution-engines/codex-engine")).listCodexSessions({ force: options.force });
  }
  if (effectiveEngine === "acp") {
    const acpMod = await import("./execution-engines/acp-engine");
    const sessions = await acpMod.listAcpSessions(options.force).catch(() => []);
    return {
      sessions,
      sessionListVersion: getSessionListVersion(),
      runningSessionIds: acpMod.getRunningAcpSessionIds(),
      completionNotificationSuppressedSessionIds: [],
    };
  }
  const persisted = options.summary ? listSessionSummaries() : listAllSessions({ force: options.force });
  const sessionListVersion = getSessionListVersion();
  const [sessions, runtime] = await Promise.all([persisted, attachSessionProjectInfo(getRpcSessionInfos())]);
  const runningSessionIds = getRunningRpcSessionIds();
  return {
    sessions: reconcileListedSubagentSessions(
      mergeSessionLists(sessions, runtime),
      runningSessionIds,
      globalThis.__piSubagentRuns,
    ),
    sessionListVersion,
    runningSessionIds,
    completionNotificationSuppressedSessionIds: getCompletionNotificationSuppressedRpcSessionIds(),
  };
}
