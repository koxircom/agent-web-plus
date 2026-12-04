"use client";

import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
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
  const [preview, setPreview] = useState<{ key: string; src: string; alt: string } | null>(null);
  const [previewLoadFailed, setPreviewLoadFailed] = useState(false);
  const [Gallery, setGallery] = useState<typeof import("../NativeReadonlyImageGallery").NativeReadonlyImageGallery | null>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const previewTriggerRef = useRef<HTMLButtonElement>(null);
  const syncRequestRef = useRef(0);
  const previewKey = JSON.stringify([filePath, sourceSessionId ?? null, executionEngine ?? null, connectionId ?? null]);

  const ext = getFileName(filePath).toLowerCase().split(".").pop() ?? "";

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
    setBust(0);
    setSize(null);
    setNaturalSize(null);
    setImagePreviewEligible(false);
    setError(null);
    setWatching(false);
    setPreview(null);
    setPreviewLoadFailed(false);
    return () => { syncRequestRef.current++; };
  }, [executionEngine, connectionId, filePath, sourceSessionId]);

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

  const openImagePreview = (event: MouseEvent<HTMLButtonElement>) => {
    const enabled = isEnhancementPluginEnabled("image-dblclick-preview");
    setImagePreviewEnabled(enabled);
    if (!enabled || event.detail > 1) return;

    const image = imageRef.current;
    if (!isEligibleFileImagePreview(image)) return;
    const currentSrc = image.currentSrc || image.src || image.getAttribute("src") || "";
    const alt = image.alt || "图片预览";
    setPreviewLoadFailed(false);
    setPreview({ key: previewKey, src: currentSrc, alt });
  };

  const synchronizeImage = useCallback(() => {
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
        setNaturalSize(null);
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
      synchronizeImage();
    },
  });

  const src = getFileApiUrl(filePath, "read", sourceSessionId, bust ? { v: bust } : undefined, executionEngine, connectionId);

  const formatSizeStr = size != null ? formatSize(size) : null;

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
        <span style={{ marginLeft: "auto" }}>{ext || "image"}</span>
        {naturalSize && <span>{naturalSize.w} × {naturalSize.h}</span>}
        {formatSizeStr && <span>{formatSizeStr}</span>}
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
        data-pi-native-file-image-stage="true"
        style={{
          flex: 1,
          overflow: "auto",
          background: "var(--bg-panel)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 16,
          backgroundImage:
            "linear-gradient(45deg, var(--bg) 25%, transparent 25%), linear-gradient(-45deg, var(--bg) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, var(--bg) 75%), linear-gradient(-45deg, transparent 75%, var(--bg) 75%)",
          backgroundSize: "16px 16px",
          backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0px",
        }}
      >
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
            aria-label={`${t("chat.previewImage")}: ${getFileName(filePath)}`}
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
              alt={filePath}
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
      {preview && preview.key === previewKey && Gallery && <Gallery items={[{ src: preview.src, alt: preview.alt }]} initialIndex={0} triggerRef={previewTriggerRef} onClose={() => setPreview(null)} />}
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
