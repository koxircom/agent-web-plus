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
const TOOL_STORAGE_KEY = "pi-enh-image-editor-tool";
const LINE_WIDTH_STORAGE_KEY = "pi-enh-image-editor-line-width";
const TIPS_STORAGE_KEY = "pi-enh-image-editor-tips-dismissed";
const COLORS = [
  { value: "#ef4444", label: "红色" },
  { value: "#facc15", label: "黄色" },
  { value: "#3b82f6", label: "蓝色" },
  { value: "#ffffff", label: "白色" },
];
const WIDTHS = [
  { value: 4, label: "细" },
  { value: 8, label: "中" },
  { value: 14, label: "粗" },
];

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
    if (!/^\d+$/.test(saved)) return 8;
    const parsed = Number(saved);
    return Number.isInteger(parsed) && parsed >= 1 && parsed <= 48 ? parsed : 8;
  } catch {
    return 8;
  }
}

function readTipsDismissed(): boolean {
  try {
    return window.localStorage.getItem(TIPS_STORAGE_KEY) === "true";
  } catch {
    return false;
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

function buttonStyle(active = false): React.CSSProperties {
  return {
    minHeight: 38,
    padding: "7px 11px",
    border: "1px solid " + (active ? "var(--accent, #f4f4f5)" : "rgba(255,255,255,.2)"),
    borderRadius: 7,
    background: active ? "rgba(255,255,255,.16)" : "rgba(30,30,30,.9)",
    color: "white",
    font: "inherit",
    cursor: "pointer",
    whiteSpace: "nowrap",
  };
}

export function NativeImageAnnotationEditor({
  src,
  onSave,
  onCancel,
  exitRequest,
  onDirtyChange,
  onContinue,
}: {
  src: string;
  onSave: (replacement: Replacement) => Promise<boolean>;
  onCancel: () => void;
  exitRequest?: number;
  onDirtyChange?: (dirty: boolean) => void;
  onContinue?: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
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
  const [lineWidth, setLineWidth] = useState(8);
  const [dirty, setDirty] = useState(false);
  const [cropBox, setCropBox] = useState<Rect | null>(null);
  const [cropReady, setCropReady] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [tipsDismissed, setTipsDismissed] = useState(false);
  const [status, setStatus] = useState("正在载入图片…");

  onCancelRef.current = onCancel;
  onDirtyChangeRef.current = onDirtyChange;
  onContinueRef.current = onContinue;
  savingRef.current = saving;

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
    if (pointerIdRef.current !== null) stopDraft();
    const entry = historyRef.current.pop();
    if (!entry) return;
    if (entry.kind === "mark") {
      const index = marksRef.current.lastIndexOf(entry.mark);
      if (index >= 0) marksRef.current.splice(index, 1);
      setStatus("已撤销上一步标注");
    } else {
      baseRef.current = entry.previousBase;
      // Keep the original mark object identities so earlier mark history
      // entries can still find and remove them after undoing this crop.
      marksRef.current = entry.previousMarks.slice();
      setStatus("已撤销裁剪，恢复原尺寸");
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
    onDirtyChangeRef.current?.(false);
    const onWindowBlur = () => {
      if (pointerIdRef.current !== null) stopDraft();
    };
    window.addEventListener("blur", onWindowBlur);
    return () => {
      window.removeEventListener("blur", onWindowBlur);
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
    setLoading(true);
    setLoadError("");
    setStatus("正在载入图片…");
    setTool(readSavedTool());
    setColor(COLORS[0].value);
    setLineWidth(readSavedLineWidth());
    setTipsDismissed(readTipsDismissed());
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
        setStatus("裁剪区域已选择，点击“确认裁剪”应用");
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
    setStatus("当前手势已取消");
    drawRef.current();
  };

  const selectTool = (nextTool: Tool, persist = true) => {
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
  };

  const selectWidth = (nextWidth: number) => {
    const normalized = Math.max(1, Math.min(48, Math.round(nextWidth)));
    setLineWidth(normalized);
    updateActiveMark(color, normalized);
    try { window.localStorage.setItem(LINE_WIDTH_STORAGE_KEY, String(normalized)); } catch { /* storage may be disabled */ }
    setStatus("当前标注实际可见粗细：" + normalized + "px");
  };

  const handleWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    if (loading || loadError || savingRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    const step = event.shiftKey ? 1 : 2;
    selectWidth(lineWidth + ((event.deltaY || 0) < 0 ? step : -step));
  };

  const handleTouchStart = (event: React.TouchEvent<HTMLDivElement>) => {
    if (event.touches.length !== 2 || loading || loadError || savingRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    if (pointerIdRef.current !== null) stopDraft();
    twoFingerRef.current = {
      startY: (event.touches[0].clientY + event.touches[1].clientY) / 2,
      startWidth: lineWidth,
    };
    setStatus("双指上下滑动调节线宽：" + lineWidth + "px");
  };

  const handleTouchMove = (event: React.TouchEvent<HTMLDivElement>) => {
    const gesture = twoFingerRef.current;
    if (!gesture || event.touches.length !== 2) return;
    event.preventDefault();
    event.stopPropagation();
    const currentY = (event.touches[0].clientY + event.touches[1].clientY) / 2;
    const change = Math.round((gesture.startY - currentY) / 6);
    selectWidth(gesture.startWidth + change);
  };

  const handleTouchEnd = (event: React.TouchEvent<HTMLDivElement>) => {
    if (!twoFingerRef.current || event.touches.length >= 2) return;
    twoFingerRef.current = null;
    lastTwoFingerTimeRef.current = Date.now();
  };

  const toggleTips = () => {
    const nextDismissed = !tipsDismissed;
    setTipsDismissed(nextDismissed);
    try {
      if (nextDismissed) window.localStorage.setItem(TIPS_STORAGE_KEY, "true");
      else window.localStorage.removeItem(TIPS_STORAGE_KEY);
    } catch {
      // The guide remains usable when browser storage is disabled.
    }
  };

  const clear = () => {
    const original = originalRef.current;
    if (!original || loading || savingRef.current) return;
    historyRef.current = [];
    marksRef.current = [];
    // The legacy editor clears annotations but keeps an already-applied crop.
    updateCropBox(null);
    reportDirty(false);
    setStatus("已清除全部标注");
    drawRef.current(false);
  };

  const applyCrop = () => {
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
      setStatus("无法创建裁剪画布");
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
    setStatus("裁剪已应用，可继续标注或保存");
    drawRef.current(false);
  };

  const save = async () => {
    const canvas = canvasRef.current;
    if (!canvas || !dirtyRef.current || savingRef.current || loading || loadError) return;
    if (pointerIdRef.current !== null) stopDraft();
    setSaving(true);
    savingRef.current = true;
    setStatus("正在保存 PNG…");
    try {
      drawRef.current(false);
      const previewUrl = canvas.toDataURL("image/png");
      const data = previewUrl.split(",")[1] ?? "";
      const byteLength = Math.floor(data.length * 3 / 4);
      if (!data || byteLength > 10 * 1024 * 1024) {
        throw new Error("标注后的图片超过 10 MB，请减少标注或缩小原图");
      }
      const accepted = await onSave({ data, mimeType: "image/png", previewUrl });
      if (!accepted) {
        setStatus("保存失败，编辑仍保留，可重试或继续修改");
        return;
      }
      setStatus("图片已保存");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "图片保存失败，编辑仍保留");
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

  const handleKeyDownCapture = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || composingRef.current) return;
      event.preventDefault();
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
  const actionButton = (label: string, onClick: () => void, options?: { active?: boolean; disabled?: boolean; ariaLabel?: string }) => (
    <button
      type="button"
      aria-label={options?.ariaLabel ?? label}
      aria-pressed={options?.active}
      disabled={Boolean(options?.disabled)}
      onClick={onClick}
      style={{
        ...buttonStyle(options?.active),
        opacity: options?.disabled ? 0.45 : 1,
        cursor: options?.disabled ? "default" : "pointer",
      }}
    >{label}</button>
  );

  return (
    <section
      aria-label="图片标注编辑器"
      onKeyDownCapture={handleKeyDownCapture}
      onCompositionStart={() => { composingRef.current = true; }}
      onCompositionEnd={() => { composingRef.current = false; }}
      style={{
        position: "absolute",
        inset: 0,
        display: "flex",
        flexDirection: "column",
        minWidth: 0,
        minHeight: 0,
        width: "100%",
        height: "100%",
        boxSizing: "border-box",
        color: "white",
        background: "rgba(0,0,0,.94)",
        fontFamily: "system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif",
      }}
    >
      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "center", gap: 7, padding: "54px 58px 8px", flex: "0 0 auto" }}>
        {actionButton("✍️ 画笔", () => selectTool("pen"), { active: tool === "pen", disabled })}
        {actionButton("▭ 矩形", () => selectTool("rect"), { active: tool === "rect", disabled })}
        {actionButton("✂ 裁剪", () => selectTool("crop"), { active: tool === "crop", disabled })}
        <span aria-hidden="true" style={{ width: 1, minHeight: 30, background: "rgba(255,255,255,.24)", margin: "4px 2px" }} />
        {COLORS.map(item => (
          <button
            key={item.value}
            type="button"
            aria-label={item.label}
            aria-pressed={color === item.value}
            title={item.label}
            disabled={disabled}
            onClick={() => selectColor(item.value)}
            style={{
              width: 36,
              height: 36,
              padding: 0,
              borderRadius: "50%",
              border: color === item.value ? "3px solid #f4f4f5" : "2px solid rgba(255,255,255,.55)",
              background: item.value,
              cursor: disabled ? "default" : "pointer",
              opacity: disabled ? 0.5 : 1,
            }}
          />
        ))}
        <span aria-hidden="true" style={{ width: 1, minHeight: 30, background: "rgba(255,255,255,.24)", margin: "4px 2px" }} />
        {WIDTHS.map(item => actionButton(item.label, () => selectWidth(item.value), {
          active: lineWidth === item.value,
          disabled,
          ariaLabel: item.label + "线条",
        }))}
        <span aria-label="当前线宽" style={{ alignSelf: "center", minWidth: 38, textAlign: "center", color: "rgba(255,255,255,.82)", fontSize: 13 }}>
          {lineWidth}px
        </span>
        {actionButton("指引", toggleTips, { active: !tipsDismissed, disabled, ariaLabel: "显示或隐藏快捷功能提示" })}
      </div>
      {!tipsDismissed && (
        <div role="note" style={{ flex: "0 0 auto", padding: "0 16px 8px", textAlign: "center", color: "rgba(255,255,255,.72)", fontSize: 12 }}>
          {tool === "crop"
            ? "拖拽框选裁剪区域后确认；滚轮或双指上下滑可调线宽"
            : "画笔或矩形可拖拽绘制；滚轮或双指上下滑可调线宽，Ctrl/Cmd+Z 撤销"}
        </div>
      )}

      <div style={{
        display: "flex",
        flex: "1 1 auto",
        alignItems: "center",
        justifyContent: "center",
        minWidth: 0,
        minHeight: 0,
        overflow: "auto",
        padding: "4px 58px",
        boxSizing: "border-box",
        touchAction: "none",
      }} onWheel={handleWheel} onTouchStart={handleTouchStart} onTouchMove={handleTouchMove} onTouchEnd={handleTouchEnd} onTouchCancel={handleTouchEnd}>
        {loading && <div role="status" style={{ color: "rgba(255,255,255,.78)" }}>正在载入图片…</div>}
        {loadError && <div role="alert" style={{ maxWidth: 420, padding: 18, textAlign: "center", color: "#fecaca" }}>{loadError}</div>}
        <canvas
          ref={canvasRef}
          aria-label="图片标注画布"
          tabIndex={0}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
          onLostPointerCapture={onPointerCancel}
          style={{
            display: loading || loadError ? "none" : "block",
            width: "auto",
            height: "auto",
            maxWidth: "100%",
            maxHeight: "100%",
            background: "white",
            boxShadow: "0 8px 32px rgba(0,0,0,.55)",
            touchAction: "none",
            cursor: tool === "crop" ? "crosshair" : "crosshair",
            userSelect: "none",
          }}
        />
      </div>

      <div style={{ flex: "0 0 auto", padding: "8px 12px 18px", background: "rgba(15,15,15,.92)", borderTop: "1px solid rgba(255,255,255,.12)" }}>
        <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "center", gap: 8 }}>
          {actionButton("↶ 撤销", undo, { disabled: disabled || !dirty })}
          {actionButton("清除", clear, { disabled: disabled || !dirty })}
          {actionButton("取消", requestExit, { disabled: saving })}
          {actionButton("✓ 确认裁剪", applyCrop, { disabled: disabled || !cropReady })}
          {actionButton(saving ? "正在保存…" : "保存 PNG", () => { void save(); }, { disabled: disabled || !dirty })}
        </div>
        <div role="status" aria-live="polite" style={{ minHeight: 20, marginTop: 7, textAlign: "center", fontSize: 13, color: loadError ? "#fecaca" : "rgba(255,255,255,.78)" }}>
          {status}
        </div>
      </div>

      {confirmOpen && (
        <div
          role="presentation"
          onClick={event => {
            if (event.target === event.currentTarget) continueEditing();
          }}
          style={{
            position: "absolute",
            inset: 0,
            zIndex: 8,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 20,
            background: "rgba(0,0,0,.72)",
          }}
        >
          <div role="alertdialog" aria-modal="true" aria-labelledby="native-image-editor-confirm-title" style={{
            width: "min(100%, 430px)",
            padding: 20,
            border: "1px solid rgba(255,255,255,.18)",
            borderRadius: 16,
            background: "#202124",
            boxShadow: "0 16px 48px rgba(0,0,0,.65)",
            color: "white",
          }}>
            <div id="native-image-editor-confirm-title" style={{ fontSize: 17, fontWeight: 600 }}>是否保存对图片的修改？</div>
            <div style={{ marginTop: 8, color: "rgba(255,255,255,.72)", fontSize: 14 }}>未保存的标注和裁剪将被丢弃。</div>
            <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "flex-end", gap: 8, marginTop: 18 }}>
              {actionButton("保存并退出", () => { setConfirmOpen(false); void save(); }, { disabled: saving })}
              {actionButton("丢弃修改", discard, { disabled: saving })}
              {actionButton("继续编辑", continueEditing)}
            </div>
          </div>
        </div>
      )}
      <span aria-hidden="true" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0,0,0,0)" }}>
        {dirty ? "有未保存修改" : "没有未保存修改"}
      </span>
      {cropBox && <span aria-hidden="true" style={{ display: "none" }}>{Math.round(cropBox.w)}×{Math.round(cropBox.h)}</span>}
    </section>
  );
}
