import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, parse, resolve } from "node:path";
import lockfile from "proper-lockfile";

const MAX_LEGACY_BYTES = 512 * 1024;
export interface LegacyLearningSnapshot {
  project: string;
  sourcePath: string;
  sha256: string;
  /** Sensitive source bytes; do not log or include in diagnostics. */
  bytes: Buffer;
}

/**
 * Capture one legacy project under the same projects-directory lock used by
 * learning-store writers. The returned fingerprint is evidence of this read,
 * not authority to publish after the lock is released. Migration must recheck
 * it inside its own guarded commit and keep uncertain pages non-recallable.
 */
export async function captureLegacyLearningSnapshot(cwd: string, agentDir: string): Promise<LegacyLearningSnapshot | null> {
  if (!isAbsolute(cwd) || !isAbsolute(agentDir)) throw new Error("项目与学习存储必须使用绝对路径");
  const project = realpathSync(resolve(cwd));
  const agent = resolve(agentDir);
  // The agent directory itself can be writable by the desktop user. Pin it,
  // then open the root-owned learning directories relative to descriptors so
  // replacing an ancestor cannot redirect the source read or lock.
  let ancestor = dirname(agent);
  while (true) {
    const stat = lstatSync(ancestor);
    if (stat.isSymbolicLink() || !stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o022)) throw new Error("学习存储父目录不安全");
    if (ancestor === parse(ancestor).root) break;
    ancestor = dirname(ancestor);
  }
  const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY | (constants.O_NOFOLLOW || 0);
  const fds: number[] = [];
  const openDirectory = (path: string, trusted: boolean) => {
    const fd = openSync(path, directoryFlags); fds.push(fd);
    const stat = fstatSync(fd);
    if (!stat.isDirectory() || (trusted && (stat.uid !== process.getuid?.() || (stat.mode & 0o022)))) throw new Error("学习存储目录不安全");
    return fd;
  };
  const sameDirectory = (path: string, fd: number) => {
    const entry = lstatSync(path), actual = fstatSync(fd);
    return !entry.isSymbolicLink() && entry.isDirectory() && entry.dev === actual.dev && entry.ino === actual.ino;
  };
  try {
  const agentFd = openDirectory(agent, false);
  const learningPath = join(`/proc/self/fd/${agentFd}`, "learning");
  let learningFd: number;
  try { learningFd = openDirectory(learningPath, true); }
  catch (error) { if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return null; throw error; }
  const projects = join(`/proc/self/fd/${learningFd}`, "projects");
  let projectsFd: number;
  try { projectsFd = openDirectory(projects, true); }
  catch (error) { if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return null; throw error; }
  const sourceName = createHash("sha256").update(project).digest("hex") + ".json";
  const sourcePath = join(agent, "learning", "projects", sourceName);
  const anchoredSource = join(`/proc/self/fd/${projectsFd}`, sourceName);
  let compromised = false;
  const release = await lockfile.lock(projects, { realpath: false, onCompromised: () => { compromised = true; } });
  try {
    if (!sameDirectory(agent, agentFd) || !sameDirectory(learningPath, learningFd) || !sameDirectory(projects, projectsFd)) throw new Error("学习存储目录发生变化");
    let fd: number;
    try { fd = openSync(anchoredSource, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0)); }
    catch (error) { if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return null; throw error; }
    try {
      const before = fstatSync(fd);
      if (!before.isFile() || before.size > MAX_LEGACY_BYTES) throw new Error("学习记录不是可读取的常规文件或超出大小限制");
      const buffer = Buffer.alloc(MAX_LEGACY_BYTES + 1);
      let length = 0;
      while (length < buffer.length) {
        const count = readSync(fd, buffer, length, buffer.length - length, null);
        if (count === 0) break;
        length += count;
      }
      const bytes = buffer.subarray(0, length);
      const after = fstatSync(fd);
      const pathState = lstatSync(anchoredSource);
      if (compromised || bytes.length > MAX_LEGACY_BYTES || pathState.isSymbolicLink()
          || !sameDirectory(agent, agentFd) || !sameDirectory(learningPath, learningFd) || !sameDirectory(projects, projectsFd)
          || before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size
          || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs
          || after.dev !== pathState.dev || after.ino !== pathState.ino
          || after.size !== pathState.size || after.mtimeMs !== pathState.mtimeMs || after.ctimeMs !== pathState.ctimeMs) {
        throw new Error("读取学习记录期间来源发生变化，请重试");
      }
      return { project, sourcePath, sha256: createHash("sha256").update(bytes).digest("hex"), bytes };
    } finally { closeSync(fd); }
  } finally { await release(); }
  } finally { for (const fd of fds.reverse()) closeSync(fd); }
}
