"use client";

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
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
        {error?.message || "页面局部渲染异常，可尝试重试或手动刷新。"}
      </span>
      <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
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
          手动刷新
        </button>
      </div>
    </div>
  );
}
