"use client";
import { useEffect, useState } from "react";

interface HandoffReview { operationId: string; targetSessionId: string; state: string }
interface HandoffDetails { message: string; imageCount: number }

function ReviewItem({ sessionId, row }: { sessionId: string; row: HandoffReview }) {
  const [details, setDetails] = useState<HandoffDetails | null>(null);
  const [error, setError] = useState(false);
  const [targetError, setTargetError] = useState(false);
  const [checkingTarget, setCheckingTarget] = useState(false);
  return <details onToggle={event => {
    if (!event.currentTarget.open || details) return;
    setError(false);
    void fetch(`/api/agent/${encodeURIComponent(sessionId)}?handoffReview=1&operationId=${encodeURIComponent(row.operationId)}`, { cache: "no-store" })
      .then(async response => { if (!response.ok) throw new Error(); return response.json() as Promise<{ handoff: HandoffDetails }>; })
      .then(data => setDetails(data.handoff)).catch(() => setError(true));
  }}>
    <summary>任务接力状态待核对</summary>
    <p>原任务已保留，请先查看被控会话的执行情况，避免重复发送。</p>
    {error && <p>原任务读取失败，请稍后重新展开。</p>}
    {details && <>
      <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{details.message}</div>
      {details.imageCount > 0 && <p>原任务的图片： {Array.from({ length: details.imageCount }, (_, index) => <a key={index} style={{ marginRight: 8 }} href={`/api/agent/${encodeURIComponent(sessionId)}?handoffReview=1&operationId=${encodeURIComponent(row.operationId)}&image=${index}`} download>下载图片 {index + 1}</a>)}</p>}
    </>}
    <button type="button" disabled={checkingTarget} onClick={() => {
      setCheckingTarget(true); setTargetError(false);
      void fetch(`/api/agent/${encodeURIComponent(sessionId)}?handoffReview=1&operationId=${encodeURIComponent(row.operationId)}&target=1`, { cache: "no-store" })
        .then(async response => { if (!response.ok) throw new Error(); return response.json() as Promise<{ targetSessionId: string }>; })
        .then(data => {
          if (data.targetSessionId !== row.targetSessionId) throw new Error();
          window.location.assign(`/?session=${encodeURIComponent(data.targetSessionId)}`);
        }).catch(() => { setCheckingTarget(false); setTargetError(true); });
    }}>{checkingTarget ? "正在检查被控会话…" : "查看可能的被控会话"}</button>
    {targetError && <p>暂时无法确认被控会话，请保留原任务并稍后核对。</p>}
    <p>会话记录仅供核对，不能证明任务已执行。</p>
  </details>;
}

/** Review only: users can inspect the original and the target, never replay it here. */
export function WorkgroupHandoffReviews({ sessionId, isStreaming, queueCount }: { sessionId?: string; isStreaming: boolean; queueCount: number }) {
  const [rows, setRows] = useState<HandoffReview[]>([]);
  const [error, setError] = useState(false);
  const [unsupported, setUnsupported] = useState(false);
  useEffect(() => {
    if (!sessionId || sessionId.startsWith("codex:")) { setRows([]); setError(false); setUnsupported(false); return; }
    const controller = new AbortController();
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      void fetch(`/api/agent/${encodeURIComponent(sessionId)}?handoffReview=1`, { cache: "no-store", signal: controller.signal })
        .then(async response => {
          const data = await response.json() as { handoffs?: HandoffReview[]; supported?: boolean; code?: string };
          if (controller.signal.aborted) return;
          if (response.status === 501 && data.supported === false && data.code === "handoff_platform_unsupported") {
            setRows([]); setError(false); setUnsupported(true); return;
          }
          if (!response.ok || !Array.isArray(data.handoffs)) throw new Error();
          setRows(data.handoffs); setError(false); setUnsupported(false);
        }).catch(() => { if (!controller.signal.aborted) { setRows([]); setUnsupported(false); setError(true); } });
    };
    setRows([]); setError(false); setUnsupported(false); refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => { controller.abort(); document.removeEventListener("visibilitychange", refresh); };
  }, [sessionId, isStreaming, queueCount]);
  if (isStreaming || unsupported || (!rows.length && !error)) return null;
  return <div role="status" style={{ margin: "0 0 8px", padding: "10px 12px", border: "1px solid var(--border)", borderRadius: 8 }}>
    {error && <p>无法读取任务接力状态，请检查连接后再操作。</p>}
    {rows.map(row => <ReviewItem key={row.operationId} sessionId={sessionId!} row={row} />)}
  </div>;
}
