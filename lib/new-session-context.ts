export function newSessionCwdOf(
  cwd: string | null,
  missingCwd: string | null,
  projectRoot: string | null | undefined,
): string | null {
  return cwd !== null && cwd === missingCwd && projectRoot ? projectRoot : cwd;
}
