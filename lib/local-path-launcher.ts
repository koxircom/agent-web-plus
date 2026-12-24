import { copyText } from "./clipboard.ts";
import { isEnhancementPluginEnabled } from "./enhancement-chat-bridge.ts";

export const LOCAL_PATH_PREFERENCES_EVENT = "pi:local-path-preferences-change";
const MAX_CLIPBOARD_TEXT_BYTES = 10 * 1024 * 1024;
const MAX_CLIPBOARD_IMAGE_BYTES = 20 * 1024 * 1024;

const TEXT_EXTENSIONS = new Set([
  "txt", "md", "mdx", "markdown", "json", "jsonl", "yaml", "yml", "toml", "ini", "cfg", "conf",
  "xml", "html", "htm", "css", "scss", "less", "js", "mjs", "cjs", "jsx", "ts", "tsx",
  "py", "rb", "go", "rs", "java", "kt", "swift", "c", "cpp", "h", "hpp", "cs", "php",
  "sh", "bash", "zsh", "fish", "ps1", "bat", "cmd", "sql", "csv", "tsv", "log", "env",
  "svg", "graphql", "gql", "dockerfile", "makefile", "gitignore", "diff", "patch",
]);

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "gif", "bmp"]);

/** Unified white-outline wireframe SVG icons (no color emojis). */
export const LOCAL_PATH_SVG_INNER = {
  view: '<path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Z"/><circle cx="12" cy="12" r="2.8"/>',
  open: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  ok: '<polyline points="20 6 9 17 4 12"/>',
  err: '<line x1="12" y1="8" x2="12" y2="12"/><circle cx="12" cy="16" r="0.8" fill="currentColor" stroke="none"/>',
  loading: '<circle cx="12" cy="12" r="8" stroke-dasharray="32 16"/>',
} as const;

export function localPathSvgMarkup(kind: keyof typeof LOCAL_PATH_SVG_INNER, size = 13): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${LOCAL_PATH_SVG_INNER[kind]}</svg>`;
}

/** Preserve the legacy launcher's accepted path forms without treating prose as a path. */
export function extractLocalLauncherPath(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim().replace(/^[`"' ]+|[`"' ]+$/g, "").trim();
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

/**
 * Map a container Linux path (e.g. /workspace/work/foo.md) or NAS volume path
 * to the real Windows Explorer SMB path on 10.0.0.2 so Explorer opens the right folder.
 */
export function localPathExplorerTarget(rawPath: string, portHint?: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return trimmed;
  // Already a Windows drive or UNC path
  if (/^[a-zA-Z]:[\\/]/.test(trimmed) || /^(\\\\|\/\/)/.test(trimmed)) {
    return trimmed.replace(/\//g, "\\");
  }
  const normalized = trimmed.replace(/\\+/g, "/").replace(/\/+/g, "/");
  // NAS /volume5/docker2/... maps to [docker2] SMB share on 10.0.0.2
  const docker2Match = normalized.match(/^\/volume5\/docker2(?:\/(.*))?$/i);
  if (docker2Match) {
    const rest = (docker2Match[1] || "").replace(/\//g, "\\");
    return rest ? `\\\\10.0.0.2\\docker2\\${rest}` : `\\\\10.0.0.2\\docker2`;
  }
  // Container /workspace/... maps to the matching instance workspace under docker2
  const workspaceMatch = normalized.match(/^\/workspace(?:\/(.*))?$/i);
  if (workspaceMatch) {
    const effectivePort = portHint ?? (typeof window !== "undefined" ? window.location?.port : "");
    const instanceDir = effectivePort === "30140" ? "pi-agent-awp-test" : "pi-agent";
    const rest = (workspaceMatch[1] || "").replace(/\//g, "\\");
    return rest
      ? `\\\\10.0.0.2\\docker2\\${instanceDir}\\workspace\\${rest}`
      : `\\\\10.0.0.2\\docker2\\${instanceDir}\\workspace`;
  }
  // Generic /volumeN/<share>/... -> \\10.0.0.2\<share>\...
  const genericVolume = normalized.match(/^\/volume\d+\/([^/]+)(?:\/(.*))?$/i);
  if (genericVolume) {
    const share = genericVolume[1];
    const rest = (genericVolume[2] || "").replace(/\//g, "\\");
    return rest ? `\\\\10.0.0.2\\${share}\\${rest}` : `\\\\10.0.0.2\\${share}`;
  }
  return trimmed;
}

function fileExtensionOf(filePath: string): string {
  const base = filePath.replace(/\\/g, "/").split("/").pop() || "";
  const lower = base.toLowerCase();
  if (lower === "dockerfile" || lower.startsWith("dockerfile.")) return "dockerfile";
  if (lower === "makefile" || lower === "gnumakefile") return "makefile";
  const idx = lower.lastIndexOf(".");
  return idx >= 0 ? lower.slice(idx + 1) : "";
}

function buildDownloadUrl(filePath: string, sessionId?: string | null): string {
  const fsPath = filePath.replace(/\\/g, "/");
  const enc = fsPath.split("/").filter(Boolean).map((seg) => encodeURIComponent(seg)).join("/");
  let sid = sessionId || "";
  if (!sid && typeof window !== "undefined") {
    try { sid = new URLSearchParams(window.location?.search || "").get("session") || ""; } catch { /* ignore */ }
  }
  return `/api/files/${enc}?type=download${sid ? `&sessionId=${encodeURIComponent(sid)}` : ""}`;
}

async function blobToPngBlob(blob: Blob): Promise<Blob> {
  if (blob.type === "image/png") return blob;
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas context unavailable");
    ctx.drawImage(bitmap, 0, 0);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((out) => (out ? resolve(out) : reject(new Error("PNG conversion failed"))), "image/png");
    });
  } finally {
    bitmap.close?.();
  }
}

export interface CopyLocalFileResult {
  ok: boolean;
  kind?: "text" | "image" | "binary";
  message: string;
}

/**
 * Copy the actual file content (image blob or UTF-8 text body) to the clipboard,
 * never silently substituting the file path string.
 */
export async function copyLocalFileContent(
  rawPath: string,
  options: { fetchFn?: typeof fetch; sessionId?: string | null } = {},
): Promise<CopyLocalFileResult> {
  const target = localPathPreviewTarget(rawPath);
  const fetchImpl = options.fetchFn ?? fetch;
  const ext = fileExtensionOf(target.filePath);
  const downloadUrl = buildDownloadUrl(target.filePath, options.sessionId);

  const response = await fetchImpl(downloadUrl, { method: "GET", credentials: "same-origin" });
  if (!response.ok) {
    return { ok: false, message: `读取文件失败 (${response.status})` };
  }

  const contentType = (response.headers.get("content-type") || "").toLowerCase().split(";")[0].trim();
  const isImage = contentType.startsWith("image/") || IMAGE_EXTENSIONS.has(ext);
  const isText = contentType.startsWith("text/")
    || contentType === "application/json"
    || contentType === "application/javascript"
    || contentType === "application/xml"
    || contentType === "application/x-yaml"
    || contentType === "image/svg+xml"
    || TEXT_EXTENSIONS.has(ext);

  if (isImage && contentType !== "image/svg+xml") {
    const blob = await response.blob();
    if (blob.size > MAX_CLIPBOARD_IMAGE_BYTES) {
      return { ok: false, message: "图片过大，无法直接复制到剪贴板，请预览或下载" };
    }
    if (typeof navigator !== "undefined" && navigator.clipboard?.write && typeof ClipboardItem !== "undefined") {
      const pngBlob = await blobToPngBlob(blob);
      await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob })]);
      return { ok: true, kind: "image", message: `已复制图片：${target.fileName}` };
    }
    return { ok: false, message: "当前浏览器不支持直接复制图片文件" };
  }

  if (isText) {
    const text = await response.text();
    if (text.length > MAX_CLIPBOARD_TEXT_BYTES) {
      return { ok: false, message: "文件内容过大，请预览或下载" };
    }
    await copyText(text);
    return { ok: true, kind: "text", message: `已复制文件内容：${target.fileName}` };
  }

  const blob = await response.blob();
  if (typeof navigator !== "undefined" && navigator.clipboard?.write && typeof ClipboardItem !== "undefined") {
    try {
      await navigator.clipboard.write([new ClipboardItem({ [contentType || "application/octet-stream"]: blob })]);
      return { ok: true, kind: "binary", message: `已复制文件：${target.fileName}` };
    } catch {
      return { ok: false, message: "浏览器暂不支持直接复制此类二进制文件，请预览或下载" };
    }
  }
  return { ok: false, message: "浏览器暂不支持直接复制此类二进制文件，请预览或下载" };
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
