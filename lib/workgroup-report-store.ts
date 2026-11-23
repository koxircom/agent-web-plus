import { createHash, randomUUID } from "node:crypto";
import {
  closeSync, constants, fchmodSync, fstatSync, fsyncSync, lstatSync,
  mkdirSync, openSync, readFileSync, renameSync, statfsSync, unlinkSync,
} from "node:fs";
import { dirname, isAbsolute, join, parse } from "node:path";
import mutex from "./agent-state-mutex.cjs";
import { writePrivateFileAtomicSync } from "./atomic-file.ts";

/**
 * Isolated Linux local-filesystem report outbox ledger.
 * Caller owns an existing, stable agentDir/state (including its ancestors).
 * Only state/workgroup-reports-v1 is created. No symlink components are allowed.
 * Concurrent hostile replacement of caller-owned ancestor directories is outside
 * this primitive's trust boundary; the store directory inode is pinned/checked.
 *
 * Proof/evidence structures below are STRUCTURAL assertions of delivery intent,
 * NOT proof of business completion or external truth. Before supplying one,
 * caller MUST verify the authoritative master session/branch outside the ledger lock.
 * Ordinary agent_settled does NOT equal business completion.
 * Sending timeout or restart must NOT automatically re-send.
 * Parent session offline retains pending status. No network calls, model calls,
 * or background retries are performed by this primitive.
 */
export const REPORT_DELIVERY_DISCLAIMER =
  "delivered means report delivered to master inbox contract only, not business completion; " +
  "ledger state is not master acceptance evidence or exactly-once delivery";

export const REPORT_LIMITS = Object.freeze({
  reports: 2048,
  titleMaxChars: 256,
  recordLimitBytes: 16 * 1024,
  indexLimitBytes: 2 * 1024 * 1024,
});

export const REPORT_OUTCOMES = ["settled", "failed", "aborted", "unknown"] as const;
export type ReportOutcome = (typeof REPORT_OUTCOMES)[number];

export const REPORT_STATUSES = ["pending", "sending", "delivered", "needs_review"] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];

export type ReviewReason = "timeout" | "unknown" | "conflict" | "manual";

export interface DeliveryEvidence {
  sessionId: string;
  reportId: string;
  parentEntryId: string;
}

export interface ReportIdentity {
  groupCode: string;
  masterSessionId: string;
  workerSessionId: string;
  taskId: string;
  turnEntryId: string;
}

export interface CreateReportParams extends ReportIdentity {
  outcome: ReportOutcome;
  sessionTitle: string;
}

export interface ReportRecord extends ReportIdentity {
  version: 1;
  reportId: string;
  outcome: ReportOutcome;
  sessionTitle: string;
  status: ReportStatus;
  revision: number;
  createdAt: number;
  updatedAt: number;
  deliveryEvidence?: DeliveryEvidence;
  reviewFrom?: Exclude<ReportStatus, "needs_review">;
  reviewReason?: ReviewReason;
}

interface IndexBinding extends ReportIdentity {
  reportId: string;
  contentHash: string;
  createdAt: number;
  phase: "reserved" | "ready";
}

interface Index {
  version: 1;
  bindings: IndexBinding[];
}

export interface CasExpectation {
  expectedStatus: ReportStatus;
  expectedRevision: number;
}

export interface TransitionParams extends CasExpectation {
  newStatus: ReportStatus;
  evidence?: DeliveryEvidence;
  reviewReason?: ReviewReason;
}

export interface RecoverNeedsReviewParams extends CasExpectation {
  expectedStatus: "needs_review";
  targetStatus: "pending" | "delivered";
  evidence?: DeliveryEvidence;
}

export interface ListForMasterFilter {
  status?: ReportStatus;
  taskId?: string;
  groupCode?: string;
}

export interface WorkgroupReportStoreOptions {
  agentDir: string;
  privateRoot?: string;
}

export class WorkgroupReportError extends Error {
  readonly code: string;
  constructor(code: string) {
    // Never put raw payload, secrets, supplied identifiers or parse errors in message
    super(code);
    this.code = code;
    this.name = "WorkgroupReportError";
  }
}

function fail(code: string): never {
  throw new WorkgroupReportError(code);
}

function codeOf(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException)?.code;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    fail("INVALID_ARGUMENT");
  }
  return value as Record<string, unknown>;
}

function shape(value: unknown, required: string[], optional: string[] = []): Record<string, unknown> {
  const row = object(value);
  if (required.some(key => !Object.hasOwn(row, key)) ||
      Object.keys(row).some(key => !required.includes(key) && !optional.includes(key))) {
    fail("INVALID_ARGUMENT");
  }
  return row;
}

function id(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 256 ||
      !/^[A-Za-z0-9_:@#+=.\-]+$/.test(value) || value.includes("..") ||
      ["__proto__", "constructor", "prototype"].includes(value)) {
    fail("INVALID_ID");
  }
  return value;
}

function validateOutcome(value: unknown): ReportOutcome {
  if (typeof value !== "string" || !REPORT_OUTCOMES.includes(value as ReportOutcome)) {
    fail("INVALID_OUTCOME");
  }
  return value as ReportOutcome;
}

function validateTitle(value: unknown): string {
  if (typeof value !== "string") fail("INVALID_TITLE");
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > REPORT_LIMITS.titleMaxChars || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(value)) {
    fail("INVALID_TITLE");
  }
  return trimmed;
}

function integer(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0;
}

function isStatus(value: unknown): value is ReportStatus {
  return REPORT_STATUSES.includes(value as ReportStatus);
}

function isReason(value: unknown): value is ReviewReason {
  return ["timeout", "unknown", "conflict", "manual"].includes(value as ReviewReason);
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

/**
 * Derive deterministic, stable reportId from groupCode + workerSessionId + taskId + turnEntryId.
 * Never uses current timestamp or random salt.
 */
export function deriveReportId(params: {
  groupCode: string;
  workerSessionId: string;
  taskId: string;
  turnEntryId: string;
}): string {
  const groupCode = id(params.groupCode);
  const workerSessionId = id(params.workerSessionId);
  const taskId = id(params.taskId);
  const turnEntryId = id(params.turnEntryId);
  const canonical = JSON.stringify([groupCode, workerSessionId, taskId, turnEntryId]);
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

function reportContentHash(identity: ReportIdentity, outcome: ReportOutcome, sessionTitle: string): string {
  return createHash("sha256").update(JSON.stringify([
    identity.groupCode, identity.masterSessionId, identity.workerSessionId,
    identity.taskId, identity.turnEntryId, outcome, sessionTitle,
  ]), "utf8").digest("hex");
}

function validateEvidence(value: unknown, record: { masterSessionId: string; reportId: string }): DeliveryEvidence {
  try {
    const row = shape(value, ["sessionId", "reportId", "parentEntryId"]);
    const sessionId = id(row.sessionId);
    const reportId = id(row.reportId);
    const parentEntryId = id(row.parentEntryId);
    if (sessionId !== record.masterSessionId || reportId !== record.reportId) {
      fail("EVIDENCE_REJECTED");
    }
    return { sessionId, reportId, parentEntryId };
  } catch {
    return fail("EVIDENCE_REJECTED");
  }
}

function optionalStat(path: string) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (codeOf(error) === "ENOENT") return null;
    throw error;
  }
}

function checkDirectories(path: string, trusted = false): void {
  let current = parse(path).root;
  for (const segment of path.slice(current.length).split("/")) {
    if (!segment) continue;
    current = join(current, segment);
    const st = lstatSync(current);
    if (st.isSymbolicLink() || !st.isDirectory() || (trusted &&
        ((st.mode & 0o022) !== 0 || (st.uid !== 0 && st.uid !== process.getuid!())))) fail("PATH_REJECTED");
  }
}

function checkPrivate(path: string, directory: boolean): void {
  const st = lstatSync(path);
  if (st.isSymbolicLink() || (directory ? !st.isDirectory() : !st.isFile()) ||
      (st.mode & 0o777) !== (directory ? 0o700 : 0o600) ||
      st.uid !== process.getuid!() || (!directory && st.nlink !== 1)) {
    fail("PRIVATE_PATH_REJECTED");
  }
}

function syncDirectory(path: string): void {
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function validStorePath(value: unknown): value is string {
  return typeof value === "string" && isAbsolute(value) && value !== "/" &&
    value !== "/tmp" && !value.startsWith("/tmp/") && !value.includes("\\") && !value.includes("\0") &&
    value.slice(1).split("/").every(part => part !== "." && part !== ".." && part.length > 0);
}

export function getWorkgroupReportStorePath(agentDir: string, privateRoot?: string): string {
  return privateRoot === undefined ? join(agentDir, "state", "workgroup-reports-v1") :
    join(privateRoot, `pi-web-workgroup-reports-v1-${createHash("sha256").update(agentDir).digest("hex").slice(0, 24)}`);
}

/** Never silently abandon pending reports in the legacy ledger. */
export function configuredWorkgroupReportStoreOptions(agentDir: string): WorkgroupReportStoreOptions {
  if (!validStorePath(agentDir)) fail("PATH_REJECTED");
  const privateRoot = process.env.PI_WEB_WORKGROUP_STATE_DIR;
  if (privateRoot === undefined) return { agentDir };
  if (!validStorePath(privateRoot) || privateRoot !== privateRoot.trim()) fail("PATH_REJECTED");
  if (optionalStat(getWorkgroupReportStorePath(agentDir))) fail("LEGACY_STORE_REQUIRES_REVIEW");
  return { agentDir, privateRoot };
}

export class WorkgroupReportStore {
  readonly agentDir: string;
  readonly storeDir: string;
  private readonly storeParent: string;
  private readonly trustedRoot: boolean;
  private readonly inode: number;
  private readonly device: number;

  constructor(options: WorkgroupReportStoreOptions) {
    const args = shape(options, ["agentDir"], ["privateRoot"]);
    const dir = args.agentDir;
    if (process.platform !== "linux" || !validStorePath(dir) ||
        (args.privateRoot !== undefined && !validStorePath(args.privateRoot))) fail("PATH_REJECTED");
    this.agentDir = dir;
    const privateRoot = args.privateRoot as string | undefined;
    this.trustedRoot = privateRoot !== undefined;
    if (this.trustedRoot) {
      checkDirectories(dirname(dir), true);
      const agent = lstatSync(dir);
      if (agent.isSymbolicLink() || !agent.isDirectory()) fail("PATH_REJECTED");
    }
    this.storeParent = privateRoot ?? join(dir, "state");
    checkDirectories(this.storeParent, this.trustedRoot);
    if (this.trustedRoot) checkPrivate(this.storeParent, true);
    const fsType = statfsSync(this.storeParent).type;
    if (fsType !== 0xef53 && fsType !== 0x9123683e) fail("LOCAL_FILESYSTEM_REQUIRED");
    this.storeDir = getWorkgroupReportStorePath(dir, privateRoot);
    let created = false;
    try {
      mkdirSync(this.storeDir, { mode: 0o700 });
      created = true;
    } catch (error) {
      if (codeOf(error) !== "EEXIST") throw error;
    }
    if (created) {
      const fd = openSync(this.storeDir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      try {
        fchmodSync(fd, 0o700);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      syncDirectory(this.storeParent);
    }
    checkPrivate(this.storeDir, true);
    const st = lstatSync(this.storeDir);
    this.inode = st.ino;
    this.device = st.dev;
    if (created) {
      this.locked(() => this.saveIndex({ version: 1, bindings: [] }));
    }
  }

  private checkRoot(): void {
    checkDirectories(this.storeDir, this.trustedRoot);
    checkPrivate(this.storeDir, true);
    const st = lstatSync(this.storeDir);
    if (st.ino !== this.inode || st.dev !== this.device) fail("DIRECTORY_REPLACED");
  }

  private file(name: string): string {
    return join(this.storeDir, name);
  }

  private recordName(reportId: string): string {
    return `record-${reportId}.json`;
  }

  private locked<T>(action: () => T): T {
    this.checkRoot();
    const lockDir = this.file(".agent-state-mutex");
    if (optionalStat(lockDir)) {
      checkDirectories(lockDir);
      const owner = optionalStat(join(lockDir, "owner.json"));
      if (owner && (!owner.isFile() || owner.isSymbolicLink() || owner.nlink !== 1)) {
        fail("PATH_REJECTED");
      }
    }
    return mutex.withAgentStateLockSync(this.storeDir, () => {
      this.checkRoot();
      for (const [path, directory, mode] of [[lockDir, true, 0o700], [join(lockDir, "owner.json"), false, 0o600]] as const) {
        const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | (directory ? constants.O_DIRECTORY : 0));
        try {
          fchmodSync(fd, mode);
        } finally {
          closeSync(fd);
        }
      }
      return action();
    });
  }

  private read(name: string, limit: number): string | null {
    this.checkRoot();
    const path = this.file(name);
    if (!optionalStat(path)) return null;
    checkPrivate(path, false);
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const st = fstatSync(fd);
      if (!st.isFile() || st.size > limit || st.nlink !== 1) fail("FILE_LIMIT_OR_TYPE");
      return readFileSync(fd, "utf8");
    } finally {
      closeSync(fd);
    }
  }

  private json(name: string, limit: number): unknown {
    const raw = this.read(name, limit);
    if (raw === null) return undefined;
    try {
      return JSON.parse(raw);
    } catch {
      return fail("CORRUPT_JSON");
    }
  }

  private write(name: string, contents: string): void {
    this.checkRoot();
    const destination = this.file(name);
    if (optionalStat(destination)) checkPrivate(destination, false);
    const staging = this.file(`.publish-${randomUUID()}`);
    try {
      writePrivateFileAtomicSync(staging, contents);
      const fd = openSync(staging, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        fchmodSync(fd, 0o600);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      this.checkRoot();
      if (optionalStat(destination)) checkPrivate(destination, false);
      renameSync(staging, destination);
      syncDirectory(this.storeDir);
    } finally {
      try {
        unlinkSync(staging);
      } catch (error) {
        if (codeOf(error) !== "ENOENT") throw error;
      }
    }
  }

  private saveIndex(index: Index): void {
    this.write("index.json", JSON.stringify(index));
  }

  private index(): Index {
    const raw = this.json("index.json", REPORT_LIMITS.indexLimitBytes);
    if (raw === undefined) fail("INDEX_MISSING");
    try {
      const row = shape(raw, ["version", "bindings"]);
      if (row.version !== 1 || !Array.isArray(row.bindings) || row.bindings.length > REPORT_LIMITS.reports) {
        fail("CORRUPT_INDEX");
      }
      const reportIds = new Set<string>();
      for (const entry of row.bindings) {
        const item = shape(entry, [
          "reportId", "contentHash", "groupCode", "masterSessionId", "workerSessionId", "taskId", "turnEntryId", "createdAt", "phase",
        ]);
        const rid = id(item.reportId);
        id(item.groupCode);
        id(item.masterSessionId);
        id(item.workerSessionId);
        id(item.taskId);
        id(item.turnEntryId);
        if (typeof item.contentHash !== "string" || !/^[a-f0-9]{64}$/.test(item.contentHash) ||
            rid !== deriveReportId({ groupCode: item.groupCode as string, workerSessionId: item.workerSessionId as string,
              taskId: item.taskId as string, turnEntryId: item.turnEntryId as string }) ||
            !integer(item.createdAt) || !["reserved", "ready"].includes(item.phase as string) || reportIds.has(rid)) {
          fail("CORRUPT_INDEX");
        }
        reportIds.add(rid);
      }
      return row as unknown as Index;
    } catch {
      return fail("CORRUPT_INDEX");
    }
  }

  private record(binding: IndexBinding): ReportRecord | null {
    const raw = this.json(this.recordName(binding.reportId), REPORT_LIMITS.recordLimitBytes);
    if (raw === undefined) {
      if (binding.phase === "ready") fail("RECORD_MISSING");
      return null;
    }
    try {
      const row = shape(
        raw,
        ["version", "reportId", "groupCode", "masterSessionId", "workerSessionId", "taskId", "turnEntryId", "outcome", "sessionTitle", "status", "revision", "createdAt", "updatedAt"],
        ["deliveryEvidence", "reviewFrom", "reviewReason"]
      );
      if (row.version !== 1 || row.reportId !== binding.reportId ||
          row.groupCode !== binding.groupCode || row.masterSessionId !== binding.masterSessionId ||
          row.workerSessionId !== binding.workerSessionId || row.taskId !== binding.taskId ||
          row.turnEntryId !== binding.turnEntryId || !validateOutcome(row.outcome) ||
          !validateTitle(row.sessionTitle) || reportContentHash(binding, row.outcome as ReportOutcome, row.sessionTitle as string) !== binding.contentHash ||
          !isStatus(row.status) || !integer(row.revision) ||
          row.createdAt !== binding.createdAt || !integer(row.updatedAt) || Number(row.updatedAt) < binding.createdAt) {
        fail("CORRUPT_RECORD");
      }
      if (row.status !== "pending" && row.revision === 0) {
        fail("CORRUPT_RECORD");
      }
      if (row.status === "needs_review") {
        if (!isStatus(row.reviewFrom) || row.reviewFrom === "needs_review" || !isReason(row.reviewReason)) {
          fail("CORRUPT_RECORD");
        }
      } else if (Object.hasOwn(row, "reviewFrom") || Object.hasOwn(row, "reviewReason")) {
        fail("CORRUPT_RECORD");
      }
      if (row.deliveryEvidence !== undefined) {
        validateEvidence(row.deliveryEvidence, binding);
      }
      const effective = row.status === "needs_review" ? row.reviewFrom : row.status;
      if (effective === "delivered" && !row.deliveryEvidence) {
        fail("CORRUPT_RECORD");
      }
      return row as unknown as ReportRecord;
    } catch (error) {
      if (error instanceof WorkgroupReportError && ["PATH_REJECTED", "PRIVATE_PATH_REJECTED", "EVIDENCE_REJECTED"].includes(error.code)) {
        throw error;
      }
      return fail("CORRUPT_RECORD");
    }
  }

  /** A durable per-master Stop fence survives process restarts. An absent file
   * is the initial active state, while malformed state blocks delivery. */
  private pausedMasters(): string[] {
    const raw = this.json("paused-masters.json", REPORT_LIMITS.indexLimitBytes);
    if (raw === undefined) return [];
    try {
      const row = shape(raw, ["version", "sessionIds"]);
      if (row.version !== 1 || !Array.isArray(row.sessionIds) || row.sessionIds.length > REPORT_LIMITS.reports) fail("CORRUPT_FENCE");
      const entries = row.sessionIds.map(item => id(item));
      if (new Set(entries).size !== entries.length) fail("CORRUPT_FENCE");
      return entries;
    } catch { return fail("CORRUPT_FENCE"); }
  }

  isMasterPaused(masterSessionId: string): boolean {
    const sid = id(masterSessionId);
    return this.locked(() => this.pausedMasters().includes(sid));
  }

  setMasterPaused(masterSessionId: string, paused: boolean): void {
    const sid = id(masterSessionId);
    if (typeof paused !== "boolean") fail("INVALID_ARGUMENT");
    this.locked(() => {
      const rows = this.pausedMasters();
      const present = rows.includes(sid);
      if (present === paused) return;
      if (paused) {
        if (rows.length >= REPORT_LIMITS.reports) fail("REPORT_LIMIT");
        rows.push(sid);
      } else rows.splice(rows.indexOf(sid), 1);
      this.write("paused-masters.json", JSON.stringify({ version: 1, sessionIds: rows }));
    });
  }

  private loaded(reportId: string): { binding: IndexBinding; record: ReportRecord } {
    const binding = this.index().bindings.find(row => row.reportId === reportId);
    if (!binding) fail("NOT_FOUND");
    const record = this.record(binding);
    if (!record || binding.phase !== "ready") fail("REPORT_PENDING");
    return { binding, record };
  }

  /**
   * Create report intent / outbox entry.
   * Same identity and same content is idempotent.
   * Different association or outcome with same reportId is rejected with REPORT_CONFLICT.
   * Prohibits extra unapproved properties (no message body, tokens, tool outputs).
   */
  createReport(params: CreateReportParams): ReportRecord {
    const required = ["groupCode", "masterSessionId", "workerSessionId", "taskId", "turnEntryId", "outcome", "sessionTitle"];
    shape(params, required);
    const groupCode = id(params.groupCode);
    const masterSessionId = id(params.masterSessionId);
    const workerSessionId = id(params.workerSessionId);
    const taskId = id(params.taskId);
    const turnEntryId = id(params.turnEntryId);
    const outcome = validateOutcome(params.outcome);
    const sessionTitle = validateTitle(params.sessionTitle);

    if (masterSessionId === workerSessionId) {
      fail("MASTER_AND_WORKER_MUST_DIFFER");
    }

    const reportId = deriveReportId({ groupCode, workerSessionId, taskId, turnEntryId });
    const contentHash = reportContentHash({ groupCode, masterSessionId, workerSessionId, taskId, turnEntryId }, outcome, sessionTitle);

    return this.locked(() => {
      const index = this.index();
      let binding = index.bindings.find(row => row.reportId === reportId);

      if (binding) {
        // The reservation binds content before the record exists. A crash
        // between index and record must never let another caller replace it.
        if (binding.contentHash !== contentHash) fail("REPORT_CONFLICT");
        const existingRecord = this.record(binding);
        if (existingRecord) {
          const isIdentical =
            existingRecord.groupCode === groupCode &&
            existingRecord.masterSessionId === masterSessionId &&
            existingRecord.workerSessionId === workerSessionId &&
            existingRecord.taskId === taskId &&
            existingRecord.turnEntryId === turnEntryId &&
            existingRecord.outcome === outcome &&
            existingRecord.sessionTitle === sessionTitle;

          if (!isIdentical) {
            fail("REPORT_CONFLICT");
          }
          if (binding.phase === "ready") {
            return clone(existingRecord);
          }
        }
      }

      if (!binding) {
        if (index.bindings.length >= REPORT_LIMITS.reports) fail("INDEX_LIMIT");
        if (this.read(this.recordName(reportId), REPORT_LIMITS.recordLimitBytes) !== null) {
          fail("ORPHAN_FILES");
        }
        binding = {
          reportId,
          contentHash,
          groupCode,
          masterSessionId,
          workerSessionId,
          taskId,
          turnEntryId,
          createdAt: Date.now(),
          phase: "reserved",
        };
        index.bindings.push(binding);
        this.saveIndex(index);
      }

      let record = this.record(binding);
      if (binding.phase === "ready" && record) return clone(record);

      if (!record) {
        record = {
          version: 1,
          reportId,
          groupCode,
          masterSessionId,
          workerSessionId,
          taskId,
          turnEntryId,
          outcome,
          sessionTitle,
          status: "pending",
          revision: 0,
          createdAt: binding.createdAt,
          updatedAt: binding.createdAt,
        };
        this.write(this.recordName(reportId), JSON.stringify(record));
      } else if (record.status !== "pending" || record.revision !== 0) {
        fail("CORRUPT_RESERVATION");
      }

      binding.phase = "ready";
      this.saveIndex(index);
      return clone(record);
    });
  }

  getReport(reportId: string): ReportRecord | null {
    id(reportId);
    return this.locked(() => {
      const binding = this.index().bindings.find(row => row.reportId === reportId);
      if (!binding) return null;
      const record = this.record(binding);
      if (!record || binding.phase !== "ready") fail("REPORT_PENDING");
      return clone(record);
    });
  }

  /**
   * List reports destined for a specific master session.
   * Supports optional status/taskId/groupCode filtering.
   */
  listForMaster(masterSessionId: string, filter?: ListForMasterFilter): ReportRecord[] {
    id(masterSessionId);
    if (filter !== undefined) {
      shape(filter, [], ["status", "taskId", "groupCode"]);
      if (filter.status !== undefined && !isStatus(filter.status)) fail("INVALID_ARGUMENT");
      if (filter.taskId !== undefined) id(filter.taskId);
      if (filter.groupCode !== undefined) id(filter.groupCode);
    }
    return this.locked(() => {
      const index = this.index();
      const matchedBindings = index.bindings.filter(binding => {
        if (binding.masterSessionId !== masterSessionId) return false;
        if (filter?.taskId !== undefined && binding.taskId !== filter.taskId) return false;
        if (filter?.groupCode !== undefined && binding.groupCode !== filter.groupCode) return false;
        return true;
      });

      const results: ReportRecord[] = [];
      for (const binding of matchedBindings) {
        const record = this.record(binding);
        if (!record || binding.phase !== "ready") fail("REPORT_PENDING");
        if (filter?.status !== undefined && record.status !== filter.status) continue;
        results.push(clone(record));
      }
      return results;
    });
  }

  listReports(): ReportRecord[] {
    return this.locked(() => {
      return this.index().bindings.map(binding => {
        const record = this.record(binding);
        if (!record || binding.phase !== "ready") fail("REPORT_PENDING");
        return clone(record);
      });
    });
  }

  private cas(record: ReportRecord, expected: CasExpectation): void {
    if (!isStatus(expected.expectedStatus) || !integer(expected.expectedRevision)) {
      fail("INVALID_CAS");
    }
    if (record.status !== expected.expectedStatus || record.revision !== expected.expectedRevision) {
      fail("CAS_CONFLICT");
    }
    if (record.revision === Number.MAX_SAFE_INTEGER) fail("REVISION_LIMIT");
  }

  private commit(record: ReportRecord): ReportRecord {
    record.revision++;
    record.updatedAt = Math.max(Date.now(), record.updatedAt);
    this.write(this.recordName(record.reportId), JSON.stringify(record));
    return clone(record);
  }

  /**
   * CAS State transition.
   * pending -> sending -> delivered, or pending/sending -> needs_review.
   * delivered requires structured DeliveryEvidence (sessionId, reportId, parentEntryId).
   */
  transitionState(reportId: string, params: TransitionParams): ReportRecord {
    id(reportId);
    shape(params, ["expectedStatus", "expectedRevision", "newStatus"], ["evidence", "reviewReason"]);
    return this.locked(() => {
      const { record } = this.loaded(reportId);
      this.cas(record, params);

      if (!isStatus(params.newStatus)) fail("INVALID_TRANSITION");

      if (params.newStatus === "needs_review") {
        if (record.status === "delivered") fail("INVALID_TRANSITION");
        if (!isReason(params.reviewReason) || params.evidence !== undefined) fail("INVALID_REVIEW");
        if (record.status !== "needs_review") record.reviewFrom = record.status;
        record.status = "needs_review";
        record.reviewReason = params.reviewReason;
      } else {
        const validNext: Partial<Record<ReportStatus, ReportStatus>> = {
          pending: "sending",
          sending: "delivered",
        };
        if (validNext[record.status] !== params.newStatus || params.reviewReason !== undefined) {
          fail("INVALID_TRANSITION");
        }
        if (record.status === "sending") {
          record.deliveryEvidence = validateEvidence(params.evidence, record);
        } else if (params.evidence !== undefined) {
          fail("EVIDENCE_REJECTED");
        }
        record.status = params.newStatus;
      }
      return this.commit(record);
    });
  }

  markNeedsReview(reportId: string, params: CasExpectation & { reviewReason: ReviewReason }): ReportRecord {
    shape(params, ["expectedStatus", "expectedRevision", "reviewReason"]);
    return this.transitionState(reportId, { ...params, newStatus: "needs_review" });
  }

  /**
   * Recover from needs_review.
   * Can recover to delivered (if delivery proof is provided), or pending (for explicit re-queue).
   * NEVER automatically recovers to sending.
   */
  recoverNeedsReview(reportId: string, params: RecoverNeedsReviewParams): ReportRecord {
    id(reportId);
    shape(params, ["expectedStatus", "expectedRevision", "targetStatus"], ["evidence"]);
    return this.locked(() => {
      const { record } = this.loaded(reportId);
      this.cas(record, params);
      if (record.status !== "needs_review") fail("INVALID_TRANSITION");

      if (params.targetStatus === "delivered") {
        if (record.reviewFrom !== "sending") fail("INVALID_RECOVERY");
        record.deliveryEvidence = validateEvidence(params.evidence, record);
      } else if (params.targetStatus === "pending") {
        // Only a report known never to have entered sending can be retried.
        // An ambiguous send requires positive branch evidence, not a blind resend.
        if (record.reviewFrom !== "pending") fail("INVALID_RECOVERY");
        if (params.evidence !== undefined) fail("EVIDENCE_REJECTED");
      } else {
        fail("INVALID_RECOVERY");
      }

      record.status = params.targetStatus;
      delete record.reviewFrom;
      delete record.reviewReason;
      return this.commit(record);
    });
  }
}

export function createWorkgroupReportStore(options: WorkgroupReportStoreOptions): WorkgroupReportStore {
  return new WorkgroupReportStore(options);
}
