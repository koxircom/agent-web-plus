export interface AcpCliInstallProgress {
  state: "starting" | "downloading" | "verifying" | "extracting" | "completed" | "error";
  receivedBytes: number;
  totalBytes: number | null;
  percent: number | null;
  speedBytesPerSec: number | null;
  attempt: number;
  message: string;
  startedAt: number;
  updatedAt: number;
  error?: string | null;
}

export interface AcpCliReleaseStatus {
  installed: boolean;
  binaryPath: string;
  installedVersion: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  releaseUrl: string;
  platformSupported: boolean;
  platform: string | null;
  canManage?: boolean;
  alreadyLatest?: boolean;
  updateError?: string;
  installProgress?: AcpCliInstallProgress | null;
}

export function formatAcpTransferSizePair(receivedBytes: number, totalBytes: number | null): string {
  const fmtMb = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)}`;
  if (totalBytes && totalBytes > 0) {
    if (totalBytes < 1024 * 1024) {
      return `${Math.round(receivedBytes / 1024)}/${Math.max(1, Math.round(totalBytes / 1024))} KB`;
    }
    return `${fmtMb(receivedBytes)}/${fmtMb(totalBytes)} MB`;
  }
  if (receivedBytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(receivedBytes / 1024))} KB`;
  }
  return `${fmtMb(receivedBytes)} MB`;
}

export function formatAcpTransferSpeed(bytesPerSec: number | null | undefined): string {
  if (!bytesPerSec || bytesPerSec <= 0) return "";
  if (bytesPerSec >= 1024 * 1024) {
    return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
  }
  return `${Math.max(1, Math.round(bytesPerSec / 1024))} KB/s`;
}

export function formatAcpTransferEta(
  receivedBytes: number,
  totalBytes: number | null,
  bytesPerSec: number | null | undefined,
): string {
  if (!totalBytes || totalBytes <= receivedBytes || !bytesPerSec || bytesPerSec <= 0) return "";
  const remainSec = Math.max(1, Math.round((totalBytes - receivedBytes) / bytesPerSec));
  if (remainSec < 60) return `约${remainSec}秒`;
  return `约${Math.ceil(remainSec / 60)}分钟`;
}

export function formatAcpCompactProgressLabel(progress: AcpCliInstallProgress | null | undefined): string {
  if (!progress) return "安装中…";
  if (progress.state === "verifying") {
    return progress.totalBytes && progress.totalBytes > 0
      ? `校验中… (${formatAcpTransferSizePair(progress.receivedBytes || progress.totalBytes, progress.totalBytes)})`
      : "校验中…";
  }
  if (progress.state === "extracting") return "解压中…";
  if (progress.receivedBytes > 0 || (progress.totalBytes && progress.totalBytes > 0 && progress.percent !== null)) {
    const pct = progress.percent !== null ? `下载 ${progress.percent}%` : "下载中";
    const sizePair = formatAcpTransferSizePair(progress.receivedBytes, progress.totalBytes);
    const speed = formatAcpTransferSpeed(progress.speedBytesPerSec);
    const resumeTag = progress.attempt > 1 ? `续传#${progress.attempt}` : "";
    return [pct, sizePair, speed, resumeTag].filter(Boolean).join(" · ");
  }
  if (progress.totalBytes && progress.totalBytes > 0) {
    return `准备下载 (${formatAcpTransferSizePair(progress.totalBytes, null)})…`;
  }
  return "连接下载源…";
}
