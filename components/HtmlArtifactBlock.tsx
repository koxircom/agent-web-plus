"use client";

import { useEffect, useMemo, useState } from "react";
import { copyText } from "@/lib/clipboard";
import {
  artifactDownloadFilename,
  buildSandboxHtmlDocument,
  dispatchOpenArtifactCanvas,
  extractArtifactTitle,
  shouldAutoPreviewHtml,
} from "@/lib/artifact-preview";
import { CodeBlock, CodeBody } from "./MermaidBlock";

export function HtmlArtifactBlock({
  code,
  lang,
  cwd,
  isStreaming,
}: {
  code: string;
  lang: string;
  cwd?: string;
  isStreaming?: boolean;
}) {
  const [mode, setMode] = useState<"preview" | "source">(() =>
    !isStreaming && shouldAutoPreviewHtml(code) ? "preview" : "source",
  );
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (isStreaming) {
      setMode("source");
    } else if (shouldAutoPreviewHtml(code)) {
      setMode((prev) => (prev === "source" ? "preview" : prev));
    }
  }, [isStreaming, code]);

  const title = useMemo(() => extractArtifactTitle("html", code), [code]);
  const sandboxDoc = useMemo(
    () => (mode === "preview" && !isStreaming ? buildSandboxHtmlDocument(code) : ""),
    [code, mode, isStreaming],
  );

  if (isStreaming) {
    return (
      <CodeBlock
        code={code}
        lang={lang || "html"}
        isStreaming
        headerAction={(
          <button type="button" disabled className="markdown-code-action">
            画布预览
          </button>
        )}
      />
    );
  }

  const copy = () => {
    void copyText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  const download = () => {
    const url = URL.createObjectURL(new Blob([buildSandboxHtmlDocument(code)], { type: "text/html;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = artifactDownloadFilename("html", title);
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };

  const tabStyle = (active: boolean) => ({
    border: 0,
    borderRadius: 4,
    padding: "3px 8px",
    cursor: "pointer",
    color: active ? "var(--text)" : "var(--text-muted)",
    background: active ? "var(--bg-selected, rgba(255,255,255,0.1))" : "transparent",
    fontWeight: active ? 600 : 400,
  });

  return (
    <div className="markdown-code-block" data-html-artifact-block="true">
      <div className="markdown-code-header" style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        <div role="group" aria-label="HTML Artifact 视图" style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <span className="markdown-code-lang" style={{ marginRight: 4 }}>{lang || "html"}</span>
          <button type="button" aria-pressed={mode === "preview"} style={tabStyle(mode === "preview")} onClick={() => setMode("preview")}>
            沙箱预览
          </button>
          <button type="button" aria-pressed={mode === "source"} style={tabStyle(mode === "source")} onClick={() => setMode("source")}>
            源码
          </button>
        </div>
        <div className="markdown-code-actions" style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          <button
            type="button"
            className="markdown-code-action"
            data-open-artifact-canvas="true"
            onClick={() => dispatchOpenArtifactCanvas({ kind: "html", code, lang: lang || "html", title, cwd })}
          >
            画布展开
          </button>
          <button type="button" className="markdown-code-action" onClick={download}>
            下载 .html
          </button>
          <button type="button" className="markdown-code-action" onClick={copy}>
            {copied ? "已复制" : "复制"}
          </button>
        </div>
      </div>
      {mode === "preview" && (
        <div style={{ background: "#ffffff", borderRadius: "0 0 8px 8px", overflow: "hidden", borderTop: "1px solid var(--border)" }}>
          <iframe
            title={title}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            srcDoc={sandboxDoc}
            style={{ display: "block", width: "100%", height: 360, border: 0, background: "#ffffff" }}
          />
        </div>
      )}
      <div hidden={mode !== "source"}>
        <CodeBody code={code} lang={lang || "html"} />
      </div>
    </div>
  );
}
