"use client";

import { useState } from "react";
import type { StagedEditProposal } from "@/lib/staged-edit-store";

export interface StagedEditCardProps {
  proposals: readonly StagedEditProposal[];
  onResolved: (id: string, status: "accepted" | "rejected" | "conflict") => void;
}

export function StagedEditCard({ proposals, onResolved }: StagedEditCardProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (proposals.length === 0) return null;

  const submitDecision = async (id: string, action: "accept" | "reject") => {
    if (busyId) return;
    setBusyId(id);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/staged-edits", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, action }),
      });
      const data = (await res.json().catch(() => ({}))) as { status?: string; error?: string };
      if (!res.ok && res.status !== 409) {
        throw new Error(data.error || `操作失败 (${res.status})`);
      }
      if (data.status === "conflict") {
        setErrorMsg(data.error || "文件已被外部修改，存在乐观锁冲突");
        onResolved(id, "conflict");
      } else {
        onResolved(id, action === "accept" ? "accepted" : "rejected");
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      data-testid="staged-edit-card"
      style={{
        border: "1px solid var(--border-subtle, rgba(255,255,255,0.14))",
        borderRadius: 12,
        padding: "10px 12px",
        background: "var(--surface-elevated, rgba(24,24,27,0.92))",
        marginBottom: 8,
        fontSize: 13,
      }}
    >
      {proposals.map((p) => (
        <div key={p.id} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
              <span
                style={{
                  fontSize: 11,
                  padding: "2px 6px",
                  borderRadius: 6,
                  background: "rgba(255,255,255,0.08)",
                  fontWeight: 600,
                }}
              >
                待确认落盘 · {p.files.length} 个文件
              </span>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", opacity: 0.85 }}>
                {p.summary}
              </span>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
              <button
                type="button"
                className="btn-ghost"
                disabled={busyId === p.id}
                onClick={() => void submitDecision(p.id, "reject")}
                style={{ padding: "4px 10px", borderRadius: 8, fontSize: 12 }}
              >
                丢弃
              </button>
              <button
                type="button"
                className="btn-primary"
                disabled={busyId === p.id}
                onClick={() => void submitDecision(p.id, "accept")}
                style={{ padding: "4px 10px", borderRadius: 8, fontSize: 12 }}
              >
                {busyId === p.id ? "处理中..." : "落盘生效"}
              </button>
            </div>
          </div>
          <details>
            <summary style={{ cursor: "pointer", fontSize: 12, opacity: 0.78 }}>
              查看变更预览 ({p.files.map((f) => f.displayPath).join(", ")})
            </summary>
            <pre
              style={{
                marginTop: 6,
                maxHeight: 220,
                overflow: "auto",
                padding: 8,
                borderRadius: 8,
                background: "rgba(0,0,0,0.35)",
                fontSize: 11,
                lineHeight: 1.45,
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
              }}
            >
              {p.files.map((f) => f.unifiedDiff).join("\n\n")}
            </pre>
          </details>
        </div>
      ))}
      {errorMsg && (
        <div style={{ marginTop: 6, color: "#f87171", fontSize: 12 }}>{errorMsg}</div>
      )}
    </div>
  );
}
