import { readExecutionEngineSettings } from "./execution-engine-settings";
import { attachSessionProjectInfo, getSessionListVersion, listAllSessions, listSessionSummaries, mergeSessionLists } from "./session-reader";
import { getCompletionNotificationSuppressedRpcSessionIds, getRpcSessionInfos, getRunningRpcSessionIds } from "./rpc-manager";
import { reconcileListedSubagentSessions } from "./subagent-session-snapshot";
export { reconcileListedSubagentSessions };

/** One reader for the initial page and subsequent sidebar refreshes. */
export async function readSessionList(options: { summary?: boolean; force?: boolean; engine?: "pi" | "codex" } = {}) {
  if ((options.engine ?? (await readExecutionEngineSettings()).defaultEngine) === "codex") {
    return (await import("./execution-engines/codex-engine")).listCodexSessions({ force: options.force });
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
