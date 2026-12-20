"use client";

import { useEffect } from "react";
import { isChunkLoadError, shouldAutoReloadForChunkError } from "@/lib/chunk-load-recovery";

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const chunkError = isChunkLoadError(error);

  useEffect(() => {
    if (!chunkError || typeof window === "undefined") return;
    if (shouldAutoReloadForChunkError(window.sessionStorage)) {
      window.location.reload();
    }
  }, [chunkError]);

  const handleReload = () => {
    if (typeof window !== "undefined") {
      window.location.reload();
    }
  };

  return (
    <div
      role="alert"
      style={{
        minHeight: "100dvh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
        background: "var(--bg, #0d0d0d)",
        color: "var(--text, #ececec)",
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: 420,
          borderRadius: 12,
          border: "1px solid var(--border, rgba(255,255,255,0.12))",
          background: "var(--bg-panel, #171717)",
          padding: "20px 22px",
          display: "flex",
          flexDirection: "column",
          gap: 12,
        }}
      >
        <div style={{ fontSize: 15, fontWeight: 600 }}>
          {chunkError ? "应用版本已更新" : "页面遇到临时异常"}
        </div>
        <div style={{ fontSize: 13, color: "var(--text-muted, #a1a1aa)", lineHeight: 1.5 }}>
          {chunkError
            ? "检测到静态资源已切换，请刷新页面载入最新版本。"
            : error?.message || "渲染状态发生异常，可尝试局部重试或刷新页面。"}
        </div>
        <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
          {!chunkError && (
            <button
              type="button"
              onClick={() => reset()}
              style={{
                padding: "7px 14px",
                borderRadius: 8,
                border: "1px solid var(--border, rgba(255,255,255,0.14))",
                background: "transparent",
                color: "var(--text, #ececec)",
                fontSize: 13,
                cursor: "pointer",
              }}
            >
              重试
            </button>
          )}
          <button
            type="button"
            onClick={handleReload}
            style={{
              padding: "7px 14px",
              borderRadius: 8,
              border: "none",
              background: "var(--accent, #ececec)",
              color: "var(--accent-contrast, #111111)",
              fontSize: 13,
              fontWeight: 500,
              cursor: "pointer",
            }}
          >
            刷新页面
          </button>
        </div>
      </div>
    </div>
  );
}
