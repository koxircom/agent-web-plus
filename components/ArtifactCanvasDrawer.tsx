"use client";

import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { copyText } from "@/lib/clipboard";
import { encodeFilePathForApi, joinFilePath } from "@/lib/file-paths";
import { sanitizeSvgForImage } from "@/lib/svg-code-preview";
import { listenForPanelEscape } from "@/lib/stacked-dialog";
import {
  artifactDownloadFilename,
  buildSandboxHtmlDocument,
  extractArtifactTitle,
  type ArtifactCanvasPayload,
} from "@/lib/artifact-preview";

const MermaidBlock = lazy(() =>
  import("./MermaidBlock").then((module) => ({ default: module.MermaidBlock })),
);

export function ArtifactCanvasDrawer({
  artifact,
  activeCwd,
  sessionId,
  onClose,
  onSavedToWorkspace,
}: {
  artifact: ArtifactCanvasPayload;
  activeCwd?: string | null;
  sessionId?: string | null;
  onClose: () => void;
  onSavedToWorkspace?: () => void;
}) {
  const [viewMode, setViewMode] = useState<"preview" | "split" | "source">("preview");
  const [viewportMode, setViewportMode] = useState<"desktop" | "mobile">("desktop");
  const [fullscreen, setFullscreen] = useState(false);
  const [runRevision, setRunRevision] = useState(0);
  const [copied, setCopied] = useState(false);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "conflict" | "error">("idle");
  const saveBusy = useRef(false);

  useEffect(() => {
    setSaveState("idle");
    setRunRevision(0);
  }, [artifact.code, artifact.kind]);

  useEffect(() => listenForPanelEscape(document, onClose), [onClose]);

  const title = useMemo(
    () => extractArtifactTitle(artifact.kind, artifact.code, artifact.title),
    [artifact.kind, artifact.code, artifact.title],
  );

  const htmlDoc = useMemo(
    () => (artifact.kind === "html" ? buildSandboxHtmlDocument(artifact.code) : ""),
    [artifact.kind, artifact.code],
  );

  const [svgBlobUrl, setSvgBlobUrl] = useState<string | null>(null);
  useEffect(() => {
    if (artifact.kind !== "svg") {
      setSvgBlobUrl(null);
      return;
    }
    const sanitized = sanitizeSvgForImage(artifact.code);
    if (!sanitized) {
      setSvgBlobUrl(null);
      return;
    }
    const url = URL.createObjectURL(new Blob([sanitized], { type: "image/svg+xml;charset=utf-8" }));
    setSvgBlobUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [artifact.kind, artifact.code]);

  const handleCopy = () => {
    void copyText(artifact.code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  const handleDownload = () => {
    const content = artifact.kind === "html" ? htmlDoc : artifact.code;
    const mime = artifact.kind === "html"
      ? "text/html;charset=utf-8"
      : artifact.kind === "svg"
        ? "image/svg+xml;charset=utf-8"
        : "text/plain;charset=utf-8";
    const url = URL.createObjectURL(new Blob([content], { type: mime }));
    const link = document.createElement("a");
    link.href = url;
    link.download = artifactDownloadFilename(artifact.kind, title);
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };

  const effectiveCwd = artifact.cwd?.trim() || activeCwd?.trim() || "";
  const handleSave = async () => {
    if (saveBusy.current || !effectiveCwd) return;
    saveBusy.current = true;
    setSaveState("saving");
    try {
      const targetDir = joinFilePath(effectiveCwd, "output");
      const filename = artifactDownloadFilename(artifact.kind, title);
      const content = artifact.kind === "html" ? htmlDoc : artifact.code;
      const mime = artifact.kind === "html"
        ? "text/html;charset=utf-8"
        : artifact.kind === "svg"
          ? "image/svg+xml;charset=utf-8"
          : "text/markdown;charset=utf-8";
      const form = new FormData();
      form.append("files", new Blob([content], { type: mime }), filename);
      const params = new URLSearchParams({ type: "upload", conflict: "error" });
      if (sessionId) params.set("sessionId", sessionId);
      const response = await fetch(`/api/files/${encodeFilePathForApi(targetDir)}?${params}`, {
        method: "POST",
        body: form,
        signal: AbortSignal.timeout(30_000),
      });
      if (response.status === 409) {
        setSaveState("conflict");
        return;
      }
      if (!response.ok) {
        setSaveState("error");
        return;
      }
      setSaveState("saved");
      onSavedToWorkspace?.();
    } catch {
      setSaveState("error");
    } finally {
      saveBusy.current = false;
    }
  };

  const pillBtnStyle = (active: boolean) => ({
    height: 26,
    padding: "0 10px",
    borderRadius: 6,
    border: "1px solid var(--border)",
    background: active ? "var(--accent)" : "transparent",
    color: active ? "var(--accent-contrast)" : "var(--text)",
    fontSize: 12,
    fontWeight: active ? 600 : 500,
    cursor: "pointer",
  });

  const actionBtnStyle = {
    height: 26,
    padding: "0 10px",
    borderRadius: 6,
    border: "1px solid var(--border)",
    background: "var(--bg)",
    color: "var(--text)",
    fontSize: 12,
    cursor: "pointer",
  };

  return (
    <div
      data-artifact-canvas-drawer="true"
      role="dialog"
      aria-modal="true"
      aria-label={`Artifact 画布：${title}`}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 960,
        background: "rgba(15, 23, 42, 0.45)",
        display: "flex",
        justifyContent: "flex-end",
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        style={{
          width: fullscreen ? "100vw" : "min(960px, 94vw)",
          height: "100%",
          background: "var(--bg)",
          borderLeft: fullscreen ? "none" : "1px solid var(--border)",
          display: "flex",
          flexDirection: "column",
          boxShadow: "-12px 0 36px rgba(0, 0, 0, 0.25)",
        }}
      >
        {/* Header */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            padding: "10px 14px",
            borderBottom: "1px solid var(--border)",
            background: "var(--bg-panel)",
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            <span style={{
              fontSize: 11,
              fontWeight: 700,
              padding: "2px 7px",
              borderRadius: 999,
              background: "color-mix(in srgb, var(--accent) 16%, transparent)",
              color: "var(--accent)",
              textTransform: "uppercase",
            }}>
              {artifact.kind}
            </span>
            <strong style={{ fontSize: 13, color: "var(--text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 260 }}>
              {title}
            </strong>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <div role="group" aria-label="画布视图模式" style={{ display: "flex", gap: 4 }}>
              <button type="button" style={pillBtnStyle(viewMode === "preview")} onClick={() => setViewMode("preview")}>预览</button>
              <button type="button" style={pillBtnStyle(viewMode === "split")} onClick={() => setViewMode("split")}>分栏</button>
              <button type="button" style={pillBtnStyle(viewMode === "source")} onClick={() => setViewMode("source")}>源码</button>
            </div>

            {artifact.kind === "html" && viewMode !== "source" && (
              <div role="group" aria-label="画布视口宽度" style={{ display: "flex", gap: 4, marginLeft: 4 }}>
                <button type="button" style={pillBtnStyle(viewportMode === "desktop")} onClick={() => setViewportMode("desktop")}>桌面</button>
                <button type="button" style={pillBtnStyle(viewportMode === "mobile")} onClick={() => setViewportMode("mobile")}>手机</button>
              </div>
            )}

            {artifact.kind === "html" && (
              <button type="button" style={actionBtnStyle} onClick={() => setRunRevision((n) => n + 1)}>
                重新运行
              </button>
            )}
            <button type="button" style={actionBtnStyle} onClick={handleCopy}>
              {copied ? "已复制" : "复制"}
            </button>
            <button type="button" style={actionBtnStyle} onClick={handleDownload}>
              导出
            </button>
            {effectiveCwd && (
              <button type="button" style={actionBtnStyle} disabled={saveState === "saving"} onClick={() => void handleSave()}>
                {saveState === "saving" ? "保存中…" : saveState === "saved" ? "已存 output/" : saveState === "conflict" ? "已存在同名文件" : "存至工作区"}
              </button>
            )}
            <button type="button" style={actionBtnStyle} onClick={() => setFullscreen((v) => !v)}>
              {fullscreen ? "还原" : "全屏"}
            </button>
            <button type="button" style={actionBtnStyle} aria-label="关闭 Artifact 画布" onClick={onClose}>
              ×
            </button>
          </div>
        </div>

        {/* Main Canvas Area */}
        <div style={{ flex: 1, minHeight: 0, display: "flex", overflow: "hidden" }}>
          {viewMode !== "preview" && (
            <div style={{
              flex: 1,
              minWidth: 0,
              overflow: "auto",
              padding: 14,
              borderRight: viewMode === "split" ? "1px solid var(--border)" : "none",
              background: "var(--bg)",
            }}>
              <pre style={{
                margin: 0,
                fontFamily: "var(--font-mono)",
                fontSize: 12,
                lineHeight: 1.55,
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
                color: "var(--text)",
              }}>
                <code>{artifact.code}</code>
              </pre>
            </div>
          )}

          {viewMode !== "source" && (
            <div style={{
              flex: 1,
              minWidth: 0,
              overflow: "auto",
              background: artifact.kind === "html" ? "#e5e7eb" : "var(--bg)",
              display: "flex",
              justifyContent: "center",
              alignItems: artifact.kind === "html" ? "stretch" : "center",
              padding: artifact.kind === "html" ? 12 : 20,
            }}>
              {artifact.kind === "html" && (
                <iframe
                  key={runRevision}
                  title={title}
                  sandbox="allow-scripts"
                  referrerPolicy="no-referrer"
                  srcDoc={htmlDoc}
                  style={{
                    width: viewportMode === "mobile" ? 390 : "100%",
                    maxWidth: "100%",
                    height: "100%",
                    border: viewportMode === "mobile" ? "1px solid #9ca3af" : "none",
                    borderRadius: viewportMode === "mobile" ? 16 : 8,
                    background: "#ffffff",
                    boxShadow: "0 8px 24px rgba(0, 0, 0, 0.12)",
                  }}
                />
              )}
              {artifact.kind === "svg" && (
                svgBlobUrl
                  ? <img src={svgBlobUrl} alt={title} style={{ maxWidth: "100%", maxHeight: "100%", height: "auto" }} />
                  : <span style={{ color: "var(--text-muted)", fontSize: 13 }}>无法渲染该 SVG</span>
              )}
              {artifact.kind === "mermaid" && (
                <div style={{ width: "100%", maxWidth: 960 }}>
                  <Suspense fallback={<div style={{ color: "var(--text-muted)" }}>正在渲染 Mermaid 图表…</div>}>
                    <MermaidBlock code={artifact.code} defaultPreview inCanvas />
                  </Suspense>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
