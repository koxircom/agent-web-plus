"use client";

import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent, type TouchEvent as ReactTouchEvent } from "react";
import { useFileWatch } from "@/lib/file-watch-client";
import { getFileApiUrl, getFileName, getRelativeFilePath } from "@/lib/file-paths";
import { DOCX_PREVIEW_MAX_BYTES, getFileExt } from "@/lib/file-types";
import { ExcelSheetPreview } from "../ExcelSheetPreview";
import { useI18n } from "@/hooks/useI18n";
import { isEnhancementPluginEnabled } from "@/lib/enhancement-chat-bridge";
import { loadNativeReadonlyImageGallery } from "@/lib/image-capabilities";
import {
  DownloadLink,
  FileLoadError,
  IMAGE_DBLCLICK_PREVIEW_PREFERENCES_EVENT,
  MentionIcon,
  PdfViewer,
  formatSize,
  isEligibleFileImagePreview,
  useIsPageVisible,
  type FileViewerProps as Props,
} from "./viewer-shared";

type SiblingImageItem = {
  path: string;
  src: string;
  alt: string;
  isDirectUrl: boolean;
};

const INLINE_IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|avif|svg)(?:$|[?#])/i;

function normalizeImageKey(raw: string): string {
  return raw.replace(/\\/g, "/").replace(/[?#].*$/, "");
}

function collectSiblingImages(
  currentFilePath: string,
  currentSrcFallback: string,
  currentAltFallback: string,
  sourceSessionId?: Props["sourceSessionId"],
  executionEngine?: Props["executionEngine"],
  connectionId?: Props["connectionId"],
): { items: SiblingImageItem[]; currentIndex: number } {
  const items: SiblingImageItem[] = [];
  const seen = new Set<string>();
  const addCandidate = (candidatePathOrUrl: string, label?: string) => {
    const cleaned = candidatePathOrUrl.trim();
    if (!cleaned || !INLINE_IMAGE_EXT_RE.test(cleaned)) return;
    const isDirectUrl = /^(https?:|data:|blob:|\/api\/)/i.test(cleaned);
    const resolvedSrc = isDirectUrl
      ? cleaned
      : getFileApiUrl(cleaned, "read", sourceSessionId, undefined, executionEngine, connectionId);
    const key = normalizeImageKey(cleaned);
    if (seen.has(key)) return;
    seen.add(key);
    items.push({
      path: cleaned,
      src: resolvedSrc,
      alt: label || getFileName(cleaned) || "图片预览",
      isDirectUrl,
    });
  };

  if (typeof document !== "undefined") {
    const nodes = document.querySelectorAll<HTMLElement>("a[href], [data-file-path], [data-pi-file-path]");
    for (const node of nodes) {
      const raw =
        node.getAttribute("data-file-path") ||
        node.getAttribute("data-pi-file-path") ||
        node.getAttribute("href") ||
        "";
      if (!raw || raw.startsWith("#") || raw.startsWith("javascript:")) continue;
      if (!INLINE_IMAGE_EXT_RE.test(raw)) continue;
      const label = (node.textContent || "").trim() || node.getAttribute("title") || getFileName(raw);
      addCandidate(raw, label);
    }
  }

  const currentNorm = normalizeImageKey(currentFilePath);
  const currentSrcNorm = normalizeImageKey(currentSrcFallback);
  const fileBase = getFileName(currentFilePath);
  let currentIndex = items.findIndex((item) => {
    const itemPathNorm = normalizeImageKey(item.path);
    const itemSrcNorm = normalizeImageKey(item.src);
    return (
      (currentNorm && itemPathNorm === currentNorm) ||
      (fileBase && (itemSrcNorm.includes(encodeURIComponent(fileBase)) || itemSrcNorm.includes(fileBase))) ||
      (currentSrcNorm && itemSrcNorm === currentSrcNorm)
    );
  });

  if (currentIndex < 0) {
    items.unshift({
      path: currentFilePath,
      src: currentSrcFallback,
      alt: currentAltFallback || getFileName(currentFilePath) || "图片预览",
      isDirectUrl: /^(https?:|data:|blob:|\/api\/)/i.test(currentFilePath),
    });
    currentIndex = 0;
  } else if (!items[currentIndex]?.src && currentSrcFallback) {
    items[currentIndex] = { ...items[currentIndex], src: currentSrcFallback };
  }

  if (!currentNorm) currentIndex = 0;
  return { items, currentIndex };
}

export function ImageViewer({ filePath, cwd, sourceSessionId, executionEngine, connectionId, watchEnabled = true }: Props) {
  const { t } = useI18n();
  const isPageVisible = useIsPageVisible();
  const [imagePreviewEnabled, setImagePreviewEnabled] = useState(() => isEnhancementPluginEnabled("image-dblclick-preview"));
  const [watching, setWatching] = useState(false);
  const [bust, setBust] = useState(0);
  const [size, setSize] = useState<number | null>(null);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null);
  const [imagePreviewEligible, setImagePreviewEligible] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [siblingItems, setSiblingItems] = useState<SiblingImageItem[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [preview, setPreview] = useState<{ key: string; items: { src: string; alt?: string }[]; initialIndex: number } | null>(null);
  const [previewLoadFailed, setPreviewLoadFailed] = useState(false);
  const [Gallery, setGallery] = useState<typeof import("../NativeReadonlyImageGallery").NativeReadonlyImageGallery | null>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const previewTriggerRef = useRef<HTMLButtonElement>(null);
  const syncRequestRef = useRef(0);
  const swipeTouchRef = useRef<{ startX: number; startY: number; isMultiTouch: boolean } | null>(null);
  const suppressNextClickUntilRef = useRef(0);

  const activeSibling = siblingItems.length > 0 ? siblingItems[Math.min(activeIndex, siblingItems.length - 1)] : null;
  const activeFilePath = activeSibling && !activeSibling.isDirectUrl ? activeSibling.path : filePath;
  const hasSiblings = siblingItems.length > 1;
  const previewKey = JSON.stringify([activeFilePath, sourceSessionId ?? null, executionEngine ?? null, connectionId ?? null]);

  const ext = getFileName(activeFilePath).toLowerCase().split(".").pop() ?? "";

  const refreshSiblings = useCallback((targetPath: string) => {
    const fallbackSrc = getFileApiUrl(targetPath, "read", sourceSessionId, undefined, executionEngine, connectionId);
    const collected = collectSiblingImages(
      targetPath,
      fallbackSrc,
      getFileName(targetPath) || "图片预览",
      sourceSessionId,
      executionEngine,
      connectionId,
    );
    setSiblingItems(collected.items);
    setActiveIndex(collected.currentIndex);
    return collected;
  }, [connectionId, executionEngine, sourceSessionId]);

  useEffect(() => {
    const syncFromRuntime = (event: Event) => {
      const enabled = (event as CustomEvent<{ enabled?: unknown }>).detail?.enabled;
      setImagePreviewEnabled(typeof enabled === "boolean" ? enabled : isEnhancementPluginEnabled("image-dblclick-preview"));
    };
    const syncFromStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== "pi-enh-settings-v1" && event.key !== "pi-enh-plugin-image-dblclick-preview") return;
      setImagePreviewEnabled(isEnhancementPluginEnabled("image-dblclick-preview"));
    };

    window.addEventListener(IMAGE_DBLCLICK_PREVIEW_PREFERENCES_EVENT, syncFromRuntime);
    window.addEventListener("storage", syncFromStorage);
    setImagePreviewEnabled(isEnhancementPluginEnabled("image-dblclick-preview"));
    return () => {
      window.removeEventListener(IMAGE_DBLCLICK_PREVIEW_PREFERENCES_EVENT, syncFromRuntime);
      window.removeEventListener("storage", syncFromStorage);
    };
  }, []);

  useEffect(() => {
    refreshSiblings(filePath);
  }, [filePath, refreshSiblings]);

  useEffect(() => {
    setBust(0);
    setSize(null);
    setNaturalSize(null);
    setImagePreviewEligible(false);
    setError(null);
    setWatching(false);
    setPreview(null);
    setPreviewLoadFailed(false);
    return () => { syncRequestRef.current++; };
  }, [executionEngine, connectionId, activeFilePath, sourceSessionId]);

  useEffect(() => {
    if (!imagePreviewEnabled) setPreview(null);
  }, [imagePreviewEnabled]);

  useEffect(() => {
    if (!preview || preview.key !== previewKey || Gallery) return;
    let cancelled = false;
    const cancelPending = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      event.stopPropagation();
      setPreview(null);
    };
    document.addEventListener("keydown", cancelPending);
    loadNativeReadonlyImageGallery().then(module => {
      if (!cancelled) setGallery(() => module.NativeReadonlyImageGallery);
    }).catch(() => {
      if (!cancelled) { setPreview(null); setPreviewLoadFailed(true); }
    });
    return () => { cancelled = true; document.removeEventListener("keydown", cancelPending); };
  }, [preview, previewKey, Gallery]);

  const switchInlineIndex = useCallback((nextIndex: number) => {
    if (siblingItems.length <= 1) return;
    const clamped = Math.max(0, Math.min(siblingItems.length - 1, nextIndex));
    if (clamped === activeIndex) return;
    setActiveIndex(clamped);
  }, [activeIndex, siblingItems.length]);

  const handleStageTouchStart = useCallback((event: ReactTouchEvent<HTMLDivElement>) => {
    if (!hasSiblings) return;
    if (event.touches.length > 1) {
      swipeTouchRef.current = { startX: 0, startY: 0, isMultiTouch: true };
      return;
    }
    const target = event.target as HTMLElement | null;
    if (target?.closest("[data-pi-inline-image-nav]")) return;
    const touch = event.touches[0];
    if (!touch) return;
    swipeTouchRef.current = { startX: touch.clientX, startY: touch.clientY, isMultiTouch: false };
  }, [hasSiblings]);

  const handleStageTouchMove = useCallback((event: ReactTouchEvent<HTMLDivElement>) => {
    if (!swipeTouchRef.current) return;
    if (event.touches.length > 1) {
      swipeTouchRef.current.isMultiTouch = true;
    }
  }, []);

  const handleStageTouchEnd = useCallback((event: ReactTouchEvent<HTMLDivElement>) => {
    const state = swipeTouchRef.current;
    swipeTouchRef.current = null;
    if (!state || state.isMultiTouch || !hasSiblings) return;
    const touch = event.changedTouches[0];
    if (!touch) return;
    const dx = touch.clientX - state.startX;
    const dy = touch.clientY - state.startY;
    if (Math.abs(dx) >= 40 && Math.abs(dx) > Math.abs(dy) * 1.3) {
      suppressNextClickUntilRef.current = Date.now() + 300;
      event.stopPropagation();
      switchInlineIndex(activeIndex + (dx < 0 ? 1 : -1));
    }
  }, [activeIndex, hasSiblings, switchInlineIndex]);

  const handleStageTouchCancel = useCallback(() => {
    swipeTouchRef.current = null;
  }, []);

  const handleStageKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!hasSiblings) return;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      switchInlineIndex(activeIndex - 1);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      switchInlineIndex(activeIndex + 1);
    }
  }, [activeIndex, hasSiblings, switchInlineIndex]);

  const openImagePreview = (event: MouseEvent<HTMLButtonElement>) => {
    if (Date.now() < suppressNextClickUntilRef.current) {
      event.preventDefault();
      return;
    }
    const enabled = isEnhancementPluginEnabled("image-dblclick-preview");
    setImagePreviewEnabled(enabled);
    if (!enabled || event.detail > 1) return;

    const image = imageRef.current;
    if (!isEligibleFileImagePreview(image)) return;
    const currentSrc = image.currentSrc || image.src || image.getAttribute("src") || "";
    const alt = image.alt || "图片预览";
    const collected = collectSiblingImages(
      activeFilePath,
      currentSrc,
      alt,
      sourceSessionId,
      executionEngine,
      connectionId,
    );
    setSiblingItems(collected.items);
    setActiveIndex(collected.currentIndex);

    setPreviewLoadFailed(false);
    setPreview({
      key: previewKey,
      items: collected.items.map((item) => ({ src: item.src, alt: item.alt })),
      initialIndex: collected.currentIndex,
    });
  };

  const synchronizeImage = useCallback(() => {
    const requestId = ++syncRequestRef.current;
    fetch(getFileApiUrl(activeFilePath, "meta", sourceSessionId, undefined, executionEngine, connectionId))
      .then((response) => response.json())
      .then((next: { size?: number; error?: string }) => {
        if (requestId !== syncRequestRef.current) return;
        if (next.error) {
          setError(next.error);
          return;
        }
        if (typeof next.size === "number") setSize(next.size);
        setNaturalSize(null);
        setError(null);
        setBust((value) => value + 1);
      })
      .catch((nextError) => {
        if (requestId === syncRequestRef.current) setError(String(nextError));
      });
  }, [executionEngine, connectionId, activeFilePath, sourceSessionId]);

  useFileWatch({
    filePath: activeFilePath,
    sourceSessionId,
    executionEngine,
    connectionId,
    watchEnabled,
    isPageVisible,
    onConnected: () => setWatching(true),
    onDisconnected: () => setWatching(false),
    onChange: (fp) => {
      if (!fp.exists) {
        setError("File deleted");
        setWatching(false);
        return;
      }
      synchronizeImage();
    },
  });

  const src = activeSibling?.isDirectUrl
    ? activeSibling.src
    : getFileApiUrl(activeFilePath, "read", sourceSessionId, bust ? { v: bust } : undefined, executionEngine, connectionId);

  const formatSizeStr = size != null ? formatSize(size) : null;

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          padding: "4px 12px",
          borderBottom: "1px solid var(--border)",
          fontSize: 11,
          color: "var(--text-dim)",
          background: "var(--bg)",
          flexShrink: 0,
          overflow: "hidden",
        }}
      >
        <span
          style={{ fontFamily: "var(--font-mono)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}
          title={activeFilePath}
        >
          {getRelativeFilePath(activeFilePath, cwd)}
        </span>
        {hasSiblings && (
          <span
            data-pi-inline-image-counter="true"
            style={{
              flexShrink: 0,
              padding: "1px 6px",
              borderRadius: 999,
              fontSize: 10.5,
              fontVariantNumeric: "tabular-nums",
              color: "var(--text-primary, #e4e4e7)",
              background: "rgba(255, 255, 255, 0.08)",
              border: "1px solid rgba(255, 255, 255, 0.12)",
            }}
          >
            {activeIndex + 1} / {siblingItems.length}
          </span>
        )}
        <span style={{ marginLeft: "auto", flexShrink: 0 }}>{ext || "image"}</span>
        {naturalSize && <span style={{ flexShrink: 0 }}>{naturalSize.w} × {naturalSize.h}</span>}
        {formatSizeStr && <span style={{ flexShrink: 0 }}>{formatSizeStr}</span>}
        <span
          title={watching ? t("i18n.liveSync") : t("i18n.notWatching")}
          style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0, color: watching ? "#4ade80" : "var(--text-dim)" }}
        >
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: "50%",
              background: watching ? "#4ade80" : "var(--border)",
              display: "inline-block",
              boxShadow: watching ? "0 0 4px #4ade80" : "none",
            }}
          />
          {watching ? "live" : "static"}
        </span>
        <DownloadLink filePath={activeFilePath} sourceSessionId={sourceSessionId} executionEngine={executionEngine} connectionId={connectionId} />
      </div>
      <div
        data-pi-native-file-image-stage="true"
        data-pi-inline-image-has-siblings={hasSiblings ? "true" : "false"}
        onTouchStart={handleStageTouchStart}
        onTouchMove={handleStageTouchMove}
        onTouchEnd={handleStageTouchEnd}
        onTouchCancel={handleStageTouchCancel}
        onKeyDown={handleStageKeyDown}
        style={{
          position: "relative",
          flex: 1,
          overflow: "auto",
          background: "var(--bg-panel)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: hasSiblings ? "16px 56px" : 16,
          touchAction: hasSiblings ? "pan-y" : undefined,
          backgroundImage:
            "linear-gradient(45deg, var(--bg) 25%, transparent 25%), linear-gradient(-45deg, var(--bg) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, var(--bg) 75%), linear-gradient(-45deg, transparent 75%, var(--bg) 75%)",
          backgroundSize: "16px 16px",
          backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0px",
        }}
      >
        {hasSiblings && (
          <>
            <button
              type="button"
              data-pi-inline-image-nav="prev"
              aria-label="上一张图片"
              title="上一张图片 (←)"
              disabled={activeIndex <= 0}
              onClick={(e) => {
                e.stopPropagation();
                switchInlineIndex(activeIndex - 1);
              }}
              style={{
                position: "absolute",
                left: 10,
                top: "50%",
                transform: "translateY(-50%)",
                zIndex: 2,
                width: 36,
                height: 36,
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                borderRadius: "9999px",
                border: activeIndex <= 0 ? "0.5px solid rgba(0, 0, 0, 0.45)" : "0.5px solid rgba(255, 255, 255, 0.16)",
                background: activeIndex <= 0 ? "rgba(18, 22, 30, 0.56)" : "rgba(18, 22, 30, 0.82)",
                backgroundImage: "none",
                color: activeIndex <= 0 ? "rgba(255, 255, 255, 0.36)" : "rgba(255, 255, 255, 0.94)",
                backdropFilter: "blur(16px) saturate(125%)",
                WebkitBackdropFilter: "blur(16px) saturate(125%)",
                cursor: activeIndex <= 0 ? "default" : "pointer",
                WebkitTapHighlightColor: "transparent",
                boxShadow: activeIndex <= 0
                  ? "0 0 0 0.5px rgba(0, 0, 0, 0.45), 0 2px 8px rgba(0, 0, 0, 0.28)"
                  : "inset 0 0.5px 0 rgba(255, 255, 255, 0.12), 0 0 0 0.5px rgba(0, 0, 0, 0.6), 0 6px 18px rgba(0, 0, 0, 0.45)",
              }}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M15.41 7.41 14 6l-6 6 6 6 1.41-1.41L10.83 12z" />
              </svg>
            </button>
            <button
              type="button"
              data-pi-inline-image-nav="next"
              aria-label="下一张图片"
              title="下一张图片 (→)"
              disabled={activeIndex >= siblingItems.length - 1}
              onClick={(e) => {
                e.stopPropagation();
                switchInlineIndex(activeIndex + 1);
              }}
              style={{
                position: "absolute",
                right: 10,
                top: "50%",
                transform: "translateY(-50%)",
                zIndex: 2,
                width: 36,
                height: 36,
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                borderRadius: "9999px",
                border: activeIndex >= siblingItems.length - 1 ? "0.5px solid rgba(0, 0, 0, 0.45)" : "0.5px solid rgba(255, 255, 255, 0.16)",
                background: activeIndex >= siblingItems.length - 1 ? "rgba(18, 22, 30, 0.56)" : "rgba(18, 22, 30, 0.82)",
                backgroundImage: "none",
                color: activeIndex >= siblingItems.length - 1 ? "rgba(255, 255, 255, 0.36)" : "rgba(255, 255, 255, 0.94)",
                backdropFilter: "blur(16px) saturate(125%)",
                WebkitBackdropFilter: "blur(16px) saturate(125%)",
                cursor: activeIndex >= siblingItems.length - 1 ? "default" : "pointer",
                WebkitTapHighlightColor: "transparent",
                boxShadow: activeIndex >= siblingItems.length - 1
                  ? "0 0 0 0.5px rgba(0, 0, 0, 0.45), 0 2px 8px rgba(0, 0, 0, 0.28)"
                  : "inset 0 0.5px 0 rgba(255, 255, 255, 0.12), 0 0 0 0.5px rgba(0, 0, 0, 0.6), 0 6px 18px rgba(0, 0, 0, 0.45)",
              }}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M8.59 16.59 10 18l6-6-6-6-1.41 1.41L13.17 12z" />
              </svg>
            </button>
          </>
        )}
        {error ? (
          <FileLoadError error={error} onRetry={synchronizeImage} />
        ) : (
          <button
            ref={previewTriggerRef}
            type="button"
            data-pi-native-file-image-preview="true"
            aria-haspopup="dialog"
            aria-expanded={Boolean(preview && preview.key === previewKey)}
            aria-busy={Boolean(preview && preview.key === previewKey && !Gallery)}
            aria-label={`${t("chat.previewImage")}: ${getFileName(activeFilePath)}`}
            aria-disabled={!imagePreviewEnabled || !imagePreviewEligible}
            tabIndex={imagePreviewEnabled && imagePreviewEligible ? 0 : -1}
            title={imagePreviewEnabled && imagePreviewEligible ? "点击全屏预览" : undefined}
            onClick={openImagePreview}
            style={{
              display: "inline-flex",
              minWidth: 0,
              minHeight: 0,
              maxWidth: "100%",
              maxHeight: "100%",
              padding: 0,
              border: "none",
              background: "transparent",
              cursor: imagePreviewEnabled && imagePreviewEligible ? "zoom-in" : "default",
            }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              ref={imageRef}
              src={src}
              alt={activeFilePath}
              className={imagePreviewEnabled && imagePreviewEligible ? "pi-enh-dblclick-zoomable" : undefined}
              title={imagePreviewEnabled && imagePreviewEligible ? "点击全屏预览" : undefined}
              onLoad={(e) => {
                const img = e.currentTarget;
                setNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
                setImagePreviewEligible(isEligibleFileImagePreview(img));
              }}
              onError={() => {
                setImagePreviewEligible(false);
                setError("Failed to load image");
              }}
              style={{
                maxWidth: "100%",
                maxHeight: "100%",
                objectFit: "contain",
                boxShadow: "0 2px 8px rgba(0,0,0,0.15)",
              }}
            />
          </button>
        )}
      </div>
      {preview && preview.key === previewKey && Gallery && <Gallery items={preview.items} initialIndex={preview.initialIndex} triggerRef={previewTriggerRef} onClose={() => setPreview(null)} />}
      {previewLoadFailed && <span role="alert">图片预览加载失败，请重试</span>}
    </div>
  );
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds)) return "";
  const totalSeconds = Math.round(seconds);
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function AudioViewer({ filePath, cwd, sourceSessionId, executionEngine, connectionId, watchEnabled = true }: Props) {
  const { t } = useI18n();
  const isPageVisible = useIsPageVisible();
  const [watching, setWatching] = useState(false);
  const [bust, setBust] = useState(0);
  const [size, setSize] = useState<number | null>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const syncRequestRef = useRef(0);

  const ext = getFileName(filePath).toLowerCase().split(".").pop() ?? "";

  useEffect(() => {
    setBust(0);
    setSize(null);
    setDuration(null);
    setError(null);
    setWatching(false);
    return () => { syncRequestRef.current++; };
  }, [executionEngine, connectionId, filePath, sourceSessionId]);

  const synchronizeAudio = useCallback(() => {
    const requestId = ++syncRequestRef.current;
    fetch(getFileApiUrl(filePath, "meta", sourceSessionId, undefined, executionEngine, connectionId))
      .then((response) => response.json())
      .then((next: { size?: number; error?: string }) => {
        if (requestId !== syncRequestRef.current) return;
        if (next.error) {
          setError(next.error);
          return;
        }
        if (typeof next.size === "number") setSize(next.size);
        setDuration(null);
        setError(null);
        setBust((value) => value + 1);
      })
      .catch((nextError) => {
        if (requestId === syncRequestRef.current) setError(String(nextError));
      });
  }, [executionEngine, connectionId, filePath, sourceSessionId]);

  useFileWatch({
    filePath,
    sourceSessionId,
    executionEngine,
    connectionId,
    watchEnabled,
    isPageVisible,
    onConnected: () => setWatching(true),
    onDisconnected: () => setWatching(false),
    onChange: (fp) => {
      if (!fp.exists) {
        setError("File deleted");
        setWatching(false);
        return;
      }
      synchronizeAudio();
    },
  });

  const src = getFileApiUrl(filePath, "read", sourceSessionId, bust ? { v: bust } : undefined, executionEngine, connectionId);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 12,
          padding: "4px 16px",
          borderBottom: "1px solid var(--border)",
          fontSize: 11,
          color: "var(--text-dim)",
          background: "var(--bg)",
          flexShrink: 0,
        }}
      >
        <span style={{ fontFamily: "var(--font-mono)" }} title={filePath}>
          {getRelativeFilePath(filePath, cwd)}
        </span>
        <span style={{ marginLeft: "auto" }}>{ext || "audio"}</span>
        {duration != null && <span>{formatDuration(duration)}</span>}
        {size != null && <span>{formatSize(size)}</span>}
        <span
          title={watching ? t("i18n.liveSync") : t("i18n.notWatching")}
          style={{ display: "flex", alignItems: "center", gap: 4, color: watching ? "#4ade80" : "var(--text-dim)" }}
        >
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: "50%",
              background: watching ? "#4ade80" : "var(--border)",
              display: "inline-block",
              boxShadow: watching ? "0 0 4px #4ade80" : "none",
            }}
          />
          {watching ? "live" : "static"}
        </span>
        <DownloadLink filePath={filePath} sourceSessionId={sourceSessionId} executionEngine={executionEngine} connectionId={connectionId} />
      </div>
      <div
        style={{
          flex: 1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 24,
          background: "var(--bg-panel)",
        }}
      >
        <div style={{ width: "min(680px, 100%)" }}>
          {error && (
            <FileLoadError error={error} onRetry={synchronizeAudio} />
          )}
          <audio
            key={src}
            controls
            preload="metadata"
            src={src}
            onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
            onError={() => setError("Failed to load audio")}
            style={{ width: "100%" }}
          />
        </div>
      </div>
    </div>
  );
}

export function VideoViewer({ filePath, cwd, sourceSessionId, executionEngine, connectionId, watchEnabled = true }: Props) {
  const { t } = useI18n();
  const isPageVisible = useIsPageVisible();
  const [watching, setWatching] = useState(false);
  const [bust, setBust] = useState(0);
  const [size, setSize] = useState<number | null>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const syncRequestRef = useRef(0);

  const ext = getFileName(filePath).toLowerCase().split(".").pop() ?? "";

  useEffect(() => {
    setBust(0);
    setSize(null);
    setDuration(null);
    setError(null);
    setWatching(false);
    return () => { syncRequestRef.current++; };
  }, [executionEngine, connectionId, filePath, sourceSessionId]);

  const synchronizeVideo = useCallback(() => {
    const requestId = ++syncRequestRef.current;
    fetch(getFileApiUrl(filePath, "meta", sourceSessionId, undefined, executionEngine, connectionId))
      .then((response) => response.json())
      .then((next: { size?: number; error?: string }) => {
        if (requestId !== syncRequestRef.current) return;
        if (next.error) {
          setError(next.error);
          return;
        }
        if (typeof next.size === "number") setSize(next.size);
        setDuration(null);
        setError(null);
        setBust((value) => value + 1);
      })
      .catch((nextError) => {
        if (requestId === syncRequestRef.current) setError(String(nextError));
      });
  }, [executionEngine, connectionId, filePath, sourceSessionId]);

  useFileWatch({
    filePath,
    sourceSessionId,
    executionEngine,
    connectionId,
    watchEnabled,
    isPageVisible,
    onConnected: () => setWatching(true),
    onDisconnected: () => setWatching(false),
    onChange: (fp) => {
      if (!fp.exists) {
        setError("File deleted");
        setWatching(false);
        return;
      }
      synchronizeVideo();
    },
  });

  const src = getFileApiUrl(filePath, "read", sourceSessionId, bust ? { v: bust } : undefined, executionEngine, connectionId);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 12,
          padding: "4px 16px",
          borderBottom: "1px solid var(--border)",
          fontSize: 11,
          color: "var(--text-dim)",
          background: "var(--bg)",
          flexShrink: 0,
        }}
      >
        <span style={{ fontFamily: "var(--font-mono)" }} title={filePath}>
          {getRelativeFilePath(filePath, cwd)}
        </span>
        <span style={{ marginLeft: "auto" }}>{ext || "video"}</span>
        {duration != null && <span>{formatDuration(duration)}</span>}
        {size != null && <span>{formatSize(size)}</span>}
        <span
          title={watching ? t("i18n.liveSync") : t("i18n.notWatching")}
          style={{ display: "flex", alignItems: "center", gap: 4, color: watching ? "#4ade80" : "var(--text-dim)" }}
        >
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: "50%",
              background: watching ? "#4ade80" : "var(--border)",
              display: "inline-block",
              boxShadow: watching ? "0 0 4px #4ade80" : "none",
            }}
          />
          {watching ? "live" : "static"}
        </span>
        <DownloadLink filePath={filePath} sourceSessionId={sourceSessionId} executionEngine={executionEngine} connectionId={connectionId} />
      </div>
      <div
        style={{
          flex: 1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 24,
          background: "var(--bg-panel)",
          minHeight: 0,
        }}
      >
        <div style={{ width: "min(960px, 100%)", height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", minHeight: 0 }}>
          {error && (
            <FileLoadError error={error} onRetry={synchronizeVideo} />
          )}
          <video
            key={src}
            controls
            playsInline
            preload="metadata"
            src={src}
            onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
            onError={() => setError("Failed to load video")}
            style={{ maxWidth: "100%", maxHeight: "100%" }}
          />
        </div>
      </div>
    </div>
  );
}

export function DocumentViewer({ filePath, cwd, sourceSessionId, executionEngine, connectionId, initialPage, watchEnabled = true }: Props) {
  const { t } = useI18n();
  const isPageVisible = useIsPageVisible();
  const [watching, setWatching] = useState(false);
  const [bust, setBust] = useState(0);
  const [size, setSize] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const syncRequestRef = useRef(0);

  const ext = getFileExt(filePath);
  const isPdf = ext === "pdf";
  const previewUrl = isPdf
    ? `${getFileApiUrl(filePath, "read", sourceSessionId, bust ? { v: bust } : undefined, executionEngine, connectionId)}`
    : getFileApiUrl(filePath, "preview", sourceSessionId, bust ? { v: bust } : undefined, executionEngine, connectionId);

  useEffect(() => {
    setBust(0);
    setSize(null);
    setError(null);
    setWatching(false);

    let active = true;
    const requestId = ++syncRequestRef.current;
    fetch(getFileApiUrl(filePath, "meta", sourceSessionId, undefined, executionEngine, connectionId))
      .then((r) => r.json())
      .then((d: { size?: number; error?: string }) => {
        if (!active || requestId !== syncRequestRef.current) return;
        if (d.error) setError(d.error);
        if (typeof d.size === "number") {
          setSize(d.size);
          if (!isPdf && d.size > DOCX_PREVIEW_MAX_BYTES) {
            setError("DOCX too large for preview (>10MB)");
          }
        }
      })
      .catch((nextError) => {
        if (active && requestId === syncRequestRef.current) setError(String(nextError));
      });

    return () => {
      active = false;
      syncRequestRef.current++;
    };
  }, [executionEngine, connectionId, filePath, isPdf, sourceSessionId]);

  const synchronizeDocument = useCallback(() => {
    const requestId = ++syncRequestRef.current;
    fetch(getFileApiUrl(filePath, "meta", sourceSessionId, undefined, executionEngine, connectionId))
      .then((r) => r.json())
      .then((d: { size?: number; error?: string }) => {
        if (requestId !== syncRequestRef.current) return;
        if (d.error) {
          setError(d.error);
          return;
        }
        if (typeof d.size === "number") {
          setSize(d.size);
          if (!isPdf && d.size > DOCX_PREVIEW_MAX_BYTES) {
            setError("DOCX too large for preview (>10MB)");
            return;
          }
        }
        setError(null);
        setBust((value) => value + 1);
      })
      .catch((nextError) => {
        if (requestId === syncRequestRef.current) setError(String(nextError));
      });
  }, [executionEngine, connectionId, filePath, isPdf, sourceSessionId]);

  useFileWatch({
    filePath,
    sourceSessionId,
    executionEngine,
    connectionId,
    watchEnabled,
    isPageVisible,
    onConnected: () => setWatching(true),
    onDisconnected: () => setWatching(false),
    onChange: (fp) => {
      if (!fp.exists) {
        setError("File deleted");
        setWatching(false);
        return;
      }
      synchronizeDocument();
    },
  });

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 12,
          padding: "4px 16px",
          borderBottom: "1px solid var(--border)",
          fontSize: 11,
          color: "var(--text-dim)",
          background: "var(--bg)",
          flexShrink: 0,
        }}
      >
        <span style={{ fontFamily: "var(--font-mono)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={filePath}>
          {getRelativeFilePath(filePath, cwd)}
        </span>
        <span style={{ marginLeft: "auto" }}>{ext === "docx" ? "docx preview" : "pdf"}</span>
        {size != null && <span>{formatSize(size)}</span>}
        <DownloadLink filePath={filePath} sourceSessionId={sourceSessionId} executionEngine={executionEngine} connectionId={connectionId} />
        <span
          title={watching ? t("i18n.liveSync") : t("i18n.notWatching")}
          style={{ display: "flex", alignItems: "center", gap: 4, color: watching ? "#4ade80" : "var(--text-dim)", flexShrink: 0 }}
        >
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: "50%",
              background: watching ? "#4ade80" : "var(--border)",
              display: "inline-block",
              boxShadow: watching ? "0 0 4px #4ade80" : "none",
            }}
          />
          {watching ? "live" : "static"}
        </span>
      </div>
      <div style={{ flex: 1, minHeight: 0, background: "var(--bg-panel)" }}>
        {error ? (
          <FileLoadError error={error} onRetry={synchronizeDocument} fill />
        ) : isPdf ? (
          <PdfViewer key={`${executionEngine}:${sourceSessionId}:${filePath}`} url={previewUrl} initialPage={initialPage} />
        ) : (
          <iframe
            key={previewUrl}
            src={previewUrl}
            sandbox="allow-same-origin"
            title={t("i18n.previewFile", { file: getFileName(filePath) })}
            style={{ width: "100%", height: "100%", border: "none", background: "#eef1f5" }}
          />
        )}
      </div>
    </div>
  );
}
