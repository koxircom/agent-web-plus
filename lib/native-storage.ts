/* eslint-disable @typescript-eslint/no-explicit-any */
import { createNativeNotificationPolicy } from "./native-notifications";
import { showNativeToast } from "./native-toast";

export function safeSetLocalStorage(key: string, value: string, storageArg?: any): boolean {
  const storage = storageArg ?? (typeof localStorage !== "undefined" ? localStorage : null);
  if (!storage) return false;
  try {
    storage.setItem(key, value);
    return true;
  } catch (e: any) {
    if (e && (e.name === "QuotaExceededError" || e.code === 22 || e.number === -2147024882)) {
      try {
        for (let i = storage.length - 1; i >= 0; i--) {
          const k = storage.key(i);
          if (k && (k.startsWith("pi-enh-tmp:") || k.startsWith("draft-temp-") || k.startsWith("pi-enh-log:"))) {
            storage.removeItem(k);
          }
        }
        storage.setItem(key, value);
        return true;
      } catch {}
    }
    return false;
  }
}

export function createNotificationRuntimeController(deps: { window?: any; localStorage?: any } = {}) {
  const win = deps.window ?? (typeof window !== "undefined" ? window : null);
  let fallback: ReturnType<typeof createNativeNotificationPolicy> | null = null;
  const policy = () => {
    const p = win?.__PI_NATIVE_NOTIFICATION_POLICY__;
    if (p?.version === 1) return p;
    if (!fallback) {
      const targetWindow = win
        ? (win.localStorage || !deps.localStorage ? win : { ...win, localStorage: deps.localStorage })
        : (deps.localStorage ? { localStorage: deps.localStorage } : null);
      fallback = createNativeNotificationPolicy({ targetWindow });
    }
    return fallback;
  };
  return {
    isNotificationEnabled: (id: string) => Boolean(policy().isEnabled(id)),
    recordNotificationEvent: (msg: string, type = "info", ch = "native", id: string | null = null) =>
      Boolean(policy().record(msg, type, ch, id)),
  };
}

export function createCoreUiRuntime(deps: {
  window?: any;
  document?: any;
  addManagedTimeout: (fn: () => void, ms: number) => any;
  clearManagedTimeout?: (id: any) => void;
  recordNotificationEvent: (msg: string, level: string, channel: string, settingId: string) => boolean | void;
  activeCleanups?: Array<() => void>;
}) {
  const doc = deps.document ?? (typeof document !== "undefined" ? document : null);
  let toastEl: any = null;
  let toastTimer: any = null;
  const dismissToast = (_immediate = false): void => {
    if (toastTimer) { deps.clearManagedTimeout?.(toastTimer); toastTimer = null; }
    if (toastEl) { try { toastEl.remove(); } catch {} toastEl = null; }
  };
  const showToast = (message: string, _iconSvg?: string, durationMs?: number, settingId = "enhancement-toast"): void => {
    if (!doc || deps.recordNotificationEvent(message, "info", "toast", settingId) === false) return;
    if (typeof document !== "undefined" && doc === document) {
      showNativeToast(message, durationMs);
      return;
    }
    dismissToast(true);
    toastEl = doc.createElement("div");
    toastEl.className = "pi-enh-toast";
    toastEl.setAttribute("role", "status");
    doc.body?.appendChild(toastEl);
    const duration = typeof durationMs === "number" && Number.isFinite(durationMs) ? Math.max(0, durationMs) : 2400;
    toastTimer = deps.addManagedTimeout(() => dismissToast(false), duration);
  };
  deps.activeCleanups?.push(() => dismissToast(true));
  return { dismissToast, showToast };
}
