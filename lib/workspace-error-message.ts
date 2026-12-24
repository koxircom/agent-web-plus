/**
 * 将工作区接口返回的英文权限或路径校验错误规范化为简洁中文提示。
 */
export function formatWorkspaceConfigError(error: unknown): string {
  const raw = (error instanceof Error ? error.message : String(error ?? "")).replace(/^Error:\s*/, "").trim();
  if (!raw) return "操作失败，请稍后重试";
  if (raw === "Access denied") return "当前工作目录无访问权限";
  if (raw === "Valid cwd required") return "当前工作目录无效或不存在";
  const missingDir = raw.match(/^Directory does not exist:\s*(.+)$/);
  if (missingDir) return `工作目录不存在：${missingDir[1]}`;
  return raw;
}
