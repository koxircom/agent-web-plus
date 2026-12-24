import { useCallback, useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { FILE_MANAGER_ERROR_KEYS, type FileManagerAvailability } from "./SessionSidebarPrimitives";

export function useSessionSidebarFileManager(options: {
  selectedCwd: string | null;
  selectedCwdProp?: string | null;
  initialFileManager?: FileManagerAvailability | null;
}) {
  const { selectedCwd, selectedCwdProp, initialFileManager = null } = options;
  const { t } = useI18n();
  const [fileManager, setFileManager] = useState<FileManagerAvailability | null>(initialFileManager);
  const [fileManagerError, setFileManagerError] = useState<string | null>(null);

  useEffect(() => {
    if (initialFileManager) return;
    let cancelled = false;
    fetch("/api/open-in-explorer", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() as Promise<FileManagerAvailability> : null))
      .then((data) => { if (!cancelled && data) setFileManager(data); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [initialFileManager]);

  useEffect(() => {
    setFileManagerError(null);
  }, [selectedCwd, selectedCwdProp]);

  const openInFileManager = useCallback(async () => {
    const dir = selectedCwd ?? selectedCwdProp;
    if (!dir) return;
    try {
      const res = await fetch("/api/open-in-explorer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: dir }),
      });
      if (res.ok) {
        setFileManagerError(null);
        return;
      }
      const data = await res.json().catch(() => ({})) as { error?: string };
      setFileManagerError(data.error ?? `HTTP ${res.status}`);
    } catch (error) {
      setFileManagerError(error instanceof Error ? error.message : String(error));
    }
  }, [selectedCwd, selectedCwdProp]);

  const fileManagerLabel = t(
    fileManager?.platform === "darwin"
      ? "sidebar.openInFinder"
      : fileManager?.platform === "win32"
        ? "sidebar.openInExplorer"
        : "sidebar.openInFileManager",
  );
  const fileManagerRevealLabel = t(
    fileManager?.platform === "darwin"
      ? "sidebar.showInFinder"
      : fileManager?.platform === "win32"
        ? "sidebar.showInExplorer"
        : "sidebar.showInFileManager",
  );

  const revealInFileManager = useCallback(async (targetPath: string): Promise<string | null> => {
    try {
      const res = await fetch("/api/open-in-explorer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reveal: targetPath }),
      });
      if (res.ok) return null;
      const data = await res.json().catch(() => ({})) as { error?: string };
      return t(FILE_MANAGER_ERROR_KEYS[data.error ?? ""] ?? (data.error ?? `HTTP ${res.status}`));
    } catch {
      return t("i18n.networkError");
    }
  }, [t]);

  const fileManagerUnavailable = fileManager?.supported === false;
  const fileManagerErrorMessage = fileManagerError
    ? t(FILE_MANAGER_ERROR_KEYS[fileManagerError] ?? fileManagerError)
    : null;

  return {
    fileManager,
    fileManagerError,
    setFileManagerError,
    openInFileManager,
    fileManagerLabel,
    fileManagerRevealLabel,
    revealInFileManager,
    fileManagerUnavailable,
    fileManagerErrorMessage,
  };
}
