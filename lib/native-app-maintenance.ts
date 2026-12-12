export interface PiInstanceInfo {
  id: string;
  type: "process" | "container";
  displayName: string;
  bridgeCandidateUrls: string[];
  manualCommand: string;
  isSynology?: boolean;
  containerName?: string;
  statusApi?: string;
  restartApi?: string;
  targetParam?: string;
  probePath?: string;
}

export interface MaintenanceToastFn {
  (message: string, icon?: unknown, duration?: number): void;
}

export interface NativeMaintenanceDeps {
  showToast?: MaintenanceToastFn;
  saveCurrentSessionScrollForReload?: () => string | null | undefined;
  scrollStorageKey?: string;
  instanceInfo?: PiInstanceInfo;
}

export interface ForceReloadState {
  status: "loading" | "success" | "failed";
  error: string | null;
  total: number;
  completed: number;
  failed: number;
  urls: string[];
}

export interface NativeMaintenanceBridgeApi {
  forceHardReloadApp: (deps?: NativeMaintenanceDeps) => Promise<boolean>;
  resolveCurrentPiInstanceInfo: () => PiInstanceInfo;
  resolveWindowsPiBridgeUrl: () => Promise<string>;
  resolveTargetPiBridge: (instanceInfo: PiInstanceInfo) => Promise<string>;
  triggerManualRestartPiWebModal: (deps?: NativeMaintenanceDeps) => void;
  executePiWebRestartWithProbe: (
    backdrop: HTMLElement,
    modal: HTMLElement,
    deps?: NativeMaintenanceDeps,
  ) => Promise<void>;
}

const LOADER_KEYS = [
  "pi-enh-cached-asset-build",
  "pi-enh-loader-cache",
  "pi-enh-asset-build",
] as const;

let isForceReloading = false;

export function resetForceReloadLockForTest(): void {
  isForceReloading = false;
}

export function resolveCurrentPiInstanceInfo(): PiInstanceInfo {
  return {
    id: "current-origin",
    type: "process",
    displayName: "Agent Web Plus 当前实例",
    bridgeCandidateUrls: [],
    manualCommand: "agent-web",
  };
}

export function isAllowedHardReloadStaticAsset(
  raw: string,
  currentOrigin: string,
  baseHref: string,
): { kind: "root" | "static"; href: string } | null {
  if (!raw || typeof raw !== "string") return null;
  if (raw.startsWith("//")) return null;
  if (raw.includes("..") || raw.includes("\\")) return null;

  if (raw.includes("://")) {
    try {
      const parsedOrigin = new URL(raw, baseHref).origin;
      if (parsedOrigin !== currentOrigin) return null;
    } catch {
      return null;
    }
  }

  let normalizedPath = raw;
  if (
    normalizedPath.includes("://") ||
    normalizedPath.includes("?") ||
    normalizedPath.includes("#")
  ) {
    try {
      normalizedPath = new URL(normalizedPath, baseHref).pathname;
    } catch {
      return null;
    }
  }

  if (normalizedPath.startsWith("_next/static/")) {
    normalizedPath = "/" + normalizedPath;
  } else if (normalizedPath.startsWith("static/")) {
    normalizedPath = "/_next/" + normalizedPath;
  }

  if (
    normalizedPath === "/pi-web-enhancements.js" ||
    normalizedPath === "/pi-web-enhancement-loader.js"
  ) {
    try {
      const parsed = new URL(normalizedPath, baseHref);
      parsed.hash = "";
      if (parsed.origin === currentOrigin) {
        return { kind: "root", href: parsed.href };
      }
    } catch {
      return null;
    }
    return null;
  }

  if (!normalizedPath.startsWith("/_next/static/")) return null;
  if (!/\.(?:js|css)$/.test(normalizedPath)) return null;
  if (!/^\/_next\/static\/[a-zA-Z0-9_\-./]+$/.test(normalizedPath)) return null;

  const segments = normalizedPath.split("/").filter(Boolean);
  for (const seg of segments) {
    if (seg === "." || seg === ".." || !/^[a-zA-Z0-9_\-.]+$/.test(seg)) {
      return null;
    }
  }

  try {
    const parsed = new URL(normalizedPath, baseHref);
    parsed.hash = "";
    if (parsed.origin === currentOrigin) {
      return { kind: "static", href: parsed.href };
    }
  } catch {
    return null;
  }
  return null;
}

export async function resolveWindowsPiBridgeUrl(
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const candidates = ["http://127.0.0.1:30149", "http://localhost:30149"];
  for (const candidate of candidates) {
    try {
      const response = await fetchImpl(`${candidate}/ping?_t=${Date.now()}`, {
        cache: "no-store",
        signal: AbortSignal.timeout(1200),
      });
      const identity = (await response.json()) as {
        ok?: boolean;
        service?: string;
      } | null;
      if (
        response.ok &&
        identity?.ok === true &&
        identity?.service === "pi-local-bridge"
      ) {
        return candidate;
      }
    } catch {
      // Ignore unreachable candidate.
    }
  }
  throw new Error("Windows 本地桥接未运行（127.0.0.1:30149）");
}

export async function resolveTargetPiBridge(
  instanceInfo: PiInstanceInfo,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const candidates = instanceInfo?.bridgeCandidateUrls || [];
  for (const cand of candidates) {
    try {
      const response = await fetchImpl(`${cand}/ping?_t=${Date.now()}`, {
        cache: "no-store",
        signal: AbortSignal.timeout(1500),
      });
      const identity = (await response.json().catch(() => null)) as {
        ok?: boolean;
        service?: string;
        isSynology?: boolean;
      } | null;
      if (response.ok && identity?.ok === true) {
        if (instanceInfo.isSynology) {
          if (
            identity.service === "syno-enhancement-sync" ||
            identity.isSynology === true
          ) {
            return cand;
          }
        } else if (
          identity.service === "pi-local-bridge" ||
          identity.service === "syno-enhancement-sync"
        ) {
          return cand;
        }
      }
    } catch {
      // Ignore unreachable candidate.
    }
  }
  throw new Error(
    `未连接到 ${instanceInfo?.displayName || "目标实例"} 对应的管理桥接服务 (${candidates[0] || "30149"})`,
  );
}

export async function forceHardReloadApp(
  deps: NativeMaintenanceDeps = {},
): Promise<boolean> {
  if (isForceReloading) return false;
  if (typeof window === "undefined" || typeof document === "undefined") {
    return false;
  }
  isForceReloading = true;

  const w = window as unknown as Record<string, unknown>;
  const notifyToast = deps.showToast;

  w.__PI_ENH_FORCE_RELOAD_STATE__ = {
    status: "loading",
    error: null,
    total: 0,
    completed: 0,
    failed: 0,
    urls: [],
  } satisfies ForceReloadState;

  const updateReloadProgressToast = (text: string) => {
    const activeTextEl = document.querySelector(
      ".pi-enh-toast[data-toast-level='loading'] [data-pi-enh-toast-text]",
    );
    if (activeTextEl) {
      activeTextEl.textContent = text;
      return;
    }
    notifyToast?.(text);
  };

  notifyToast?.("正在下载最新页面资源…");

  let preservedScrollMemory: string | null = null;
  try {
    preservedScrollMemory = deps.saveCurrentSessionScrollForReload?.() ?? null;
  } catch {
    preservedScrollMemory = null;
  }

  const STALL_TIMEOUT_MS = 20000;
  const MAX_TOTAL_BUDGET_MS = 65000;
  const getMonotonicNow = () =>
    typeof performance !== "undefined" && typeof performance.now === "function"
      ? performance.now()
      : Date.now();
  const reloadStartTs = getMonotonicNow();
  const controller = new AbortController();
  let budgetTimer: ReturnType<typeof setTimeout> | null = null;

  const touchProgress = () => {
    if (controller.signal.aborted) return;
    if (budgetTimer) clearTimeout(budgetTimer);
    const elapsed = getMonotonicNow() - reloadStartTs;
    const remainingCap = MAX_TOTAL_BUDGET_MS - elapsed;
    if (remainingCap <= 0) {
      controller.abort(new Error("资源下载超时（超过65秒总预算）"));
      return;
    }
    const nextTimeout = Math.min(STALL_TIMEOUT_MS, remainingCap);
    budgetTimer = setTimeout(() => {
      controller.abort(new Error("资源下载超时（超过20秒无进展）"));
    }, nextTimeout);
  };

  touchProgress();

  function withinBudget<T>(promise: Promise<T>, softStepLimitMs: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const onAbort = () =>
        reject(controller.signal.reason || new Error("资源下载超时"));
      if (controller.signal.aborted) {
        onAbort();
        return;
      }
      let stepTimer: ReturnType<typeof setTimeout> | null = null;
      if (Number.isFinite(softStepLimitMs) && softStepLimitMs > 0) {
        stepTimer = setTimeout(() => {
          controller.signal.removeEventListener("abort", onAbort);
          reject(new Error("操作超时（步骤超时）"));
        }, softStepLimitMs);
      }
      controller.signal.addEventListener("abort", onAbort, { once: true });
      Promise.resolve(promise)
        .then(resolve, reject)
        .finally(() => {
          if (stepTimer) clearTimeout(stepTimer);
          controller.signal.removeEventListener("abort", onAbort);
        });
    });
  }

  let completedAssetsCount = 0;
  let totalAssetsCount = 0;
  const staticUrls = new Set<string>();

  try {
    if (
      typeof navigator !== "undefined" &&
      "serviceWorker" in navigator &&
      typeof navigator.serviceWorker.getRegistrations === "function"
    ) {
      const registrations = await withinBudget(
        navigator.serviceWorker.getRegistrations(),
        3500,
      );
      if (Array.isArray(registrations)) {
        for (const reg of registrations) {
          let isPiRootSw = false;
          try {
            const swUrl =
              reg.active?.scriptURL ||
              reg.installing?.scriptURL ||
              reg.waiting?.scriptURL;
            if (swUrl) {
              const parsedSw = new URL(swUrl, window.location.href);
              if (
                parsedSw.origin === window.location.origin &&
                parsedSw.pathname === "/sw.js" &&
                reg.scope === new URL("/", window.location.origin).href
              ) {
                isPiRootSw = true;
              }
            }
          } catch {
            // Ignore URL parse error.
          }
          if (isPiRootSw) {
            await withinBudget(reg.unregister(), 3500);
          }
        }
      }
    }

    touchProgress();

    if (
      "caches" in window &&
      typeof window.caches.keys === "function"
    ) {
      const names = await withinBudget(window.caches.keys(), 3500);
      if (Array.isArray(names)) {
        const piCacheNames = names.filter(
          (name) => typeof name === "string" && name.startsWith("pi-web-"),
        );
        for (const name of piCacheNames) {
          await withinBudget(window.caches.delete(name), 3500);
        }
        touchProgress();
      }
    }

    if (preservedScrollMemory && deps.scrollStorageKey) {
      try {
        window.sessionStorage.setItem(deps.scrollStorageKey, preservedScrollMemory);
      } catch {
        // Ignore storage errors.
      }
    }
    try {
      for (const keyName of LOADER_KEYS) {
        try {
          window.localStorage.removeItem(keyName);
        } catch {
          // Ignore storage errors.
        }
        try {
          window.sessionStorage.removeItem(keyName);
        } catch {
          // Ignore storage errors.
        }
      }
    } catch {
      // Ignore storage errors.
    }

    const currentUrl = new URL(window.location.href);
    currentUrl.searchParams.set("_bust", Date.now().toString());
    const htmlRes = await fetch(currentUrl.href, {
      method: "GET",
      cache: "no-store",
      signal: controller.signal,
      headers: {
        "Cache-Control": "no-cache, no-store, must-revalidate",
        Pragma: "no-cache",
        Expires: "0",
      },
    });
    touchProgress();
    if (!htmlRes.ok) {
      throw new Error(`获取最新页面失败: HTTP ${htmlRes.status}`);
    }

    const htmlContentType = (
      htmlRes.headers.get("content-type") || ""
    ).toLowerCase();
    if (!htmlContentType.includes("text/html")) {
      throw new Error(
        `最新页面类型不匹配(${htmlContentType || "未知"})，非有效HTML`,
      );
    }

    if (htmlRes.redirected && htmlRes.url) {
      const redirectedUrl = new URL(htmlRes.url);
      if (
        redirectedUrl.pathname.includes("/login") ||
        redirectedUrl.pathname.includes("/signin")
      ) {
        throw new Error("页面已重定向至登录页，请重新登录");
      }
    }

    const htmlText = await htmlRes.text();
    touchProgress();

    const rawUrls = new Set<string>();
    try {
      const doc = new DOMParser().parseFromString(htmlText, "text/html");
      doc.querySelectorAll("script[src]").forEach((s) => {
        const src = s.getAttribute("src");
        if (src) rawUrls.add(src);
      });
      doc.querySelectorAll('link[rel="stylesheet"]').forEach((l) => {
        const href = l.getAttribute("href");
        if (href) rawUrls.add(href);
      });
      doc.querySelectorAll('link[rel="preload"]').forEach((l) => {
        const as = l.getAttribute("as");
        if (as === "script" || as === "style") {
          const href = l.getAttribute("href");
          if (href) rawUrls.add(href);
        }
      });
    } catch (parseErr) {
      console.warn("[Pi Enh] DOMParser parse html failed:", parseErr);
    }

    const staticRegex =
      /(?:["'`(\[\s,:=]|^)(?:\\+)?((?:(?:https?:)?\/\/[^\s"\\><'`]+|(?:(?:\/_next\/|_next\/)static\/|static\/(?:chunks|css)\/)[a-zA-Z0-9_\-./]+\.(?:js|css)))(?=(?:\\+)?["'`)\]\s,;:]|$)/g;
    let match: RegExpExecArray | null;
    while ((match = staticRegex.exec(htmlText)) !== null) {
      if (match[1]) {
        rawUrls.add(match[1]);
      }
    }

    rawUrls.add("/pi-web-enhancements.js");
    rawUrls.add("/pi-web-enhancement-loader.js");

    const currentOrigin = window.location.origin;
    let nextStaticCount = 0;
    rawUrls.forEach((raw) => {
      const accepted = isAllowedHardReloadStaticAsset(
        raw,
        currentOrigin,
        window.location.href,
      );
      if (!accepted) return;
      staticUrls.add(accepted.href);
      if (accepted.kind === "static") nextStaticCount += 1;
    });

    if (nextStaticCount === 0) {
      throw new Error("最新HTML未检测到有效Next.js静态资源，取消刷新以防白屏");
    }

    const urlList = Array.from(staticUrls);
    totalAssetsCount = urlList.length;

    w.__PI_ENH_FORCE_RELOAD_STATE__ = {
      status: "loading",
      error: null,
      total: totalAssetsCount,
      completed: 0,
      failed: 0,
      urls: urlList.slice(),
    } satisfies ForceReloadState;

    let nextIdx = 0;
    const concurrency = Math.min(6, Math.max(1, urlList.length));

    const worker = async () => {
      while (nextIdx < urlList.length) {
        if (controller.signal.aborted) {
          throw controller.signal.reason || new Error("刷新操作已中断或超时");
        }
        const idx = nextIdx++;
        const assetUrl = urlList[idx];
        const res = await fetch(assetUrl, {
          method: "GET",
          cache: "reload",
          signal: controller.signal,
        });
        touchProgress();
        if (!res.ok) {
          throw new Error(`静态资源拉取失败(${res.status}): ${assetUrl}`);
        }
        const ct = (res.headers.get("content-type") || "").toLowerCase();
        const parsedAsset = new URL(assetUrl);
        const isCss = parsedAsset.pathname.endsWith(".css");
        const isJs = parsedAsset.pathname.endsWith(".js");
        if (isCss && !ct.includes("text/css")) {
          throw new Error(`CSS资源类型不匹配(${ct}): ${assetUrl}`);
        }
        if (isJs && !ct.includes("javascript") && !ct.includes("ecmascript")) {
          throw new Error(`JS资源类型不匹配(${ct}): ${assetUrl}`);
        }
        await res.text();
        if (controller.signal.aborted) {
          throw controller.signal.reason || new Error("刷新已取消");
        }
        completedAssetsCount++;
        const stateObj = w.__PI_ENH_FORCE_RELOAD_STATE__ as ForceReloadState;
        stateObj.completed = completedAssetsCount;
        touchProgress();
        if (totalAssetsCount > 3) {
          updateReloadProgressToast(
            `正在更新页面资源 (${completedAssetsCount}/${totalAssetsCount})…`,
          );
        }
      }
    };

    if (urlList.length > 0) {
      await Promise.all(Array.from({ length: concurrency }, () => worker()));
    }

    if (budgetTimer) clearTimeout(budgetTimer);

    let targetHref = window.location.href;
    try {
      const targetUrl = new URL(window.location.href);
      targetUrl.searchParams.delete("_bust");
      targetUrl.searchParams.set("_reload", Date.now().toString());
      targetHref = targetUrl.href;
    } catch {
      // Keep original href.
    }

    notifyToast?.("资源下载完成，正在刷新…");
    w.__PI_ENH_FORCE_RELOAD_STATE__ = {
      status: "success",
      error: null,
      total: totalAssetsCount,
      completed: completedAssetsCount,
      failed: 0,
      urls: urlList.slice(),
    } satisfies ForceReloadState;

    setTimeout(() => {
      try {
        window.location.replace(targetHref);
      } catch {
        window.location.href = targetHref;
      }
    }, 100);
    return true;
  } catch (err) {
    controller.abort();
    if (budgetTimer) clearTimeout(budgetTimer);
    isForceReloading = false;
    const msg = err instanceof Error ? err.message : String(err);
    w.__PI_ENH_FORCE_RELOAD_STATE__ = {
      status: "failed",
      error: msg,
      total: totalAssetsCount,
      completed: completedAssetsCount,
      failed: Math.max(1, totalAssetsCount - completedAssetsCount),
      urls: totalAssetsCount > 0 ? Array.from(staticUrls) : [],
    } satisfies ForceReloadState;
    console.error("[Pi Enh] 强刷失败:", err);
    notifyToast?.(`更新失败: ${msg || "资源下载异常"}，请重试`);
    return false;
  }
}

function copyTextWithFallback(text: string): void {
  if (!text) return;
  const fallbackExecCopy = (str: string) => {
    try {
      const ta = document.createElement("textarea");
      ta.value = str;
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      ta.style.top = "-9999px";
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    } catch {
      // Ignore clipboard fallback errors.
    }
  };
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).catch(() => fallbackExecCopy(text));
  } else {
    fallbackExecCopy(text);
  }
}

export async function executePiWebRestartWithProbe(
  backdrop: HTMLElement,
  modal: HTMLElement,
  deps: NativeMaintenanceDeps = {},
): Promise<void> {
  const instanceInfo = deps.instanceInfo ?? resolveCurrentPiInstanceInfo();
  modal.className = "pi-enh-restart-modal pi-enh-probe-card";
  modal.innerHTML = `
      <div class="pi-enh-probe-spinner"></div>
      <h3 class="pi-enh-probe-title">${instanceInfo.displayName} 重启中…</h3>
      <p class="pi-enh-probe-desc">${instanceInfo.type === "container"
        ? `正在通过群晖宿主机管理服务重启容器 ${instanceInfo.containerName}。确认容器服务恢复后才会更新状态。`
        : `正在通过此电脑的本地桥接服务重启 Windows Pi Web。确认本机服务恢复后才会更新状态。`}</p>
      <div class="pi-enh-probe-status">📡 正在向管理桥接服务发送重启信号…</div>
      <div class="pi-enh-probe-actions" style="margin-top: 10px; display: flex; gap: 8px;">
        <button type="button" class="pi-enh-restart-btn-cancel pi-enh-probe-close-btn" style="font-size: 11px; padding: 5px 12px;">关闭遮罩</button>
        <button type="button" class="pi-enh-restart-btn-cancel pi-enh-probe-reload-btn" style="font-size: 11px; padding: 5px 12px; color: var(--accent); border-color: color-mix(in srgb, var(--accent) 30%, transparent);">立即手动刷新</button>
      </div>
    `;

  const statusEl = modal.querySelector<HTMLElement>(".pi-enh-probe-status");
  const titleEl = modal.querySelector<HTMLElement>(".pi-enh-probe-title");
  let probeInterval: ReturnType<typeof setInterval> | null = null;
  let probeStopped = false;
  modal.querySelector(".pi-enh-probe-close-btn")?.addEventListener("click", () => {
    probeStopped = true;
    if (probeInterval) clearInterval(probeInterval);
    backdrop.remove();
  });
  modal.querySelector(".pi-enh-probe-reload-btn")?.addEventListener("click", () => {
    probeStopped = true;
    if (probeInterval) clearInterval(probeInterval);
    window.location.reload();
  });

  const addManualRestartFallback = () => {
    if (modal.querySelector(".pi-enh-probe-fallback")) return;
    const fallbackBox = document.createElement("div");
    fallbackBox.className = "pi-enh-probe-fallback";
    fallbackBox.innerHTML = `
        <div class="pi-enh-probe-fallback-title">提示：如需在终端手动执行匹配脚本</div>
        <div style="font-family: monospace; font-size: 11px; background: rgba(0,0,0,0.35); padding: 6px 8px; border-radius: 4px; overflow-x: auto; white-space: nowrap; margin-bottom: 6px;">
          ${instanceInfo.manualCommand}
        </div>
        <button type="button" class="pi-enh-btn-sm pi-enh-probe-copy-btn">
          📋 复制重启命令
        </button>
      `;
    fallbackBox.querySelector("button")?.addEventListener("click", (event) => {
      const button = event.currentTarget as HTMLButtonElement | null;
      try {
        copyTextWithFallback(instanceInfo.manualCommand);
      } catch {
        // Ignore clipboard errors.
      }
      if (!button) return;
      button.textContent = "已复制 √";
      setTimeout(() => {
        if (button.isConnected) button.textContent = "📋 复制重启命令";
      }, 2000);
    });
    modal.insertBefore(fallbackBox, modal.querySelector(".pi-enh-probe-actions"));
  };

  let bridgeUrl: string | null = null;
  let initialPiWebRunning = false;
  let bridgeSuccess = false;

  if (instanceInfo.isSynology) {
    try {
      bridgeUrl = await resolveTargetPiBridge(instanceInfo);
      if (probeStopped) return;
      const beforeResponse = await fetch(`${bridgeUrl}${instanceInfo.statusApi || ""}`, {
        cache: "no-store",
        signal: AbortSignal.timeout(2000),
      });
      const beforeStatus = (await beforeResponse.json().catch(() => null)) as {
        running?: boolean;
      } | null;
      initialPiWebRunning = beforeStatus?.running === true;

      const res = await fetch(`${bridgeUrl}${instanceInfo.restartApi || ""}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target: instanceInfo.targetParam }),
        signal: AbortSignal.timeout(3500),
      });
      const result = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        message?: string;
      } | null;
      if (!res.ok || result?.ok !== true) {
        throw new Error(
          result?.error || result?.message || `重启请求失败 (HTTP ${res.status})`,
        );
      }
      bridgeSuccess = true;
      if (statusEl) {
        statusEl.textContent = `⚡ 宿主机重启指令已送达，正在等待容器 ${instanceInfo.containerName} 重启…`;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn("[Pi Enh] Synology Pi Web restart bridge failed:", err);
      if (titleEl) titleEl.textContent = "重启未执行";
      if (statusEl) {
        statusEl.style.color = "var(--pi-enh-probe-error-color, #b91c1c)";
        statusEl.style.background = "rgba(239, 68, 68, 0.1)";
        statusEl.style.borderColor = "rgba(239, 68, 68, 0.3)";
        statusEl.textContent = `⚠️ 未连接到宿主机管理服务；本次没有执行重启。${msg ? ` (${msg})` : ""}`;
      }
    }
  } else {
    try {
      bridgeUrl = await resolveWindowsPiBridgeUrl();
      if (probeStopped) return;
      const beforeResponse = await fetch(`${bridgeUrl}/pi-web-status`, {
        cache: "no-store",
        signal: AbortSignal.timeout(1500),
      });
      const beforeStatus = (await beforeResponse.json()) as {
        service?: string;
        running?: boolean;
      };
      if (
        !beforeResponse.ok ||
        beforeStatus?.service !== "pi-local-bridge" ||
        typeof beforeStatus.running !== "boolean"
      ) {
        throw new Error("Windows 桥接服务未返回有效的 Pi Web 状态");
      }
      initialPiWebRunning = beforeStatus.running;

      const res = await fetch(`${bridgeUrl}/restart-pi-web`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(3000),
      });
      const result = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
      } | null;
      if (!res.ok || result?.ok !== true) {
        throw new Error(result?.error || `重启请求失败 (HTTP ${res.status})`);
      }
      bridgeSuccess = true;
      if (statusEl) {
        statusEl.textContent = "⚡ Windows 重启指令已送达，正在检查本机 30141…";
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn("[Pi Enh] Windows Pi Web restart bridge failed:", err);
      if (titleEl) titleEl.textContent = "重启未执行";
      if (statusEl) {
        statusEl.style.color = "var(--pi-enh-probe-error-color, #b91c1c)";
        statusEl.textContent = `❌ 未连接到 Windows 本地桥接；本次没有执行重启。${msg ? ` (${msg})` : ""}`;
      }
    }
  }

  if (!bridgeSuccess) {
    addManualRestartFallback();
    return;
  }

  let attempts = 0;
  const maxAttempts = 60;
  let sawServerDown = !initialPiWebRunning;
  let probeInFlight = false;

  probeInterval = setInterval(async () => {
    if (probeStopped || probeInFlight) return;
    probeInFlight = true;
    attempts++;

    try {
      if (instanceInfo.isSynology) {
        let containerRunning = false;
        let webResponding = false;
        try {
          const checkRes = await fetch(
            `${bridgeUrl}${instanceInfo.statusApi || ""}&_t=${Date.now()}`,
            { cache: "no-store", signal: AbortSignal.timeout(1200) },
          );
          const checkData = (await checkRes.json().catch(() => null)) as {
            running?: boolean;
          } | null;
          if (checkRes.ok && checkData?.running === true) {
            containerRunning = true;
          }
        } catch {
          // Ignore transient status poll failures.
        }

        try {
          const webRes = await fetch(
            `${instanceInfo.probePath || "/login"}?_t=${Date.now()}`,
            { cache: "no-store", signal: AbortSignal.timeout(1200) },
          );
          if ([200, 302, 307, 308].includes(webRes.status)) {
            webResponding = true;
          }
        } catch {
          // Ignore transient probe failures.
        }

        if (!containerRunning && !webResponding) {
          sawServerDown = true;
          if (statusEl) {
            statusEl.textContent = `📡 容器 ${instanceInfo.containerName} 已停止，等待重新拉起 (${attempts}/${maxAttempts})…`;
          }
        } else if (webResponding && (sawServerDown || attempts >= 3)) {
          probeStopped = true;
          if (probeInterval) clearInterval(probeInterval);
          if (titleEl) titleEl.textContent = `${instanceInfo.displayName} 已恢复`;
          if (statusEl) {
            statusEl.style.color = "var(--pi-enh-probe-success-color, #15803d)";
            statusEl.style.borderColor = "rgba(74, 222, 128, 0.3)";
            statusEl.style.background = "rgba(74, 222, 128, 0.1)";
            statusEl.textContent = `🎉 ${instanceInfo.displayName} 已恢复！正在重新加载…`;
          }
          const spinner = modal.querySelector<HTMLElement>(".pi-enh-probe-spinner");
          if (spinner) {
            spinner.style.borderTopColor =
              "var(--pi-enh-probe-success-color, #15803d)";
          }
          setTimeout(() => {
            window.location.reload();
          }, 800);
          return;
        } else if (statusEl) {
          statusEl.textContent = `⏳ 重启指令已送达，正在探活 ${instanceInfo.displayName} (${attempts}/${maxAttempts})…`;
        }
      } else {
        const checkRes = await fetch(`${bridgeUrl}/pi-web-status?_t=${Date.now()}`, {
          cache: "no-store",
          signal: AbortSignal.timeout(1000),
        });
        const checkStatus = (await checkRes.json()) as {
          service?: string;
          running?: boolean;
        };
        if (
          !checkRes.ok ||
          checkStatus?.service !== "pi-local-bridge" ||
          typeof checkStatus.running !== "boolean"
        ) {
          throw new Error("Windows 本机服务状态响应无效");
        }

        if (!checkStatus.running) {
          sawServerDown = true;
          if (statusEl) {
            statusEl.textContent = `📡 Windows Pi Web 已停止，等待重新启动 (${attempts}/${maxAttempts})…`;
          }
        } else if (sawServerDown) {
          probeStopped = true;
          if (probeInterval) clearInterval(probeInterval);
          if (titleEl) titleEl.textContent = "Windows Pi Web 已恢复";
          if (statusEl) {
            statusEl.style.color = "var(--pi-enh-probe-success-color, #15803d)";
            statusEl.style.borderColor = "rgba(74, 222, 128, 0.3)";
            statusEl.style.background = "rgba(74, 222, 128, 0.1)";
            statusEl.textContent = "🎉 Windows Pi Web 已恢复！正在打开本机服务…";
          }
          const spinner = modal.querySelector<HTMLElement>(".pi-enh-probe-spinner");
          if (spinner) {
            spinner.style.borderTopColor =
              "var(--pi-enh-probe-success-color, #15803d)";
          }
          const currentHost = String(window.location.hostname || "").toLowerCase();
          const alreadyOnWindowsPiWeb = [
            "127.0.0.1",
            "localhost",
            "10.0.0.89",
          ].includes(currentHost);
          setTimeout(() => {
            if (alreadyOnWindowsPiWeb) window.location.reload();
            else window.location.assign("http://127.0.0.1:30141/");
          }, 800);
          return;
        } else if (attempts >= 20) {
          probeStopped = true;
          if (probeInterval) clearInterval(probeInterval);
          if (titleEl) titleEl.textContent = "重启未能确认";
          if (statusEl) {
            statusEl.style.color = "var(--pi-enh-probe-error-color, #b91c1c)";
            statusEl.textContent =
              "❌ 已收到重启请求，但 Windows 30141 服务始终未中断；未能确认重启，请检查 Windows 端日志。";
          }
          addManualRestartFallback();
          return;
        } else if (statusEl) {
          statusEl.textContent = `⏳ 重启指令已送达，等待 Windows 30141 停止 (${attempts}/20)…`;
        }
      }
    } catch {
      if (statusEl) {
        statusEl.textContent = `📡 正在探测 ${instanceInfo.displayName} 运行状态 (${attempts}/${maxAttempts})…`;
      }
    } finally {
      probeInFlight = false;
    }

    if (attempts >= maxAttempts) {
      probeStopped = true;
      if (probeInterval) clearInterval(probeInterval);
      if (titleEl) titleEl.textContent = "等待服务恢复超时";
      if (statusEl) {
        statusEl.style.color = "var(--pi-enh-probe-error-color, #b91c1c)";
        statusEl.textContent = `⚠️ 等待 ${instanceInfo.displayName} 恢复超时；请检查重启脚本与日志。`;
      }
      addManualRestartFallback();
    }
  }, 500);
}

export function triggerManualRestartPiWebModal(
  deps: NativeMaintenanceDeps = {},
): void {
  if (typeof document === "undefined") return;
  const instanceInfo = deps.instanceInfo ?? resolveCurrentPiInstanceInfo();
  const existing = document.querySelector(".pi-enh-restart-backdrop");
  if (existing) existing.remove();

  const backdrop = document.createElement("div");
  backdrop.className = "pi-enh-restart-backdrop";

  const modal = document.createElement("div");
  modal.className = "pi-enh-restart-modal";
  modal.innerHTML = `
      <div class="pi-enh-restart-modal-header">
        <div class="pi-enh-restart-modal-icon">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
            <line x1="12" y1="9" x2="12" y2="13"/>
            <line x1="12" y1="17" x2="12.01" y2="17"/>
          </svg>
        </div>
        <h3 class="pi-enh-restart-modal-title">确认重启 ${instanceInfo.displayName}？</h3>
      </div>
      <div class="pi-enh-restart-modal-body">
        您即将手动重启 <strong>${instanceInfo.displayName}</strong>${instanceInfo.containerName ? ` (容器: <code>${instanceInfo.containerName}</code>)` : ""}。
        <div class="pi-enh-restart-modal-tips">
          • 重启由您手动发起，当前进行中的会话连接将短暂中断约 3~8 秒；<br>
          • ${instanceInfo.type === "container" ? `宿主机管理服务将安全重启容器 <code>${instanceInfo.containerName}</code> 并拉起服务；` : "后台服务重新拉起后，页面将自动进行健康探活并无缝重新加载；"}<br>
          • 服务恢复就绪后，页面将自动无缝刷新，无需手动干预。
        </div>
      </div>
      <div class="pi-enh-restart-modal-actions">
        <button type="button" class="pi-enh-restart-btn-cancel">取消</button>
        <button type="button" class="pi-enh-restart-btn-confirm">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M3 12a9 9 0 0 1 15-6.7L21 8"/>
            <path d="M21 3v5h-5"/>
            <path d="M21 12a9 9 0 0 1-15 6.7L3 16"/>
            <path d="M3 21v-5h5"/>
          </svg>
          <span>立即重启</span>
        </button>
      </div>
    `;

  backdrop.appendChild(modal);
  document.body.appendChild(backdrop);

  const btnCancel = modal.querySelector(".pi-enh-restart-btn-cancel");
  const btnConfirm = modal.querySelector(".pi-enh-restart-btn-confirm");

  btnCancel?.addEventListener("click", () => backdrop.remove());
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) backdrop.remove();
  });
  btnConfirm?.addEventListener("click", () => {
    void executePiWebRestartWithProbe(backdrop, modal, deps);
  });
}

export function installNativeMaintenanceBridge(
  defaultDeps: NativeMaintenanceDeps = {},
): NativeMaintenanceBridgeApi | null {
  const api: NativeMaintenanceBridgeApi = {
    forceHardReloadApp: (deps) =>
      forceHardReloadApp({ ...defaultDeps, ...deps }),
    resolveCurrentPiInstanceInfo,
    resolveWindowsPiBridgeUrl: () => resolveWindowsPiBridgeUrl(),
    resolveTargetPiBridge: (info) => resolveTargetPiBridge(info),
    triggerManualRestartPiWebModal: (deps) =>
      triggerManualRestartPiWebModal({ ...defaultDeps, ...deps }),
    executePiWebRestartWithProbe: (backdrop, modal, deps) =>
      executePiWebRestartWithProbe(backdrop, modal, { ...defaultDeps, ...deps }),
  };

  if (typeof window !== "undefined") {
    const w = window as unknown as Record<string, unknown>;
    w.__PI_ENH_NATIVE_MAINTENANCE__ = api;
    w.__PI_ENH_FORCE_HARD_RELOAD__ = () => api.forceHardReloadApp();
    w.__PI_ENH_MANUAL_RESTART_PI_WEB__ = () =>
      api.triggerManualRestartPiWebModal();
  }

  return api;
}
