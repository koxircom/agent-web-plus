import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readSync, renameSync, rmdirSync, statfsSync, unlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, join, parse } from "node:path";
import { advanceLearningMigrationReceiptEntry, parseLearningMigrationReceiptState, type LearningMigrationReceiptPhase } from "./learning-migration-receipt-state";

const MAX_RECEIPT_BYTES = 1024 * 1024;
const EXT4 = 0xef53;
const BTRFS = 0x9123683e;
const HASH = /^[a-f0-9]{64}$/;

function checkRoot(root: string): void {
  if (!isAbsolute(root) || typeof process.getuid !== "function") throw new Error("迁移回执目录不安全");
  let current = parse(root).root;
  for (const segment of root.slice(current.length).split("/")) {
    if (!segment) continue;
    current = join(current, segment);
    const st = lstatSync(current);
    if (st.isSymbolicLink() || !st.isDirectory() || (st.mode & 0o022) !== 0
        || (st.uid !== 0 && st.uid !== process.getuid())) throw new Error("迁移回执目录不安全");
  }
  const st = lstatSync(root);
  if ((st.mode & 0o777) !== 0o700 || st.uid !== process.getuid()) throw new Error("迁移回执目录必须为私有目录");
  const filesystem = Number(statfsSync(root).type);
  if (filesystem !== EXT4 && filesystem !== BTRFS) throw new Error("迁移回执目录文件系统不受支持");
}

function syncDirectory(directory: string): void {
  const fd = openSync(directory, constants.O_RDONLY);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function readPrivateBytes(filename: string): Buffer {
  const fd = openSync(filename, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    const before = fstatSync(fd);
    if (!before.isFile() || before.nlink !== 1 || (before.mode & 0o777) !== 0o600
        || before.uid !== process.getuid!() || before.size > MAX_RECEIPT_BYTES) throw new Error("迁移回执文件不安全");
    const buffer = Buffer.alloc(MAX_RECEIPT_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const n = readSync(fd, buffer, length, buffer.length - length, null);
      if (!n) break;
      length += n;
    }
    const after = fstatSync(fd);
    const entry = lstatSync(filename);
    if (length > MAX_RECEIPT_BYTES || entry.isSymbolicLink() || before.dev !== after.dev || before.ino !== after.ino
        || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs
        || after.dev !== entry.dev || after.ino !== entry.ino || after.size !== entry.size
        || after.mtimeMs !== entry.mtimeMs || after.ctimeMs !== entry.ctimeMs) throw new Error("迁移回执读取期间发生变化");
    return buffer.subarray(0, length);
  } finally { closeSync(fd); }
}

function readReceipt(filename: string) {
  let raw: unknown;
  try { raw = JSON.parse(readPrivateBytes(filename).toString("utf8")); } catch { throw new Error("迁移回执格式无效"); }
  const parsed = parseLearningMigrationReceiptState(raw);
  if (!parsed.ok) throw new Error("迁移回执格式无效");
  return parsed.value;
}

function writeTemporary(directory: string, value: unknown): string {
  const bytes = Buffer.from(JSON.stringify(value), "utf8");
  if (bytes.length > MAX_RECEIPT_BYTES) throw new Error("迁移回执过大");
  const temp = join(directory, `.wiki-receipt-${randomUUID()}.tmp`);
  const fd = openSync(temp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
  try { writeFileSync(fd, bytes); fsyncSync(fd); }
  catch (error) { try { unlinkSync(temp); } catch { /* only our temp */ } throw error; }
  finally { closeSync(fd); }
  return temp;
}

/** Private, metadata-only receipt persistence. It never activates Wiki pages. */
export class LearningMigrationReceiptStore {
  private readonly directory: string;
  private readonly filename: string;
  private readonly projectHash: string;
  constructor(root: string, projectHash: string) {
    if (!HASH.test(projectHash)) throw new Error("迁移项目标识无效");
    checkRoot(root);
    this.projectHash = projectHash;
    this.directory = join(root, "wiki-migration-receipts-v1");
    let created = false;
    try { mkdirSync(this.directory, { mode: 0o700 }); created = true; }
    catch (error) { if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") throw error; }
    checkRoot(this.directory);
    if (created) syncDirectory(root);
    this.filename = join(this.directory, `${projectHash}.json`);
  }

  private readBound() {
    const state = readReceipt(this.filename);
    if (state.projectHash !== this.projectHash) throw new Error("迁移回执项目不匹配");
    const backup = readPrivateBytes(join(this.directory, `${this.projectHash}-${state.sourceSnapshotHash}.snapshot`));
    if (createHash("sha256").update(backup).digest("hex") !== state.sourceSnapshotHash) throw new Error("迁移来源备份未确认");
    return state;
  }

  read() { checkRoot(this.directory); return this.readBound(); }

  /** Keep a byte-exact, private backup before recording any migration work. */
  backupSnapshot(bytes: Buffer, sourceHash: string): void {
    checkRoot(this.directory);
    if (!Buffer.isBuffer(bytes) || bytes.length > 512 * 1024 || !HASH.test(sourceHash)
        || createHash("sha256").update(bytes).digest("hex") !== sourceHash) throw new Error("学习记录备份校验失败");
    const filename = join(this.directory, `${this.projectHash}-${sourceHash}.snapshot`);
    const temp = join(this.directory, `.wiki-backup-${randomUUID()}.tmp`);
    const fd = openSync(temp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
    try { writeFileSync(fd, bytes); fsyncSync(fd); }
    catch (error) { try { unlinkSync(temp); } catch { /* only our temp */ } throw error; }
    finally { closeSync(fd); }
    try {
      try { linkSync(temp, filename); }
      catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") throw error;
        const saved = readPrivateBytes(filename);
        if (saved.length !== bytes.length || createHash("sha256").update(saved).digest("hex") !== sourceHash) throw new Error("已有学习记录备份不一致");
      }
      syncDirectory(this.directory);
    } finally {
      unlinkSync(temp);
      syncDirectory(this.directory);
    }
  }

  initialize(initial: unknown) {
    checkRoot(this.directory);
    const parsed = parseLearningMigrationReceiptState(initial);
    if (!parsed.ok || parsed.value.revision !== 0 || Object.values(parsed.value.entries).some((item) => item.phase !== "planned")
        || this.filename !== join(this.directory, `${parsed.value.projectHash}.json`)) throw new Error("初始迁移回执无效");
    const backup = readPrivateBytes(join(this.directory, `${this.projectHash}-${parsed.value.sourceSnapshotHash}.snapshot`));
    if (createHash("sha256").update(backup).digest("hex") !== parsed.value.sourceSnapshotHash) throw new Error("迁移来源备份未确认");
    const temp = writeTemporary(this.directory, parsed.value);
    try {
      try { linkSync(temp, this.filename); syncDirectory(this.directory); return parsed.value; }
      catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") throw error;
        const existing = this.readBound();
        const same = existing.projectHash === parsed.value.projectHash && existing.sourceSnapshotHash === parsed.value.sourceSnapshotHash
          && Object.keys(existing.entries).length === Object.keys(parsed.value.entries).length
          && Object.entries(parsed.value.entries).every(([id, item]) => existing.entries[id]?.pageContentHash === item.pageContentHash
            && existing.entries[id]?.planningHash === item.planningHash);
        if (!same) throw new Error("已有迁移回执与当前来源不一致");
        syncDirectory(this.directory);
        return existing;
      }
    } finally {
      unlinkSync(temp);
      syncDirectory(this.directory);
    }
  }

  async advance(expectedRevision: number, sourceId: string, phase: LearningMigrationReceiptPhase) {
    return this.advanceMany(expectedRevision, [{ sourceId, phase }]);
  }

  /** Commit a verified set of transitions once; failures leave all unchanged. */
  async advanceMany(expectedRevision: number, updates: ReadonlyArray<{ sourceId: string; phase: LearningMigrationReceiptPhase }>) {
    if (!Array.isArray(updates) || updates.length > 20_000) throw new Error("迁移回执更新数量无效");
    checkRoot(this.directory);
    // Do not steal a stale lock: a paused writer must never overlap a second
    // writer. A crash leaves an explicit needs-review lock for recovery.
    const lock = `${this.filename}.lock`;
    try { mkdirSync(lock, { mode: 0o700 }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "EEXIST") throw new Error("迁移回执被锁定或上次更新中断，需核对");
      throw error;
    }
    const lockIdentity = lstatSync(lock);
    try {
      checkRoot(this.directory);
      let current = this.readBound();
      if (current.revision !== expectedRevision) throw new Error("迁移回执更新失败: revision_conflict");
      let changed = false;
      for (const update of updates) {
        if (!update || typeof update !== "object") throw new Error("迁移回执更新无效");
        const next = advanceLearningMigrationReceiptEntry(current, current.revision, update.sourceId, update.phase);
        if (!next.ok) throw new Error(`迁移回执更新失败: ${next.error}`);
        current = next.value;
        changed ||= next.changed;
      }
      if (!changed) return current;
      const temp = writeTemporary(this.directory, current);
      try { renameSync(temp, this.filename); syncDirectory(this.directory); }
      finally { try { unlinkSync(temp); } catch { /* renamed or our temp */ } }
      return current;
    } finally {
      try {
        const currentLock = lstatSync(lock);
        if (!currentLock.isSymbolicLink() && currentLock.isDirectory()
            && currentLock.dev === lockIdentity.dev && currentLock.ino === lockIdentity.ino) rmdirSync(lock);
      } catch { /* Never remove a lock we cannot prove we own. */ }
    }
  }
}
