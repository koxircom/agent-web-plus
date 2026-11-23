export interface EnhancementTagDefinition {
  id: string;
  name: string;
  color?: string;
  createdAt?: string | number;
  updatedAt?: string | number;
}

/** 正规标签精确名称为「被控 ${groupCode}${workerIndex}」，不使用裸编号。 */
export interface WorkgroupWorkerRecord {
  sessionId: string;
  tagId: string;
  workerIndex: number;
  name?: string;
  assignedAt?: string | number;
}

/** 关系权威；主控正规标签精确名称为「主控 ${groupCode}」。 */
export interface WorkgroupRecord {
  id?: string;
  groupId: string;
  groupCode: string;
  masterSessionId: string;
  masterTagId: string;
  rootTagId: string;
  nextWorkerIndex: number;
  createdAt?: string | number;
  updatedAt?: string | number;
  workers: WorkgroupWorkerRecord[];
}

export interface WorkgroupMasterAssignOperation {
  opId: string;
  type: 'workgroup_master_assign';
  timestamp?: string | number;
  sessionId: string;
  tagId?: string;
  color?: string;
}

export interface WorkgroupWorkerAssignOperation {
  opId: string;
  type: 'workgroup_worker_assign';
  timestamp?: string | number;
  groupId?: string;
  masterSessionId?: string;
  sessionId?: string;
  workerSessionId?: string;
  tagId?: string;
  color?: string;
}

export interface WorkgroupAdoptWorkerItem {
  sessionId: string;
  tagId: string;
}

export interface WorkgroupAdoptOperation {
  opId: string;
  type: 'workgroup_adopt';
  timestamp?: string | number;
  rootTagId: string;
  workers: WorkgroupAdoptWorkerItem[];
  groupId?: string;
  masterSessionId?: string;
}

export interface EnhancementDurableState {
  sessionTagsDefinitions: EnhancementTagDefinition[];
  sessionTagMappings: Record<string, unknown>;
  sessionColors: Record<string, string>;
  enhancementSettingsByClient: Record<string, Record<string, string>>;
  workgroups?: Record<string, WorkgroupRecord>;
  /** journal 内的 opId → SHA-256 规范化 workgroup 请求指纹；不承诺跨文件 exactly-once。 */
  workgroupOperationFingerprints?: Record<string, string>;
}

export interface EnhancementStateReadResult {
  ok: true;
  revision: number;
  state: EnhancementDurableState;
  storageVersion: 1;
  alreadyInitialized?: boolean;
}

export interface EnhancementStateCommitResult extends EnhancementStateReadResult {
  acknowledgedOpIds: string[];
  tagIdRemap: Record<string, string>;
}

export interface StateLockOptions {
  timeoutMs?: number;
  pollIntervalMs?: number;
  staleMs?: number;
}

export interface RecoverStaleLockOptions {
  offlineMaintenance?: boolean;
  expectedToken?: string;
}

export interface RecoverStaleLockResult {
  ok: boolean;
  recovered: boolean;
  reason?: string;
  owner?: unknown;
  warning?: string;
  error?: string;
  previousOwner?: unknown;
}

export interface EnhancementStateStoreInstance {
  initializeFromLegacy(options?: { modelsConfigPath?: string }): EnhancementStateReadResult;
  initializeFromLegacyLocked(options?: { modelsConfigPath?: string }): EnhancementStateReadResult;
  ensureInitializedFromLegacy(options?: { modelsConfigPath?: string }): EnhancementStateReadResult;
  ensureInitializedFromLegacyLocked(options?: { modelsConfigPath?: string }): EnhancementStateReadResult;
  read(): EnhancementStateReadResult;
  commit(operations: unknown[]): Promise<EnhancementStateCommitResult>;
  commitSync(operations: unknown[]): EnhancementStateCommitResult;
  commitLocked(operations: unknown[]): EnhancementStateCommitResult;
  recoverStaleLock(options?: RecoverStaleLockOptions): RecoverStaleLockResult;
  withLock<T>(fn: () => Promise<T> | T, options?: StateLockOptions): Promise<T>;
  withLockSync<T>(fn: () => T, options?: StateLockOptions): T;
  withReadLockSync?<T>(fn: () => T, options?: StateLockOptions): T;
}

export declare class EnhancementStateStore {
  constructor(options: { agentDir: string });
  initializeFromLegacy(options?: { modelsConfigPath?: string }): EnhancementStateReadResult;
  initializeFromLegacyLocked(options?: { modelsConfigPath?: string }): EnhancementStateReadResult;
  ensureInitializedFromLegacy(options?: { modelsConfigPath?: string }): EnhancementStateReadResult;
  ensureInitializedFromLegacyLocked(options?: { modelsConfigPath?: string }): EnhancementStateReadResult;
  read(): EnhancementStateReadResult;
  commit(operations: unknown[]): Promise<EnhancementStateCommitResult>;
  commitSync(operations: unknown[]): EnhancementStateCommitResult;
  commitLocked(operations: unknown[]): EnhancementStateCommitResult;
}

export function createStateStore(options: { agentDir: string }): EnhancementStateStoreInstance;

export function withAgentStateLock<T>(
  agentDir: string,
  fn: () => Promise<T> | T,
  options?: StateLockOptions,
): Promise<T>;

export function withAgentStateLockSync<T>(
  agentDir: string,
  fn: () => T,
  options?: StateLockOptions,
): T;

export function withAgentStateReadLockSync<T>(
  agentDir: string,
  fn: () => T,
  options?: StateLockOptions,
): T;

export function recoverStaleLock(
  agentDirOrLockDir: string,
  options?: RecoverStaleLockOptions,
): RecoverStaleLockResult;
