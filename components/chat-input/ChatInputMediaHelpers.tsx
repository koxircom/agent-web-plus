"use client";

import React, { useState, useEffect } from "react";
import { createPortal } from "react-dom";
import type { ChatDraftFile } from "@/lib/draft-store";
import { getFileApiUrl } from "@/lib/file-paths";
import { isEnhancementPluginEnabled } from "@/lib/enhancement-chat-bridge";
import { useI18n } from "@/hooks/useI18n";

export const INLINE_TEXT_FILE_EXTENSIONS = new Set([
  "js", "jsx", "mjs", "cjs", "ts", "tsx", "py", "pyw", "rs", "go", "java", "c", "cpp", "cxx", "cc", "h", "hpp", "hxx",
  "cs", "php", "rb", "swift", "kt", "kts", "scala", "clj", "cljs", "ex", "exs", "erl", "hrl", "lua", "pl", "pm",
  "sh", "bash", "zsh", "fish", "bat", "cmd", "ps1", "psm1", "vbs", "awk", "sed",
  "html", "htm", "xhtml", "vue", "svelte", "astro", "css", "scss", "sass", "less", "styl",
  "json", "jsonl", "jsonc", "yaml", "yml", "toml", "ini", "conf", "config", "cfg", "env",
  "xml", "svg", "sql", "graphql", "gql", "prisma", "md", "markdown", "mdx", "txt", "log", "rtf", "tex", "diff", "patch",
  "csv", "tsv", "dockerfile", "makefile", "gemfile", "pipfile", "procfile",
]);
export const VIDEO_FILE_EXTENSIONS = new Set([
  "mp4", "m4v", "mov", "webm", "mkv", "avi", "flv", "wmv", "3gp", "ogv", "mpeg", "mpg", "m2ts", "mts",
]);
export const INLINE_VIDEO_EXTENSIONS = new Set(["mp4", "m4v", "webm", "mov", "ogv"]);
export const INLINE_TEXT_FILE_MAX_BYTES = 64 * 1024;

export function fileExtension(name: string): string {
  const clean = String(name || "").split(/[?#]/)[0];
  const base = clean.split(/[\\/]/).pop() || clean;
  return base.includes(".") ? base.split(".").pop()!.toLowerCase() : "";
}

export function isVideoAttachmentFile(file: { name?: string; type?: string }): boolean {
  return String(file.type || "").toLowerCase().startsWith("video/") || VIDEO_FILE_EXTENSIONS.has(fileExtension(file.name || ""));
}

export function isInlineTextAttachmentFile(file: File): boolean {
  if (isVideoAttachmentFile(file) || file.size > INLINE_TEXT_FILE_MAX_BYTES) return false;
  const name = (file.name || "").trim().toLowerCase().split(/[\\/]/).pop() || "";
  if (name === "dockerfile" || name.startsWith("dockerfile.") || name === "makefile" || name === "gnumakefile"
    || name.startsWith(".env") || name.startsWith(".git") || name === "license" || name === "cname") return true;
  if (INLINE_TEXT_FILE_EXTENSIONS.has(fileExtension(name))) return true;
  const type = String(file.type || "").toLowerCase();
  return type.startsWith("text/") || ["application/json", "application/javascript", "application/xml", "application/x-yaml"].includes(type);
}

export function isComposerFilePasteEnabled(): boolean {
  try {
    const hook = (window as Window & { __PI_ENH_IS_PLUGIN_ENABLED__?: (id: string) => boolean }).__PI_ENH_IS_PLUGIN_ENABLED__;
    return typeof hook === "function" ? hook("composer-file-paste") : false;
  } catch {
    return false;
  }
}

export function isVideoPreviewPlayableInline(file: Pick<ChatDraftFile, "name" | "type">): boolean {
  return INLINE_VIDEO_EXTENSIONS.has(fileExtension(file.name))
    || ["video/mp4", "video/quicktime", "video/webm", "video/ogg"].includes(String(file.type || "").toLowerCase());
}

export function composerAttachmentUrl(
  file: ChatDraftFile,
  cwd: string | null | undefined,
  executionEngine: "pi" | "codex",
  sessionId: string | undefined,
  connectionId: string | null | undefined,
  type: "read" | "download",
): string {
  const relativePath = file.serverRelativePath || file.name;
  const isAbsolute = relativePath.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(relativePath) || relativePath.startsWith("\\\\");
  const fullPath = cwd && !isAbsolute
    ? `${cwd.replace(/[\\/]+$/, "")}/${relativePath.replace(/^[\\/]+/, "")}`
    : relativePath;
  return getFileApiUrl(fullPath, type, sessionId, undefined, executionEngine, connectionId);
}

export function getVideoMimeType(file: Pick<ChatDraftFile, "name" | "type">): string {
  if (file.type?.startsWith("video/")) return file.type;
  const mimeByExtension: Record<string, string> = {
    mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", webm: "video/webm", ogv: "video/ogg",
    mkv: "video/x-matroska", avi: "video/x-msvideo", flv: "video/x-flv", wmv: "video/x-ms-wmv",
    "3gp": "video/3gpp", mpeg: "video/mpeg", mpg: "video/mpeg", m2ts: "video/mp2t", mts: "video/mp2t",
  };
  return mimeByExtension[fileExtension(file.name)] || "video/mp4";
}

export function VideoAttachmentPreview({
  file,
  cwd,
  executionEngine,
  sessionId,
  connectionId,
  onClose,
}: {
  file: ChatDraftFile;
  cwd: string | null | undefined;
  executionEngine: "pi" | "codex";
  sessionId: string | undefined;
  connectionId: string | null | undefined;
  onClose: () => void;
}) {
  const [source, setSource] = useState("");
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown, true);
    if (file.previewUrl) {
      setSource(file.previewUrl);
      setLoadError(false);
      return () => document.removeEventListener("keydown", onKeyDown, true);
    }
    if (!file.serverRelativePath) {
      setLoadError(true);
      return () => document.removeEventListener("keydown", onKeyDown, true);
    }

    const controller = new AbortController();
    let objectUrl = "";
    setLoadError(false);
    if (isVideoPreviewPlayableInline(file)) {
      setSource(composerAttachmentUrl(file, cwd, executionEngine, sessionId, connectionId, "read"));
    } else {
      setSource("");
      void fetch(composerAttachmentUrl(file, cwd, executionEngine, sessionId, connectionId, "download"), { signal: controller.signal })
        .then(async (response) => {
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const blob = await response.blob();
          const mimeType = getVideoMimeType(file);
          const playableBlob = blob.type === mimeType ? blob : new Blob([blob], { type: mimeType });
          objectUrl = URL.createObjectURL(playableBlob);
          setSource(objectUrl);
        })
        .catch((error) => {
          if (error?.name !== "AbortError") setLoadError(true);
        });
    }

    return () => {
      controller.abort();
      document.removeEventListener("keydown", onKeyDown, true);
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [connectionId, cwd, executionEngine, file, onClose, sessionId]);

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`视频预览：${file.name}`}
      onClick={onClose}
      style={{ position: "fixed", inset: 0, zIndex: 10000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16, background: "rgba(0,0,0,.72)" }}
    >
      <div onClick={(event) => event.stopPropagation()} style={{ width: "min(960px, 100%)", maxHeight: "100%", display: "flex", flexDirection: "column", gap: 10, background: "var(--bg-panel)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 12, padding: 12 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <strong style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={file.name}>{file.name}</strong>
          <button type="button" onClick={onClose} aria-label="关闭视频预览" title="关闭视频预览（Esc）">×</button>
        </div>
        {source ? <video src={source} controls autoPlay playsInline preload="metadata" style={{ width: "100%", maxHeight: "calc(100vh - 110px)", background: "#000", borderRadius: 8 }} /> : (
          <div role="status" style={{ padding: 24, textAlign: "center", color: "var(--text-muted)" }}>{loadError ? "视频预览失败" : "正在载入视频…"}</div>
        )}
      </div>
    </div>,
    document.body,
  );
}

