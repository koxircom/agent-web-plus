"use client";
import { useEffect, useRef, useState } from "react";
import { acceptsReconcileCapability, acceptsReconcileResult, reconcileObservationText, reconcileProfile } from "@/lib/codex-reconcile-protocol";
export function CodexReconcileAction({ id, refreshKey }: { id: string; refreshKey?: boolean }) {
 const [allowed, setAllowed] = useState(false), [busy, setBusy] = useState(false), [notice, setNotice] = useState("");
 const owner = useRef(id), inFlight = useRef(false);
 owner.current = id;
 useEffect(() => {
  owner.current = id;
  setAllowed(false); setNotice("");
  if (!reconcileProfile(id)) return;
  const controller = new AbortController();
  void fetch("/api/sessions/" + encodeURIComponent(id) + "/reconcile-capability", { cache: "no-store", signal: controller.signal })
   .then(async r => r.ok ? r.json() : null)
   .then(v => { if (!controller.signal.aborted) setAllowed(acceptsReconcileCapability(id, v)); })
   .catch(() => { if (!controller.signal.aborted) setAllowed(false); });
  return () => { controller.abort(); owner.current = ""; };
 }, [id, refreshKey]);
 if (!reconcileProfile(id) || !allowed) return null;
 async function reconcile() {
  if (inFlight.current || !allowed) return;
  inFlight.current = true; setBusy(true); setNotice("");
  try {
   const url = "/api/sessions/" + encodeURIComponent(id);
   const capResponse = await fetch(url + "/reconcile-capability", { cache: "no-store", signal: AbortSignal.timeout(8_000) });
   const capability = capResponse.ok ? await capResponse.json() : null;
   if (!acceptsReconcileCapability(id, capability)) throw new Error("暂时无法核对，未发送核对请求。");
   if (owner.current !== id) return;
   const response = await fetch(url + "/reconcile", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "reconcile" }), cache: "no-store", signal: AbortSignal.timeout(30_000) });
   const result = response.ok ? await response.json() : null;
   if (!acceptsReconcileResult(id, capability, result)) throw new Error("未能核实结果，原操作仍未确认；没有重新删除。");
   if (owner.current === id) { setNotice(reconcileObservationText(result.observation)); window.dispatchEvent(new CustomEvent("pi-synthetic-reconciled", {detail:{sessionId:id}})); }
  } catch (error) {
   if (owner.current === id) setNotice(error instanceof Error ? error.message : "核对未完成，原操作仍未确认；没有重新删除。");
  } finally { inFlight.current = false; if (owner.current === id) setBusy(false); }
 }
 return <div className="pi-native-session-menu-note">
  <button type="button" data-action="reconcile-unconfirmed" disabled={!allowed || busy} onClick={() => void reconcile()}>{busy ? "正在核对…" : "核对未确认结果"}</button>
  <div role="note">只核对原操作，不重新删除或恢复原文。</div>
  {notice && <div role="status">{notice}</div>}
 </div>;
}
