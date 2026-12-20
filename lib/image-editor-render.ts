import { visibleLineWidthToCanvasUnits, type Point } from "./image-editor-geometry";

/** Canvas drawing primitives for the native composer image editor.
 * Widths are stored in visible CSS pixels, as in the existing editor. */

export type EditorStroke = {
  type: "pen";
  points: Point[];
  color: string;
  lineWidth: number;
};
export type EditorRectangle = {
  type: "rect";
  start: Point;
  end: Point;
  color: string;
  lineWidth: number;
};
export type EditorMark = EditorStroke | EditorRectangle;

/** Draw one committed or temporary mark without changing the caller's context state. */
export function drawEditorMark(
  context: CanvasRenderingContext2D,
  mark: EditorMark,
  canvasWidth: number,
  displayedWidth: number,
): void {
  if (mark.type === "pen" && mark.points.length === 0) return;
  context.save();
  try {
    context.strokeStyle = mark.color;
    context.lineWidth = visibleLineWidthToCanvasUnits(mark.lineWidth, displayedWidth, canvasWidth);
    context.lineCap = "round";
    context.lineJoin = "round";
    if (mark.type === "rect") {
      context.strokeRect(mark.start.x, mark.start.y, mark.end.x - mark.start.x, mark.end.y - mark.start.y);
    } else {
      context.beginPath();
      context.moveTo(mark.points[0].x, mark.points[0].y);
      for (const point of mark.points.slice(1)) context.lineTo(point.x, point.y);
      if (mark.points.length === 1) context.lineTo(mark.points[0].x + 0.01, mark.points[0].y + 0.01);
      context.stroke();
    }
  } finally {
    context.restore();
  }
}
