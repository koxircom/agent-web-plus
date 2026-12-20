export type Point = { x: number; y: number };
export type Rect = { x: number; y: number; w: number; h: number };

type ClientBounds = { left: number; top: number; width: number; height: number };
type CanvasSize = { width: number; height: number };

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function nonNegativeCanvasLength(value: number): number {
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}

function cssLengthOrOne(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 1;
}

function clampToCanvas(value: number, length: number): number {
  return Math.max(0, Math.min(length, value));
}

function pointInCanvas(point: Point, canvas: CanvasSize): Point {
  const width = nonNegativeCanvasLength(canvas.width);
  const height = nonNegativeCanvasLength(canvas.height);
  return {
    x: clampToCanvas(finiteOr(point.x, 0), width),
    y: clampToCanvas(finiteOr(point.y, 0), height),
  };
}

/** Map a client-space point into intrinsic canvas units and clamp it to the canvas. */
export function pointFromClient(
  clientX: number,
  clientY: number,
  bounds: ClientBounds,
  canvas: CanvasSize,
): Point {
  const width = nonNegativeCanvasLength(canvas.width);
  const height = nonNegativeCanvasLength(canvas.height);
  const left = finiteOr(bounds.left, 0);
  const top = finiteOr(bounds.top, 0);
  const cssWidth = cssLengthOrOne(bounds.width);
  const cssHeight = cssLengthOrOne(bounds.height);
  const x = Number.isNaN(clientX) ? 0 : clientX;
  const y = Number.isNaN(clientY) ? 0 : clientY;

  return {
    x: clampToCanvas(((x - left) * width) / cssWidth, width),
    y: clampToCanvas(((y - top) * height) / cssHeight, height),
  };
}

/** Normalize a drag rectangle, clamping both corners before measuring its size. */
export function normalizeRect(p1: Point, p2: Point, canvas: CanvasSize): Rect {
  const start = pointInCanvas(p1, canvas);
  const end = pointInCanvas(p2, canvas);
  const x = Math.min(start.x, end.x);
  const y = Math.min(start.y, end.y);
  return {
    x,
    y,
    w: Math.max(0, Math.min(nonNegativeCanvasLength(canvas.width) - x, Math.abs(end.x - start.x))),
    h: Math.max(0, Math.min(nonNegativeCanvasLength(canvas.height) - y, Math.abs(end.y - start.y))),
  };
}

/** Require a drag of at least four CSS pixels in both dimensions. */
export function hasMinimumRectDrag(
  p1: Point,
  p2: Point,
  bounds: Pick<ClientBounds, "width" | "height">,
  canvas: CanvasSize,
): boolean {
  const canvasWidth = nonNegativeCanvasLength(canvas.width);
  const canvasHeight = nonNegativeCanvasLength(canvas.height);
  if (canvasWidth === 0 || canvasHeight === 0) return false;

  const start = pointInCanvas(p1, canvas);
  const end = pointInCanvas(p2, canvas);
  const minimumCanvasWidth = (4 * canvasWidth) / cssLengthOrOne(bounds.width);
  const minimumCanvasHeight = (4 * canvasHeight) / cssLengthOrOne(bounds.height);
  return Math.abs(end.x - start.x) >= minimumCanvasWidth
    && Math.abs(end.y - start.y) >= minimumCanvasHeight;
}

/** Convert a visible CSS-pixel stroke width to intrinsic canvas units. */
export function visibleLineWidthToCanvasUnits(
  width: number,
  cssWidth: number,
  canvasWidth: number,
): number {
  const safeWidth = Number.isFinite(width) ? width : 1;
  const safeCanvasWidth = nonNegativeCanvasLength(canvasWidth);
  const scale = Number.isFinite(cssWidth) && cssWidth > 0 && safeCanvasWidth > 0
    ? safeCanvasWidth / cssWidth
    : 1;
  const converted = Math.max(1, safeWidth * scale);
  return Number.isFinite(converted) ? converted : Number.MAX_VALUE;
}
