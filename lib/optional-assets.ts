/* eslint-disable @typescript-eslint/no-explicit-any */
import { OPTIONAL_ASSETS_MANIFEST, type OptionalAssetEntry } from "./optional-assets.generated";

export type OptionalAssetName = "xlsx-engine";

export interface OptionalAssetWindow extends Window {
  XLSX?: unknown;
  [key: string]: any;
}

const loadedAssetsByWindow = new WeakMap<object, Map<string, { path: string; value: unknown }>>();
const pendingAssetsByWindow = new WeakMap<object, Map<string, Promise<unknown>>>();

export function isValidOptionalAssetIntegrity(
  asset: OptionalAssetEntry | null | undefined,
): asset is OptionalAssetEntry {
  if (!asset || typeof asset.path !== "string" || !asset.path) return false;
  if (typeof asset.integrity !== "string" || !/^sha256-[A-Za-z0-9+/=_-]+$/.test(asset.integrity)) {
    return false;
  }
  if (asset.sha256 !== undefined && (typeof asset.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(asset.sha256))) {
    return false;
  }
  return true;
}

function getWindowMap<T>(store: WeakMap<object, Map<string, T>>, win: object): Map<string, T> {
  let map = store.get(win);
  if (!map) {
    map = new Map<string, T>();
    store.set(win, map);
  }
  return map;
}

function readLoadedAsset(
  win: Record<string, any>,
  name: OptionalAssetName,
  assetPath: string,
  fromLoad = false,
): unknown {
  let value: unknown = null;
  if (name === "xlsx-engine" && typeof win.XLSX?.read === "function") {
    value = win.XLSX;
  }
  if (!value) return null;
  const versions = getWindowMap(loadedAssetsByWindow, win);
  if (fromLoad) {
    versions.set(name, { path: assetPath, value });
    return value;
  }
  const loaded = versions.get(name);
  if (!loaded) {
    // Allow pre-loaded test doubles or already-executed globals when no manifest version conflict exists.
    return value;
  }
  return loaded.path === assetPath && loaded.value === value ? value : null;
}

export async function loadOptionalAsset<T = unknown>(
  name: OptionalAssetName,
  targetWindow?: OptionalAssetWindow | Record<string, any>,
  assetsOverride?: Record<string, OptionalAssetEntry>,
): Promise<T> {
  if (name !== "xlsx-engine") {
    throw new Error("未知的可选组件");
  }
  const win = (targetWindow ?? (typeof window !== "undefined" ? (window as unknown as OptionalAssetWindow) : undefined)) as Record<string, any> | undefined;
  if (!win) {
    throw new Error("可选组件加载器缺少窗口环境");
  }

  const assets: Record<string, OptionalAssetEntry> = assetsOverride ?? OPTIONAL_ASSETS_MANIFEST;
  const asset = assets[name] ?? null;
  if (!asset) throw new Error("未知的可选组件");
  if (!isValidOptionalAssetIntegrity(asset)) {
    throw new Error("可选组件完整性校验信息无效");
  }

  const existing = readLoadedAsset(win, name, asset.path);
  if (existing) return existing as T;

  const pending = getWindowMap(pendingAssetsByWindow, win);
  const inflight = pending.get(name);
  if (inflight) return inflight as Promise<T>;

  const promise = new Promise<T>((resolve, reject) => {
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
      script.onload = null;
      script.onerror = null;
      const value = error ? null : readLoadedAsset(win, name, asset.path, true);
      if (error || !value) {
        try { script.remove?.(); } catch {}
        reject(error || new Error("可选组件初始化失败"));
      } else {
        resolve(value as T);
      }
    };

    script.onload = () => finish();
    script.onerror = () => finish(new Error("可选组件加载失败，请重试"));
    timer = setTimeout(() => finish(new Error("可选组件加载超时，请重试")), 15_000);
    doc.head.appendChild(script);
  }).finally(() => {
    pending.delete(name);
  });

  pending.set(name, promise);
  return promise;
}

export function loadXlsxEngine<T = unknown>(
  targetWindow?: OptionalAssetWindow | Record<string, any>,
  assetsOverride?: Record<string, OptionalAssetEntry>,
): Promise<T> {
  return loadOptionalAsset<T>("xlsx-engine", targetWindow, assetsOverride);
}
