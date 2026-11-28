"use client";

import { cloneElement, isValidElement, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useI18n } from "@/hooks/useI18n";
import { isEnhancementPluginEnabled } from "@/lib/enhancement-chat-bridge";
import { loadImagePreview, loadNativeComposerImageDialog, loadNativeReadonlyImageGallery } from "@/lib/image-capabilities";
import type { ComposerGalleryItem, ComposerImageReplacement } from "./NativeComposerImageDialog";
import { collectNativeHistoryImages, isEligibleNativeHistoryImage, NativeHistoryImageContext } from "./NativeHistoryImageContext";
import type { ReadonlyGalleryItem } from "./NativeReadonlyImageGallery";

const COMPOSER_IMAGE_ZOOM_PREFERENCES_EVENT = "pi:composer-image-zoom-preferences-change";
const ENHANCEMENT_SETTINGS_STORAGE_KEY = "pi-enh-settings-v1";
const COMPOSER_IMAGE_ZOOM_LEGACY_STORAGE_KEY = "pi-enh-plugin-composer-image-zoom";
const HISTORY_IMAGE_PREVIEW_PREFERENCES_EVENT = "pi:image-dblclick-preview-preferences-change";
const HISTORY_IMAGE_PREVIEW_LEGACY_STORAGE_KEY = "pi-enh-plugin-image-dblclick-preview";

interface ImagePreviewEnhancementBridge {
  __PI_ENH_OPEN_HISTORY_IMAGE__?: (image: HTMLImageElement) => boolean;
}

function composerItem(value: unknown): ComposerGalleryItem | null {
  if (!value || typeof value !== "object") return null;
  const item = value as { src?: unknown; alt?: unknown; editContext?: unknown };
  if (typeof item.src !== "string" || !item.src) return null;
  const context = item.editContext && typeof item.editContext === "object"
    ? item.editContext as { replace?: unknown } : null;
  return {
    src: item.src,
    alt: typeof item.alt === "string" ? item.alt : undefined,
    editContext: context && typeof context.replace === "function"
      ? { replace: context.replace as (value: ComposerImageReplacement) => Promise<boolean | void> | boolean | void }
      : null,
  };
}

interface ImagePreviewProps {
  src: string;
  alt?: string;
  children: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
  nativeOwner?: boolean;
  onEditSave?: (replacement: { data: string; mimeType: string; previewUrl?: string }) => Promise<boolean | void> | boolean | void;
  editContext?: unknown;
  galleryContext?: unknown;
}

export function ImagePreview({
  src,
  alt = "",
  children,
  className,
  style,
  nativeOwner,
  onEditSave,
  editContext,
  galleryContext,
}: ImagePreviewProps) {
  const { t } = useI18n();
  const previewLabel = t("chat.previewImage");
  const triggerLabel = alt.trim() ? `${previewLabel}: ${alt}` : previewLabel;
  const historyContext = useContext(NativeHistoryImageContext);
  const isNativeOwner = Boolean(nativeOwner || onEditSave || editContext);
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"readonly" | "composer" | "history">("readonly");
  const [composerGallery, setComposerGallery] = useState<{ items: ComposerGalleryItem[]; initialIndex: number } | null>(null);
  const [historyGallery, setHistoryGallery] = useState<{ items: ReadonlyGalleryItem[]; initialIndex: number } | null>(null);
  const [composerCloseRequest, setComposerCloseRequest] = useState(0);
  const [Dialog, setDialog] = useState<typeof import("./ImagePreviewDialog").ImagePreviewDialog | null>(null);
  const [ComposerDialog, setComposerDialog] = useState<typeof import("./NativeComposerImageDialog").NativeComposerImageDialog | null>(null);
  const [HistoryDialog, setHistoryDialog] = useState<typeof import("./NativeReadonlyImageGallery").NativeReadonlyImageGallery | null>(null);
  const [failed, setFailed] = useState(false);
  const [historyImageEligible, setHistoryImageEligible] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const subscribeHistoryPreference = useCallback((onChange: () => void) => {
    if (isNativeOwner || typeof window === "undefined") return () => {};
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== ENHANCEMENT_SETTINGS_STORAGE_KEY && event.key !== HISTORY_IMAGE_PREVIEW_LEGACY_STORAGE_KEY) return;
      onChange();
    };
    window.addEventListener(HISTORY_IMAGE_PREVIEW_PREFERENCES_EVENT, onChange);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(HISTORY_IMAGE_PREVIEW_PREFERENCES_EVENT, onChange);
      window.removeEventListener("storage", onStorage);
    };
  }, [isNativeOwner]);
  const getHistoryPreference = useCallback(
    () => !isNativeOwner && isEnhancementPluginEnabled("image-dblclick-preview"),
    [isNativeOwner],
  );
  const historyPreviewEnabled = useSyncExternalStore(subscribeHistoryPreference, getHistoryPreference, () => false);
  const syncHistoryImage = useCallback(() => {
    const trigger = triggerRef.current;
    const history = !isNativeOwner && Boolean(trigger?.closest("[data-message-role], .chat-message, [data-message-id]"));
    setHistoryImageEligible(history && isEligibleNativeHistoryImage(trigger?.querySelector("img") ?? null));
  }, [isNativeOwner]);
  useEffect(() => { syncHistoryImage(); }, [src, syncHistoryImage]);

  const subscribeImageZoomPreference = useCallback((onChange: () => void) => {
    if (!isNativeOwner || typeof window === "undefined") return () => {};
    const onStorage = (event: StorageEvent) => {
      if (
        event.key !== null &&
        event.key !== ENHANCEMENT_SETTINGS_STORAGE_KEY &&
        event.key !== COMPOSER_IMAGE_ZOOM_LEGACY_STORAGE_KEY
      ) return;
      onChange();
    };
    window.addEventListener(COMPOSER_IMAGE_ZOOM_PREFERENCES_EVENT, onChange);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(COMPOSER_IMAGE_ZOOM_PREFERENCES_EVENT, onChange);
      window.removeEventListener("storage", onStorage);
    };
  }, [isNativeOwner]);
  const getImageZoomPreference = useCallback(
    () => isNativeOwner && isEnhancementPluginEnabled("composer-image-zoom"),
    [isNativeOwner],
  );
  const imageZoomEnabled = useSyncExternalStore(
    subscribeImageZoomPreference,
    getImageZoomPreference,
    () => false,
  );

  useEffect(() => {
    if (!open || mode !== "composer") return;
    const onPreference = () => {
      if (!isEnhancementPluginEnabled("composer-image-zoom")) {
        if (ComposerDialog) setComposerCloseRequest(value => value + 1);
        else setOpen(false);
      }
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === ENHANCEMENT_SETTINGS_STORAGE_KEY || event.key === COMPOSER_IMAGE_ZOOM_LEGACY_STORAGE_KEY) onPreference();
    };
    window.addEventListener(COMPOSER_IMAGE_ZOOM_PREFERENCES_EVENT, onPreference);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(COMPOSER_IMAGE_ZOOM_PREFERENCES_EVENT, onPreference);
      window.removeEventListener("storage", onStorage);
    };
  }, [open, mode, ComposerDialog]);

  useEffect(() => {
    if (!open || mode !== "history") return;
    const onPreference = () => { if (!isEnhancementPluginEnabled("image-dblclick-preview")) setOpen(false); };
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === ENHANCEMENT_SETTINGS_STORAGE_KEY || event.key === HISTORY_IMAGE_PREVIEW_LEGACY_STORAGE_KEY) onPreference();
    };
    window.addEventListener(HISTORY_IMAGE_PREVIEW_PREFERENCES_EVENT, onPreference);
    window.addEventListener("storage", onStorage);
    return () => { window.removeEventListener(HISTORY_IMAGE_PREVIEW_PREFERENCES_EVENT, onPreference); window.removeEventListener("storage", onStorage); };
  }, [open, mode]);

  useEffect(() => {
    if (!open || (mode === "readonly" ? Dialog : mode === "composer" ? ComposerDialog : HistoryDialog)) return;
    let cancelled = false;
    const cancelPending = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.stopPropagation();
      if (event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      setOpen(false);
    };
    document.addEventListener("keydown", cancelPending);
    const loading = mode === "composer"
      ? loadNativeComposerImageDialog().then((module) => { if (!cancelled) setComposerDialog(() => module.NativeComposerImageDialog); })
      : mode === "history"
        ? loadNativeReadonlyImageGallery().then((module) => { if (!cancelled) setHistoryDialog(() => module.NativeReadonlyImageGallery); })
        : loadImagePreview().then((module) => { if (!cancelled) setDialog(() => module.ImagePreviewDialog); });
    loading.catch(() => {
      if (!cancelled) { setFailed(true); setOpen(false); }
    });
    return () => {
      cancelled = true;
      document.removeEventListener("keydown", cancelPending);
    };
  }, [open, mode, Dialog, ComposerDialog, HistoryDialog]);

  const handleClick = () => {
    setFailed(false);
    const win = typeof window !== "undefined" ? window as unknown as ImagePreviewEnhancementBridge : null;
    // Re-read the existing setting for every click so a delayed preference event
    // cannot route a disabled composer attachment into the editor.
    const trigger = triggerRef.current;
    if (!isNativeOwner && historyContext && isEnhancementPluginEnabled("image-dblclick-preview")) {
      const image = trigger?.querySelector("img");
      const gallery = image ? collectNativeHistoryImages(image) : null;
      if (gallery) { setHistoryGallery(gallery); setMode("history"); setOpen(true); return; }
    }
    if (!isNativeOwner && !historyContext && trigger?.closest("[data-message-role], .chat-message, [data-message-id]")
        && isEnhancementPluginEnabled("image-dblclick-preview")
        && typeof win?.__PI_ENH_OPEN_HISTORY_IMAGE__ === "function") {
      const image = trigger.querySelector("img");
      if (image && win.__PI_ENH_OPEN_HISTORY_IMAGE__(image)) return;
    }
    const canEditComposerImage = isNativeOwner && isEnhancementPluginEnabled("composer-image-zoom");
    if (canEditComposerImage) {
      const resolvedContext = editContext || (onEditSave ? {
        replace: async (replacement: { data: string; mimeType: string; previewUrl?: string }) => {
          const res = await onEditSave(replacement);
          return res !== false;
        },
      } : null);
      const gallery = galleryContext && typeof galleryContext === "object"
        ? galleryContext as { items?: unknown; initialIndex?: unknown } : null;
      const originalItems = Array.isArray(gallery?.items) ? gallery.items : [];
      const parsedItems = originalItems.map(composerItem);
      const requestedIndex = typeof gallery?.initialIndex === "number" && Number.isInteger(gallery.initialIndex)
        ? gallery.initialIndex : 0;
      // Reject a malformed snapshot as a whole so filtering cannot shift the
      // edit callback onto a different attachment.
      const validGallery = parsedItems.length > 0 && parsedItems.every(Boolean)
        && requestedIndex >= 0 && requestedIndex < parsedItems.length
        && parsedItems[requestedIndex]?.src === src;
      const fallback = composerItem({ src, alt: alt || "图片预览", editContext: resolvedContext });
      if (!validGallery && !fallback) { setFailed(true); return; }
      setComposerGallery({ items: validGallery ? parsedItems as ComposerGalleryItem[] : [fallback!], initialIndex: validGallery ? requestedIndex : 0 });
      setMode("composer");
      setOpen(true);
      return;
    }
    setMode("readonly");
    setOpen(true);
  };

  let renderedChildren = children;
  if (!isNativeOwner && isValidElement<React.ImgHTMLAttributes<HTMLImageElement>>(children) && children.type === "img") {
    const enabled = historyPreviewEnabled && historyImageEligible;
    const originalTitle = children.props.title;
    const title = enabled && (!originalTitle || originalTitle.includes("全屏预览")) ? "单击全屏预览" : originalTitle;
    const className = [children.props.className, enabled ? "pi-enh-dblclick-zoomable" : ""].filter(Boolean).join(" ") || undefined;
    renderedChildren = cloneElement(children, { title, className });
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={className}
        style={{ display: "block", padding: 0, border: "none", background: "none", color: "inherit", cursor: "zoom-in", ...style }}
        onClick={handleClick}
        onLoadCapture={syncHistoryImage}
        onMouseEnter={syncHistoryImage}
        data-pi-native-image-owner={isNativeOwner ? "true" : undefined}
        data-pi-native-history-image={!isNativeOwner ? "true" : undefined}
        data-pi-native-image-zoom-enabled={isNativeOwner && imageZoomEnabled ? "true" : undefined}
        aria-label={triggerLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-busy={open && !(mode === "composer" ? ComposerDialog : mode === "history" ? HistoryDialog : Dialog)}
        title={previewLabel}
      >
        {renderedChildren}
      </button>
      {open && mode === "readonly" && Dialog && <Dialog src={src} alt={alt} triggerRef={triggerRef} onClose={() => setOpen(false)} />}
      {open && mode === "history" && HistoryDialog && historyGallery && <HistoryDialog {...historyGallery} triggerRef={triggerRef} onAddToConversation={historyContext?.addImage} onClose={() => setOpen(false)} />}
      {open && mode === "composer" && ComposerDialog && composerGallery && <ComposerDialog {...composerGallery} closeRequest={composerCloseRequest} triggerRef={triggerRef} onClose={() => setOpen(false)} />}
      {failed && <span role="alert">图片预览加载失败，请重试</span>}
    </>
  );
}
