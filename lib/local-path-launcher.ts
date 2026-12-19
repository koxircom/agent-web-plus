import { isEnhancementPluginEnabled } from "./enhancement-chat-bridge.ts";

export const LOCAL_PATH_PREFERENCES_EVENT = "pi:local-path-preferences-change";

/** Preserve the legacy launcher's accepted path forms without treating prose as a path. */
export function extractLocalLauncherPath(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim().replace(/^[`"']+|[`"']+$/g, "").trim();
  if (!text || text.includes("\n") || text.length > 260) return null;
  if (/^file:\/\/\/[a-zA-Z]:/i.test(text)) {
    let path = text.replace(/^file:\/\/\//i, "");
    try { path = decodeURIComponent(path); } catch { /* retain literal input */ }
    return path.replace(/\//g, "\\");
  }
  if (/^file:\/\/\/(workspace|root|home|srv|volume\d+|tmp|var|opt|etc)\//i.test(text)) {
    let path = text.replace(/^file:\/\//i, "");
    try { path = decodeURIComponent(path); } catch { /* retain literal input */ }
    return path;
  }
  if (/^\/(workspace|root|home|srv|volume\d+|tmp|var|opt|etc)\//i.test(text)) return text;
  if (/^[a-zA-Z]:[\\/]/.test(text) || /^(\\\\|\/\/)[^\\/]+[\\/][^\\/]+/.test(text)) return text.replace(/\//g, "\\");
  return null;
}

/** Keep the existing Windows-to-workspace preview mapping and panel contract. */
export function localPathPreviewTarget(path: string): { filePath: string; fileName: string; cwd?: string } {
  let filePath = path;
  let cwd: string | undefined;
  const cleanWindows = path.replace(/\\+/g, "/").replace(/\/+/g, "/").replace(/^\/+/, "");
  if (/^([a-zA-Z]:?)\//i.test(cleanWindows)) {
    const sub = cleanWindows.replace(/^[a-zA-Z]:?\//i, "").replace(/^\/+/, "");
    const fileName = sub.split("/").pop();
    filePath = /^Pi\//i.test(sub) ? "/workspace/" + sub.replace(/^Pi\//i, "")
      : /^workspace\//i.test(sub) ? "/" + sub : "/workspace/work/" + fileName;
    cwd = "/workspace/work";
  }
  return { filePath, fileName: path.replace(/\\/g, "/").split("/").pop() || path, cwd };
}

export function localPathLauncherEnabled(): boolean {
  return isEnhancementPluginEnabled("local-path-launcher");
}

const subscribers = new Set<() => void>();
const notifySubscribers = () => { for (const listener of [...subscribers]) listener(); };
const onStorage = (event: StorageEvent) => {
  if (event.key === null || event.key === "pi-enh-settings-v1" || event.key === "pi-enh-plugin-local-path-launcher") notifySubscribers();
};

export function subscribeLocalPathLauncher(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  if (subscribers.size === 0) {
    window.addEventListener(LOCAL_PATH_PREFERENCES_EVENT, notifySubscribers);
    window.addEventListener("storage", onStorage);
  }
  subscribers.add(onChange);
  return () => {
    subscribers.delete(onChange);
    if (subscribers.size === 0) {
      window.removeEventListener(LOCAL_PATH_PREFERENCES_EVENT, notifySubscribers);
      window.removeEventListener("storage", onStorage);
    }
  };
}
