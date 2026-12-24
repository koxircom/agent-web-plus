"use client";

import { useEffect, useState } from "react";
import { isChunkLoadError, shouldAutoReloadForChunkError } from "@/lib/chunk-load-recovery";

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const chunkError = isChunkLoadError(error);
  const [autoReloading, setAutoReloading] = useState(false);

  useEffect(() => {
    if (!chunkError || typeof window === "undefined") return;
    if (shouldAutoReloadForChunkError(window.sessionStorage)) {
      setAutoReloading(true);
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
        display: "flex",
        alignItems: "center",
        gap: 12,
        padding: "10px 14px",
        margin: "12px auto",
        maxWidth: 640,
        borderRadius: 8,
        border: "1px solid var(--border, rgba(255,255,255,0.12))",
        background: "var(--bg-panel, #171717)",
        color: "var(--text, #ececec)",
        fontSize: 13,
        lineHeight: 1.4,
      }}
    >
      <span style={{ flex: 1, minWidth: 0, color: "var(--text-muted, #a1a1aa)" }}>
        {autoReloading
          ? "检测到页面版本已更新，正在自动刷新…"
          : chunkError
            ? "页面资源已更新或加载失败，可点击重试或刷新页面加载最新版本。"
            : error?.message || "页面局部渲染异常，可尝试重试或手动刷新。"}
      </span>
      <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
        {!autoReloading && (
          <button
            type="button"
            onClick={() => reset()}
            style={{
              padding: "4px 10px",
              borderRadius: 6,
              border: "1px solid var(--border, rgba(255,255,255,0.14))",
              background: "transparent",
              color: "var(--text, #ececec)",
              fontSize: 12,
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
            padding: "4px 10px",
            borderRadius: 6,
            border: "1px solid var(--border, rgba(255,255,255,0.14))",
            background: "transparent",
            color: "var(--text-muted, #a1a1aa)",
            fontSize: 12,
            cursor: "pointer",
          }}
        >
          {chunkError ? "刷新页面" : "手动刷新"}
        </button>
      </div>
    </div>
  );
}
