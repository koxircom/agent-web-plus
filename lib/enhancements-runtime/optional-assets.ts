/* eslint-disable @typescript-eslint/no-explicit-any */
import { OPTIONAL_ASSETS_MANIFEST, type OptionalAssetEntry } from "../optional-assets.generated.ts";

export interface OptionalAssetLoadState {
  path: string;
  value: unknown;
}

const REGISTRY_KEY = "__PI_ENH_LOAD_OPTIONAL__";
let usageLedgerPromise: Promise<unknown> | null = null;

function isValidAssetIntegrity(asset: OptionalAssetEntry | null | undefined): asset is OptionalAssetEntry {
  if (!asset || typeof asset.path !== "string" || !asset.path) return false;
  if (typeof asset.integrity !== "string" || !/^sha256-[A-Za-z0-9+/=_-]+$/.test(asset.integrity)) return false;
  if (asset.sha256 !== undefined && (typeof asset.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(asset.sha256))) {
    return false;
  }
  return true;
}

export async function ensureUsageLedgerCore(targetWindow?: Window & Record<string, any>): Promise<any> {
  const win = targetWindow ?? (typeof window !== "undefined" ? (window as unknown as Window & Record<string, any>) : undefined);
  if (win?.PiUsageLedger) return win.PiUsageLedger;
  if (!usageLedgerPromise) {
    usageLedgerPromise = import("../../enhancements/usage-ledger-core.js")
      .then((mod) => {
        const ledger = (mod as any)?.default ?? mod;
        if (win && ledger && !win.PiUsageLedger) {
          win.PiUsageLedger = ledger;
        }
        return ledger;
      })
      .catch((err) => {
        usageLedgerPromise = null;
        throw err;
      });
  }
  return usageLedgerPromise;
}

export function installOptionalAssetsLoader(
  targetWindow?: Window & Record<string, any>,
  assetsOverride?: Record<string, OptionalAssetEntry>,
): () => void {
  const win = targetWindow ?? (typeof window !== "undefined" ? (window as unknown as Window & Record<string, any>) : undefined);
  if (!win) return () => {};

  const assets: Record<string, OptionalAssetEntry> = assetsOverride ?? OPTIONAL_ASSETS_MANIFEST;
  win.__PI_OPTIONAL_ASSET_MANIFEST__ = assets;

  const versions: Map<string, OptionalAssetLoadState> =
    win.__PI_OPTIONAL_LOADED_ASSETS__ instanceof Map
      ? win.__PI_OPTIONAL_LOADED_ASSETS__
      : (win.__PI_OPTIONAL_LOADED_ASSETS__ = new Map());
  const pending = new Map<string, Promise<unknown>>();

  const getAsset = (name: string): OptionalAssetEntry | null => assets[name] ?? null;

  const readLoaded = (name: string, fromLoad = false): unknown => {
    let value: unknown = null;
    if (name === "xlsx-engine" && typeof win.XLSX?.read === "function") value = win.XLSX;
    if (name === "usage-panel" && typeof win.PiUsagePanel?.render === "function") value = win.PiUsagePanel;
    if (name === "image-editor" && typeof win.PiImageEditor?.create === "function") value = win.PiImageEditor;
    if (!value) return null;
    const assetPath = getAsset(name)?.path;
    if (fromLoad && assetPath) versions.set(name, { path: assetPath, value });
    const loaded = versions.get(name);
    return loaded?.path === assetPath && loaded?.value === value ? value : null;
  };

  const loadOptional = async (name: string): Promise<unknown> => {
    const asset = getAsset(name);
    if (!asset) throw new Error("未知的可选组件");
    if (!isValidAssetIntegrity(asset)) throw new Error("可选组件完整性校验信息无效");
    if (name === "usage-panel") {
      await ensureUsageLedgerCore(win);
    }
    const existing = readLoaded(name);
    if (existing) return existing;
    const inflight = pending.get(name);
    if (inflight) return inflight;

    const promise = new Promise<unknown>((resolve, reject) => {
      const doc = win.document;
      if (!doc?.createElement || !doc?.head) {
        reject(new Error("可选组件加载器缺少 DOM 文档"));
        return;
      }
      const script = doc.createElement("script");
      script.src = asset.path;
      script.integrity = asset.integrity;
      script.crossOrigin = "anonymous";
      script.async = true;
      script.dataset.piOptionalAsset = name;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let settled = false;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        script.onload = script.onerror = null;
        const value = error ? null : readLoaded(name, true);
        if (error || !value) {
          script.remove();
          reject(error || new Error("可选组件初始化失败"));
        } else {
          resolve(value);
        }
      };
      script.onload = () => finish();
      script.onerror = () => finish(new Error("可选组件加载失败，请重试"));
      timer = setTimeout(() => finish(new Error("可选组件加载超时，请重试")), 15_000);
      doc.head.appendChild(script);
    }).finally(() => pending.delete(name));

    pending.set(name, promise);
    return promise;
  };

  win[REGISTRY_KEY] = loadOptional;

  if (win.__PI_IMAGE_PRELOAD_REQUESTED__) {
    void loadOptional("image-editor").catch(() => {});
  }

  return () => {
    if (win[REGISTRY_KEY] === loadOptional) {
      delete win[REGISTRY_KEY];
    }
  };
}
