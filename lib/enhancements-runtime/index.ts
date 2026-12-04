/* eslint-disable @typescript-eslint/no-explicit-any */
import { installOptionalAssetsLoader, ensureUsageLedgerCore } from "./optional-assets.ts";
import { createKernelContext, initCoreLifecycle, performUuidRouteSelfHeal } from "./core-lifecycle.ts";
import { initRegistryAndSidebar } from "./registry-and-sidebar.ts";
import { initSessionAndCache } from "./session-and-cache.ts";
import { initComposerAndChat } from "./composer-and-chat.ts";
import { initSettingsBridge } from "./settings-bridge.ts";
import type { KernelHealthState } from "./types.ts";

export interface BootNativeEnhancementsOptions {
  standaloneVersion?: string;
  officialPiVersion?: string;
  forceReload?: boolean;
}

export async function bootNativeEnhancementsRuntime(
  targetWindow?: Window & Record<string, any>,
  options: BootNativeEnhancementsOptions = {},
): Promise<boolean> {
  const win = targetWindow ?? (typeof window !== "undefined" ? (window as unknown as Window & Record<string, any>) : undefined);
  if (!win) return false;

  if (performUuidRouteSelfHeal(win)) return true;

  if (!options.forceReload && win.__PI_WEB_ENHANCEMENTS_LOADED__) {
    return true;
  }

  if (typeof win.__PI_WEB_ENHANCEMENTS_CLEANUP__ === "function") {
    try {
      win.__PI_WEB_ENHANCEMENTS_CLEANUP__();
    } catch (err) {
      console.warn("[Pi Web Enhancements] error cleaning up previous instance:", err);
    }
  }

  const standaloneVersion =
    options.standaloneVersion
    || win.__PI_WEB_STANDALONE_VERSION__
    || process.env.NEXT_PUBLIC_APP_VERSION
    || "1.29.0";
  const officialPiVersion =
    options.officialPiVersion
    || win.__PI_OFFICIAL_AGENT_VERSION__
    || "0.87.1";

  const ctx = createKernelContext(win, { standaloneVersion, officialPiVersion });

  const unregisterOptional = installOptionalAssetsLoader(win);
  ctx.activeCleanups.push(unregisterOptional);

  initCoreLifecycle(ctx);
  initRegistryAndSidebar(ctx);
  initSessionAndCache(ctx);
  initComposerAndChat(ctx);
  initSettingsBridge(ctx);

  const kernelHealth: KernelHealthState = Object.assign(
    win.__PI_ENH_KERNEL_HEALTH__ || { bootedAt: Date.now(), initialSyncCompleted: false, isolatedErrors: [] },
    { edition: `koxir-standalone-${standaloneVersion}`, version: standaloneVersion },
  );
  win.__PI_ENH_KERNEL_HEALTH__ = kernelHealth;

  const runIsolatedKernelStep = (stepName: string, fn?: () => void) => {
    try {
      fn?.();
    } catch (err: any) {
      kernelHealth.isolatedErrors.push({ step: stepName, error: String(err?.message || err), at: Date.now() });
      console.warn(`[Pi Web Kernel Sandbox] Isolated error in ${stepName}:`, err);
    }
  };
  win.__PI_ENH_RUN_ISOLATED_STEP__ = runIsolatedKernelStep;
  win.__PI_WEB_ENHANCEMENTS_LOADED__ = true;

  runIsolatedKernelStep("initialDomSyncImmediate", () => {
    if (!ctx.fn.isLoginPage()) {
      ctx.fn.runAllSyncOperations();
      kernelHealth.initialSyncCompleted = true;
    }
  });

  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => {
      if (!ctx.isDisposed && !ctx.fn.isLoginPage()) {
        runIsolatedKernelStep("initialDomSyncAnimationFrame", () => ctx.fn.runAllSyncOperations());
      }
    });
  }

  ctx.addManagedTimeout(() => {
    if (!ctx.isDisposed && !ctx.fn.isLoginPage()) {
      void ensureUsageLedgerCore(win).catch(() => {});
      try { win.__PI_ENH_PRELOAD_MODELS_CACHE__?.(); } catch {}
    }
  }, 1200);

  ctx.addManagedTimeout(() => {
    if (!ctx.isDisposed && !ctx.fn.isLoginPage()) {
      try { win.__PI_ENH_CHECK_AGENT_UPDATE__?.(false); } catch {}
    }
  }, 1500);

  return true;
}

export function cleanupNativeEnhancementsRuntime(
  targetWindow?: Window & Record<string, any>,
): void {
  const win = targetWindow ?? (typeof window !== "undefined" ? (window as unknown as Window & Record<string, any>) : undefined);
  win?.__PI_WEB_ENHANCEMENTS_CLEANUP__?.();
}
