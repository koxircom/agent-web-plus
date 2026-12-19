"use client";

import { useEffect, useRef, useState } from "react";
import { copyText } from "@/lib/clipboard";
import { encodeFilePathForApi, joinFilePath } from "@/lib/file-paths";
import { dispatchOpenArtifactCanvas } from "@/lib/artifact-preview";
import { sanitizeSvgForImage, svgDownloadName } from "@/lib/svg-code-preview";
import { CodeBlock, CodeBody } from "./MermaidBlock";

type PreviewState = { source: string; url: string | null };
type SaveState = "idle" | "saving" | "saved" | "conflict" | "unconfirmed";

/** React owns the complete code-block subtree. SVG lives in an image document,
 * not in the privileged app DOM, and each object URL is revoked on replacement. */
export function SvgCodeBlock({ code, lang, cwd, isStreaming }: {
  code: string; lang: string; cwd?: string; isStreaming?: boolean;
}) {
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [mode, setMode] = useState<"preview" | "source">("preview");
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const saveBusy = useRef(false);
  const mounted = useRef(false);
  const sourceGeneration = useRef(0);

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    sourceGeneration.current += 1;
    setCopyState("idle");
    setSaveState("idle");
    const sanitized = sanitizeSvgForImage(code);
    const url = sanitized ? URL.createObjectURL(new Blob([sanitized], { type: "image/svg+xml;charset=utf-8" })) : null;
    setPreview({ source: code, url });
    return () => { sourceGeneration.current += 1; if (url) URL.revokeObjectURL(url); };
  }, [code]);

  const current = preview?.source === code ? preview : null;
  if (current && !current.url) return <CodeBlock code={code} lang={lang} isStreaming={isStreaming} />;

  const copy = async () => {
    const generation = sourceGeneration.current;
    try { await copyText(code); if (mounted.current && generation === sourceGeneration.current) setCopyState("copied"); }
    catch { if (mounted.current && generation === sourceGeneration.current) setCopyState("failed"); }
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([code], { type: "image/svg+xml;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url; link.download = svgDownloadName(code); link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };
  const save = async () => {
    if (saveBusy.current || saveState === "unconfirmed") return;
    const base = cwd?.trim() || new URLSearchParams(window.location.search).get("cwd") || "";
    if (!base) { setSaveState("unconfirmed"); return; }
    const generation = sourceGeneration.current;
    saveBusy.current = true; setSaveState("saving");
    try {
      const targetDirectory = joinFilePath(base, "output");
      const name = svgDownloadName(code);
      const form = new FormData();
      form.append("files", new Blob([code], { type: "image/svg+xml;charset=utf-8" }), name);
      const params = new URLSearchParams({ type: "upload", conflict: "error" });
      const sessionId = new URLSearchParams(window.location.search).get("session");
      if (sessionId) params.set("sessionId", sessionId);
      const response = await fetch(`/api/files/${encodeFilePathForApi(targetDirectory)}?${params}`, {
        method: "POST", body: form, signal: AbortSignal.timeout(30_000),
      });
      if (response.status === 409) {
        if (mounted.current && generation === sourceGeneration.current) setSaveState("conflict");
        return;
      }
      if (!response.ok || response.status === 207) throw new Error("upload not confirmed");
      const result = await response.json() as { uploaded?: unknown; errors?: unknown };
      if (!Array.isArray(result.uploaded) || !result.uploaded.includes(name) || (Array.isArray(result.errors) && result.errors.length)) {
        throw new Error("upload not confirmed");
      }
      if (mounted.current && generation === sourceGeneration.current) setSaveState("saved");
    } catch {
      // A timed-out write may still have succeeded remotely: never auto-retry
      // or silently fall back to another path and never overwrite an old file.
      if (mounted.current && generation === sourceGeneration.current) setSaveState("unconfirmed");
    } finally { saveBusy.current = false; }
  };

  const tabStyle = (active: boolean) => ({
    border: 0, borderRadius: 4, padding: "3px 8px", cursor: "pointer",
    color: active ? "var(--text)" : "var(--text-muted)",
    background: active ? "var(--bg-selected, rgba(255,255,255,0.1))" : "transparent",
    fontWeight: active ? 600 : 400,
  });
  return (
    <div className="markdown-code-block pi-native-svg-code" data-pi-native-svg-code="true">
      <div className="markdown-code-header" style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        <div role="group" aria-label="SVG 视图" style={{ display: "flex", gap: 4 }}>
          <button type="button" aria-pressed={mode === "preview"} style={tabStyle(mode === "preview")} onClick={() => setMode("preview")}>矢量预览</button>
          <button type="button" aria-pressed={mode === "source"} style={tabStyle(mode === "source")} onClick={() => setMode("source")}>源码</button>
        </div>
        <div className="markdown-code-actions" style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          <button type="button" className="markdown-code-action" onClick={() => void copy()}>{copyState === "copied" ? "已复制" : copyState === "failed" ? "复制失败" : "复制 SVG"}</button>
          <button type="button" className="markdown-code-action" disabled={saveState === "saving" || saveState === "unconfirmed"} onClick={() => void save()}>{saveState === "saving" ? "正在保存…" : saveState === "saved" ? "已保存" : "转存至工作区"}</button>
          <button type="button" className="markdown-code-action" data-open-artifact-canvas="true" onClick={() => dispatchOpenArtifactCanvas({ kind: "svg", code, lang: lang || "svg", cwd })}>画布展开</button>
          <button type="button" className="markdown-code-action" onClick={download}>下载 .svg</button>
        </div>
      </div>
      {(saveState === "conflict" || saveState === "unconfirmed") && (
        <div role="status" style={{ padding: "6px 12px", color: "var(--text-muted)", fontSize: 12 }}>
          {saveState === "conflict" ? "目标文件已存在，未覆盖；可改用下载。" : "保存未确认，请先检查工作区；不会自动重试或覆盖。"}
        </div>
      )}
      <div hidden={mode !== "preview"} style={{ padding: 16, overflow: "auto", textAlign: "center" }}>
        {current?.url ? <img src={current.url} alt="SVG 矢量预览" style={{ display: "block", margin: "0 auto", maxWidth: "100%", maxHeight: 460, height: "auto" }}
          onError={() => { URL.revokeObjectURL(current.url!); setPreview({ source: code, url: null }); }} /> : <span>正在准备预览…</span>}
      </div>
      <div hidden={mode !== "source"}><CodeBody code={code} lang={lang} isStreaming={isStreaming} /></div>
    </div>
  );
}
