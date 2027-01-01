import { copyLocalFileContent, localPathExplorerTarget, localPathSvgMarkup } from "../local-path-launcher.ts";
/* eslint-disable @typescript-eslint/no-explicit-any */
export function extractLocalPath(raw: any): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim().replace(/^[`"']+|[`"']+$/g, "").trim();
  if (!text || text.includes("\n") || text.length > 260) return null;
  if (/^file:\/\/\/[a-zA-Z]:/i.test(text)) {
    let p = text.replace(/^file:\/\/\//i, "");
    try { p = decodeURIComponent(p); } catch {}
    return p.replace(/\//g, "\\");
  }
  if (/^file:\/\/\/(workspace|root|home|srv|volume\d+|tmp|var|opt|etc)\//i.test(text)) {
    let p = text.replace(/^file:\/\//i, "");
    try { p = decodeURIComponent(p); } catch {}
    return p;
  }
  if (/^\/(workspace|root|home|srv|volume\d+|tmp|var|opt|etc)\//i.test(text)) return text;
  if (/^[a-zA-Z]:[\\/]/i.test(text) || /^(\\\\|\/\/)[^\\/]+[\\/][^\\/]+/i.test(text)) return text.replace(/\//g, "\\");
  return null;
}

export function triggerSilentProtocol(url: string): void {
  try {
    let frame = document.getElementById("pi-enh-protocol-frame") as HTMLIFrameElement | null;
    if (!frame) {
      frame = document.createElement("iframe");
      frame.id = "pi-enh-protocol-frame";
      frame.style.display = "none";
      document.body.appendChild(frame);
    }
    frame.src = url;
  } catch {
    window.location.href = url;
  }
}

export function flashPathBtn(btn: any, tempText: string, duration = 1200): void {
  if (!btn.hasAttribute("data-orig-icon")) btn.setAttribute("data-orig-icon", btn.innerHTML);
  const orig = btn.getAttribute("data-orig-icon");
  btn.innerHTML = tempText || "✓";
  btn.classList.add("flashed");
  if (btn._flashTimer) clearTimeout(btn._flashTimer);
  btn._flashTimer = setTimeout(() => {
    btn.innerHTML = orig;
    btn.classList.remove("flashed");
    btn.removeAttribute("data-orig-icon");
    btn._flashTimer = null;
  }, duration);
}

export function normalizeToLocalFsPath(raw: any): string | null {
  if (!raw || typeof raw !== "string") return null;
  const s = raw.trim().replace(/^[`"']+|[`"']+$/g, "").trim();
  if (!s) return null;
  if (/^file:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      if (u.protocol === "file:") {
        const p = decodeURIComponent(u.pathname || "");
        return u.hostname ? `//${u.hostname}${p.startsWith("/") ? p : "/" + p}` : /^\/[a-zA-Z]:\//.test(p) ? p.slice(1) : p;
      }
    } catch {
      let p = s.replace(/^file:\/\/\//i, "/").replace(/^file:\/\//i, "/");
      try { p = decodeURIComponent(p); } catch {}
      return /^\/[a-zA-Z]:\//.test(p) ? p.slice(1) : p;
    }
  }
  let decoded = s.split("#")[0].split("?")[0].trim();
  try { decoded = decodeURIComponent(decoded); } catch {}
  if (/^\/(workspace|root|home|srv|volume\d+|tmp|var|opt|etc)\//i.test(decoded)) return decoded;
  return /^[a-zA-Z]:[\\/]/i.test(decoded) ? decoded.replace(/\\/g, "/") : null;
}

export function buildLocalFileApiUrl(rawPath: string, explicitSessionId?: string | null, getCurrentSessionId?: () => string | null): string | null {
  const fsPath = normalizeToLocalFsPath(rawPath);
  if (!fsPath) return null;
  const enc = fsPath.split("/").filter(Boolean).map((seg) => encodeURIComponent(seg)).join("/");
  let sid = explicitSessionId || "";
  if (!sid) {
    try {
      if (getCurrentSessionId) sid = getCurrentSessionId() || "";
      if (!sid && typeof window !== "undefined" && window.location?.search) sid = new URLSearchParams(window.location.search).get("session") || "";
    } catch {}
  }
  return `/api/files/${enc}?type=download${sid ? `&sessionId=${encodeURIComponent(sid)}` : ""}`;
}

const _sessionMdImgCache = new Map<string, any>();
const MAX_SESSION_MD_IMG_CACHE = 64;

function setBoundedMdImgCache(key: string, value: any): void {
  if (_sessionMdImgCache.has(key)) _sessionMdImgCache.delete(key);
  _sessionMdImgCache.set(key, value);
  while (_sessionMdImgCache.size > MAX_SESSION_MD_IMG_CACHE) {
    const oldestKey = _sessionMdImgCache.keys().next().value;
    if (oldestKey === undefined) break;
    _sessionMdImgCache.delete(oldestKey);
  }
}

export async function fetchSessionMarkdownImages(sessionId: string, getCurrentSessionId?: () => string | null): Promise<any[]> {
  if (!sessionId) return [];
  const cached = _sessionMdImgCache.get(sessionId);
  if (cached?.ts && Date.now() - cached.ts < 8000) return cached.items;
  if (cached?.promise) return cached.promise;
  let promise: Promise<any[]> | undefined;
  promise = (async () => {
    try {
      const resp = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}?tail=120`);
      if (!resp || !resp.ok) {
        if (promise && _sessionMdImgCache.get(sessionId)?.promise === promise) _sessionMdImgCache.delete(sessionId);
        return [];
      }
      const data = await resp.json();
      const imgs: any[] = [];
      const re = /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
      for (const msg of data?.context?.messages || []) {
        const texts = typeof msg?.content === "string" ? [msg.content] : Array.isArray(msg?.content) ? msg.content.map((b: any) => b?.text || "") : [];
        for (const t of texts) {
          let m: RegExpExecArray | null;
          while (t && (m = re.exec(t)) !== null) {
            const apiUrl = buildLocalFileApiUrl(m[2], sessionId, getCurrentSessionId);
            if (apiUrl) imgs.push({ alt: (m[1] || "").trim(), rawSrc: m[2], apiUrl });
          }
        }
      }
      setBoundedMdImgCache(sessionId, { ts: Date.now(), items: imgs });
      return imgs;
    } catch {
      if (promise && _sessionMdImgCache.get(sessionId)?.promise === promise) _sessionMdImgCache.delete(sessionId);
      return [];
    }
  })();
  setBoundedMdImgCache(sessionId, { promise });
  return promise;
}

export function syncLocalMarkdownImages(getCurrentSessionId?: () => string | null): void {
  if (typeof document === "undefined" || !document.querySelectorAll) return;
  const sid = buildLocalFileApiUrl("/tmp/_probe", undefined, getCurrentSessionId)?.match(/sessionId=([^&]+)/)?.[1]
    ? decodeURIComponent(buildLocalFileApiUrl("/tmp/_probe", undefined, getCurrentSessionId)!.match(/sessionId=([^&]+)/)![1])
    : "";
  const imgs = document.querySelectorAll(
    ".markdown-body img:not([data-pi-img-resolved]), [data-chat-scroll-container] img:not([data-pi-img-resolved]), main img:not([data-pi-img-resolved])",
  );
  for (const img of imgs) {
    if (img.getAttribute("data-pi-native-markdown-image") === "true" || img.closest?.('[data-user-message-images="true"]')) continue;
    const rawSrc = (img.getAttribute("src") || "").trim();
    if (rawSrc) {
      if (rawSrc.startsWith("/api/files/")) {
        if (sid && !rawSrc.includes("sessionId=")) {
          const sep = rawSrc.includes("?") ? "&" : "?";
          img.setAttribute("src", `${rawSrc}${sep}sessionId=${encodeURIComponent(sid)}`);
        }
        img.setAttribute("data-pi-img-resolved", "true");
        continue;
      }
      const mappedUrl = buildLocalFileApiUrl(rawSrc, sid, getCurrentSessionId);
      if (mappedUrl) {
        img.setAttribute("data-orig-src", rawSrc);
        img.setAttribute("src", mappedUrl);
        img.setAttribute("data-pi-img-resolved", "true");
        continue;
      }
      if (/^(https?:|data:|blob:)/i.test(rawSrc)) {
        img.setAttribute("data-pi-img-resolved", "true");
        continue;
      }
    }
    if (!rawSrc) {
      const container = img.closest?.(".markdown-body") || img.parentElement;
      let recoveredUrl: string | null = null;
      if (container && typeof container.querySelectorAll === "function") {
        for (const a of container.querySelectorAll("a[href]")) {
          const href = (a.getAttribute("href") || "").trim();
          const cleanHref = href.split("?")[0].split("#")[0];
          if (/\.(png|jpg|jpeg|gif|webp|svg|bmp|avif)$/i.test(cleanHref)) {
            const apiUrl = buildLocalFileApiUrl(href, sid, getCurrentSessionId);
            if (apiUrl) {
              recoveredUrl = apiUrl;
              break;
            }
          }
        }
      }
      if (recoveredUrl) {
        img.setAttribute("src", recoveredUrl);
        img.setAttribute("data-pi-img-resolved", "true");
        continue;
      }
      if (sid && !img.hasAttribute("data-pi-img-fetching")) {
        img.setAttribute("data-pi-img-fetching", "true");
        const altText = (img.getAttribute("alt") || "").trim();
        void fetchSessionMarkdownImages(sid, getCurrentSessionId).then((list) => {
          if (!Array.isArray(list) || list.length === 0) return;
          const match = (altText && list.find((item) => item.alt === altText)) || list[list.length - 1];
          if (match && match.apiUrl && !img.getAttribute("src") && !img.closest?.('[data-user-message-images="true"]')) {
            img.setAttribute("src", match.apiUrl);
            img.setAttribute("data-pi-img-resolved", "true");
          }
        });
      }
    }
  }
}

export function removeLocalPathLauncher(): void {
  if (typeof document === "undefined") return;
  for (const el of document.querySelectorAll(".pi-enh-path-actions")) {
    if (!el.closest?.('[data-pi-native-local-path-owner="true"]')) el.remove();
  }
  for (const code of document.querySelectorAll("[data-pi-path-enhanced]")) code.removeAttribute("data-pi-path-enhanced");
}

export function syncLocalPathLauncher(isPluginEnabled: (id: string) => boolean, getCurrentSessionId?: () => string | null): void {
  if (!isPluginEnabled("local-path-launcher")) {
    removeLocalPathLauncher();
    return;
  }
  syncLocalMarkdownImages(getCurrentSessionId);
  for (const leaked of document.querySelectorAll(
    "#file-panel .pi-enh-path-actions, .file-viewer-shell .pi-enh-path-actions, .markdown-file-preview .pi-enh-path-actions, [data-panel='file'] .pi-enh-path-actions, #session-sidebar .pi-enh-path-actions, [role='dialog'] .pi-enh-path-actions",
  )) {
    leaked.remove();
  }
  const chatContainer = document.querySelector(".chat-content");
  if (!chatContainer) return;
  for (const code of chatContainer.querySelectorAll("code:not([data-pi-path-enhanced])")) {
    if (code.closest?.('[data-pi-native-local-path-owner="true"]')) continue;
    code.setAttribute("data-pi-path-enhanced", "true");
    if (code.closest("#file-panel, .file-viewer-shell, .markdown-file-preview, [data-panel='file'], pre, [data-pi-native-composer-host], [role='dialog']")) {
      continue;
    }
    const cleanPath = extractLocalPath(code.textContent || "");
    if (!cleanPath) continue;
    const nextEl = code.nextElementSibling;
    if (nextEl?.classList.contains("pi-enh-path-actions")) {
      nextEl.setAttribute("data-path", cleanPath);
      continue;
    }
    let sibling = code.nextSibling;
    while (sibling && sibling.nodeType === 3 && !sibling.textContent?.trim()) sibling = sibling.nextSibling;
    if (sibling && sibling.nodeType === 1 && (sibling as Element).classList?.contains("pi-enh-path-actions")) {
      (sibling as Element).setAttribute("data-path", cleanPath);
      continue;
    }
    const actionsSpan = document.createElement("span");
    actionsSpan.className = "pi-enh-path-actions";
    actionsSpan.setAttribute("data-path", cleanPath);
    actionsSpan.setAttribute("title", `本地路径: ${cleanPath}`);
    const explorerTarget = localPathExplorerTarget(cleanPath);
    actionsSpan.innerHTML =
      `<button type="button" class="pi-enh-path-btn pi-enh-path-view" title="在右侧文件窗口中打开浏览 (View in Right Panel)" data-act="view">${localPathSvgMarkup("view")}</button>` +
      `<button type="button" class="pi-enh-path-btn pi-enh-path-open" title="在资源管理器中打开并定位: ${explorerTarget.replace(/"/g, "&quot;")}" data-act="open">${localPathSvgMarkup("open")}</button>` +
      `<button type="button" class="pi-enh-path-btn pi-enh-path-copy" title="复制文件内容 / 图片 (Copy File)" data-act="copy">${localPathSvgMarkup("copy")}</button>`;
    if (typeof code.after === "function") code.after(actionsSpan);
    else if (code.parentElement) code.parentElement.insertBefore(actionsSpan, code.nextSibling || null);
  }
}

export function openFileInRightViewer(rawPath: any, winArg?: any): boolean {
  if (!rawPath || typeof rawPath !== "string") return false;
  const win = winArg ?? (typeof window !== "undefined" ? window : ({} as any));
  let cleanPath = rawPath.trim();
  if (cleanPath.startsWith("file:///")) {
    cleanPath = cleanPath.slice("file://".length);
    try { cleanPath = decodeURIComponent(cleanPath); } catch {}
  } else if (cleanPath.startsWith("file://")) {
    cleanPath = cleanPath.slice("file:/".length);
    try { cleanPath = decodeURIComponent(cleanPath); } catch {}
  }
  let targetFilePath = cleanPath;
  let targetCwd: string | undefined;
  const winNorm = cleanPath.replace(/\\+/g, "/").replace(/\/+/g, "/");
  const cleanWin = winNorm.replace(/^\/+/, "");
  if (/^([a-zA-Z]:?)\//i.test(cleanWin)) {
    const sub = cleanWin.replace(/^[a-zA-Z]:?\//i, "").replace(/^\/+/, "");
    const fileName = sub.split("/").pop();
    if (/^Pi\//i.test(sub)) targetFilePath = "/workspace/" + sub.replace(/^Pi\//i, "");
    else if (/^workspace\//i.test(sub)) targetFilePath = "/" + sub;
    else targetFilePath = "/workspace/work/" + fileName;
    targetCwd = "/workspace/work";
  }
  const fileName = cleanPath.replace(/\\/g, "/").split("/").pop() || cleanPath;
  return win.__PI_WEB_NATIVE_PANELS__?.openFile(targetFilePath, fileName, { cwd: targetCwd }) === true;
}

export function onLocalPathClick(
  e: any,
  deps: {
    window?: any;
    copyText: (t: string, msg: string) => void;
    showToast: (msg: string) => void;
    fetchFn?: typeof fetch;
    triggerProtocol?: (url: string) => void;
    flashBtn?: (btn: any, tempText: string, duration?: number) => void;
    openViewer?: (rawPath: string) => boolean;
  },
): void {
  const win = deps.window ?? (typeof window !== "undefined" ? window : ({} as any));
  const btn = e.target && typeof e.target.closest === "function" ? e.target.closest(".pi-enh-path-btn") : null;
  if (!btn || btn.closest?.('[data-pi-native-local-path-owner="true"]')) return;
  e.preventDefault();
  e.stopPropagation();
  const container = btn.closest(".pi-enh-path-actions");
  const rawPath = container ? container.getAttribute("data-path") : null;
  if (!rawPath) return;
  const act = btn.getAttribute("data-act") || (btn.classList.contains("pi-enh-path-open") ? "open" : "copy");
  if (act !== "view" && !win.__PI_WEB_NATIVE_PANELS__?.authorizeFileAction()) return;
  const flash = deps.flashBtn ?? flashPathBtn;
  const trigger = deps.triggerProtocol ?? triggerSilentProtocol;
  const fetchImpl = deps.fetchFn ?? fetch;
  if (act === "copy") {
    flash(btn, localPathSvgMarkup("loading"), 5000);
    void copyLocalFileContent(rawPath, { fetchFn: fetchImpl })
      .then((res) => {
        flash(btn, localPathSvgMarkup(res.ok ? "ok" : "err"), res.ok ? 1200 : 2200);
        deps.showToast(res.message);
      })
      .catch(() => {
        flash(btn, localPathSvgMarkup("err"), 2200);
        deps.showToast("复制文件失败");
      });
  } else if (act === "view") {
    const ok = deps.openViewer ? deps.openViewer(rawPath) : openFileInRightViewer(rawPath, win);
    if (ok) flash(btn, localPathSvgMarkup("ok"), 800);
  } else if (act === "open") {
    const explorerPath = localPathExplorerTarget(rawPath);
    flash(btn, localPathSvgMarkup("loading"), 4000);
    fetchImpl("http://127.0.0.1:30149/open?path=" + encodeURIComponent(explorerPath), { method: "GET", mode: "cors" })
      .then((res) => {
        if (res.ok) {
          flash(btn, localPathSvgMarkup("ok"), 1200);
          deps.showToast("已打开 Windows 资源管理器并定位: " + explorerPath);
        } else {
          throw new Error("Bridge status " + res.status);
        }
      })
      .catch(() => {
        const piOpenUrl = "pi-open://" + encodeURIComponent(explorerPath);
        trigger(piOpenUrl);
        flash(btn, localPathSvgMarkup("ok"), 1200);
        deps.showToast("已调起 Windows 资源管理器: " + explorerPath);
      });
  }
}

