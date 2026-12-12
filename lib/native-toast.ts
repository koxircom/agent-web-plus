/* eslint-disable @typescript-eslint/no-explicit-any */
let activeToastEl: HTMLElement | null = null;
let toastTimer: ReturnType<typeof setTimeout> | null = null;
let toastRemoveTimer: ReturnType<typeof setTimeout> | null = null;

function dismissToast(immediate = false): void {
  if (toastTimer !== null) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
  if (toastRemoveTimer !== null) {
    clearTimeout(toastRemoveTimer);
    toastRemoveTimer = null;
  }
  if (!activeToastEl) return;
  const el = activeToastEl;
  activeToastEl = null;
  el.classList?.remove?.("show");
  if (immediate) {
    try { el.remove(); } catch {}
  } else {
    toastRemoveTimer = setTimeout(() => {
      try { el.remove(); } catch {}
    }, 220);
  }
}

/** Lightweight native toast matching .pi-enh-toast without innerHTML injection. */
export function showNativeToast(message: string, durationMs?: number): void {
  if (typeof document === "undefined" || !document.body) return;
  dismissToast(true);

  const el = document.createElement("div");
  el.className = "pi-enh-toast";
  el.setAttribute("role", "status");
  el.setAttribute("aria-live", "polite");
  el.style.position = "fixed";
  el.style.top = "16px";
  el.style.left = "50%";
  el.style.zIndex = "100000";

  const msgStr = String(message || "");
  const isErrorMsg = /失败|错误|异常|超时|无法|拒绝|拦截|未通过/.test(msgStr);
  const isLoadingMsg = !isErrorMsg && !/完成|成功|已/.test(msgStr) && /正在|下载|更新中|加载中|刷新中|连接中|同步中/.test(msgStr);
  if (isErrorMsg) el.setAttribute("data-toast-level", "error");
  else if (isLoadingMsg) el.setAttribute("data-toast-level", "loading");

  const textSpan = document.createElement("span");
  textSpan.setAttribute("data-pi-enh-toast-text", "");
  textSpan.textContent = msgStr;

  const dismissBtn = document.createElement("button");
  dismissBtn.type = "button";
  dismissBtn.className = "pi-enh-toast-dismiss";
  dismissBtn.setAttribute("data-pi-enh-toast-dismiss", "");
  dismissBtn.setAttribute("aria-label", "关闭提示");
  dismissBtn.title = "关闭";
  dismissBtn.textContent = "×";
  dismissBtn.addEventListener("click", () => dismissToast(false));

  el.appendChild(textSpan);
  el.appendChild(dismissBtn);
  document.body.appendChild(el);
  activeToastEl = el;

  void el.offsetWidth;
  el.classList?.add?.("show");

  const defaultDuration = isErrorMsg ? 4200 : isLoadingMsg ? 15000 : 2400;
  const duration = typeof durationMs === "number" && Number.isFinite(durationMs)
    ? Math.max(0, durationMs)
    : defaultDuration;
  toastTimer = setTimeout(() => dismissToast(false), duration);
}
