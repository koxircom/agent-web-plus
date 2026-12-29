import { deleteGlobalSingleton, getGlobalSingleton } from "./global-registry.ts";

export type BackgroundServiceStatus = "registered" | "running" | "failed" | "stopped";

export interface BackgroundServiceSpec {
  /** Unique stable identifier for the service/supervisor. */
  name: string;
  /** Synchronous or asynchronous startup routine. */
  start: () => unknown;
  /** Synchronous or asynchronous graceful stop routine. */
  stop?: () => unknown;
  /** Maximum milliseconds to wait for async stop before continuing shutdown. */
  shutdownTimeoutMs?: number;
  /** Optional custom error message logged if startup throws. */
  startupFailureMessage?: string;
}

export interface BackgroundServiceHealthEntry {
  name: string;
  status: BackgroundServiceStatus;
  startedAt: number | null;
  stoppedAt: number | null;
  lastError: string | null;
}

export interface BackgroundSupervisorHealthSnapshot {
  started: boolean;
  stopped: boolean;
  serviceCount: number;
  runningCount: number;
  failedCount: number;
  services: BackgroundServiceHealthEntry[];
}

interface RegisteredServiceRecord {
  spec: BackgroundServiceSpec;
  status: BackgroundServiceStatus;
  startedAt: number | null;
  stoppedAt: number | null;
  lastError: string | null;
}

const DEFAULT_SHUTDOWN_TIMEOUT_MS = 3_000;
const SUPERVISOR_REGISTRY_KEY = "pi-web.backgroundSupervisorRegistry.v1";

function toErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  return String(error);
}

async function runWithTimeout(
  fn: () => unknown,
  timeoutMs: number,
): Promise<{ timedOut: boolean; error?: unknown }> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const result = fn();
    if (!result || typeof (result as Promise<void>).then !== "function") {
      return { timedOut: false };
    }
    return await new Promise<{ timedOut: boolean; error?: unknown }>((resolve) => {
      let settled = false;
      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        resolve({ timedOut: true });
      }, Math.max(100, timeoutMs));

      (result as Promise<void>).then(
        () => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          resolve({ timedOut: false });
        },
        (err) => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          resolve({ timedOut: false, error: err });
        },
      );
    });
  } catch (err) {
    if (timer) clearTimeout(timer);
    return { timedOut: false, error: err };
  }
}

export class BackgroundSupervisorRegistry {
  private readonly services = new Map<string, RegisteredServiceRecord>();
  private started = false;
  private stopPromise: Promise<void> | null = null;
  private stopped = false;

  register(spec: BackgroundServiceSpec): this {
    if (!this.services.has(spec.name)) {
      this.services.set(spec.name, {
        spec,
        status: "registered",
        startedAt: null,
        stoppedAt: null,
        lastError: null,
      });
    }
    return this;
  }

  /**
   * Starts all registered services sequentially with per-service error isolation.
   * Safe to invoke multiple times; already-running services are not started twice.
   */
  startAll(): void {
    this.started = true;
    this.stopped = false;
    this.stopPromise = null;

    for (const record of this.services.values()) {
      if (record.status === "running") continue;
      try {
        const maybePromise = record.spec.start();
        record.status = "running";
        record.startedAt = Date.now();
        record.stoppedAt = null;
        record.lastError = null;

        if (maybePromise && typeof (maybePromise as Promise<void>).then === "function") {
          void (maybePromise as Promise<void>).catch((err) => {
            record.status = "failed";
            record.lastError = toErrorMessage(err);
            console.error(
              record.spec.startupFailureMessage
                ?? `[agent-web] background service "${record.spec.name}" failed asynchronously: ${record.lastError}`,
            );
          });
        }
      } catch (err) {
        record.status = "failed";
        record.lastError = toErrorMessage(err);
        console.error(
          record.spec.startupFailureMessage
            ?? `[agent-web] background service "${record.spec.name}" unavailable: ${record.lastError}`,
        );
      }
    }
  }

  /**
   * Stops all services in reverse registration order with per-service error
   * isolation and bounded timeouts so SIGINT/SIGTERM never hang.
   */
  stopAll(): Promise<void> {
    if (this.stopPromise) return this.stopPromise;
    this.stopPromise = (async () => {
      const records = [...this.services.values()].reverse();
      await Promise.all(
        records.map(async (record) => {
          if (!record.spec.stop || record.status === "stopped") {
            record.status = "stopped";
            record.stoppedAt = Date.now();
            return;
          }
          const timeoutMs = record.spec.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
          const outcome = await runWithTimeout(record.spec.stop, timeoutMs);
          record.status = "stopped";
          record.stoppedAt = Date.now();
          if (outcome.timedOut) {
            record.lastError = `shutdown timed out after ${timeoutMs}ms`;
            console.warn(`[agent-web] background service "${record.spec.name}" ${record.lastError}`);
          } else if (outcome.error !== undefined) {
            record.lastError = toErrorMessage(outcome.error);
            console.error(`[agent-web] background service "${record.spec.name}" stop error: ${record.lastError}`);
          }
        }),
      );
      this.stopped = true;
    })();
    return this.stopPromise;
  }

  getHealthSnapshot(): BackgroundSupervisorHealthSnapshot {
    const services: BackgroundServiceHealthEntry[] = [];
    let runningCount = 0;
    let failedCount = 0;
    for (const record of this.services.values()) {
      if (record.status === "running") runningCount += 1;
      if (record.status === "failed") failedCount += 1;
      services.push({
        name: record.spec.name,
        status: record.status,
        startedAt: record.startedAt,
        stoppedAt: record.stoppedAt,
        lastError: record.lastError,
      });
    }
    return {
      started: this.started,
      stopped: this.stopped,
      serviceCount: services.length,
      runningCount,
      failedCount,
      services,
    };
  }
}

export function getBackgroundSupervisorRegistry(): BackgroundSupervisorRegistry {
  return getGlobalSingleton(SUPERVISOR_REGISTRY_KEY, () => new BackgroundSupervisorRegistry());
}

export function getBackgroundSupervisorHealthSnapshot(): BackgroundSupervisorHealthSnapshot {
  return getBackgroundSupervisorRegistry().getHealthSnapshot();
}

export function resetBackgroundSupervisorForTests(): void {
  deleteGlobalSingleton(SUPERVISOR_REGISTRY_KEY);
}
