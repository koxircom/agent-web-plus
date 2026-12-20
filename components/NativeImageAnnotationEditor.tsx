"use client";

import { useEffect, useRef, useState } from "react";
import {
  hasMinimumRectDrag,
  normalizeRect,
  pointFromClient,
  type Point,
  type Rect,
} from "../lib/image-editor-geometry";
import { drawEditorMark, type EditorMark } from "../lib/image-editor-render";
import styles from "./NativeImageAnnotationEditor.module.css";

type Replacement = { data: string; mimeType: string; previewUrl: string };
type Tool = "pen" | "rect" | "crop";
type Draft = {
  type: Tool;
  start: Point;
  end: Point;
  points?: Point[];
  color: string;
  lineWidth: number;
};
type HistoryEntry =
  | { kind: "mark"; mark: EditorMark }
  | { kind: "crop"; previousBase: HTMLCanvasElement; previousMarks: EditorMark[] };

const MAX_UNDO_STEPS = 50;
const HUD_HIDE_MS = 1200;
const TOOL_STORAGE_KEY = "pi-enh-image-editor-tool";
const LINE_WIDTH_STORAGE_KEY = "pi-enh-image-editor-line-width";
const COLORS = [
  { value: "#ef4444", label: "红色" },
  { value: "#facc15", label: "黄色" },
  { value: "#3b82f6", label: "蓝色" },
  { value: "#ffffff", label: "白色" },
];
const WIDTHS = [
  { value: 2, label: "细" },
  { value: 4, label: "中" },
  { value: 8, label: "粗" },
];
const DEFAULT_LINE_WIDTH = 4;

function readSavedTool(): Tool {
  try {
    const saved = window.localStorage.getItem(TOOL_STORAGE_KEY);
    return saved === "pen" || saved === "rect" || saved === "crop" ? saved : "rect";
  } catch {
    return "rect";
  }
}

function readSavedLineWidth(): number {
  try {
    const saved = window.localStorage.getItem(LINE_WIDTH_STORAGE_KEY)?.trim() ?? "";
    if (!/^\d+$/.test(saved)) return DEFAULT_LINE_WIDTH;
    const parsed = Number(saved);
    return Number.isInteger(parsed) && parsed >= 1 && parsed <= 48 ? parsed : DEFAULT_LINE_WIDTH;
  } catch {
    return DEFAULT_LINE_WIDTH;
  }
}

function makeCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function cloneCanvas(source: HTMLCanvasElement): HTMLCanvasElement {
  const copy = makeCanvas(source.width, source.height);
  const context = copy.getContext("2d");
  if (context) context.drawImage(source, 0, 0);
  return copy;
}

function PenIcon() {
  return (
    <svg className={styles.toolIcon} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M11.6 2.4a1.4 1.4 0 0 1 2 2L5.5 12.5l-3 .7.7-3L11.6 2.4Z" />
    </svg>
  );
}

function RectIcon() {
  return (
    <svg className={styles.toolIcon} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2.5" y="3.5" width="11" height="9" rx="1.5" />
    </svg>
  );
}

function CropIcon() {
  return (
    <svg className={styles.toolIcon} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4.5 2v9.5H14" />
      <path d="M2 4.5h9.5V14" />
    </svg>
  );
}

export function NativeImageAnnotationEditor({
  src,
  onSave,
  onCancel,
  exitRequest,
  onDirtyChange,
  onContinue,
  closeButtonRef,
  onRequestClose,
  galleryLabel,
}: {
  src: string;
  onSave: (replacement: Replacement) => Promise<boolean>;
  onCancel: () => void;
  exitRequest?: number;
  onDirtyChange?: (dirty: boolean) => void;
  onContinue?: () => void;
  closeButtonRef?: React.RefObject<HTMLButtonElement | null>;
  onRequestClose?: () => void;
  galleryLabel?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const styleAreaRef = useRef<HTMLDivElement>(null);
  const originalRef = useRef<HTMLCanvasElement | null>(null);
  const baseRef = useRef<HTMLCanvasElement | null>(null);
  const marksRef = useRef<EditorMark[]>([]);
  const historyRef = useRef<HistoryEntry[]>([]);
  const draftRef = useRef<Draft | null>(null);
  const cropBoxRef = useRef<Rect | null>(null);
  const pointerIdRef = useRef<number | null>(null);
  const dirtyRef = useRef(false);
  const savingRef = useRef(false);
  const composingRef = useRef(false);
  const hudTimerRef = useRef<number | null>(null);
  const twoFingerRef = useRef<{ startY: number; startWidth: number } | null>(null);
  const lastTwoFingerTimeRef = useRef(0);
  const drawRef = useRef<(preview?: boolean) => void>(() => undefined);
  const onCancelRef = useRef(onCancel);
  const onDirtyChangeRef = useRef(onDirtyChange);
  const onContinueRef = useRef(onContinue);
  const exitRequestRef = useRef<() => void>(() => undefined);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [tool, setTool] = useState<Tool>("rect");
  const [color, setColor] = useState(COLORS[0].value);
  const [lineWidth, setLineWidth] = useState(DEFAULT_LINE_WIDTH);
  const [styleOpen, setStyleOpen] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [cropBox, setCropBox] = useState<Rect | null>(null);
  const [cropReady, setCropReady] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState("正在载入图片…");
  const [hud, setHud] = useState<{ text: string; isError: boolean } | null>(null);

  onCancelRef.current = onCancel;
  onDirtyChangeRef.current = onDirtyChange;
  onContinueRef.current = onContinue;
  savingRef.current = saving;

  const clearHudTimer = () => {
    if (hudTimerRef.current !== null) {
      window.clearTimeout(hudTimerRef.current);
      hudTimerRef.current = null;
    }
  };

  const announce = (text: string, options?: { hud?: boolean; isError?: boolean; persist?: boolean }) => {
    setStatus(text);
    if (!options?.hud) return;
    clearHudTimer();
    setHud({ text, isError: Boolean(options.isError) });
    if (!options.persist) {
      hudTimerRef.current = window.setTimeout(() => {
        hudTimerRef.current = null;
        setHud(null);
      }, HUD_HIDE_MS);
    }
  };

  const reportDirty = (next: boolean) => {
    if (dirtyRef.current === next) return;
    dirtyRef.current = next;
    setDirty(next);
    onDirtyChangeRef.current?.(next);
  };

  const renderCanvas = (showPreview = true) => {
    const canvas = canvasRef.current;
    const base = baseRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !base || !context) return;
    if (canvas.width !== base.width) canvas.width = base.width;
    if (canvas.height !== base.height) canvas.height = base.height;

    context.clearRect(0, 0, canvas.width, canvas.height);
    context.drawImage(base, 0, 0);
    const displayedWidth = canvas.getBoundingClientRect().width || canvas.width;
    for (const mark of marksRef.current) {
      drawEditorMark(context, mark, canvas.width, displayedWidth);
    }

    if (!showPreview) return;
    const draft = draftRef.current;
    if (draft && draft.type !== "crop") {
      const draftMark: EditorMark = draft.type === "pen"
        ? { type: "pen", points: draft.points ?? [draft.start], color: draft.color, lineWidth: draft.lineWidth }
        : { type: "rect", start: draft.start, end: draft.end, color: draft.color, lineWidth: draft.lineWidth };
      drawEditorMark(context, draftMark, canvas.width, displayedWidth);
    }
    const selection = cropBoxRef.current ?? (draft?.type === "crop"
      ? normalizeRect(draft.start, draft.end, { width: canvas.width, height: canvas.height })
      : null);
    if (selection && selection.w > 0 && selection.h > 0) {
      context.save();
      context.fillStyle = "rgba(0, 0, 0, .58)";
      context.fillRect(0, 0, canvas.width, selection.y);
      context.fillRect(0, selection.y, selection.x, selection.h);
      context.fillRect(selection.x + selection.w, selection.y, canvas.width - selection.x - selection.w, selection.h);
      context.fillRect(0, selection.y + selection.h, canvas.width, canvas.height - selection.y - selection.h);
      context.strokeStyle = "#f4f4f5";
      context.lineWidth = Math.max(1, (canvas.width / displayedWidth) * 2);
      context.setLineDash([8, 5]);
      context.strokeRect(selection.x, selection.y, selection.w, selection.h);
      context.restore();
    }
  };
  drawRef.current = renderCanvas;

  const recordHistory = (entry: HistoryEntry) => {
    historyRef.current.push(entry);
    if (historyRef.current.length <= MAX_UNDO_STEPS) return;
    const expired = historyRef.current.shift();
    if (expired?.kind !== "mark") return;
    const removeExpiredMark = (marks: EditorMark[]) => {
      const index = marks.lastIndexOf(expired.mark);
      if (index >= 0) marks.splice(index, 1);
    };
    removeExpiredMark(marksRef.current);
    for (const remaining of historyRef.current) {
      if (remaining.kind === "crop") removeExpiredMark(remaining.previousMarks);
    }
  };

  const updateCropBox = (next: Rect | null) => {
    cropBoxRef.current = next;
    setCropBox(next);
    setCropReady(Boolean(next));
  };

  const stopDraft = (releasePointer = true) => {
    const canvas = canvasRef.current;
    const pointerId = pointerIdRef.current;
    pointerIdRef.current = null;
    draftRef.current = null;
    if (releasePointer && canvas && pointerId !== null) {
      try {
        if (canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
      } catch {
        // The browser may already have released capture during cancellation.
      }
    }
    drawRef.current();
  };

  const updateActiveMark = (nextColor: string, nextWidth: number) => {
    const last = marksRef.current[marksRef.current.length - 1];
    if (!last) return;
    last.color = nextColor;
    last.lineWidth = nextWidth;
    drawRef.current();
  };

  const undo = () => {
    setStyleOpen(false);
    if (pointerIdRef.current !== null) stopDraft();
    const entry = historyRef.current.pop();
    if (!entry) return;
    if (entry.kind === "mark") {
      const index = marksRef.current.lastIndexOf(entry.mark);
      if (index >= 0) marksRef.current.splice(index, 1);
      announce("已撤销上一步标注", { hud: true });
    } else {
      baseRef.current = entry.previousBase;
      // Keep the original mark object identities so earlier mark history
      // entries can still find and remove them after undoing this crop.
      marksRef.current = entry.previousMarks.slice();
      announce("已撤销裁剪，恢复原尺寸", { hud: true });
    }
    const previous = marksRef.current[marksRef.current.length - 1];
    if (previous) {
      setColor(previous.color);
      setLineWidth(previous.lineWidth);
    }
    reportDirty(historyRef.current.length > 0);
    drawRef.current();
  };

  const requestExit = () => {
    setStyleOpen(false);
    if (savingRef.current) return;
    stopDraft();
    if (dirtyRef.current) {
      setConfirmOpen(true);
      return;
    }
    onCancelRef.current();
  };
  exitRequestRef.current = requestExit;

  useEffect(() => {
    if (!styleOpen) return;
    const onPointerOutside = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && styleAreaRef.current?.contains(target)) return;
      setStyleOpen(false);
    };
    document.addEventListener("pointerdown", onPointerOutside, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerOutside, true);
    };
  }, [styleOpen]);

  useEffect(() => {
    onDirtyChangeRef.current?.(false);
    const onWindowBlur = () => {
      if (pointerIdRef.current !== null) stopDraft();
    };
    window.addEventListener("blur", onWindowBlur);
    return () => {
      window.removeEventListener("blur", onWindowBlur);
      clearHudTimer();
      if (dirtyRef.current) {
        dirtyRef.current = false;
        onDirtyChangeRef.current?.(false);
      }
      const canvas = canvasRef.current;
      const pointerId = pointerIdRef.current;
      if (canvas && pointerId !== null) {
        try {
          if (canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
        } catch {
          // Unmount and pointer cancellation can race the browser release.
        }
      }
      pointerIdRef.current = null;
      draftRef.current = null;
      cropBoxRef.current = null;
      marksRef.current = [];
      historyRef.current = [];
      baseRef.current = null;
      originalRef.current = null;
    };
  }, []);

  useEffect(() => {
    clearHudTimer();
    setHud(null);
    setLoading(true);
    setLoadError("");
    setStatus("正在载入图片…");
    setTool(readSavedTool());
    setColor(COLORS[0].value);
    setLineWidth(readSavedLineWidth());
    setStyleOpen(false);
    setConfirmOpen(false);
    updateCropBox(null);
    reportDirty(false);
    historyRef.current = [];
    marksRef.current = [];
    draftRef.current = null;
    pointerIdRef.current = null;
    originalRef.current = null;
    baseRef.current = null;
    const visibleCanvas = canvasRef.current;
    if (visibleCanvas) {
      visibleCanvas.width = 0;
      visibleCanvas.height = 0;
    }

    const image = new Image();
    let active = true;
    let focusFrame = 0;
    image.onload = () => {
      if (!active) return;
      try {
        const original = makeCanvas(image.naturalWidth, image.naturalHeight);
        const context = original.getContext("2d");
        if (!context || !original.width || !original.height) throw new Error("图片尺寸无效");
        context.drawImage(image, 0, 0);
        originalRef.current = original;
        baseRef.current = cloneCanvas(original);
        setLoading(false);
        setStatus("选择画笔、矩形或裁剪工具开始编辑");
        drawRef.current(false);
        focusFrame = window.requestAnimationFrame(() => canvasRef.current?.focus({ preventScroll: true }));
      } catch (error) {
        setLoading(false);
        setLoadError(error instanceof Error ? error.message : String(error));
        setStatus("图片载入失败，原图未修改");
      }
    };
    image.onerror = () => {
      if (!active) return;
      setLoading(false);
      setLoadError("图片载入失败，原图未修改");
      setStatus("图片载入失败，原图未修改");
    };
    image.src = src;
    return () => {
      active = false;
      if (focusFrame) window.cancelAnimationFrame(focusFrame);
      image.onload = null;
      image.onerror = null;
    };
  }, [src]);

  const previousExitRequest = useRef(exitRequest);
  useEffect(() => {
    if (previousExitRequest.current === exitRequest) return;
    previousExitRequest.current = exitRequest;
    exitRequestRef.current();
  }, [exitRequest]);

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    setStyleOpen(false);
    const canvas = canvasRef.current;
    if (!canvas || loading || loadError || savingRef.current || pointerIdRef.current !== null) return;
    if (twoFingerRef.current || Date.now() - lastTwoFingerTimeRef.current < 320) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (event.pointerType === "touch" && !event.isPrimary) return;
    event.preventDefault();
    const bounds = canvas.getBoundingClientRect();
    const point = pointFromClient(event.clientX, event.clientY, bounds, { width: canvas.width, height: canvas.height });
    pointerIdRef.current = event.pointerId;
    draftRef.current = tool === "pen"
      ? { type: "pen", start: point, end: point, points: [point], color, lineWidth }
      : { type: tool, start: point, end: point, color, lineWidth };
    if (tool === "crop") updateCropBox(null);
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is best-effort for synthetic or already-cancelled events.
    }
    drawRef.current();
  };

  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    const draft = draftRef.current;
    if (!canvas || !draft || pointerIdRef.current !== event.pointerId) return;
    if (event.pointerType === "mouse" && event.buttons === 0) {
      stopDraft();
      return;
    }
    const bounds = canvas.getBoundingClientRect();
    const point = pointFromClient(event.clientX, event.clientY, bounds, { width: canvas.width, height: canvas.height });
    draft.end = point;
    if (draft.type === "pen") draft.points?.push(point);
    drawRef.current();
  };

  const onPointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    const draft = draftRef.current;
    if (!canvas || !draft || pointerIdRef.current !== event.pointerId) return;
    const bounds = canvas.getBoundingClientRect();
    const point = pointFromClient(event.clientX, event.clientY, bounds, { width: canvas.width, height: canvas.height });
    draft.end = point;
    if (draft.type === "pen") draft.points?.push(point);
    const pointerId = pointerIdRef.current;
    pointerIdRef.current = null;
    draftRef.current = null;

    if (draft.type === "crop") {
      const selection = normalizeRect(draft.start, point, { width: canvas.width, height: canvas.height });
      if (selection.w >= 16 && selection.h >= 16) {
        updateCropBox(selection);
        announce("已框选区域，点击“✓ 裁剪”应用", { hud: true });
      }
    } else if (draft.type === "pen") {
      const mark: EditorMark = {
        type: "pen",
        points: draft.points ?? [draft.start, point],
        color: draft.color,
        lineWidth: draft.lineWidth,
      };
      marksRef.current.push(mark);
      recordHistory({ kind: "mark", mark });
      reportDirty(true);
      setStatus("画笔标注已添加");
    } else if (hasMinimumRectDrag(draft.start, point, bounds, { width: canvas.width, height: canvas.height })) {
      const mark: EditorMark = {
        type: "rect",
        start: draft.start,
        end: point,
        color: draft.color,
        lineWidth: draft.lineWidth,
      };
      marksRef.current.push(mark);
      recordHistory({ kind: "mark", mark });
      reportDirty(true);
      setStatus("矩形标注已添加");
    }
    try {
      if (canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
    } catch {
      // The browser can release capture before pointerup is delivered.
    }
    drawRef.current();
  };

  const onPointerCancel = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (pointerIdRef.current !== event.pointerId) return;
    pointerIdRef.current = null;
    draftRef.current = null;
    updateCropBox(null);
    announce("当前手势已取消", { hud: true });
    drawRef.current();
  };

  const selectTool = (nextTool: Tool, persist = true) => {
    setStyleOpen(false);
    if (loading || loadError || savingRef.current) return;
    if (pointerIdRef.current !== null) stopDraft();
    setTool(nextTool);
    if (persist) {
      try { window.localStorage.setItem(TOOL_STORAGE_KEY, nextTool); } catch { /* storage may be disabled */ }
    }
    if (nextTool !== "crop") updateCropBox(null);
    setStatus(nextTool === "crop" ? "拖拽框选裁剪区域" : nextTool === "pen" ? "拖拽画出自由线条" : "拖拽画出矩形标注");
    drawRef.current();
  };

  const selectColor = (nextColor: string) => {
    setColor(nextColor);
    updateActiveMark(nextColor, lineWidth);
    setStyleOpen(false);
  };

  const selectWidth = (nextWidth: number, options?: { closePopover?: boolean; hud?: boolean }) => {
    const normalized = Math.max(1, Math.min(48, Math.round(nextWidth)));
    setLineWidth(normalized);
    updateActiveMark(color, normalized);
    try { window.localStorage.setItem(LINE_WIDTH_STORAGE_KEY, String(normalized)); } catch { /* storage may be disabled */ }
    announce(`线宽 ${normalized}px`, { hud: options?.hud ?? false });
    if (options?.closePopover) setStyleOpen(false);
  };

  const handleWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    if (loading || loadError || savingRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    const step = event.shiftKey ? 1 : 2;
    selectWidth(lineWidth + ((event.deltaY || 0) < 0 ? step : -step), { hud: true });
  };

  const handleTouchStart = (event: React.TouchEvent<HTMLDivElement>) => {
    if (event.touches.length !== 2 || loading || loadError || savingRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    setStyleOpen(false);
    if (pointerIdRef.current !== null) stopDraft();
    twoFingerRef.current = {
      startY: (event.touches[0].clientY + event.touches[1].clientY) / 2,
      startWidth: lineWidth,
    };
    announce(`线宽 ${lineWidth}px`, { hud: true });
  };

  const handleTouchMove = (event: React.TouchEvent<HTMLDivElement>) => {
    const gesture = twoFingerRef.current;
    if (!gesture || event.touches.length !== 2) return;
    event.preventDefault();
    event.stopPropagation();
    const currentY = (event.touches[0].clientY + event.touches[1].clientY) / 2;
    const change = Math.round((gesture.startY - currentY) / 6);
    selectWidth(gesture.startWidth + change, { hud: true });
  };

  const handleTouchEnd = (event: React.TouchEvent<HTMLDivElement>) => {
    if (!twoFingerRef.current || event.touches.length >= 2) return;
    twoFingerRef.current = null;
    lastTwoFingerTimeRef.current = Date.now();
  };

  const clear = () => {
    setStyleOpen(false);
    const original = originalRef.current;
    if (!original || loading || savingRef.current) return;
    historyRef.current = [];
    marksRef.current = [];
    // The legacy editor clears annotations but keeps an already-applied crop.
    updateCropBox(null);
    reportDirty(false);
    announce("已清除全部标注", { hud: true });
    drawRef.current(false);
  };

  const applyCrop = () => {
    setStyleOpen(false);
    const canvas = canvasRef.current;
    const selection = cropBoxRef.current;
    const base = baseRef.current;
    if (!canvas || !selection || !base || savingRef.current) return;
    const x = Math.round(selection.x);
    const y = Math.round(selection.y);
    const width = Math.round(selection.w);
    const height = Math.round(selection.h);
    if (width < 1 || height < 1) return;

    // The visible canvas currently has a crop guide; redraw committed pixels
    // first so the guide can never become part of the saved image.
    drawRef.current(false);
    const cropped = makeCanvas(width, height);
    const context = cropped.getContext("2d");
    if (!context) {
      announce("无法创建裁剪画布", { hud: true, isError: true, persist: true });
      return;
    }
    context.drawImage(canvas, x, y, width, height, 0, 0, width, height);
    recordHistory({
      kind: "crop",
      previousBase: base,
      previousMarks: marksRef.current.slice(),
    });
    baseRef.current = cropped;
    marksRef.current = [];
    const visibleCanvas = canvasRef.current;
    if (visibleCanvas) {
      visibleCanvas.width = width;
      visibleCanvas.height = height;
    }
    setTool("rect");
    updateCropBox(null);
    reportDirty(true);
    announce("裁剪已应用，可继续标注或保存", { hud: true });
    drawRef.current(false);
  };

  const save = async () => {
    setStyleOpen(false);
    const canvas = canvasRef.current;
    if (!canvas || !dirtyRef.current || savingRef.current || loading || loadError) return;
    if (pointerIdRef.current !== null) stopDraft();
    setSaving(true);
    savingRef.current = true;
    announce("正在保存 PNG…", { hud: true, persist: true });
    try {
      drawRef.current(false);
      const previewUrl = canvas.toDataURL("image/png");
      const data = previewUrl.split(",")[1] ?? "";
      const byteLength = Math.floor((data.length * 3) / 4);
      if (!data || byteLength > 10 * 1024 * 1024) {
        throw new Error("标注后的图片超过 10 MB，请减少标注或缩小原图");
      }
      const accepted = await onSave({ data, mimeType: "image/png", previewUrl });
      if (!accepted) {
        announce("保存失败，编辑仍保留，可重试或继续修改", { hud: true, isError: true, persist: true });
        return;
      }
      announce("图片已保存", { hud: true });
    } catch (error) {
      announce(error instanceof Error ? error.message : "图片保存失败，编辑仍保留", {
        hud: true,
        isError: true,
        persist: true,
      });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const discard = () => {
    setConfirmOpen(false);
    reportDirty(false);
    onCancelRef.current();
  };

  const continueEditing = () => {
    setConfirmOpen(false);
    onContinueRef.current?.();
  };

  const handleCloseClick = () => {
    setStyleOpen(false);
    if (onRequestClose) onRequestClose();
    else requestExit();
  };

  const handleKeyDownCapture = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || composingRef.current) return;
      event.preventDefault();
      if (styleOpen) {
        setStyleOpen(false);
        return;
      }
      if (confirmOpen) continueEditing();
      else requestExit();
      return;
    }
    if (confirmOpen && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
      event.preventDefault();
      event.stopPropagation();
      undo();
    }
  };

  const disabled = loading || Boolean(loadError) || saving;

  return (
    <section
      aria-label="图片标注编辑器"
      className={styles.root}
      onKeyDownCapture={handleKeyDownCapture}
      onCompositionStart={() => { composingRef.current = true; }}
      onCompositionEnd={() => { composingRef.current = false; }}
    >
      <header className={styles.topBar} data-editor-bar="top">
        <div className={styles.segmented} role="group" aria-label="标注工具">
          <button
            type="button"
            aria-label="画笔"
            title="画笔"
            aria-pressed={tool === "pen"}
            disabled={disabled}
            onClick={() => selectTool("pen")}
            className={`${styles.toolBtn} ${tool === "pen" ? styles.toolBtnActive : ""}`}
          >
            <PenIcon />
            <span className={styles.toolLabel}>画笔</span>
          </button>
          <button
            type="button"
            aria-label="矩形"
            title="矩形"
            aria-pressed={tool === "rect"}
            disabled={disabled}
            onClick={() => selectTool("rect")}
            className={`${styles.toolBtn} ${tool === "rect" ? styles.toolBtnActive : ""}`}
          >
            <RectIcon />
            <span className={styles.toolLabel}>矩形</span>
          </button>
          <button
            type="button"
            aria-label="裁剪"
            title="裁剪"
            aria-pressed={tool === "crop"}
            disabled={disabled}
            onClick={() => selectTool("crop")}
            className={`${styles.toolBtn} ${tool === "crop" ? styles.toolBtnActive : ""}`}
          >
            <CropIcon />
            <span className={styles.toolLabel}>裁剪</span>
          </button>
        </div>

        {galleryLabel && (
          <div className={styles.galleryCounter} role="status">{galleryLabel}</div>
        )}

        <div className={styles.topRight} ref={styleAreaRef}>
          <button
            type="button"
            aria-label={`线条样式，当前 ${lineWidth}px`}
            aria-expanded={styleOpen}
            aria-haspopup="dialog"
            data-editor-style-trigger="true"
            disabled={disabled}
            onClick={() => setStyleOpen(open => !open)}
            className={`${styles.styleTrigger} ${styleOpen ? styles.styleTriggerOpen : ""}`}
          >
            <span className={styles.colorDot} style={{ background: color }} aria-hidden="true" />
            <span aria-label="当前线宽">{lineWidth}px</span>
            <span className={styles.chevron} aria-hidden="true">▾</span>
          </button>

          {styleOpen && (
            <div className={styles.popover} role="dialog" aria-label="颜色与粗细" data-editor-style-popover="true">
              <div className={styles.popoverHeader}>
                <span>样式</span>
                <span className={styles.popoverSub}>点击切换</span>
              </div>
              <div className={styles.colorRow}>
                {COLORS.map(item => (
                  <button
                    key={item.value}
                    type="button"
                    aria-label={item.label}
                    aria-pressed={color === item.value}
                    title={item.label}
                    disabled={disabled}
                    onClick={() => selectColor(item.value)}
                    className={`${styles.swatchBtn} ${color === item.value ? styles.swatchBtnActive : ""}`}
                    style={{ background: item.value }}
                  />
                ))}
              </div>
              <div className={styles.widthRow}>
                {WIDTHS.map(item => (
                  <button
                    key={item.value}
                    type="button"
                    aria-label={`${item.label} ${item.value}px`}
                    aria-pressed={lineWidth === item.value}
                    disabled={disabled}
                    onClick={() => selectWidth(item.value, { closePopover: true })}
                    className={`${styles.widthBtn} ${lineWidth === item.value ? styles.widthBtnActive : ""}`}
                  >
                    {item.label} {item.value}px
                  </button>
                ))}
              </div>
              <div className={styles.popoverHint}>滚轮或双指上下滑可调线宽；Ctrl/Cmd+Z 撤销</div>
            </div>
          )}

          <button
            ref={closeButtonRef}
            type="button"
            aria-label="关闭"
            title="关闭"
            disabled={saving}
            onClick={handleCloseClick}
            className={styles.closeBtn}
          >
            ×
          </button>
        </div>
      </header>

      <div
        className={`${styles.stage} ${galleryLabel ? styles.stageWithNav : ""}`}
        onWheel={handleWheel}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchEnd}
      >
        {loading && <div role="status" className={styles.loadText}>正在载入图片…</div>}
        {loadError && <div role="alert" className={styles.errorBox}>{loadError}</div>}
        <canvas
          ref={canvasRef}
          aria-label="图片标注画布"
          tabIndex={0}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
          onLostPointerCapture={onPointerCancel}
          className={styles.canvas}
          style={{ display: loading || loadError ? "none" : "block" }}
        />
        {hud && !loading && !loadError && (
          <div
            role={hud.isError ? "alert" : "status"}
            aria-live="polite"
            data-editor-hud="true"
            className={`${styles.hudPill} ${hud.isError ? styles.hudPillError : ""}`}
          >
            {hud.text}
          </div>
        )}
      </div>

      <footer className={styles.bottomBar} data-editor-bar="bottom">
        <div className={styles.bottomGroup}>
          <button
            type="button"
            aria-label="撤销"
            disabled={disabled || !dirty}
            onClick={undo}
            className={styles.actionBtn}
          >
            ↶ 撤销
          </button>
          <button
            type="button"
            aria-label="清除"
            disabled={disabled || !dirty}
            onClick={clear}
            className={styles.actionBtn}
          >
            清除
          </button>
        </div>
        <div className={styles.bottomGroup}>
          <button
            type="button"
            aria-label="取消"
            data-image-editor-action="cancel"
            disabled={saving}
            onClick={requestExit}
            className={styles.actionBtn}
          >
            取消
          </button>
          <button
            type="button"
            aria-label="确认裁剪"
            disabled={disabled || !cropReady}
            onClick={applyCrop}
            className={`${styles.actionBtn} ${cropReady ? styles.cropBtnReady : ""}`}
          >
            ✓ 裁剪
          </button>
          <button
            type="button"
            aria-label="保存 PNG"
            data-image-editor-action="save"
            disabled={disabled || !dirty}
            onClick={() => { void save(); }}
            className={`${styles.actionBtn} ${styles.saveBtn}`}
          >
            {saving ? "保存中…" : "保存"}
          </button>
        </div>
      </footer>

      {confirmOpen && (
        <div
          role="presentation"
          className={styles.confirmOverlay}
          onClick={event => {
            if (event.target === event.currentTarget) continueEditing();
          }}
        >
          <div role="alertdialog" aria-modal="true" aria-labelledby="native-image-editor-confirm-title" className={styles.confirmCard}>
            <div id="native-image-editor-confirm-title" style={{ fontSize: 17, fontWeight: 600 }}>是否保存对图片的修改？</div>
            <div style={{ marginTop: 8, color: "rgba(255,255,255,.72)", fontSize: 14 }}>未保存的标注和裁剪将被丢弃。</div>
            <div className={styles.confirmActions}>
              <button type="button" className={`${styles.actionBtn} ${styles.saveBtn}`} disabled={saving} onClick={() => { setConfirmOpen(false); void save(); }}>保存并退出</button>
              <button type="button" className={styles.actionBtn} disabled={saving} onClick={discard}>丢弃修改</button>
              <button type="button" className={styles.actionBtn} onClick={continueEditing}>继续编辑</button>
            </div>
          </div>
        </div>
      )}

      <span className={styles.srOnly} role="status" aria-live="polite">{status}</span>
      <span aria-hidden="true" className={styles.srOnly}>{dirty ? "有未保存修改" : "没有未保存修改"}</span>
      {cropBox && <span aria-hidden="true" style={{ display: "none" }}>{Math.round(cropBox.w)}×{Math.round(cropBox.h)}</span>}
    </section>
  );
}
