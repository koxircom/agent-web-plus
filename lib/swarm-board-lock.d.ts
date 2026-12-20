export declare const SWARM_SAFE_ID_RE: RegExp;
export declare const SWARM_SAFE_WORKER_SLUG_RE: RegExp;
export declare const SWARM_SECRET_TOKEN_RE: RegExp;
export declare const SWARM_SENSITIVE_PATH_RE: RegExp;
export declare const SWARM_MAX_WORKERS_LIMIT: number;

export interface BoardLockOptions {
  timeoutMs?: number;
  staleMs?: number;
}

export declare function withBoardLockSync<T>(
  filePath: string,
  fn: () => T,
  options?: BoardLockOptions,
): T;
