export interface LockBusyRetryOptions {
  timeoutMs?: number;
  intervalMs?: number;
}

function readErrorCode(error: unknown): string {
  if (error && typeof error === "object") {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string") return code.trim();
  }
  return "";
}

function readErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? "");
}

/**
 * Returns true only for transient LOCK_BUSY contention errors.
 * Stale-lock recovery errors are strictly excluded so fail-closed 503 behavior stays intact.
 */
export function isLockBusyError(error: unknown): boolean {
  const code = readErrorCode(error);
  const message = readErrorMessage(error);
  if (
    code === "LOCK_STALE_REQUIRES_RECOVERY" ||
    message.includes("LOCK_STALE_REQUIRES_RECOVERY")
  ) {
    return false;
  }
  return code === "LOCK_BUSY" || message.includes("LOCK_BUSY");
}

/**
 * Retries a sync or async operation while transient LOCK_BUSY contention clears within `timeoutMs`.
 * Always respects the total deadline from entry, never retries stale locks or non-lock errors.
 */
export async function retryOnLockBusy<T>(
  operation: () => T | Promise<T>,
  options: LockBusyRetryOptions = {},
): Promise<T> {
  const timeoutMs =
    typeof options.timeoutMs === "number" && Number.isFinite(options.timeoutMs) && options.timeoutMs >= 0
      ? options.timeoutMs
      : 600;
  const intervalMs =
    typeof options.intervalMs === "number" && Number.isFinite(options.intervalMs) && options.intervalMs > 0
      ? options.intervalMs
      : 20;
  const deadline = Date.now() + timeoutMs;

  while (true) {
    try {
      return await operation();
    } catch (error) {
      const remaining = deadline - Date.now();
      if (!isLockBusyError(error) || remaining <= 0) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, Math.min(intervalMs, remaining)));
    }
  }
}
