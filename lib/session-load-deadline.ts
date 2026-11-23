/** Deadline for the native session history read. It is a query budget, not a
 * cancellation of the server-side session, agent, pending prompt or task. */
export const SESSION_LOAD_TIMEOUT_MS = 15_000;
export const SESSION_LOAD_TIMEOUT_ERROR = "SESSION_HISTORY_LOAD_TIMEOUT";
export const SESSION_LOAD_CHANGING_ERROR = "SESSION_HISTORY_CHANGING";

export function createSessionLoadDeadline(callerSignal?: AbortSignal, timeoutMs = SESSION_LOAD_TIMEOUT_MS) {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(new DOMException(`Session history load timed out after ${timeoutMs}ms`, "TimeoutError")), timeoutMs);
  const signal = callerSignal ? AbortSignal.any([callerSignal, timeout.signal]) : timeout.signal;
  // AbortSignal alone cannot settle a fetch/body/disk promise that ignores it.
  // Consume late rejections as well, without letting them resume the read owner.
  const waitFor = <T>(pending: Promise<T>): Promise<T> => new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener("abort", onAbort);
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    pending.then(value => {
      signal.removeEventListener("abort", onAbort);
      if (signal.aborted) reject(signal.reason);
      else resolve(value);
    }, error => {
      signal.removeEventListener("abort", onAbort);
      reject(signal.aborted ? signal.reason : error);
    });
    if (signal.aborted) onAbort();
  });
  return {
    signal,
    waitFor,
    // Compare the combined signal's first reason, not just both controllers'
    // final states: a later caller abort must not rewrite a timeout (or vice versa).
    timedOut: () => timeout.signal.aborted && signal.aborted && signal.reason === timeout.signal.reason,
    callerAborted: () => Boolean(callerSignal?.aborted && signal.aborted && signal.reason === callerSignal.reason),
    dispose: () => clearTimeout(timer),
  };
}
