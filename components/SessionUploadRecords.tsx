"use client";

import { useEffect, useMemo, useState } from "react";
import type { AgentMessage } from "@/lib/types";
import { extractOriginalFilename, parseUserMessageAttachments } from "@/lib/message-file-attachments";
import { getFileApiUrl } from "./FileViewer";
import { AttachmentVideoThumbnail } from "./AttachmentVideoThumbnail";
import { isVideoPath } from "@/lib/file-types";

const SESSION_UPLOADS_KEY = "pi-enh-session-uploads";
const SESSION_UPLOADS_CHANGED_EVENT = "pi:session-upload-records-change";

type Props = {
  sessionId?: string | null;
  cwd?: string;
  executionEngine: "pi" | "codex";
  connectionId?: string | null;
  enabled: boolean;
  messages: AgentMessage[];
  onOpenFile?: (filePath: string, page?: number) => void;
};

function normalizePath(path: string): string {
  const normalized = path.trim().replace(/\\/g, "/");
  return normalized.length > 1 ? normalized.replace(/\/+$/, "") : normalized;
}

function isAbsolutePath(path: string): boolean {
  const normalized = normalizePath(path);
  return normalized.startsWith("/") || /^[a-zA-Z]:\//.test(normalized);
}

function resolvePath(path: string, cwd?: string): string | null {
  const candidate = normalizePath(path);
  if (!candidate) return null;
  if (isAbsolutePath(candidate)) return candidate;
  if (!cwd || !isAbsolutePath(cwd)) return null;
  const base = normalizePath(cwd);
  return normalizePath(`${base}/${candidate.replace(/^\/+/, "")}`);
}

function getUserMessageText(message: AgentMessage): string | null {
  if (message.role !== "user") return null;
  if (typeof message.content === "string") return message.content;
  return message.content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("\n");
}

function readSessionPaths(sessionId: string): string[] {
  try {
    const raw = window.localStorage.getItem(SESSION_UPLOADS_KEY);
    if (!raw) return [];
    const records = JSON.parse(raw) as Record<string, unknown>;
    const paths = records?.[sessionId];
    if (!Array.isArray(paths)) return [];
    return paths.filter((path): path is string => typeof path === "string" && path.trim().length > 0);
  } catch {
    return [];
  }
}



export function SessionUploadRecords({ sessionId, cwd, executionEngine, connectionId, enabled, messages, onOpenFile }: Props) {
  const [snapshot, setSnapshot] = useState<{ sessionId: string | null; paths: string[] }>({ sessionId: null, paths: [] });

  useEffect(() => {
    if (!enabled || !sessionId) {
      setSnapshot({ sessionId: sessionId ?? null, paths: [] });
      return;
    }

    const refresh = () => setSnapshot({ sessionId, paths: readSessionPaths(sessionId) });
    const onSameTabChange = (event: Event) => {
      const changedSessionId = (event as CustomEvent<{ sessionId?: unknown }>).detail?.sessionId;
      if (typeof changedSessionId === "string" && changedSessionId !== sessionId) return;
      refresh();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== SESSION_UPLOADS_KEY) return;
      refresh();
    };

    refresh();
    window.addEventListener(SESSION_UPLOADS_CHANGED_EVENT, onSameTabChange);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(SESSION_UPLOADS_CHANGED_EVENT, onSameTabChange);
      window.removeEventListener("storage", onStorage);
    };
  }, [enabled, sessionId]);

  const visiblePaths = useMemo(() => {
    if (!sessionId || snapshot.sessionId !== sessionId || snapshot.paths.length === 0) return [];

    const messagePaths = new Set<string>();
    for (const message of messages) {
      const rawText = getUserMessageText(message);
      if (rawText === null || !rawText.includes("[附件:")) continue;
      for (const attachment of parseUserMessageAttachments(rawText).attachments) {
        const resolved = resolvePath(attachment.serverRelativePath, cwd);
        if (resolved) messagePaths.add(resolved);
      }
    }

    // Hide only exact, resolvable physical-path matches. A basename match does
    // not establish message ownership, so uncertain session records stay visible.
    return snapshot.paths.filter((path) => {
      const resolved = resolvePath(path, cwd);
      return !resolved || !messagePaths.has(resolved);
    });
  }, [cwd, messages, sessionId, snapshot]);

  if (!enabled || !sessionId || visiblePaths.length === 0) return null;

  return (
    <section
      aria-label="会话上传记录，消息归属未知"
      data-pi-session-upload-records="true"
      style={{ margin: "16px 0", padding: 12, border: "1px solid var(--border)", borderRadius: 10, background: "var(--bg-hover, transparent)" }}
    >
      <div style={{ marginBottom: 8, color: "var(--text-muted)", fontSize: 12, fontWeight: 600 }}>
        会话上传记录，消息归属未知
      </div>
      <ul style={{ display: "flex", flexDirection: "column", gap: 8, margin: 0, padding: 0, listStyle: "none" }}>
        {visiblePaths.map((path) => {
          const name = extractOriginalFilename(path) || "未命名文件";
          const video = isVideoPath(name);
          return (
            <li key={path} style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
              {video ? <AttachmentVideoThumbnail src={getFileApiUrl(path, "read", sessionId, undefined, executionEngine, connectionId)} /> : <span aria-hidden="true">📄</span>}
              <span title={name} style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 12 }}>
                {name}
              </span>
              {onOpenFile && (
                <button type="button" onClick={() => onOpenFile(path)} style={actionStyle}>
                  {video ? "播放视频" : "查看"}
                </button>
              )}
              <a
                href={getFileApiUrl(path, "download", sessionId, undefined, executionEngine, connectionId)}
                download={name}
                style={actionStyle}
              >
                下载
              </a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const actionStyle: React.CSSProperties = {
  flexShrink: 0,
  border: "1px solid var(--border)",
  borderRadius: 6,
  background: "var(--bg)",
  color: "var(--text)",
  padding: "4px 8px",
  fontSize: 11,
  cursor: "pointer",
  textDecoration: "none",
};
