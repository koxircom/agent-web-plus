/* Optional resources share one request and publish no UI ownership. */
(function (root) {
  "use strict";
  const assets = __PI_OPTIONAL_ASSET_MANIFEST_PLACEHOLDER__;
  root.__PI_OPTIONAL_ASSET_MANIFEST__ = assets;
  const chunkManifest = () =>
    (root.__PI_ENH_CHUNK_MANIFEST__ && typeof root.__PI_ENH_CHUNK_MANIFEST__ === "object")
      ? root.__PI_ENH_CHUNK_MANIFEST__
      : {};
  const getAsset = name => assets[name] || chunkManifest()[name] || null;
  const pending = new Map();
  // Hot reloads may change an optional asset while keeping the same window.
  // Reuse only an export stamped with this exact content-addressed path.
  const versions = root.__PI_OPTIONAL_LOADED_ASSETS__ instanceof Map
    ? root.__PI_OPTIONAL_LOADED_ASSETS__ : (root.__PI_OPTIONAL_LOADED_ASSETS__ = new Map());
  function isValidAssetIntegrity(asset) {
    if (!asset || typeof asset.path !== "string" || !asset.path) return false;
    if (typeof asset.integrity !== "string" || !/^sha256-[A-Za-z0-9+/=_-]+$/.test(asset.integrity)) return false;
    if (asset.sha256 !== undefined && (typeof asset.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(asset.sha256))) return false;
    return true;
  }
  function read(name, fromLoad = false) {
    let value = null;
    if (name === "xlsx-engine" && typeof root.XLSX?.read === "function") value = root.XLSX;
    if (name === "usage-panel" && typeof root.PiUsagePanel?.render === "function") value = root.PiUsagePanel;
    if (name === "image-editor" && typeof root.PiImageEditor?.create === "function") value = root.PiImageEditor;
    if ((name === "settings-panel" || name === "secondary-ui") && root.__PI_ENH_CHUNKS__ && root.__PI_ENH_CHUNKS__[name]) {
      value = root.__PI_ENH_CHUNKS__[name];
    }
    if (!value) return null;
    const path = getAsset(name)?.path;
    if (fromLoad) versions.set(name, { path, value });
    const loaded = versions.get(name);
    return loaded?.path === path && loaded.value === value ? value : null;
  }

  root.__PI_ENH_LOAD_OPTIONAL__ = function (name) {
    const asset = getAsset(name);
    if (!asset) return Promise.reject(new Error("未知的可选组件"));
    if (!isValidAssetIntegrity(asset)) return Promise.reject(new Error("可选组件完整性校验信息无效"));
    const loaded = read(name);
    if (loaded) return Promise.resolve(loaded);
    if (pending.has(name)) return pending.get(name);
    const promise = new Promise((resolve, reject) => {
      const script = root.document.createElement("script");
      script.src = asset.path;
      script.integrity = asset.integrity;
      script.crossOrigin = "anonymous";
      script.async = true;
      script.dataset.piOptionalAsset = name;
      let timer;
      let settled = false;
      const finish = error => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        script.onload = script.onerror = null;
        const value = error ? null : read(name, true);
        if (error || !value) {
          script.remove();
          reject(error || new Error("可选组件初始化失败"));
        } else {
          resolve(value);
        }
      };
      script.onload = () => finish();
      script.onerror = () => finish(new Error("可选组件加载失败，请重试"));
      timer = setTimeout(() => finish(new Error("可选组件加载超时，请重试")), 15000);
      root.document.head.appendChild(script);
    }).finally(() => pending.delete(name));
    pending.set(name, promise);
    return promise;
  };
  root.__PI_ENH_LOAD_CHUNK__ = function (name, options) {
    const maxRetries = Math.max(0, Number.isFinite(options?.retries) ? options.retries : 2);
    const baseDelayMs = Math.max(50, Number.isFinite(options?.retryDelayMs) ? options.retryDelayMs : 250);
    const attemptLoad = attempt => root.__PI_ENH_LOAD_OPTIONAL__(name).catch(error => {
      if (attempt >= maxRetries) throw error;
      return new Promise(resolve => setTimeout(resolve, baseDelayMs * (attempt + 1))).then(() => attemptLoad(attempt + 1));
    });
    return attemptLoad(0);
  };
  // A paste may arrive before this loader is ready. Honor that demand once,
  // using the same in-flight request as explicit preview/editor opens.
  if (root.__PI_IMAGE_PRELOAD_REQUESTED__) {
    root.__PI_ENH_LOAD_OPTIONAL__("image-editor").catch(() => {});
  }
})(window);
