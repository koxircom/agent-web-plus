"use client";

import { useEffect, useState } from "react";
import { isChunkLoadError, shouldAutoReloadForChunkError } from "@/lib/chunk-load-recovery";

export default function GlobalError({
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

  return (
    <html lang="zh-CN">
      <body style={{ margin: 0, padding: 24, background: "#141414", color: "#ececec", fontFamily: "system-ui, sans-serif" }}>
        <div
          role="alert"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 12,
            padding: "12px 16px",
            margin: "24px auto",
            maxWidth: 640,
            borderRadius: 8,
            border: "1px solid rgba(255,255,255,0.12)",
            background: "#1c1c1c",
            fontSize: 13,
            lineHeight: 1.5,
          }}
        >
          <span style={{ flex: 1, minWidth: 0, color: "#b4b4bb" }}>
            {autoReloading
              ? "检测到页面版本已更新，正在自动刷新…"
              : chunkError
                ? "页面资源已更新或加载失败，请刷新页面加载最新版本。"
                : error?.message || "页面发生异常，可重试或刷新页面。"}
          </span>
          {!autoReloading && (
            <button
              type="button"
              onClick={() => reset()}
              style={{
                padding: "4px 10px",
                borderRadius: 6,
                border: "1px solid rgba(255,255,255,0.16)",
                background: "transparent",
                color: "#ececec",
                fontSize: 12,
                cursor: "pointer",
              }}
            >
              重试
            </button>
          )}
          <button
            type="button"
            onClick={() => { if (typeof window !== "undefined") window.location.reload(); }}
            style={{
              padding: "4px 10px",
              borderRadius: 6,
              border: "1px solid rgba(255,255,255,0.16)",
              background: "transparent",
              color: "#b4b4bb",
              fontSize: 12,
              cursor: "pointer",
            }}
          >
            刷新页面
          </button>
        </div>
      </body>
    </html>
  );
}
