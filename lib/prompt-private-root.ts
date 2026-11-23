import { createHash } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, statfsSync, writeFileSync } from "node:fs";
import { isAbsolute, join, parse, resolve } from "node:path";

const EXT4_FS = 0xef53;
const BTRFS_FS = 0x9123683e;
const MARKER = ".prompt-root-v1.json";

export function promptPrivateStoreName(agentDir: string): string {
  return "pi-web-prompt-deliveries-v1-" + createHash("sha256").update(realpathSync(agentDir)).digest("hex").slice(0, 24);
}

export function syncPromptDirectory(path: string): void {
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

export function assertTrustedPromptParent(path: string): void {
  if (process.platform !== "linux" || !isAbsolute(path) || path === "/" || resolve(path) !== path) throw new Error("Unsafe private prompt path");
  let current = parse(path).root;
  for (const part of path.slice(current.length).split("/")) {
    if (!part) continue;
    current = join(current, part);
    const stat = lstatSync(current);
    if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o022) || (stat.uid !== 0 && stat.uid !== process.getuid?.())) {
      throw new Error("Unsafe private prompt path");
    }
  }
  const stat = lstatSync(path);
  if ((stat.mode & 0o777) !== 0o700 || stat.uid !== process.getuid?.()) throw new Error("Unsafe private prompt root");
  const type = statfsSync(path).type;
  if (type !== EXT4_FS && type !== BTRFS_FS) throw new Error("Private prompt root requires a persistent local filesystem");
}

/** The protected root is bound to an exact agent directory and pinned for this
 * process. Legacy data requires an explicit offline migration first. */
export function openPrivatePromptRoot(agentDir: string, privateRoot: string): { path: string; check(): void } {
  assertTrustedPromptParent(privateRoot);
  const name = promptPrivateStoreName(agentDir), target = join(privateRoot, name);
  const legacy = join(agentDir, "state", "prompt-deliveries-v1");
  if (!existsSync(target)) {
    if (existsSync(legacy)) throw new Error("Prompt receipt migration required before enabling private storage");
    try { mkdirSync(target, { mode: 0o700 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    const marker = join(target, MARKER);
    const fd = openSync(marker, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
    try { writeFileSync(fd, JSON.stringify({ version: 1, agentKey: name, origin: "empty" })); fsyncSync(fd); }
    finally { closeSync(fd); }
    syncPromptDirectory(target); syncPromptDirectory(privateRoot);
  }
  const initial = lstatSync(target);
  if (!initial.isDirectory() || initial.isSymbolicLink() || (initial.mode & 0o777) !== 0o700 || initial.uid !== process.getuid?.()) throw new Error("Unsafe private prompt store");
  const markerFd = openSync(join(target, MARKER), constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(markerFd);
    if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o600 || stat.nlink !== 1) throw new Error("Unsafe private prompt marker");
    const marker = JSON.parse(readFileSync(markerFd, "utf8")) as { version?: unknown; agentKey?: unknown; origin?: unknown };
    if (marker.version !== 1 || marker.agentKey !== name || !["empty", "migrated"].includes(String(marker.origin))) throw new Error("Invalid private prompt marker");
    if (marker.origin === "empty" && existsSync(legacy)) throw new Error("Prompt receipt migration required before enabling private storage");
  } finally { closeSync(markerFd); }
  return {
    path: target,
    check() {
      assertTrustedPromptParent(privateRoot);
      const now = lstatSync(target);
      if (!now.isDirectory() || now.isSymbolicLink() || now.dev !== initial.dev || now.ino !== initial.ino || (now.mode & 0o777) !== 0o700 || now.uid !== process.getuid?.()) {
        throw new Error("Private prompt store was replaced");
      }
    },
  };
}
