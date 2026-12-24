"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { NativeImageAnnotationEditor } from "./NativeImageAnnotationEditor";
import styles from "./NativeReadonlyImageGallery.module.css";

export type ReadonlyGalleryItem = { src: string; alt?: string };

type Point = { x: number; y: number };
type Gesture = {
  mode: "none" | "swipe" | "pan" | "pinch";
  startX: number;
  startY: number;
  startedAt: number;
  startTranslateX: number;
  startTranslateY: number;
  pinchDistance: number;
  pinchScale: number;
  pinchTranslateX: number;
  pinchTranslateY: number;
  pinchMidpoint: Point;
};

const MIN_SCALE = 0.4;
const MAX_SCALE = 6;
const BASE_SCALE = 1;
const ZOOM_STEP = 0.2;

function clampScale(value: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.round(value * 100) / 100));
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function midpoint(a: Point, b: Point): Point {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function safeDownloadName(item: ReadonlyGalleryItem): string {
  const source = item.src;
  const altName = (item.alt || "图片").split(/[\\/]/).pop() || "图片";
  const sourceExtension = (() => {
    const dataType = source.match(/^data:image\/([a-z0-9.+-]+)/i)?.[1];
    if (dataType) return dataType.toLowerCase().replace("jpeg", "jpg");
    try {
      const pathname = new URL(source, document.baseURI).pathname;
      return pathname.match(/\.([a-z0-9]{1,8})$/i)?.[1]?.toLowerCase();
    } catch {
      return undefined;
    }
  })();
  const altExtension = altName.match(/\.([a-z0-9]{1,8})$/i)?.[1]?.toLowerCase();
  const extension = sourceExtension || altExtension || "png";
  const stem = altName.replace(/\.[a-z0-9]{1,8}$/i, "")
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}._-]+/gu, "_")
    .replace(/^\.+|\.+$/g, "")
    .slice(0, 100) || "图片";
  return `${stem}.${extension}`;
}

function isAllowedDownloadUrl(src: string): boolean {
  try {
    const parsed = new URL(src, document.baseURI);
    return parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "blob:"
      || (parsed.protocol === "data:" && /^data:image\//i.test(src));
  } catch {
    return false;
  }
}

async function imageBlobToPng(blob: Blob): Promise<Blob> {
  if (blob.type === "image/png") return blob;
  if (typeof createImageBitmap !== "function") throw new Error("当前浏览器无法转换图片格式");
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("无法创建画布");
    context.drawImage(bitmap, 0, 0);
    const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!png) throw new Error("图片转换失败");
    return png;
  } finally {
    bitmap.close?.();
  }
}

export function NativeReadonlyImageGallery({
  items,
  initialIndex,
  onClose,
  triggerRef,
  onAddToConversation,
}: {
  items: ReadonlyGalleryItem[];
  initialIndex: number;
  onClose: () => void;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  onAddToConversation?: (item: ReadonlyGalleryItem, signal: AbortSignal) => Promise<boolean>;
}) {
  // Keep the caller's opening snapshot stable even if its owner renders again.
  const [galleryItems] = useState<readonly ReadonlyGalleryItem[]>(() => items.map(item => ({ ...item })));
  const startingIndex = Number.isInteger(initialIndex) && initialIndex >= 0 && initialIndex < galleryItems.length
    ? initialIndex
    : 0;
  const [index, setIndex] = useState(startingIndex);
  const [scale, setScale] = useState(BASE_SCALE);
  const [translate, setTranslate] = useState<Point>({ x: 0, y: 0 });
  const [isOpen, setIsOpen] = useState(true);
  const [isAdding, setIsAdding] = useState(false);
  const [message, setMessage] = useState("");
  const [copying, setCopying] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [editorSrc, setEditorSrc] = useState<string | null>(null);
  const [editLoading, setEditLoading] = useState(false);

  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef(false);
  const onCloseRef = useRef(onClose);
  const addCallbackRef = useRef(onAddToConversation);
  const addControllerRef = useRef<AbortController | null>(null);
  const addOperationRef = useRef(0);
  const historyPushedRef = useRef(false);
  const historyMarkerRef = useRef<string | null>(null);
  const lastPointerDownOnImageRef = useRef(false);
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  const zoomAtRef = useRef<(nextScale: number, point?: Point) => void>(() => {});
  const pointersRef = useRef(new Map<number, Point>());
  const gestureRef = useRef<Gesture>({
    mode: "none", startX: 0, startY: 0, startedAt: 0,
    startTranslateX: 0, startTranslateY: 0,
    pinchDistance: 0, pinchScale: BASE_SCALE,
    pinchTranslateX: 0, pinchTranslateY: 0,
    pinchMidpoint: { x: 0, y: 0 },
  });

  onCloseRef.current = onClose;
  addCallbackRef.current = onAddToConversation;

  const currentItem = galleryItems[index];
  const resetZoom = useCallback(() => {
    setScale(BASE_SCALE);
    setTranslate({ x: 0, y: 0 });
  }, []);

  const requestClose = useCallback(() => {
    if (!activeRef.current) return;
    activeRef.current = false;
    addOperationRef.current += 1;
    addControllerRef.current?.abort();
    addControllerRef.current = null;
    setIsAdding(false);
    setIsOpen(false);
    onCloseRef.current();
  }, []);

  const switchTo = useCallback((nextIndex: number) => {
    if (isAdding || nextIndex < 0 || nextIndex >= galleryItems.length || nextIndex === index) return;
    setIndex(nextIndex);
    resetZoom();
    setMessage("");
  }, [galleryItems.length, index, isAdding, resetZoom]);

  const zoomAt = useCallback((nextScaleValue: number, clientPoint?: Point) => {
    let nextScale = clampScale(nextScaleValue);
    if (nextScale === scale) return;
    const bounds = stageRef.current?.getBoundingClientRect();
    const focusX = clientPoint?.x ?? (bounds ? bounds.left + bounds.width / 2 : 0);
    const focusY = clientPoint?.y ?? (bounds ? bounds.top + bounds.height / 2 : 0);
    const centerX = bounds ? bounds.left + bounds.width / 2 : focusX;
    const centerY = bounds ? bounds.top + bounds.height / 2 : focusY;
    const offsetX = focusX - centerX;
    const offsetY = focusY - centerY;
    const ratio = nextScale / scale;
    let nextTranslate = {
      x: offsetX - (offsetX - translate.x) * ratio,
      y: offsetY - (offsetY - translate.y) * ratio,
    };
    if (nextScale <= BASE_SCALE) {
      nextTranslate = { x: nextTranslate.x * 0.5, y: nextTranslate.y * 0.5 };
      if (Math.abs(nextScale - BASE_SCALE) < 0.05) {
        nextScale = BASE_SCALE;
        nextTranslate = { x: 0, y: 0 };
      }
    }
    setTranslate(nextTranslate);
    setScale(nextScale);
  }, [scale, translate.x, translate.y]);
  zoomAtRef.current = zoomAt;

  const addCurrentItem = useCallback(async () => {
    const callback = addCallbackRef.current;
    const item = galleryItems[index];
    if (!callback || !item || !activeRef.current || isAdding || addControllerRef.current) return;
    const controller = new AbortController();
    const operation = ++addOperationRef.current;
    addControllerRef.current = controller;
    setIsAdding(true);
    setMessage("");
    try {
      const added = await callback(item, controller.signal);
      if (!activeRef.current || controller.signal.aborted || operation !== addOperationRef.current) return;
      if (added) {
        requestClose();
      } else {
        setMessage("添加失败，请重试。");
      }
    } catch (error) {
      if (!activeRef.current || controller.signal.aborted || operation !== addOperationRef.current) return;
      const detail = error instanceof Error ? error.message.trim() : "";
      setMessage(detail ? `添加失败：${detail}` : "添加失败，请重试。");
    } finally {
      if (activeRef.current && operation === addOperationRef.current) {
        addControllerRef.current = null;
        setIsAdding(false);
      }
    }
  }, [galleryItems, index, isAdding, requestClose]);

  useEffect(() => {
    if (!isOpen || galleryItems.length === 0) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const previousActiveElement = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const trigger = triggerRef.current;
    const previousOverflow = document.body.style.overflow;
    activeRef.current = true;
    document.body.style.overflow = "hidden";

    const isCurrentHistoryEntry = () => {
      const state = window.history.state;
      return Boolean(historyMarkerRef.current && state && typeof state === "object"
        && state.__nativeReadonlyImageGallery === historyMarkerRef.current);
    };
    const closeFromHistory = () => {
      if (!historyPushedRef.current || !activeRef.current) return;
      // A router may have pushed another state while this dialog was open.
      // Returning to the gallery's own entry must leave it open.
      if (isCurrentHistoryEntry()) return;
      historyPushedRef.current = false;
      historyMarkerRef.current = null;
      requestClose();
    };
    const stage = stageRef.current;
    const onNativeWheel = (event: WheelEvent) => {
      event.preventDefault();
      event.stopPropagation();
      zoomAtRef.current(scaleRef.current + (event.deltaY < 0 ? 0.15 : -0.15), { x: event.clientX, y: event.clientY });
    };
    stage?.addEventListener("wheel", onNativeWheel, { passive: false });
    window.addEventListener("popstate", closeFromHistory);
    const isMobile = window.matchMedia?.("(max-width: 768px), (hover: none)").matches
      || window.matchMedia?.("(pointer: coarse)").matches;
    if (isMobile && typeof window.history?.pushState === "function") {
      try {
        const marker = `gallery-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        window.history.pushState({ ...window.history.state, __nativeReadonlyImageGallery: marker }, "");
        historyMarkerRef.current = marker;
        historyPushedRef.current = true;
      } catch { /* The dialog remains usable when history state is unavailable. */ }
    }

    if (!dialog.open) {
      try { dialog.showModal(); } catch { dialog.setAttribute("open", ""); }
    }
    closeButtonRef.current?.focus({ preventScroll: true });

    return () => {
      activeRef.current = false;
      addOperationRef.current += 1;
      addControllerRef.current?.abort();
      addControllerRef.current = null;
      window.removeEventListener("popstate", closeFromHistory);
      stage?.removeEventListener("wheel", onNativeWheel);
      if (historyPushedRef.current && isCurrentHistoryEntry()) {
        historyPushedRef.current = false;
        historyMarkerRef.current = null;
        try { window.history.back(); } catch { /* No history entry to restore. */ }
      } else {
        historyPushedRef.current = false;
        historyMarkerRef.current = null;
      }
      document.body.style.overflow = previousOverflow;
      if (dialog.open) dialog.close();
      const restoreTarget = trigger?.isConnected ? trigger : previousActiveElement;
      if (restoreTarget?.isConnected) restoreTarget.focus({ preventScroll: true });
    };
  }, [galleryItems.length, isOpen, requestClose, triggerRef]);

  const downloadCurrentItem = useCallback(() => {
    if (!currentItem || !isAllowedDownloadUrl(currentItem.src)) {
      setMessage("无法下载此图片来源。");
      return;
    }
    try {
      const anchor = document.createElement("a");
      anchor.href = currentItem.src;
      anchor.download = safeDownloadName(currentItem);
      anchor.rel = "noopener";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setMessage("");
    } catch {
      setMessage("无法开始下载，请重试。");
    }
  }, [currentItem]);

  const copyCurrentItem = useCallback(async () => {
    if (!currentItem || !isAllowedDownloadUrl(currentItem.src)) {
      setMessage("无法复制此图片来源。");
      return;
    }
    if (copying) return;
    const clipboard = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
    if (!clipboard?.write || typeof ClipboardItem === "undefined") {
      setMessage("当前浏览器不支持复制图片，请使用下载。");
      return;
    }
    setCopying(true);
    try {
      const response = await fetch(currentItem.src, { credentials: "same-origin" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const sourceBlob = await response.blob();
      if (!sourceBlob.type.startsWith("image/")) throw new Error("不是有效的图片");
      const pngBlob = await imageBlobToPng(sourceBlob);
      await clipboard.write([new ClipboardItem({ "image/png": pngBlob })]);
      setMessage("已复制图片到剪贴板。");
    } catch (error) {
      const reason = error instanceof Error && error.message ? `（${error.message.slice(0, 80)}）` : "";
      setMessage(`复制失败，请检查剪贴板权限或使用下载${reason}`);
    } finally {
      setCopying(false);
    }
  }, [copying, currentItem]);

  const startEdit = useCallback(async () => {
    const item = galleryItems[index];
    if (!item || !addCallbackRef.current || editLoading || isAdding) return;
    setMessage("");
    if (/^data:image\//i.test(item.src)) {
      setEditorSrc(item.src);
      return;
    }
    setEditLoading(true);
    try {
      const response = await fetch(item.src, { credentials: "same-origin" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blob = await response.blob();
      if (!blob.type.startsWith("image/")) throw new Error("不是有效的图片");
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
        reader.onerror = () => reject(new Error("读取图片失败"));
        reader.readAsDataURL(blob);
      });
      if (!dataUrl) throw new Error("读取图片失败");
      if (!activeRef.current) return;
      setEditorSrc(dataUrl);
    } catch (error) {
      if (!activeRef.current) return;
      const reason = error instanceof Error && error.message ? `（${error.message.slice(0, 60)}）` : "";
      setMessage(`无法编辑此图片来源${reason}`);
    } finally {
      if (activeRef.current) setEditLoading(false);
    }
  }, [editLoading, galleryItems, index, isAdding]);

  const handleEditorSave = useCallback(async (replacement: { data: string; mimeType: string; previewUrl?: string }) => {
    const callback = addCallbackRef.current;
    const item = galleryItems[index];
    if (!callback || !item) return false;
    const dataUrl = `data:${replacement.mimeType};base64,${replacement.data}`;
    const controller = new AbortController();
    const operation = ++addOperationRef.current;
    addControllerRef.current = controller;
    setIsAdding(true);
    setMessage("");
    try {
      const added = await callback({ src: dataUrl, alt: `${item.alt || "图片"}（已编辑）` }, controller.signal);
      if (!activeRef.current || controller.signal.aborted || operation !== addOperationRef.current) return false;
      if (!added) {
        setMessage("添加失败，请重试。");
        return false;
      }
      setEditorSrc(null);
      requestClose();
      return true;
    } catch (error) {
      if (activeRef.current && operation === addOperationRef.current) {
        const detail = error instanceof Error && error.message ? `：${error.message.slice(0, 80)}` : "";
        setMessage(`添加失败${detail || "，请重试。"}`);
      }
      return false;
    } finally {
      if (activeRef.current && operation === addOperationRef.current) {
        addControllerRef.current = null;
        setIsAdding(false);
      }
    }
  }, [galleryItems, index, requestClose]);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    lastPointerDownOnImageRef.current = target.tagName === "IMG";
    if (!currentItem || target.closest("button") || (event.pointerType === "mouse" && target.tagName !== "IMG")) return;
    if ((event.pointerType === "mouse" || event.pointerType === "pen")
      && (!event.isPrimary || event.button !== 0)) return;
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* Synthetic test pointers may not support capture. */ }
    if (pointersRef.current.size >= 2) {
      const [first, second] = [...pointersRef.current.values()];
      const gesture = gestureRef.current;
      gesture.mode = "pinch";
      gesture.pinchDistance = Math.max(1, distance(first, second));
      gesture.pinchScale = scale;
      gesture.pinchTranslateX = translate.x;
      gesture.pinchTranslateY = translate.y;
      gesture.pinchMidpoint = midpoint(first, second);
      setIsDragging(true);
      return;
    }
    gestureRef.current = {
      ...gestureRef.current,
      mode: scale > BASE_SCALE + 0.05 ? "pan" : event.pointerType === "mouse" ? "pan" : "swipe",
      startX: event.clientX,
      startY: event.clientY,
      startedAt: Date.now(),
      startTranslateX: translate.x,
      startTranslateY: translate.y,
    };
    if (event.pointerType === "mouse" || scale > BASE_SCALE + 0.05) {
      setIsDragging(true);
    }
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!pointersRef.current.has(event.pointerId)) return;
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const points = [...pointersRef.current.values()];
    const gesture = gestureRef.current;
    if (points.length >= 2) {
      if (gesture.mode !== "pinch") {
        const [first, second] = points;
        gesture.mode = "pinch";
        gesture.pinchDistance = Math.max(1, distance(first, second));
        gesture.pinchScale = scale;
        gesture.pinchTranslateX = translate.x;
        gesture.pinchTranslateY = translate.y;
        gesture.pinchMidpoint = midpoint(first, second);
      }
      const [first, second] = points;
      const currentMidpoint = midpoint(first, second);
      const nextScale = clampScale(gesture.pinchScale * (distance(first, second) / gesture.pinchDistance));
      const bounds = stageRef.current?.getBoundingClientRect();
      if (bounds) {
        const startOffsetX = gesture.pinchMidpoint.x - (bounds.left + bounds.width / 2) - gesture.pinchTranslateX;
        const startOffsetY = gesture.pinchMidpoint.y - (bounds.top + bounds.height / 2) - gesture.pinchTranslateY;
        const ratio = nextScale / gesture.pinchScale;
        setTranslate({
          x: currentMidpoint.x - (bounds.left + bounds.width / 2) - startOffsetX * ratio,
          y: currentMidpoint.y - (bounds.top + bounds.height / 2) - startOffsetY * ratio,
        });
      }
      setScale(nextScale);
      return;
    }
    if (gesture.mode === "pan") {
      setTranslate({
        x: gesture.startTranslateX + event.clientX - gesture.startX,
        y: gesture.startTranslateY + event.clientY - gesture.startY,
      });
    }
  };

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const gesture = gestureRef.current;
    const startPoint = pointersRef.current.get(event.pointerId);
    pointersRef.current.delete(event.pointerId);
    try { event.currentTarget.releasePointerCapture(event.pointerId); } catch { /* Pointer was not captured. */ }
    if (pointersRef.current.size === 1 && gesture.mode === "pinch") {
      const [remainingId, point] = [...pointersRef.current.entries()][0];
      gesture.mode = scale > BASE_SCALE + 0.05 ? "pan" : "swipe";
      gesture.startX = point.x;
      gesture.startY = point.y;
      gesture.startedAt = Date.now();
      gesture.startTranslateX = translate.x;
      gesture.startTranslateY = translate.y;
      try { event.currentTarget.setPointerCapture(remainingId); } catch { /* Pointer may have ended during a synthetic gesture. */ }
      return;
    }
    if (pointersRef.current.size > 0) return;
    if (gesture.mode === "swipe" && startPoint && scale <= BASE_SCALE + 0.05) {
      const dx = event.clientX - gesture.startX;
      const dy = event.clientY - gesture.startY;
      const duration = Date.now() - gesture.startedAt;
      if (Math.abs(dx) > 35 && Math.abs(dx) > Math.abs(dy) * 1.25 && (duration < 1200 || Math.abs(dx) >= 60)) {
        switchTo(index + (dx < 0 ? 1 : -1));
      }
    }
    gesture.mode = "none";
    setIsDragging(false);
  };

  const onDialogKeyDown = (event: React.KeyboardEvent<HTMLDialogElement>) => {
    const target = event.target as HTMLElement;
    if (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      requestClose();
    } else if (event.key === "ArrowLeft" || event.key === "Left") {
      event.preventDefault();
      event.stopPropagation();
      switchTo(index - 1);
    } else if (event.key === "ArrowRight" || event.key === "Right") {
      event.preventDefault();
      event.stopPropagation();
      switchTo(index + 1);
    } else if (event.key === "+" || event.key === "=") {
      event.preventDefault();
      zoomAt(scale + ZOOM_STEP);
    } else if (event.key === "-" || event.key === "_") {
      event.preventDefault();
      zoomAt(scale - ZOOM_STEP);
    } else if (event.key === "0") {
      event.preventDefault();
      resetZoom();
    }
  };

  if (!isOpen || !currentItem) return null;

  return (
    <dialog
      ref={dialogRef}
      className={`${styles.dialog}${editorSrc ? ` ${styles.dialogEditing}` : ""}`}
      aria-label="图片预览"
      onCancel={event => { event.preventDefault(); if (editorSrc) setEditorSrc(null); else requestClose(); }}
      onKeyDown={event => { if (!editorSrc) onDialogKeyDown(event); }}
      onClick={event => { if (!editorSrc && event.target === event.currentTarget) requestClose(); }}
    >
      {editorSrc ? (
        <NativeImageAnnotationEditor
          key={`${index}:${editorSrc.slice(0, 64)}`}
          src={editorSrc}
          onSave={handleEditorSave}
          onCancel={() => setEditorSrc(null)}
          galleryLabel={galleryItems.length > 1 ? `${index + 1} / ${galleryItems.length}` : undefined}
        />
      ) : (
      <div className={styles.shell}>
        <header className={styles.header}>
          <div className={styles.counter} role="status" aria-live="polite">
            {galleryItems.length > 1 ? `第 ${index + 1} 张 / 共 ${galleryItems.length} 张` : "图片预览"}
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className={styles.closeButton}
            aria-label="关闭"
            title="关闭 (Esc)"
            onClick={requestClose}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </header>

        <div
          ref={stageRef}
          className={styles.stage}
          data-testid="readonly-gallery-stage"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onDoubleClick={event => {
            const target = event.target as HTMLElement;
            if (target.tagName !== "IMG" && !(target === event.currentTarget && lastPointerDownOnImageRef.current)) return;
            event.preventDefault();
            zoomAt(scale > BASE_SCALE + 0.05 ? BASE_SCALE : scale + 1, { x: event.clientX, y: event.clientY });
          }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            className={`${styles.image} ${isDragging ? styles.dragging : ""}`}
            data-testid="readonly-gallery-image"
            src={currentItem.src}
            alt={currentItem.alt || "图片预览"}
            draggable={false}
            style={{ transform: `translate3d(${translate.x}px, ${translate.y}px, 0) scale(${scale})` }}
          />
          {galleryItems.length > 1 && (
            <>
              <button
                type="button"
                className={`${styles.navButton} ${styles.previousButton}`}
                aria-label="上一张图片"
                title="上一张图片 (←)"
                disabled={index === 0 || isAdding}
                onClick={() => switchTo(index - 1)}
              >
                <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M15.41 7.41 14 6l-6 6 6 6 1.41-1.41L10.83 12z" /></svg>
              </button>
              <button
                type="button"
                className={`${styles.navButton} ${styles.nextButton}`}
                aria-label="下一张图片"
                title="下一张图片 (→)"
                disabled={index === galleryItems.length - 1 || isAdding}
                onClick={() => switchTo(index + 1)}
              >
                <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8.59 16.59 10 18l6-6-6-6-1.41 1.41L13.17 12z" /></svg>
              </button>
            </>
          )}
        </div>

        <footer className={styles.footer}>
          <div className={styles.toolbar} aria-label="图片操作">
            <button type="button" className={styles.toolButton} aria-label="缩小 (-)" title="缩小 (-)" onClick={() => zoomAt(scale - ZOOM_STEP)} disabled={scale <= MIN_SCALE}>
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M5 12h14" /></svg>
            </button>
            <button type="button" className={`${styles.toolButton} ${styles.zoomStatus}`} aria-label="重置缩放 (0)" title="点击或按 0 重置缩放" onClick={resetZoom}>
              {Math.round(scale * 100)}%
            </button>
            <button type="button" className={styles.toolButton} aria-label="放大 (+)" title="放大 (+)" onClick={() => zoomAt(scale + ZOOM_STEP)} disabled={scale >= MAX_SCALE}>
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
            </button>
            <button type="button" className={`${styles.toolButton} ${styles.textButton}`} aria-label="下载图片" title="下载图片" onClick={downloadCurrentItem}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3" /></svg>
              <span>下载</span>
            </button>
            <button type="button" className={`${styles.toolButton} ${styles.textButton}`} aria-label="复制图片" title="复制图片到剪贴板" onClick={() => void copyCurrentItem()} disabled={copying}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg>
              <span>{copying ? "复制中…" : "复制"}</span>
            </button>
            {onAddToConversation && (
              <button type="button" className={`${styles.toolButton} ${styles.textButton}`} aria-label="编辑图片" title="编辑图片（标注/裁剪后添加到对话）" onClick={() => void startEdit()} disabled={isAdding || editLoading || Boolean(editorSrc)}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>
                <span>{editLoading ? "载入中…" : "编辑"}</span>
              </button>
            )}
            {onAddToConversation && (
              <button type="button" className={`${styles.toolButton} ${styles.textButton}`} aria-label="添加到对话" title="添加到对话" onClick={() => void addCurrentItem()} disabled={isAdding}>
                <span className={styles.addIcon} aria-hidden="true">+</span>
                <span>{isAdding ? "添加中…" : "添加到对话"}</span>
              </button>
            )}
          </div>
          <div data-testid="readonly-gallery-message" className={styles.message} data-tone={message === "已复制图片到剪贴板。" ? "success" : undefined} role={message ? (message === "已复制图片到剪贴板。" ? "status" : "alert") : "status"} aria-live="polite">{message}</div>
        </footer>
      </div>
      )}
    </dialog>
  );
}
