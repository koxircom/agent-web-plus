import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assertTrustedPromptParent, promptPrivateStoreName, syncPromptDirectory } from "./prompt-private-root";

const HEX = /^[a-f0-9]{64}$/;
const REQUEST_ID = /^[a-zA-Z0-9-]{16,80}$/;
const STATUSES = new Set(["staged", "pending", "accepted", "unconfirmed", "unknown", "committed", "cancelled", "recalled", "rejected", "handoff"]);
const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
type Item = { dir: string; file: string; sha: string };
type ReceiptRow = Record<string, unknown> & { requestId: string; fingerprint: string; at: number; receipt: { status?: unknown }; legacyUnverified?: true };
const PRIVATE_MARKER = ".prompt-root-v1.json";

function parseReceipt(bytes: Buffer, file: string): ReceiptRow {
  let row: ReceiptRow;
  try { row = JSON.parse(bytes.toString("utf8")); } catch { throw new Error("Prompt receipt is invalid"); }
  if (!row || typeof row !== "object" || Array.isArray(row) || typeof row.requestId !== "string" || !REQUEST_ID.test(row.requestId) || hash(row.requestId) + ".json" !== file ||
      typeof row.fingerprint !== "string" || !HEX.test(row.fingerprint) || typeof row.at !== "number" || !Number.isFinite(row.at) ||
      !row.receipt || typeof row.receipt !== "object" || Array.isArray(row.receipt) || !STATUSES.has(String(row.receipt.status)) ||
      (row.command !== undefined && (!row.command || typeof row.command !== "object" || Array.isArray(row.command))) ||
      (row.legacyUnverified !== undefined && row.legacyUnverified !== true)) {
    throw new Error("Prompt receipt is invalid");
  }
  return row;
}

function canonicalJson(value: unknown): string {
  const normalize = (input: unknown): unknown => Array.isArray(input) ? input.map(normalize)
    : input && typeof input === "object" ? Object.fromEntries(Object.keys(input).sort().map(key => [key, normalize((input as Record<string, unknown>)[key])]))
      : input;
  return JSON.stringify(normalize(value)) ?? "undefined";
}

function errno(error: unknown, code: string): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === code);
}

function openLegacyRoot(path: string): number {
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  const stat = fstatSync(fd);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o700) {
    closeSync(fd); throw new Error("Legacy prompt root is unsafe");
  }
  return fd;
}

function assertMigrationTargetUnpublished(target: string): void {
  try { lstatSync(target); }
  catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return;
    throw error;
  }
  throw new Error("Private prompt destination already exists");
}

function inspectEmptyMigrationLock(path: string): { dev: number; ino: number } {
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const before = fstatSync(fd), named = lstatSync(path);
    if (!before.isDirectory() || before.uid !== process.getuid?.() || (before.mode & 0o777) !== 0o700 || ![1, 2].includes(before.nlink) ||
        named.isSymbolicLink() || named.dev !== before.dev || named.ino !== before.ino || readdirSync(`/proc/self/fd/${fd}`).length !== 0) {
      throw new Error("Prompt migration lock is unsafe or non-empty");
    }
    const after = fstatSync(fd), namedAfter = lstatSync(path);
    if (after.dev !== before.dev || after.ino !== before.ino || after.uid !== before.uid || after.mode !== before.mode || after.nlink !== before.nlink ||
        after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs || namedAfter.dev !== before.dev || namedAfter.ino !== before.ino ||
        readdirSync(`/proc/self/fd/${fd}`).length !== 0) {
      throw new Error("Prompt migration lock changed during recovery");
    }
    return { dev: before.dev, ino: before.ino };
  } finally { closeSync(fd); }
}

/** Explicitly remove only an empty lock after the caller has independently
 * fenced every migration writer and verified that none can resume. The two
 * checks are required because the lock itself has no reliable owner record. */
export function recoverInterruptedPromptMigrationLock(agentDir: string, privateRoot: string, options: { assertOffline: () => void }): void {
  assertTrustedPromptParent(privateRoot);
  const targetName = promptPrivateStoreName(agentDir);
  assertMigrationTargetUnpublished(join(privateRoot, targetName));
  const lockPath = join(privateRoot, `.prompt-migration-${targetName}.lock`);
  const pinned = inspectEmptyMigrationLock(lockPath);
  options.assertOffline();
  options.assertOffline();
  assertMigrationTargetUnpublished(join(privateRoot, targetName));
  const current = inspectEmptyMigrationLock(lockPath);
  if (current.dev !== pinned.dev || current.ino !== pinned.ino) throw new Error("Prompt migration lock changed during recovery");
  assertMigrationTargetUnpublished(join(privateRoot, targetName));
  rmdirSync(lockPath);
  syncPromptDirectory(privateRoot);
}

/** Read from the pinned old directory, not from a replaceable ancestor. */
function snapshot(fd: number, hasPrivateMarker = false): { items: Item[]; digest: string } {
  const root = `/proc/self/fd/${fd}`, items: Item[] = [], names = readdirSync(root).filter(name => !hasPrivateMarker || name !== PRIVATE_MARKER).sort();
  for (const dir of names) {
    if (!HEX.test(dir)) throw new Error("Legacy prompt directory has an unexpected entry");
    const directory = join(root, dir), dstat = lstatSync(directory);
    if (!dstat.isDirectory() || dstat.isSymbolicLink() || dstat.uid !== process.getuid?.() || (dstat.mode & 0o777) !== 0o700) throw new Error("Legacy prompt session directory is unsafe");
    for (const file of readdirSync(directory).sort()) {
      if (!/^[a-f0-9]{64}\.json$/.test(file)) throw new Error("Legacy prompt session contains an unexpected entry");
      const path = join(directory, file), input = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      let bytes: Buffer;
      try {
        const before = fstatSync(input);
        if (!before.isFile() || before.uid !== process.getuid?.() || (before.mode & 0o777) !== 0o600 || before.nlink !== 1 || before.size > 128 * 1024 * 1024) throw new Error("Legacy prompt receipt is unsafe");
        bytes = readFileSync(input);
        const after = fstatSync(input), named = lstatSync(path);
        if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs || named.dev !== before.dev || named.ino !== before.ino) throw new Error("Legacy prompt receipt changed during migration");
      } finally { closeSync(input); }
      parseReceipt(bytes, file);
      items.push({ dir, file, sha: hash(bytes) });
    }
    const after = lstatSync(directory);
    if (after.dev !== dstat.dev || after.ino !== dstat.ino) throw new Error("Legacy prompt session directory changed during migration");
  }
  const digest = hash(names.map(name => `directory:${name}\n`).join("") + items.map(item => `${item.dir}/${item.file}\0${item.sha}\n`).join(""));
  return { items, digest };
}

function assertPinnedDirectory(path: string, pin: { dev: number; ino: number }, label: string): void {
  const now = lstatSync(path);
  if (!now.isDirectory() || now.isSymbolicLink() || now.uid !== process.getuid?.() || (now.mode & 0o777) !== 0o700 || now.dev !== pin.dev || now.ino !== pin.ino) {
    throw new Error(`${label} directory changed during rollback`);
  }
}

function readReceiptFile(path: string, file: string, allowLink = false): { row: ReceiptRow; bytes: Buffer; stat: { dev: number; ino: number; nlink: number } } {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = fstatSync(fd), named = lstatSync(path);
    if (!before.isFile() || before.uid !== process.getuid?.() || (before.mode & 0o777) !== 0o600 || before.nlink !== 1 && (!allowLink || before.nlink !== 2) || before.size > 128 * 1024 * 1024 ||
        named.isSymbolicLink() || named.dev !== before.dev || named.ino !== before.ino) throw new Error("Prompt receipt is unsafe");
    const bytes = readFileSync(fd);
    const after = fstatSync(fd), namedAfter = lstatSync(path);
    if (before.dev !== after.dev || before.ino !== after.ino || before.uid !== after.uid || before.mode !== after.mode || before.nlink !== after.nlink ||
        before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs || namedAfter.dev !== before.dev || namedAfter.ino !== before.ino) {
      throw new Error("Prompt receipt changed during rollback");
    }
    return { row: parseReceipt(bytes, file), bytes, stat: { dev: before.dev, ino: before.ino, nlink: before.nlink } };
  } finally { closeSync(fd); }
}

function readPrivateMarker(rootFd: number, targetName: string): string {
  const path = `/proc/self/fd/${rootFd}/${PRIVATE_MARKER}`, fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = fstatSync(fd), named = lstatSync(path);
    if (!before.isFile() || before.uid !== process.getuid?.() || (before.mode & 0o777) !== 0o600 || before.nlink !== 1 || before.size > 4096 ||
        named.isSymbolicLink() || named.dev !== before.dev || named.ino !== before.ino) throw new Error("Private prompt marker is unsafe");
    const bytes = readFileSync(fd);
    const after = fstatSync(fd), namedAfter = lstatSync(path);
    if (after.dev !== before.dev || after.ino !== before.ino || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs ||
        namedAfter.dev !== before.dev || namedAfter.ino !== before.ino) throw new Error("Private prompt marker changed during rollback");
    let marker: { version?: unknown; agentKey?: unknown; origin?: unknown; sourceDigest?: unknown; count?: unknown };
    try { marker = JSON.parse(bytes.toString("utf8")); } catch { throw new Error("Private prompt marker is invalid"); }
    if (!marker || typeof marker !== "object" || Array.isArray(marker) || marker.version !== 1 || marker.agentKey !== targetName || marker.origin !== "migrated" || typeof marker.sourceDigest !== "string" || !HEX.test(marker.sourceDigest) ||
        typeof marker.count !== "number" || !Number.isInteger(marker.count) || marker.count < 0) throw new Error("Private prompt marker is invalid");
    return hash(bytes);
  } finally { closeSync(fd); }
}

function openLegacySession(rootFd: number, rootPath: string, rootPin: { dev: number; ino: number }, dir: string, create: boolean, assertOffline?: () => void): number | null {
  const path = `/proc/self/fd/${rootFd}/${dir}`;
  if (create) {
    try { lstatSync(path); }
    catch (error) {
      if (!errno(error, "ENOENT")) throw error;
      assertOffline?.();
      assertPinnedDirectory(rootPath, rootPin, "Legacy prompt root");
      try { mkdirSync(path, { mode: 0o700 }); fsyncSync(rootFd); }
      catch (mkdirError) { if (!errno(mkdirError, "EEXIST")) throw mkdirError; }
    }
  }
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW); }
  catch (error) { if (!create && errno(error, "ENOENT")) return null; throw error; }
  try {
    const stat = fstatSync(fd), named = lstatSync(path);
    if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o700 || named.isSymbolicLink() || named.dev !== stat.dev || named.ino !== stat.ino) {
      throw new Error("Legacy prompt session directory is unsafe");
    }
    assertPinnedDirectory(rootPath, rootPin, "Legacy prompt root");
    return fd;
  } catch (error) { closeSync(fd); throw error; }
}

function sourcePath(rootFd: number, dir: string, file: string): string {
  return `/proc/self/fd/${rootFd}/${dir}/${file}`;
}

function expectedSourceRow(row: ReceiptRow): ReceiptRow {
  if (row.legacyUnverified !== true) return row;
  const source = { ...row };
  delete source.legacyUnverified;
  return source;
}

function rollbackTempName(file: string): string { return `.rollback-${file}.${randomUUID()}.tmp`; }

function matchingRollbackTemps(sessionFd: number, file: string): string[] {
  const prefix = `.rollback-${file}.`, suffix = ".tmp";
  return readdirSync(`/proc/self/fd/${sessionFd}`).filter(name => name.startsWith(prefix) && name.endsWith(suffix) && /^[a-f0-9-]{36}$/.test(name.slice(prefix.length, -suffix.length)));
}

/** Only remove our reserved temp names after the corresponding private receipt
 * has been durably published in the legacy tree. Partial temp bytes left by a
 * killed writer are then redundant; other files are never touched. */
function cleanupRollbackTemps(sessionFd: number, file: string, assertOffline: () => void): void {
  for (const name of matchingRollbackTemps(sessionFd, file)) {
    assertOffline();
    const path = `/proc/self/fd/${sessionFd}/${name}`;
    let fd: number;
    try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW); }
    catch (error) { if (errno(error, "ENOENT")) continue; throw error; }
    try {
      const stat = fstatSync(fd), named = lstatSync(path);
      if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o600 || stat.nlink !== 1 ||
          named.isSymbolicLink() || named.dev !== stat.dev || named.ino !== stat.ino) throw new Error("Rollback temporary receipt is unsafe");
      unlinkSync(path);
      fsyncSync(sessionFd);
    } finally { closeSync(fd); }
  }
}

function repairLinkedTemp(sessionFd: number, file: string, record: { row: ReceiptRow; bytes: Buffer; stat: { dev: number; ino: number; nlink: number } }, repair = true): void {
  if (record.stat.nlink !== 2) return;
  const candidates = matchingRollbackTemps(sessionFd, file), linked: string[] = [];
  for (const name of candidates) {
    const path = `/proc/self/fd/${sessionFd}/${name}`;
    let temp: ReturnType<typeof readReceiptFile>;
    try { temp = readReceiptFile(path, file, true); }
    catch (error) { if (errno(error, "ENOENT")) continue; throw error; }
    if (temp.stat.dev === record.stat.dev && temp.stat.ino === record.stat.ino && temp.stat.nlink === 2 && canonicalJson(temp.row) === canonicalJson(record.row) && temp.bytes.equals(record.bytes)) linked.push(name);
  }
  if (linked.length !== 1) throw new Error("Published legacy prompt receipt has an unverified hard link");
  if (!repair) return;
  const path = `/proc/self/fd/${sessionFd}/${linked[0]}`, named = lstatSync(path);
  if (named.dev !== record.stat.dev || named.ino !== record.stat.ino || !named.isFile() || named.isSymbolicLink()) throw new Error("Rollback temporary link changed");
  unlinkSync(path);
  fsyncSync(sessionFd);
}

function confirmLegacyReceipt(sessionFd: number, file: string, expected: ReceiptRow): boolean {
  const path = `/proc/self/fd/${sessionFd}/${file}`;
  let existing: ReturnType<typeof readReceiptFile>;
  try { existing = readReceiptFile(path, file, true); }
  catch (error) { if (errno(error, "ENOENT")) return false; throw error; }
  if (canonicalJson(existing.row) !== canonicalJson(expected)) throw new Error("Legacy prompt receipt conflicts with private receipt");
  repairLinkedTemp(sessionFd, file, existing);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o600 || stat.nlink !== 1) throw new Error("Legacy prompt receipt is unsafe");
    fsyncSync(fd);
  } finally { closeSync(fd); }
  fsyncSync(sessionFd);
  return true;
}

/** A same-directory hard link publishes atomically without replacing an
 * existing receipt. A crash before link leaves an ignored temp; a crash just
 * after link leaves a verifiable twin that retry removes before fsyncing. */
function publishLegacyReceipt(sessionFd: number, file: string, bytes: Buffer, row: ReceiptRow, assertOffline: () => void): boolean {
  if (confirmLegacyReceipt(sessionFd, file, row)) return false;
  const dir = `/proc/self/fd/${sessionFd}`, tempName = rollbackTempName(file), temp = `${dir}/${tempName}`;
  let tempPin: { dev: number; ino: number } | null = null;
  let published = false;
  try {
    assertOffline();
    const fd = openSync(temp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o600 || stat.nlink !== 1) throw new Error("Rollback temporary receipt is unsafe");
      tempPin = { dev: stat.dev, ino: stat.ino };
      writeFileSync(fd, bytes); fsyncSync(fd);
    } finally { closeSync(fd); }
    assertOffline();
    try { linkSync(temp, `${dir}/${file}`); published = true; }
    catch (error) { if (!errno(error, "EEXIST")) throw error; }
    if (!confirmLegacyReceipt(sessionFd, file, row)) throw new Error("Rollback receipt publication was not visible");
    return published;
  } finally {
    if (tempPin) {
      try {
        const named = lstatSync(temp);
        if (named.dev !== tempPin.dev || named.ino !== tempPin.ino || !named.isFile() || named.isSymbolicLink()) throw new Error("Rollback temporary receipt changed");
        unlinkSync(temp);
        fsyncSync(sessionFd);
      } catch (error) { if (!errno(error, "ENOENT")) throw error; }
    }
  }
}

function inspectRollbackItem(privateFd: number, privateStorePath: string, privatePin: { dev: number; ino: number }, legacyFd: number, legacyPath: string, legacyPin: { dev: number; ino: number }, item: Item, action: "plan" | "publish", assertOffline?: () => void): boolean {
  assertPrivateStorePath(privateStorePath, privatePin);
  const privatePath = sourcePath(privateFd, item.dir, item.file), privateFile = readReceiptFile(privatePath, item.file);
  if (hash(privateFile.bytes) !== item.sha) throw new Error("Private prompt receipt changed during rollback");
  const sessionFd = openLegacySession(legacyFd, legacyPath, legacyPin, item.dir, action === "publish" && !privateFile.row.legacyUnverified, assertOffline);
  if (!sessionFd) {
    if (privateFile.row.legacyUnverified) throw new Error("Original legacy prompt receipt is missing");
    return true;
  }
  try {
    const target = `/proc/self/fd/${sessionFd}/${item.file}`;
    let existing: ReturnType<typeof readReceiptFile> | null = null;
    try { existing = readReceiptFile(target, item.file, !privateFile.row.legacyUnverified); }
    catch (error) { if (!errno(error, "ENOENT")) throw error; }
    if (privateFile.row.legacyUnverified) {
      if (!existing || existing.row.legacyUnverified || canonicalJson(existing.row) !== canonicalJson(expectedSourceRow(privateFile.row))) {
        throw new Error("Original legacy prompt receipt conflicts with private receipt");
      }
      return false;
    }
    if (action === "plan") {
      if (!existing) return true;
      if (canonicalJson(existing.row) !== canonicalJson(privateFile.row)) throw new Error("Legacy prompt receipt conflicts with private receipt");
      if (existing.stat.nlink === 2) repairLinkedTemp(sessionFd, item.file, existing, false);
      return false;
    }
    assertOffline?.();
    assertPrivateStorePath(privateStorePath, privatePin);
    assertPinnedDirectory(legacyPath, legacyPin, "Legacy prompt root");
    assertPinnedDirectory(`/proc/self/fd/${legacyFd}/${item.dir}`, fstatSync(sessionFd), "Legacy prompt session");
    const checkOffline = () => {
      assertOffline!();
      assertPrivateStorePath(privateStorePath, privatePin);
      assertPinnedDirectory(legacyPath, legacyPin, "Legacy prompt root");
      assertPinnedDirectory(`/proc/self/fd/${legacyFd}/${item.dir}`, fstatSync(sessionFd), "Legacy prompt session");
    };
    const published = publishLegacyReceipt(sessionFd, item.file, privateFile.bytes, privateFile.row, checkOffline);
    cleanupRollbackTemps(sessionFd, item.file, checkOffline);
    return published;
  } finally { closeSync(sessionFd); }
}

function assertPrivateStorePath(target: string, pin: { dev: number; ino: number }): void {
  assertPinnedDirectory(target, pin, "Private prompt store");
}

/** A legacy-only receipt means an old writer ran after migration or the old
 * tree was modified. Do not switch back while that state is unaccounted for. */
function assertNoUnexpectedLegacyReceipts(legacyFd: number, allowedItems: Item[]): void {
  const root = `/proc/self/fd/${legacyFd}`;
  const allowed = new Set(allowedItems.map(item => `${item.dir}/${item.file}`));
  for (const dir of readdirSync(root)) {
    if (!HEX.test(dir)) throw new Error("Legacy prompt directory has an unexpected entry");
    const path = join(root, dir), stat = lstatSync(path);
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o700) throw new Error("Legacy prompt session directory is unsafe");
    for (const file of readdirSync(path)) {
      if (/^[a-f0-9]{64}\.json$/.test(file)) {
        if (!allowed.has(`${dir}/${file}`)) throw new Error("Legacy prompt contains an unexpected receipt");
        continue;
      }
      const temp = /^\.rollback-([a-f0-9]{64}\.json)\.([a-f0-9-]{36})\.tmp$/.exec(file);
      if (!temp || !allowed.has(`${dir}/${temp[1]}`)) throw new Error("Legacy prompt session contains an unexpected entry");
      const entry = lstatSync(join(path, file));
      if (!entry.isFile() || entry.isSymbolicLink() || entry.uid !== process.getuid?.() || (entry.mode & 0o777) !== 0o600 || ![1, 2].includes(entry.nlink)) throw new Error("Rollback temporary receipt is unsafe");
    }
  }
}

/** Copy only post-migration receipts back to the legacy store. The caller
 * must fence every old-runtime writer before each offline check succeeds. */
export function rollbackPrivatePromptReceipts(agentDir: string, privateRoot: string, options: { dryRun: boolean; assertOffline?: () => void }) {
  assertTrustedPromptParent(privateRoot);
  const targetName = promptPrivateStoreName(agentDir), privateStore = join(privateRoot, targetName), legacy = join(agentDir, "state", "prompt-deliveries-v1");
  const privateFd = openLegacyRoot(privateStore), privatePin = fstatSync(privateFd);
  let legacyFd: number | null = null;
  try {
    legacyFd = openLegacyRoot(legacy);
    const legacyPin = fstatSync(legacyFd);
    assertPrivateStorePath(privateStore, privatePin);
    assertPinnedDirectory(legacy, legacyPin, "Legacy prompt root");
    const markerDigest = readPrivateMarker(privateFd, targetName);
    const original = snapshot(privateFd, true);
    if (!options.dryRun && !options.assertOffline) throw new Error("Offline prompt rollback proof is required");
    const assertOffline = () => {
      options.assertOffline!();
      assertTrustedPromptParent(privateRoot);
      assertPrivateStorePath(privateStore, privatePin);
      assertPinnedDirectory(legacy, legacyPin, "Legacy prompt root");
    };
    if (!options.dryRun) assertOffline();
    assertNoUnexpectedLegacyReceipts(legacyFd, original.items);

    let planned = 0;
    for (const item of original.items) {
      if (inspectRollbackItem(privateFd, privateStore, privatePin, legacyFd, legacy, legacyPin, item, "plan")) planned++;
    }
    assertPrivateStorePath(privateStore, privatePin);
    assertTrustedPromptParent(privateRoot);
    assertPinnedDirectory(legacy, legacyPin, "Legacy prompt root");
    if (readPrivateMarker(privateFd, targetName) !== markerDigest) throw new Error("Private prompt marker changed during rollback");
    if (snapshot(privateFd, true).digest !== original.digest) throw new Error("Private prompt source changed during rollback");
    assertNoUnexpectedLegacyReceipts(legacyFd, original.items);
    if (options.dryRun) return { newReceipts: planned, dryRun: true };

    assertOffline();
    let published = 0;
    for (const item of original.items) {
      if (inspectRollbackItem(privateFd, privateStore, privatePin, legacyFd, legacy, legacyPin, item, "publish", assertOffline)) published++;
    }
    assertOffline();
    if (readPrivateMarker(privateFd, targetName) !== markerDigest) throw new Error("Private prompt marker changed during rollback");
    if (snapshot(privateFd, true).digest !== original.digest) throw new Error("Private prompt source changed during rollback");
    assertNoUnexpectedLegacyReceipts(legacyFd, original.items);
    return { newReceipts: published, dryRun: false };
  } finally {
    if (legacyFd !== null) closeSync(legacyFd);
    closeSync(privateFd);
  }
}

/** Offline only. The caller must independently stop all writers and provide a
 * check that fails if the stopped owner resumes; no source file is changed. */
export function migrateLegacyPromptReceipts(agentDir: string, privateRoot: string, options: { dryRun: boolean; assertOffline?: () => void }) {
  assertTrustedPromptParent(privateRoot);
  const targetName = promptPrivateStoreName(agentDir), target = join(privateRoot, targetName), legacy = join(agentDir, "state", "prompt-deliveries-v1");
  if (existsSync(target)) throw new Error("Private prompt destination already exists");
  const fd = openLegacyRoot(legacy), pinned = fstatSync(fd);
  let lock: string | null = null;
  try {
    if (!options.dryRun) {
      if (!options.assertOffline) throw new Error("Offline prompt migration proof is required");
      options.assertOffline();
      const nextLock = join(privateRoot, `.prompt-migration-${targetName}.lock`);
      mkdirSync(nextLock, { mode: 0o700 });
      lock = nextLock;
      syncPromptDirectory(privateRoot);
    }
    const source = snapshot(fd);
    if (options.dryRun) {
      const current = lstatSync(legacy);
      if (current.isSymbolicLink() || current.dev !== pinned.dev || current.ino !== pinned.ino || snapshot(fd).digest !== source.digest) throw new Error("Legacy prompt source changed during migration");
      return { count: source.items.length, sourceDigest: source.digest, dryRun: true };
    }
    const stage = mkdtempSync(join(privateRoot, `.prompt-migration-${randomUUID()}-`));
    const directories = new Set<string>();
    for (const item of source.items) {
      const dir = join(stage, item.dir);
      if (!directories.has(dir)) { mkdirSync(dir, { mode: 0o700 }); directories.add(dir); }
      const original = openSync(`/proc/self/fd/${fd}/${item.dir}/${item.file}`, constants.O_RDONLY | constants.O_NOFOLLOW);
      let bytes: Buffer;
      try {
        const stat = fstatSync(original);
        if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o600 || stat.nlink !== 1 || stat.size > 128 * 1024 * 1024) throw new Error("Legacy prompt receipt is unsafe");
        bytes = readFileSync(original);
      } finally { closeSync(original); }
      if (hash(bytes) !== item.sha) throw new Error("Legacy prompt source changed during migration");
      const file = openSync(join(dir, item.file), constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
      try { writeFileSync(file, JSON.stringify({ ...JSON.parse(bytes.toString("utf8")), legacyUnverified: true })); fsyncSync(file); }
      finally { closeSync(file); }
    }
    for (const dir of directories) syncPromptDirectory(dir);
    const marker = openSync(join(stage, ".prompt-root-v1.json"), constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
    try { writeFileSync(marker, JSON.stringify({ version: 1, agentKey: targetName, origin: "migrated", sourceDigest: source.digest, count: source.items.length })); fsyncSync(marker); }
    finally { closeSync(marker); }
    syncPromptDirectory(stage);
    options.assertOffline!();
    const current = lstatSync(legacy);
    if (current.isSymbolicLink() || current.dev !== pinned.dev || current.ino !== pinned.ino || snapshot(fd).digest !== source.digest) throw new Error("Legacy prompt source changed during migration");
    if (existsSync(target)) throw new Error("Private prompt destination already exists");
    renameSync(stage, target);
    syncPromptDirectory(privateRoot);
    return { count: source.items.length, sourceDigest: source.digest, dryRun: false };
  } finally {
    closeSync(fd);
    if (lock) { rmdirSync(lock); syncPromptDirectory(privateRoot); }
  }
}
