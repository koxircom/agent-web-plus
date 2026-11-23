import { createHash, randomUUID } from "node:crypto";
import {
  closeSync, constants, fchmodSync, fstatSync, fsyncSync, lstatSync,
  mkdirSync, openSync, readFileSync, renameSync, statfsSync, unlinkSync,
} from "node:fs";
import { dirname, isAbsolute, join, parse } from "node:path";
import mutex from "./agent-state-mutex.cjs";
import { writePrivateFileAtomicSync } from "./atomic-file.ts";
import { getBase64DecodedByteLength, MAX_ATTACHED_IMAGE_BYTES, MAX_ATTACHED_IMAGES } from "./image-attachments.ts";

/**
 * Isolated Linux local-filesystem ledger, NOT a dispatcher or a queue transaction.
 * A caller may configure a private persistent PI_WEB_WORKGROUP_STATE_DIR.
 * Tests may omit it only when agentDir/state and every ancestor are trusted.
 * No group/world-writable ancestor is accepted; only the ledger directory is created.
 * ext4 and Btrfs are supported for same-filesystem rename + directory-fsync durability.
 *
 * Proofs below are STRUCTURAL assertions, not proof of external truth. Before
 * supplying one, caller MUST verify the authoritative source/target API outside
 * the ledger lock; a model, ledger state or a `trusted` string cannot certify it.
 * There are no queue/model/network callbacks, retries, lock recovery or sessions
 * here. Stale mutex recovery is an explicit offline maintenance responsibility.
 * In-flight parking/delivering after restart remains pending: never dispatch it
 * again; mark needs_review using CAS, then reconcile authoritative evidence.
 */
export const HANDOFF_DELIVERY_DISCLAIMER =
  "accepted/committed means handoff delivery only, not business completion; " +
  "ledger state is not queue-removal/target-acceptance evidence or exactly-once delivery";
export const HANDOFF_LIMITS = Object.freeze({ transactions: 1024, images: MAX_ATTACHED_IMAGES, payloadBytes: 128 * 1024 * 1024 });
const INDEX_LIMIT = 2 * 1024 * 1024;
const RECORD_LIMIT = 16 * 1024;
const STATES = ["intent", "parking", "parked", "delivering", "delivered", "needs_review"] as const;
export type HandoffState = typeof STATES[number];
type ReviewReason = "timeout" | "unknown" | "conflict" | "manual";

export interface HandoffPayload {
  text: string;
  images: Array<{ mimeType: string; data: string; name?: string }>;
}
export interface HandoffIdentity {
  operationId: string;
  sourceSessionId: string;
  sourceRequestId: string;
  targetSessionId: string;
  /** Stable, caller-allocated target request ID, distinct from the source ID. */
  targetRequestId: string;
  requestIdentity: string;
}
export interface CreateHandoffParams extends HandoffIdentity { payload: HandoffPayload }
export interface SourceProof {
  kind: "source_handoff";
  sessionId: string;
  requestId: string;
  status: "handoff";
  queueAbsent: true;
  payloadHash: string;
}
export interface TargetProof {
  kind: "target_delivered";
  sessionId: string;
  requestId: string;
  status: "accepted" | "committed";
  payloadHash: string;
}
export type HandoffProof = SourceProof | TargetProof;
export interface HandoffRecord extends HandoffIdentity {
  version: 1;
  payloadHash: string;
  state: HandoffState;
  revision: number;
  createdAt: number;
  updatedAt: number;
  reviewFrom?: Exclude<HandoffState, "needs_review">;
  reviewReason?: ReviewReason;
  sourceProof?: SourceProof;
  targetProof?: TargetProof;
}
interface Binding extends HandoffIdentity {
  payloadHash: string;
  createdAt: number;
  phase: "reserved" | "ready";
}
interface Index { version: 1; bindings: Binding[] }
export interface CasExpectation { expectedState: HandoffState; expectedRevision: number }
export interface TransitionParams extends CasExpectation {
  newState: HandoffState;
  proof?: HandoffProof;
  reviewReason?: ReviewReason;
}
export interface RecoverNeedsReviewParams extends CasExpectation {
  expectedState: "needs_review";
  targetState: "parked" | "delivered";
  proof: HandoffProof;
}
export interface WorkgroupHandoffStoreOptions { agentDir: string; privateRoot?: string }

export class HandoffError extends Error {
  readonly code: string;
  constructor(code: string) {
    // Never put payload, receipts, supplied identifiers or parse errors in logs.
    super(code);
    this.code = code;
    this.name = "HandoffError";
  }
}
function fail(code: string): never { throw new HandoffError(code); }
function codeOf(error: unknown): string | undefined { return (error as NodeJS.ErrnoException)?.code; }
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail("INVALID_ARGUMENT");
  return value as Record<string, unknown>;
}
function shape(value: unknown, required: string[], optional: string[] = []): Record<string, unknown> {
  const row = object(value);
  if (required.some(key => !Object.hasOwn(row, key)) ||
      Object.keys(row).some(key => !required.includes(key) && !optional.includes(key))) fail("INVALID_ARGUMENT");
  return row;
}
const ID_FIELDS = ["operationId", "sourceSessionId", "sourceRequestId", "targetSessionId", "targetRequestId", "requestIdentity"];
function id(value: unknown): string {
  if (typeof value !== "string" || value.length > 256 ||
      !/^[A-Za-z0-9_:@#+=.\-]+$/.test(value) || value.includes("..") ||
      ["__proto__", "constructor", "prototype"].includes(value)) fail("INVALID_ID");
  return value;
}
function identity(value: unknown): HandoffIdentity {
  const row = object(value);
  const result = Object.fromEntries(ID_FIELDS.map(key => [key, id(row[key])])) as unknown as HandoffIdentity;
  if (result.targetRequestId === result.sourceRequestId) fail("TARGET_REQUEST_ID_MUST_DIFFER");
  if (result.targetSessionId === result.sourceSessionId) fail("TARGET_SESSION_MUST_DIFFER");
  return result;
}
function integer(value: unknown): value is number { return Number.isSafeInteger(value) && Number(value) >= 0; }
function state(value: unknown): value is HandoffState { return STATES.includes(value as HandoffState); }
function reason(value: unknown): value is ReviewReason { return ["timeout", "unknown", "conflict", "manual"].includes(value as string); }
function hash(value: string): string { return createHash("sha256").update(value, "utf8").digest("hex"); }
function validHash(value: unknown): boolean { return typeof value === "string" && /^[a-f0-9]{64}$/.test(value); }
function sameIdentity(a: HandoffIdentity, b: HandoffIdentity): boolean {
  return ID_FIELDS.every(key => a[key as keyof HandoffIdentity] === b[key as keyof HandoffIdentity]);
}
function sameSource(a: HandoffIdentity, b: HandoffIdentity): boolean {
  return a.sourceSessionId === b.sourceSessionId && a.sourceRequestId === b.sourceRequestId;
}
function clone<T>(value: T): T { return JSON.parse(JSON.stringify(value)); }

/** Canonical field encoding, preserving exact strings, image order and MIME. */
function encodePayload(value: unknown): string {
  const row = shape(value, ["text", "images"]);
  if (typeof row.text !== "string" || !Array.isArray(row.images) || row.images.length > HANDOFF_LIMITS.images) fail("INVALID_PAYLOAD");
  const images = row.images.map(value => {
    const image = shape(value, ["mimeType", "data"], ["name"]);
    if (typeof image.mimeType !== "string" || !/^image\/[A-Za-z0-9.+\-]+$/.test(image.mimeType) ||
        typeof image.data !== "string" || (Object.hasOwn(image, "name") && typeof image.name !== "string")) fail("INVALID_PAYLOAD");
    const bytes = getBase64DecodedByteLength(image.data);
    if (bytes === null || bytes > MAX_ATTACHED_IMAGE_BYTES) fail("INVALID_PAYLOAD");
    return Object.hasOwn(image, "name")
      ? { mimeType: image.mimeType, data: image.data, name: image.name }
      : { mimeType: image.mimeType, data: image.data };
  });
  if (!row.text.trim() && images.length === 0) fail("INVALID_PAYLOAD");
  const encoded = JSON.stringify({ text: row.text, images });
  if (Buffer.byteLength(encoded) > HANDOFF_LIMITS.payloadBytes) fail("PAYLOAD_LIMIT");
  return encoded;
}
function proof(value: unknown, kind: "source_handoff" | "target_delivered", binding: HandoffIdentity & { payloadHash: string }): HandoffProof {
  try {
    const row = shape(value, ["kind", "sessionId", "requestId", "status", "payloadHash", ...(kind === "source_handoff" ? ["queueAbsent"] : [])]);
    const source = kind === "source_handoff";
    if (row.kind !== kind || row.payloadHash !== binding.payloadHash ||
        row.sessionId !== (source ? binding.sourceSessionId : binding.targetSessionId) ||
        row.requestId !== (source ? binding.sourceRequestId : binding.targetRequestId) ||
        (source ? row.status !== "handoff" || row.queueAbsent !== true
          : row.status !== "accepted" && row.status !== "committed")) fail("PROOF_REJECTED");
    return clone(row) as unknown as HandoffProof;
  } catch { return fail("PROOF_REJECTED"); }
}

function optionalStat(path: string) {
  try { return lstatSync(path); }
  catch (error) { if (codeOf(error) === "ENOENT") return null; throw error; }
}
/** Metadata-only walk; no symlink or group/world-writable ancestor is trusted. */
function checkDirectories(path: string): void {
  let current = parse(path).root;
  for (const segment of path.slice(current.length).split("/")) {
    if (!segment) continue;
    current = join(current, segment);
    const st = lstatSync(current);
    if (st.isSymbolicLink() || !st.isDirectory() ||
        (st.mode & 0o022) !== 0 ||
        (st.uid !== 0 && st.uid !== process.getuid!())) fail("PATH_REJECTED");
  }
}
function checkPrivate(path: string, directory: boolean): void {
  const st = lstatSync(path);
  if (st.isSymbolicLink() || (directory ? !st.isDirectory() : !st.isFile()) ||
      (st.mode & 0o777) !== (directory ? 0o700 : 0o600) ||
      st.uid !== process.getuid!() || (!directory && st.nlink !== 1)) fail("PRIVATE_PATH_REJECTED");
}
const EXT4_FS = 0xef53;
const BTRFS_FS = 0x9123683e;
const PRIVATE_STORE_PREFIX = "pi-web-workgroup-handoffs-v1-";

/** Stable per-agent location under the configured private mount; tests can inject one. */
export function getWorkgroupHandoffStorePath(agentDir: string, privateRoot?: string): string {
  return privateRoot === undefined
    ? join(agentDir, "state", "workgroup-handoffs-v1")
    : join(privateRoot, PRIVATE_STORE_PREFIX + hash(agentDir).slice(0, 24));
}

function validStorePath(value: unknown): value is string {
  return typeof value === "string" && isAbsolute(value) && value !== "/" &&
    value !== "/tmp" && !value.startsWith("/tmp/") && !value.includes(String.fromCharCode(92)) &&
    !value.includes(String.fromCharCode(0)) &&
    value.slice(1).split("/").every(part => part !== "." && part !== ".." && part.length > 0);
}

/** Keep dispatch and recovery on the same explicitly configured ledger root.
 * Do not hide an existing legacy ledger when configuration changes. */
export function configuredWorkgroupHandoffStoreOptions(agentDir: string): WorkgroupHandoffStoreOptions {
  if (!validStorePath(agentDir)) fail("PATH_REJECTED");
  const configured = process.env.PI_WEB_WORKGROUP_STATE_DIR;
  if (configured === undefined) return { agentDir };
  if (!validStorePath(configured) || configured !== configured.trim()) fail("PATH_REJECTED");
  const legacy = getWorkgroupHandoffStorePath(agentDir);
  const next = getWorkgroupHandoffStorePath(agentDir, configured);
  if (legacy !== next && optionalStat(legacy)) fail("LEGACY_STORE_REQUIRES_REVIEW");
  return { agentDir, privateRoot: configured };
}

function syncDirectory(path: string): void {
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

export class WorkgroupHandoffStore {
  readonly agentDir: string;
  readonly storeDir: string;
  private readonly storeParent: string;
  private readonly inode: number;
  private readonly device: number;

  constructor(options: WorkgroupHandoffStoreOptions) {
    const args = shape(options, ["agentDir"], ["privateRoot"]);
    const dir = args.agentDir;
    if (process.platform !== "linux" || !validStorePath(dir)) fail("PATH_REJECTED");
    if (args.privateRoot !== undefined && !validStorePath(args.privateRoot)) fail("PATH_REJECTED");
    this.agentDir = dir;
    const privateRoot = args.privateRoot as string | undefined;
    if (privateRoot !== undefined) {
      // The private ledger is keyed by this exact path. Refuse replaceable or
      // symlinked ancestors to prevent symbolic-link aliases from producing
      // independent ledgers. The agent directory itself may be a shared mount;
      // this check does not assert that its prompt receipts are trustworthy.
      checkDirectories(dirname(dir));
      const agent = lstatSync(dir);
      if (agent.isSymbolicLink() || !agent.isDirectory()) fail("PATH_REJECTED");
    }
    this.storeParent = privateRoot ?? join(dir, "state");
    // Production uses an explicit private persistent root. The fallback remains
    // useful for isolated tests only if its complete ancestor chain is trusted.
    checkDirectories(this.storeParent);
    if (privateRoot !== undefined) checkPrivate(this.storeParent, true);
    const fsType = statfsSync(this.storeParent).type;
    if (fsType !== EXT4_FS && fsType !== BTRFS_FS) fail("LOCAL_FILESYSTEM_REQUIRED");
    this.storeDir = getWorkgroupHandoffStorePath(dir, privateRoot);
    let created = false;
    try { mkdirSync(this.storeDir, { mode: 0o700 }); created = true; }
    catch (error) { if (codeOf(error) !== "EEXIST") throw error; }
    if (created) {
      // ACL/umask may restrict the requested mode; only chmod our new directory.
      const fd = openSync(this.storeDir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      try { fchmodSync(fd, 0o700); fsyncSync(fd); } finally { closeSync(fd); }
      syncDirectory(this.storeParent);
    }
    checkPrivate(this.storeDir, true);
    const st = lstatSync(this.storeDir);
    this.inode = st.ino;
    this.device = st.dev;
    if (created) this.locked(() => this.saveIndex({ version: 1, bindings: [] }));
  }

  private checkRoot(): void {
    checkDirectories(this.storeDir);
    checkPrivate(this.storeDir, true);
    const st = lstatSync(this.storeDir);
    if (st.ino !== this.inode || st.dev !== this.device) fail("DIRECTORY_REPLACED");
  }
  private file(name: string): string { return join(this.storeDir, name); }
  private recordName(operationId: string): string { return `record-${hash(operationId)}.json`; }
  private payloadName(operationId: string): string { return `payload-${hash(operationId)}.json`; }

  private locked<T>(action: () => T): T {
    this.checkRoot();
    const lockDir = this.file(".agent-state-mutex");
    if (optionalStat(lockDir)) {
      checkDirectories(lockDir);
      const owner = optionalStat(join(lockDir, "owner.json"));
      if (owner && (!owner.isFile() || owner.isSymbolicLink() || owner.nlink !== 1)) fail("PATH_REJECTED");
    }
    // Fixed synchronous callback only; no user-supplied callbacks or nested locks.
    return mutex.withAgentStateLockSync(this.storeDir, () => {
      this.checkRoot();
      for (const [path, directory, mode] of [[lockDir, true, 0o700], [join(lockDir, "owner.json"), false, 0o600]] as const) {
        const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | (directory ? constants.O_DIRECTORY : 0));
        try { fchmodSync(fd, mode); } finally { closeSync(fd); }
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
    } finally { closeSync(fd); }
  }
  private json(name: string, limit: number): unknown {
    const raw = this.read(name, limit);
    if (raw === null) return undefined;
    try { return JSON.parse(raw); } catch { return fail("CORRUPT_JSON"); }
  }
  /**
   * atomic-file's real signature is (path, string): void. It already uses same-
   * directory wx/0600 temporary + file fsync + rename, but lacks directory fsync.
   * Stage privately, enforce exact mode + fsync BEFORE final atomic publication,
   * then fsync the directory. No fsync/chmod error is swallowed. A post-rename
   * failure is an UNKNOWN commit result: caller must re-read, never dispatch.
   */
  private write(name: string, contents: string): void {
    this.checkRoot();
    const destination = this.file(name);
    if (optionalStat(destination)) checkPrivate(destination, false);
    const staging = this.file(`.publish-${randomUUID()}`);
    try {
      writePrivateFileAtomicSync(staging, contents);
      const fd = openSync(staging, constants.O_RDONLY | constants.O_NOFOLLOW);
      try { fchmodSync(fd, 0o600); fsyncSync(fd); } finally { closeSync(fd); }
      this.checkRoot();
      if (optionalStat(destination)) checkPrivate(destination, false);
      renameSync(staging, destination);
      syncDirectory(this.storeDir);
    } finally {
      try { unlinkSync(staging); }
      catch (error) { if (codeOf(error) !== "ENOENT") throw error; }
    }
  }
  private saveIndex(index: Index): void { this.write("index.json", JSON.stringify(index)); }
  private index(): Index {
    const raw = this.json("index.json", INDEX_LIMIT);
    if (raw === undefined) fail("INDEX_MISSING");
    try {
      const row = shape(raw, ["version", "bindings"]);
      if (row.version !== 1 || !Array.isArray(row.bindings) || row.bindings.length > HANDOFF_LIMITS.transactions) fail("CORRUPT_INDEX");
      const operations = new Set<string>(), sources = new Set<string>(), requests = new Set<string>();
      for (const value of row.bindings) {
        const entry = shape(value, [...ID_FIELDS, "payloadHash", "createdAt", "phase"]);
        const ids = identity(entry);
        const source = JSON.stringify([ids.sourceSessionId, ids.sourceRequestId]);
        if (!validHash(entry.payloadHash) || !integer(entry.createdAt) ||
            !["reserved", "ready"].includes(entry.phase as string) ||
            operations.has(ids.operationId) || sources.has(source) ||
            requests.has(ids.sourceRequestId) || requests.has(ids.targetRequestId)) fail("CORRUPT_INDEX");
        operations.add(ids.operationId); sources.add(source); requests.add(ids.sourceRequestId); requests.add(ids.targetRequestId);
      }
      return row as unknown as Index;
    } catch { return fail("CORRUPT_INDEX"); }
  }
  private payload(binding: Binding): HandoffPayload {
    const encoded = this.read(this.payloadName(binding.operationId), HANDOFF_LIMITS.payloadBytes);
    if (encoded === null) fail("PAYLOAD_MISSING");
    if (hash(encoded) !== binding.payloadHash) fail("PAYLOAD_HASH_MISMATCH");
    try {
      const value = JSON.parse(encoded);
      if (encodePayload(value) !== encoded) fail("CORRUPT_PAYLOAD");
      return value as HandoffPayload;
    } catch { return fail("CORRUPT_PAYLOAD"); }
  }
  private record(binding: Binding): HandoffRecord | null {
    const raw = this.json(this.recordName(binding.operationId), RECORD_LIMIT);
    if (raw === undefined) {
      if (binding.phase === "ready") fail("RECORD_MISSING");
      return null;
    }
    try {
      const row = shape(raw, [...ID_FIELDS, "version", "payloadHash", "state", "revision", "createdAt", "updatedAt"],
        ["reviewFrom", "reviewReason", "sourceProof", "targetProof"]);
      if (row.version !== 1 || !sameIdentity(identity(row), binding) || row.payloadHash !== binding.payloadHash ||
          row.createdAt !== binding.createdAt || !integer(row.updatedAt) || Number(row.updatedAt) < binding.createdAt ||
          !state(row.state) || !integer(row.revision)) fail("CORRUPT_RECORD");
      if (row.state === "intent" ? row.revision !== 0 : row.revision === 0) fail("CORRUPT_RECORD");
      if (row.state === "needs_review") {
        if (!state(row.reviewFrom) || row.reviewFrom === "needs_review" || !reason(row.reviewReason)) fail("CORRUPT_RECORD");
      } else if (Object.hasOwn(row, "reviewFrom") || Object.hasOwn(row, "reviewReason")) fail("CORRUPT_RECORD");
      if (row.sourceProof !== undefined) proof(row.sourceProof, "source_handoff", binding);
      if (row.targetProof !== undefined) proof(row.targetProof, "target_delivered", binding);
      const effective = row.state === "needs_review" ? row.reviewFrom : row.state;
      if (["parked", "delivering", "delivered"].includes(effective as string) && !row.sourceProof) fail("CORRUPT_RECORD");
      if (effective === "delivered" && !row.targetProof) fail("CORRUPT_RECORD");
      this.payload(binding);
      return row as unknown as HandoffRecord;
    } catch (error) {
      if (error instanceof HandoffError && ["PATH_REJECTED", "PRIVATE_PATH_REJECTED", "PAYLOAD_HASH_MISMATCH", "PAYLOAD_MISSING"].includes(error.code)) throw error;
      return fail("CORRUPT_RECORD");
    }
  }
  private loaded(operationId: string): { binding: Binding; record: HandoffRecord } {
    const binding = this.index().bindings.find(row => row.operationId === operationId);
    if (!binding) fail("NOT_FOUND");
    const record = this.record(binding);
    if (!record || binding.phase !== "ready") fail("INTENT_PENDING");
    return { binding, record };
  }

  /**
   * One atomic bounded index enforces BOTH uniqueness constraints. Reservation
   * (complete immutable identity + payload hash) is durable BEFORE any payload.
   * Interrupted reservations are never reassigned. Only exact input can finish
   * them, and no external step is permitted until the index is marked ready.
   */
  createIntent(params: CreateHandoffParams): HandoffRecord {
    shape(params, [...ID_FIELDS, "payload"]);
    const ids = identity(params);
    const encoded = encodePayload(params.payload);
    const payloadHash = hash(encoded);
    return this.locked(() => {
      const index = this.index();
      let binding = index.bindings.find(row => row.operationId === ids.operationId);
      const source = index.bindings.find(row => sameSource(row, ids));
      if (binding && (!sameIdentity(binding, ids) || binding.payloadHash !== payloadHash)) fail("OPERATION_CONFLICT");
      if (source && source.operationId !== ids.operationId) fail("SOURCE_CONFLICT");
      if (!binding && index.bindings.some(row =>
        row.sourceRequestId === ids.sourceRequestId || row.sourceRequestId === ids.targetRequestId ||
        row.targetRequestId === ids.sourceRequestId || row.targetRequestId === ids.targetRequestId)) fail("REQUEST_ID_CONFLICT");
      if (!binding) {
        if (index.bindings.length >= HANDOFF_LIMITS.transactions) fail("INDEX_LIMIT");
        // Unexpected orphan files are corruption, not an invitation to overwrite.
        if (this.read(this.recordName(ids.operationId), RECORD_LIMIT) !== null ||
            this.read(this.payloadName(ids.operationId), HANDOFF_LIMITS.payloadBytes) !== null) fail("ORPHAN_FILES");
        binding = { ...ids, payloadHash, createdAt: Date.now(), phase: "reserved" };
        index.bindings.push(binding);
        this.saveIndex(index);
      }
      let record = this.record(binding);
      if (binding.phase === "ready") return clone(record!);
      const existing = this.read(this.payloadName(ids.operationId), HANDOFF_LIMITS.payloadBytes);
      if (existing !== null && existing !== encoded) fail("PAYLOAD_HASH_MISMATCH");
      if (existing === null) this.write(this.payloadName(ids.operationId), encoded);
      if (!record) {
        record = { ...ids, version: 1, payloadHash, state: "intent", revision: 0,
          createdAt: binding.createdAt, updatedAt: binding.createdAt };
        this.write(this.recordName(ids.operationId), JSON.stringify(record));
      } else if (record.state !== "intent" || record.revision !== 0) fail("CORRUPT_RESERVATION");
      binding.phase = "ready";
      this.saveIndex(index);
      return clone(record);
    });
  }

  getHandoff(operationId: string): HandoffRecord | null {
    id(operationId);
    return this.locked(() => {
      const binding = this.index().bindings.find(row => row.operationId === operationId);
      if (!binding) return null;
      const record = this.record(binding);
      if (!record || binding.phase !== "ready") fail("INTENT_PENDING");
      return clone(record);
    });
  }
  readPayload(operationId: string): HandoffPayload {
    id(operationId);
    return this.locked(() => this.payload(this.loaded(operationId).binding));
  }
  /** Bounded by index capacity, no recursive scan; ANY corruption/pending intent is explicit. */
  listHandoffs(): HandoffRecord[] {
    return this.locked(() => this.index().bindings.map(binding => {
      const record = this.record(binding);
      if (!record || binding.phase !== "ready") fail("INTENT_PENDING");
      return clone(record);
    }));
  }

  private cas(record: HandoffRecord, expected: CasExpectation): void {
    if (!state(expected.expectedState) || !integer(expected.expectedRevision)) fail("INVALID_CAS");
    if (record.state !== expected.expectedState || record.revision !== expected.expectedRevision) fail("CAS_CONFLICT");
    if (record.revision === Number.MAX_SAFE_INTEGER) fail("REVISION_LIMIT");
  }
  private commit(record: HandoffRecord): HandoffRecord {
    record.revision++;
    record.updatedAt = Math.max(Date.now(), record.updatedAt);
    this.write(this.recordName(record.operationId), JSON.stringify(record));
    return clone(record);
  }
  transitionState(operationId: string, params: TransitionParams): HandoffRecord {
    id(operationId);
    shape(params, ["expectedState", "expectedRevision", "newState"], ["proof", "reviewReason"]);
    return this.locked(() => {
      const { record } = this.loaded(operationId);
      this.cas(record, params);
      if (!state(params.newState)) fail("INVALID_TRANSITION");
      if (params.newState === "needs_review") {
        if (record.state === "delivered") fail("INVALID_TRANSITION");
        if (!reason(params.reviewReason) || params.proof !== undefined) fail("INVALID_REVIEW");
        if (record.state !== "needs_review") record.reviewFrom = record.state;
        record.state = "needs_review";
        record.reviewReason = params.reviewReason;
      } else {
        const next: Partial<Record<HandoffState, HandoffState>> = {
          intent: "parking", parking: "parked", parked: "delivering", delivering: "delivered",
        };
        if (next[record.state] !== params.newState || params.reviewReason !== undefined) fail("INVALID_TRANSITION");
        if (record.state === "parking") record.sourceProof = proof(params.proof, "source_handoff", record) as SourceProof;
        else if (record.state === "delivering") record.targetProof = proof(params.proof, "target_delivered", record) as TargetProof;
        else if (params.proof !== undefined) fail("PROOF_REJECTED");
        record.state = params.newState;
      }
      return this.commit(record);
    });
  }
  markNeedsReview(operationId: string, params: CasExpectation & { reviewReason: ReviewReason }): HandoffRecord {
    shape(params, ["expectedState", "expectedRevision", "reviewReason"]);
    return this.transitionState(operationId, { ...params, newState: "needs_review" });
  }
  /** No recovery to delivering. Unproven/contradictory recovery stays pending. */
  recoverNeedsReview(operationId: string, params: RecoverNeedsReviewParams): HandoffRecord {
    id(operationId);
    shape(params, ["expectedState", "expectedRevision", "targetState", "proof"]);
    return this.locked(() => {
      const { record } = this.loaded(operationId);
      this.cas(record, params);
      if (record.state !== "needs_review") fail("INVALID_TRANSITION");
      if (record.reviewFrom === "parking" && params.targetState === "parked") {
        record.sourceProof = proof(params.proof, "source_handoff", record) as SourceProof;
      } else if (record.reviewFrom === "delivering" && params.targetState === "delivered") {
        record.targetProof = proof(params.proof, "target_delivered", record) as TargetProof;
      } else fail("INVALID_RECOVERY");
      record.state = params.targetState;
      delete record.reviewFrom;
      delete record.reviewReason;
      return this.commit(record);
    });
  }
}
export function createWorkgroupHandoffStore(options: WorkgroupHandoffStoreOptions): WorkgroupHandoffStore {
  return new WorkgroupHandoffStore(options);
}
