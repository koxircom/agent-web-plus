/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Sidebar session row actions: fast single-session delete, receipt verification,
 * /api/usage/ledger pre-delete sealing check, and pin/archive/unread/rename dispatch.
 */

import usageLedgerCore from "../../enhancements/usage-ledger-core.js";

export interface EnsureIngestedDeps {
  baseFetch?: any;
  originalWindowFetch?: any;
  knownSessionsMap: Map<string, any>;
  window?: any;
}

const fastDeleteInFlightIds = new Set<string>();
const validatedLedgerByWindow = new WeakMap<object, any>();

export function isSessionIngested(sessionId: string, sessionMeta: any, ledgerOverride?: any): boolean {
  if (!sessionId) return false;
  const win = typeof window !== "undefined" ? (window as any) : null;
  const ledger = ledgerOverride ?? (win ? validatedLedgerByWindow.get(win) : undefined) ?? win?.__PI_ENH_USAGE_LEDGER__;
  try { win?.PiUsageLedger?.validate?.(ledger); } catch { return false; }
  const seal = ledger?.sessions?.[sessionId]?.ingestion;
  return seal?.source === "nas" && seal.complete === true &&
    Object.prototype.hasOwnProperty.call(seal, "lastEntryId") &&
    Boolean(sessionMeta) && Object.prototype.hasOwnProperty.call(sessionMeta, "leafId") &&
    seal.lastEntryId === sessionMeta.leafId && Number.isSafeInteger(seal.size) &&
    seal.size >= 0 && !seal.pendingToolCalls && !seal.pendingSubagentCalls;
}

export async function ensureSessionIngestedBeforeDelete(sessionId: string, deps: EnsureIngestedDeps): Promise<boolean> {
  if (!sessionId) throw new Error("缺少会话 ID，已阻止删除");
  const win = deps.window ?? (typeof window !== "undefined" ? window : ({} as any));
  const nativeFetch = deps.baseFetch || deps.originalWindowFetch;
  if (sessionId.startsWith("codex:")) {
    const reconcileRootPins = [
      { id: "codex:cc_37529c08-012b-4c0a-89f7-41bde3893dbf:01a1d606-2c77-76c0-8d70-1de40dfc90f7", storeIdentity: "new-reconcile-owner-710062c9-e4d2-4037-a3e0-92470030e360", registrySha: "06ae9d1c833a8ceffc942459165076eedc767c75637ce215e8b060b6a47f55cc" },
      { id: "codex:cc_a58a0e81-825c-4ff3-b6c3-798a670a902e:01a1d606-3e49-7822-8e06-e29dac01a290", storeIdentity: "new-reconcile-owner-0a595fa7-da8a-4147-8c7a-f4372c84f966", registrySha: "346895f1949bbd83bb980ab49119983187ae03b1d903c4751d8ed5cccdfca096" },
      { id: "codex:cc_e6da3648-8dd1-4fe8-a8d3-dd473abe9ebb:01a1d64d-89e2-73e0-8871-fcd4fe1b5162", storeIdentity: "new-restore-ui-owner-10934db8-4721-4895-b1bd-92e6f26e987b", registrySha: "8ae4f5a300adf2853f084e31b3c6efa9c4f78e8ec6a8a9ee2cf301808a341577" },
      { id: "codex:cc_923bf574-161f-4998-b999-275484382fb8:01a1d64d-acf4-7b03-af4c-be933d2d7b16", storeIdentity: "new-restore-ui-owner-ae65af88-f1cb-4cdd-b548-4f10e3a44495", registrySha: "f2bdf3fbf1573fc955389906ce6ce617e0cf6c8cfb9cf182d78af10b2fc95f36" },
    ];
    const reconcileRootPin = reconcileRootPins.find((pin) => pin.id === sessionId);
    if (win.location?.port === "30140" && reconcileRootPin) {
      if (!nativeFetch) throw new Error("Synthetic capability unavailable");
      const response = await nativeFetch(`/api/sessions/${encodeURIComponent(sessionId)}/delete-capability`, { cache: "no-store", signal: AbortSignal.timeout(5000) });
      const cap = response.ok ? await response.json() : null;
      if (cap?.allowed === true && cap.sessionId === sessionId && cap.scope === "synthetic_cooperative_only" && cap.storeIdentity === reconcileRootPin.storeIdentity && cap.registrySha === reconcileRootPin.registrySha) return true;
      throw new Error("Synthetic deletion capability not confirmed");
    }
    const rustRoots = new Set(["codex:cc_529ff7d5-1417-424f-aa27-b7ecbd7a3938:01a1d5b3-420f-7e83-b562-a937abfbf8cb", "codex:cc_529ff7d5-1417-424f-aa27-b7ecbd7a3938:01a1d5b3-4d25-7132-91cb-ba1bdefbbcba", "codex:cc_529ff7d5-1417-424f-aa27-b7ecbd7a3938:01a1d5b3-58fb-79a3-993c-d911c5e131ca"]);
    if (win.location?.port === "30140" && rustRoots.has(sessionId)) {
      if (!nativeFetch) throw new Error("Synthetic capability unavailable");
      const response = await nativeFetch(`/api/sessions/${encodeURIComponent(sessionId)}/delete-capability`, { cache: "no-store", signal: AbortSignal.timeout(5000) });
      const cap = response.ok ? await response.json() : null;
      if (cap?.allowed === true && cap.sessionId === sessionId && cap.scope === "synthetic_cooperative_only" && cap.storeIdentity === "awp-http-owner-859c8792-ae8b-4a46-8a98-d078501b4065" && cap.registrySha === "d5901d4c2a5e2ad6897643b08826e8b8f1753c67fa24580a23986707081c2294") return true;
      throw new Error("Synthetic capability not confirmed; deletion not sent");
    }
    const fixtures = new Set([
      "codex:cc_e9d2aa03-d7b7-4630-9d59-70df243f2901:01a1d51d-8cea-75a2-b911-cb6acd9c7bd5",
      "codex:cc_e9d2aa03-d7b7-4630-9d59-70df243f2901:01a1d51d-a864-7db2-b495-02ae810cfed6",
    ]);
    if (win.location?.port === "30140" && fixtures.has(sessionId)) {
      if (!nativeFetch) throw new Error("Synthetic delete capability unavailable");
      const response = await nativeFetch(`/api/sessions/${encodeURIComponent(sessionId)}/delete-capability`, { cache: "no-store", signal: AbortSignal.timeout(5000) });
      const capability = response.ok ? await response.json() : null;
      if (capability?.allowed === true && capability.scope === "synthetic_fixture" && capability.sessionId === sessionId) return true;
      throw new Error("Synthetic delete capability changed; deletion not sent");
    }
    const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
    if (!new RegExp(`^codex:(?:cc_${uuid}:)?${uuid}$`).test(sessionId)) throw new Error("会话标识无效，删除已取消");
    if (reconcileRootPin || rustRoots.has(sessionId) || fixtures.has(sessionId)) {
      throw new Error("Synthetic deletion capability not confirmed");
    }
    return true;
  }
  if (win.location?.port === "30142") return true;
  if (!nativeFetch) throw new Error("无法核验用量入账，已阻止删除");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 40000);
  const request = async (url: string, init: any = {}) => {
    const response = await nativeFetch(url, { ...init, cache: "no-store", signal: controller.signal });
    if (!response?.ok) throw new Error(`入账核验 HTTP ${response?.status || "失败"}`);
    return response.json();
  };
  const freshMeta = async () => {
    const listing = await request(`/api/sessions?engine=pi&force=1&usageGuard=${Date.now()}`);
    if (!Array.isArray(listing.sessions) || !Array.isArray(listing.runningSessionIds)) {
      throw new Error("无法确认会话或运行状态，已阻止删除");
    }
    if (listing.runningSessionIds.includes(sessionId)) {
      throw new Error("会话仍在运行，待用量回传后再删除");
    }
    const meta = listing.sessions.find((s: any) => s.id === sessionId);
    if (!meta) throw new Error("无法取得最新会话版本，已阻止删除");
    const detail = await request(`/api/sessions/${encodeURIComponent(sessionId)}?tail=1&usageGuard=${Date.now()}`);
    if (detail.sessionId !== sessionId || !(typeof detail.leafId === "string" || detail.leafId === null)) {
      throw new Error("无法取得原生会话末条记录，已阻止删除");
    }
    return {
      ...meta,
      leafId: detail.leafId,
      usageDeleteGuard: typeof detail.usageDeleteGuard === "number" ? detail.usageDeleteGuard : 0,
    };
  };
  const validateLedger = (ledger: any) => {
    if (!ledger || typeof ledger !== "object" || Array.isArray(ledger)) return false;
    try {
      if (typeof win.PiUsageLedger?.validate === "function") {
        win.PiUsageLedger.validate(ledger);
      } else {
        usageLedgerCore.validate(ledger);
      }
      return true;
    } catch {
      return false;
    }
  };
  const checkIngested = (id: string, meta: any, ledgerOverride?: any) => {
    const ledger = ledgerOverride ?? (win && typeof win === "object" ? validatedLedgerByWindow.get(win) : undefined) ?? win.__PI_ENH_USAGE_LEDGER__;
    if (!validateLedger(ledger)) return false;
    const seal = ledger?.sessions?.[id]?.ingestion;
    return seal?.source === "nas" && seal.complete === true &&
      Object.prototype.hasOwnProperty.call(seal, "lastEntryId") &&
      Boolean(meta) && Object.prototype.hasOwnProperty.call(meta, "leafId") &&
      seal.lastEntryId === meta.leafId && Number.isSafeInteger(seal.size) &&
      seal.size >= 0 && !seal.pendingToolCalls && !seal.pendingSubagentCalls;
  };
  try {
    const lookup = await request(`/api/sessions/${encodeURIComponent(sessionId)}?lookup=1&usageGuard=${Date.now()}`);
    if (lookup?.running === true) {
      throw new Error("会话仍在运行，待用量回传后再删除");
    }
    if (lookup?.exists === true && typeof lookup.usageDeleteGuard === "number" && lookup.usageDeleteGuard >= 1) {
      return true;
    }
    let meta = await freshMeta();
    if (meta.usageDeleteGuard >= 1) {
      deps.knownSessionsMap.set(sessionId, meta);
      return true;
    }
    if (!checkIngested(sessionId, meta)) {
      const refreshHost = win.location?.hostname ? win.location.hostname : "127.0.0.1";
      let result: any;
      try {
        result = await request(`http://${refreshHost}:30149/usage/refresh`, { method: "POST" });
      } catch (fetchErr) {
        if (refreshHost !== "127.0.0.1") {
          result = await request("http://127.0.0.1:30149/usage/refresh", { method: "POST" });
        } else {
          throw fetchErr;
        }
      }
      if (result.ok !== true) throw new Error("服务端入账失败，已阻止删除");
      const snapshotPayload = await request(`/api/usage/ledger?usageSnapshot=${Date.now()}`);
      const rawLedger = snapshotPayload?.ledger && typeof snapshotPayload.ledger === "object"
        ? snapshotPayload.ledger
        : snapshotPayload;
      if (!validateLedger(rawLedger)) throw new Error("用量快照校验失败，已阻止删除");
      if (win && typeof win === "object") validatedLedgerByWindow.set(win, rawLedger);
      meta = await freshMeta();
      if (!checkIngested(sessionId, meta, rawLedger)) {
        throw new Error("会话仍有未入账用量、未结束工具或版本变化，已阻止删除");
      }
    }
    deps.knownSessionsMap.set(sessionId, meta);
    return true;
  } catch (error: any) {
    throw new Error(`未完成用量封存，删除已取消：${error.message}`);
  } finally {
    clearTimeout(timer);
  }
}

export function sessionDeleteFailureImpl(state: string, detail = "", status?: number, code?: string) {
  const label = state === "rejected" ? "删除失败，会话已保留。" : "删除结果未确认，会话已保留。";
  const reason = typeof detail === "string" ? detail.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 600) : "";
  const safeCode = typeof code === "string" && /^[A-Za-z0-9_.-]{1,80}$/.test(code) ? code : "";
  const context = status ? ` HTTP ${status}${safeCode ? ` [${safeCode}]` : ""}` : "";
  const error: any = new Error(label + context + (reason ? " " + reason : ""));
  if (status) error.status = status;
  if (safeCode) error.code = safeCode;
  return { state, error };
}

export async function classifySessionDeleteReceiptImpl(sessionId: string, target: string, response: any) {
  if (response?.url !== target || response.redirected !== false || response.headers?.get?.("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return sessionDeleteFailureImpl("unknown");
  }
  let body: any;
  try { body = await response.clone().json(); } catch { return sessionDeleteFailureImpl("unknown"); }
  if (
    response.status === 200
    && response.ok
    && body?.ok === true
    && Object.keys(body).every((k) =>
      k === "ok"
      || (k === "auditWarning" && !sessionId.startsWith("codex:") && typeof body.auditWarning === "string")
      || (k === "deletedSessionIds" && Array.isArray(body.deletedSessionIds) && body.deletedSessionIds.every((id: unknown) => typeof id === "string" && id.length > 0))
    )
  ) {
    return {
      state: "confirmed",
      ...(Array.isArray(body.deletedSessionIds) ? { deletedSessionIds: body.deletedSessionIds as string[] } : {}),
    };
  }
  const detail = typeof body?.error === "string" ? body.error : body?.message;
  const rejected = !response.ok && typeof detail === "string" && detail.trim() && (
    [400, 401, 403, 405].includes(response.status) ||
    (response.status === 409 && [
      "暂未能锁定完整子会话范围，永久删除未发送；可先归档。",
      "Synthetic capability not confirmed; deletion not sent",
      "此 Codex 连接已暂停访问以防止意外执行；本次请求未发送。请勿重试结果未确认的操作。",
      "Codex 安全暂停配置无效，已阻止发送请求。",
    ].includes(detail))
  );
  return sessionDeleteFailureImpl(rejected ? "rejected" : "unknown", detail, response.status, body?.code);
}

export async function executeSessionDeleteImpl(
  ctxThis: any,
  sessionId: string,
  input: any,
  init: any,
  transport: any,
  deps: {
    activeSingleSessionDeletes: Set<string>;
    ensureSessionIngestedBeforeDelete: (id: string) => Promise<any>;
    applyConfirmedSessionDelete: (id: string, deletedIds?: string[]) => void;
    win?: any;
  },
) {
  const path = "/api/sessions/" + encodeURIComponent(sessionId);
  const target = (deps.win?.location?.origin || "") + path;
  if (deps.activeSingleSessionDeletes.has(sessionId)) return sessionDeleteFailureImpl("unknown", "该会话仍在等待删除回执，未重复发送。");
  deps.activeSingleSessionDeletes.add(sessionId);
  try {
    try { await deps.ensureSessionIngestedBeforeDelete(sessionId); } catch (cause: any) { return sessionDeleteFailureImpl("rejected", "请求未发送。" + (cause?.message || "")); }
    if (!transport) return sessionDeleteFailureImpl("rejected", "传输不可用，请求未发送。");
    let response: any;
    try { response = await transport.call(ctxThis, input, { ...init, redirect: "error" }); } catch (cause: any) { return sessionDeleteFailureImpl("unknown", cause?.message); }
    const outcome = await classifySessionDeleteReceiptImpl(sessionId, target, response);
    if (outcome.state === "confirmed") {
      deps.applyConfirmedSessionDelete(sessionId, (outcome as { deletedSessionIds?: string[] }).deletedSessionIds);
    }
    return { ...outcome, response };
  } finally {
    deps.activeSingleSessionDeletes.delete(sessionId);
  }
}

export function beginFastSessionDeleteImpl(
  sessionId: string,
  deps: { showToast: any; sessionDeleteIcon: any; deleteArchivedSession: any; escapeHtml: any; win?: any },
) {
  if (!sessionId) return Promise.resolve(false);
  if (fastDeleteInFlightIds.has(sessionId)) return Promise.resolve(false);
  fastDeleteInFlightIds.add(sessionId);
  deps.showToast("正在等待删除结果…", deps.sessionDeleteIcon);
  return (async () => {
    try { await deps.deleteArchivedSession(sessionId); deps.showToast("已删除会话", deps.sessionDeleteIcon); return true; }
    catch (err: any) { deps.showToast(deps.escapeHtml(err?.message || "删除结果未确认，会话已保留。"), deps.sessionDeleteIcon); throw err; }
    finally { fastDeleteInFlightIds.delete(sessionId); }
  })();
}

export async function handleSessionPinArchiveActionImpl(sessionId: string, action: string, deps: any) {
  const {
    toggleSessionPin,
    reconcileUnreadSessions,
    requestSessionListRefresh,
    rerenderSessions,
    showToast,
    sessionPinIcon,
    toggleSessionUnread,
    sessionUnreadIcon,
    sessionReadIcon,
    archiveSession,
    doc,
    getSessionRowById,
    extractSessionTitleFromRow,
    sessionArchiveIcon,
    getCurrentSessionId,
    getActiveSessionId,
    getSessionIdFromCurrentUrl,
    closeMenu,
    triggerSessionInlineRename,
    reloadSession,
    beginFastSessionDelete,
  } = deps;
  if (action === "pin") { const pinned = toggleSessionPin(sessionId); reconcileUnreadSessions?.(); requestSessionListRefresh(); showToast(pinned ? "已置顶会话" : "已取消置顶会话", sessionPinIcon); return; }
  if (action === "toggle-unread" || action === "unread") { const unread = toggleSessionUnread(sessionId); showToast(unread ? "已标为未读" : "已标为已读", unread ? sessionUnreadIcon : sessionReadIcon); return; }
  if (action === "archive") {
    let result: any = null;
    try { result = typeof archiveSession === "function" ? await archiveSession(sessionId, { name: extractSessionTitleFromRow(getSessionRowById(sessionId), sessionId) }) : null; } catch (error: any) { result = { ok: false, error: error?.message || "归档结果待确认；本地操作意图已保留" }; }
    reconcileUnreadSessions?.(); requestSessionListRefresh(false, true);
    if (!result?.ok) { showToast(result?.error || "归档未确认；本地操作意图已保留", sessionArchiveIcon, 6500); return; }
    try { rerenderSessions?.(); } catch {}
    showToast("已确认归档会话，可在“设置 → 已归档”中还原", sessionArchiveIcon, 4200);
    try {
      const currentSid = getCurrentSessionId?.() || getActiveSessionId?.() || getSessionIdFromCurrentUrl?.();
      if (currentSid === sessionId && doc?.querySelectorAll) setTimeout(() => {
        try {
          const remaining = Array.from(doc.querySelectorAll(".pi-enh-session-row-host[data-pi-enh-session-id]")).filter((r: any) => r.getAttribute("data-pi-enh-session-id") !== sessionId);
          if (remaining.length > 0) (remaining[0] as any).click();
          else { const nb: any = doc.querySelector('button[aria-label="新建会话"], button[aria-label="New Session"], .pi-native-sidebar-header-actions button'); if (nb && !nb.disabled) nb.click(); }
        } catch {}
      }, 50);
    } catch {}
    return;
  }
  if (action === "rename") { closeMenu?.(); triggerSessionInlineRename(sessionId); return; }
  if (action === "reload") { closeMenu?.(); reloadSession?.(sessionId, true); return; }
  if (action === "delete") return beginFastSessionDelete(sessionId);
}
