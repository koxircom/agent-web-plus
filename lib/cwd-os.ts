/** Pure cross-OS workspace path helpers (safe in both browser and Node). */

const WINDOWS_DRIVE_RE = /^[A-Za-z]:[\\/]/;
const REMOTE_SSH_BINARY_RE = /(?:^|[\\/])agy-win-ssh$|-ssh$/i;

export function isWindowsDrivePath(cwd: string | null | undefined): boolean {
  return typeof cwd === "string" && WINDOWS_DRIVE_RE.test(cwd.trim());
}

export function isPosixAbsolutePath(cwd: string | null | undefined): boolean {
  return typeof cwd === "string" && cwd.trim().startsWith("/");
}

export function isRemoteAcpBinaryPath(binaryPath: string | null | undefined): boolean {
  return typeof binaryPath === "string" && REMOTE_SSH_BINARY_RE.test(binaryPath.trim());
}

export function isRemoteAcpSettings(settings: { remote?: boolean; binaryPath?: string } | null | undefined): boolean {
  if (!settings) return false;
  return Boolean(settings.remote) || isRemoteAcpBinaryPath(settings.binaryPath);
}

/** True when a path belongs to the current server OS (rejects Windows paths on POSIX so path.resolve never creates /app/D:\...). */
export function isCwdCompatibleWithLocalServer(
  cwd: string | null | undefined,
  platform: string = typeof process !== "undefined" ? process.platform : "linux",
): boolean {
  if (!cwd || !cwd.trim()) return false;
  if (platform !== "win32" && isWindowsDrivePath(cwd)) return false;
  return true;
}

export function isCwdCompatibleWithEngine(
  cwd: string | null | undefined,
  engine: "pi" | "codex" | "acp",
  options: { remoteAcp?: boolean; platform?: string } = {},
): boolean {
  if (!cwd || !cwd.trim()) return false;
  const trimmed = cwd.trim();
  if (engine === "codex") return true;
  if (engine === "acp" && options.remoteAcp) return true;
  const platform = options.platform ?? (typeof process !== "undefined" ? process.platform : "linux");
  if (platform !== "win32" && isWindowsDrivePath(trimmed)) return false;
  return true;
}
