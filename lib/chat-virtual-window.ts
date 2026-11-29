// Zero-dependency viewport windowing for long expanded chat transcripts.
// When the visible plan list exceeds VIRTUAL_WINDOW_THRESHOLD, only plans near
// the scroll viewport, a pinned tail buffer, and explicit interaction anchors
// (search hit, scroll restore, active quote/selection, latest prompt) mount
// real React DOM. Off-screen user turns keep a lightweight 1-node placeholder
// so ChatMinimap bookmarks and jump coordinates remain intact; off-screen
// assistant and process plans collapse into height-preserving spacers.

export const VIRTUAL_WINDOW_THRESHOLD = 40;
export const VIRTUAL_TAIL_BUFFER_COUNT = 8;
export const VIRTUAL_OVERSCAN_PX = 1200;
export const VIRTUAL_VIEWPORT_STEP_PX = 240;
export const VIRTUAL_DEFAULT_ESTIMATE_PX = 160;
export const VIRTUAL_USER_ESTIMATE_PX = 88;
export const VIRTUAL_PROCESS_ESTIMATE_PX = 40;
export const VIRTUAL_ASSISTANT_ESTIMATE_PX = 220;
export const VIRTUAL_MIN_ITEM_HEIGHT_PX = 16;
export const VIRTUAL_MAX_MEASURED_CACHE_SIZE = 2000;

export type VirtualPlanKind = "user" | "assistant" | "process" | "other";

export interface VirtualWindowItem {
  key: string;
  /** Default estimated height (px) before this item has been measured in DOM. */
  estimatedHeight: number;
  /**
   * When true and outside the mounted window, emit a 1-node placeholder with
   * this item's exact/estimated height so minimap refs and entry IDs stay live.
   */
  keepAnchorPlaceholder?: boolean;
}

export interface VirtualViewport {
  scrollTop: number;
  clientHeight: number;
  contentOffsetTop?: number;
  /** False before the scroll container has been measured at least once. */
  initialized?: boolean;
}

export interface VirtualWindowOptions {
  threshold?: number;
  tailBufferCount?: number;
  overscanPx?: number;
  /** Plan indices that must remain mounted as real DOM regardless of scroll position. */
  pinnedIndices?: Iterable<number>;
  /**
   * Before the scroll container reports its first real scrollTop, align the
   * initial window to the bottom of the transcript (normal chat open behavior).
   */
  alignToTailWhenUninitialized?: boolean;
  /** Bypass windowing and mount every item. */
  suspend?: boolean;
}

export type VirtualWindowSegment =
  | { kind: "mounted"; startIndex: number; endIndex: number }
  | { kind: "placeholder"; index: number; height: number }
  | { kind: "spacer"; key: string; startIndex: number; endIndex: number; height: number };

export interface VirtualWindowResult {
  active: boolean;
  windowStart: number;
  windowEnd: number;
  totalHeight: number;
  segments: VirtualWindowSegment[];
  mountedCount: number;
  mountedIndices: Set<number>;
}

export interface VisibleAnchorCandidate {
  key: string;
  top: number;
  bottom: number;
  height: number;
  isPlaceholder?: boolean;
}

export interface VisibleScrollAnchor {
  key: string;
  offsetFromViewportTop: number;
  scrollTopAtCapture: number;
}

export interface RowResizeSample {
  key: string;
  prevHeight: number | undefined;
  nextHeight: number;
  rectTop: number;
  rectBottom: number;
}

export interface AsyncResizeCompensationOptions {
  viewportTop: number;
  scrollTop: number;
  atTail: boolean;
  suspended?: boolean;
  anchorTop?: number | null;
  minDeltaPx?: number;
}

function sanitizeHeight(value: number | undefined, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return fallback;
  return Math.max(VIRTUAL_MIN_ITEM_HEIGHT_PX, Math.round(value));
}

export function estimatePlanHeight(kind: VirtualPlanKind, contentLength = 0): number {
  const chars = Number.isFinite(contentLength) && contentLength > 0 ? contentLength : 0;
  switch (kind) {
    case "process":
      return VIRTUAL_PROCESS_ESTIMATE_PX;
    case "user":
      return VIRTUAL_USER_ESTIMATE_PX + Math.min(260, Math.floor(chars / 140) * 22);
    case "assistant":
      return VIRTUAL_ASSISTANT_ESTIMATE_PX + Math.min(720, Math.floor(chars / 200) * 24);
    default:
      return VIRTUAL_DEFAULT_ESTIMATE_PX;
  }
}

/**
 * Records a measured DOM height in a bounded LRU map. Returns true when the
 * cached value changed.
 */
export function recordMeasuredHeight(
  cache: Map<string, number>,
  key: string,
  rawHeight: number,
  maxEntries = VIRTUAL_MAX_MEASURED_CACHE_SIZE,
): boolean {
  if (!key || !Number.isFinite(rawHeight) || rawHeight <= 0) return false;
  const height = Math.max(VIRTUAL_MIN_ITEM_HEIGHT_PX, Math.round(rawHeight));
  if (cache.get(key) === height) return false;
  cache.delete(key);
  cache.set(key, height);
  const limit = Math.max(1, Math.floor(maxEntries));
  while (cache.size > limit) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  return true;
}

/**
 * Hysteresis gate for viewport state updates. Because overscan already renders
 * ~1.5-2 viewports in each direction, small wheel increments skip React state
 * updates until movement crosses `stepPx` or hits a boundary.
 */
export function shouldUpdateVirtualViewport(
  prev: VirtualViewport,
  next: VirtualViewport,
  stepPx = VIRTUAL_VIEWPORT_STEP_PX,
  totalScrollableHeight = Number.POSITIVE_INFINITY,
): boolean {
  if (!prev.initialized && next.initialized) return true;
  if (Math.abs(next.clientHeight - prev.clientHeight) >= 40) return true;
  if (Math.abs((next.contentOffsetTop ?? 0) - (prev.contentOffsetTop ?? 0)) >= 40) return true;
  if (next.scrollTop <= 16 && prev.scrollTop > 16) return true;
  if (
    Number.isFinite(totalScrollableHeight)
    && totalScrollableHeight > 0
    && next.scrollTop + next.clientHeight >= totalScrollableHeight - 32
    && prev.scrollTop + prev.clientHeight < totalScrollableHeight - 32
  ) {
    return true;
  }
  return Math.abs(next.scrollTop - prev.scrollTop) >= Math.max(1, stepPx);
}

/**
 * Computes the scrollTop adjustment needed to keep a visible anchor item pinned
 * to its previous viewport offset after items above it change height.
 */
export function computeScrollAnchorDelta(
  offsetBefore: number,
  offsetAfter: number,
  minDeltaPx = 0.5,
): number {
  if (!Number.isFinite(offsetBefore) || !Number.isFinite(offsetAfter)) return 0;
  const delta = offsetAfter - offsetBefore;
  return Math.abs(delta) >= minDeltaPx ? delta : 0;
}

/**
 * Picks the most stable visible non-placeholder row to anchor the scroll
 * position across virtual-window updates and async layout shifts. Skips tiny
 * (<4px) top-edge slivers when a cleanly visible row follows immediately.
 */
export function selectVisibleScrollAnchor(
  candidates: readonly VisibleAnchorCandidate[],
  viewportTop: number,
  scrollTop: number,
): VisibleScrollAnchor | null {
  if (!Number.isFinite(viewportTop) || !Number.isFinite(scrollTop)) return null;
  let fallback: VisibleScrollAnchor | null = null;
  for (let i = 0; i < candidates.length; i += 1) {
    const item = candidates[i];
    if (!item.key || item.isPlaceholder) continue;
    if (!Number.isFinite(item.height) || item.height <= 0) continue;
    if (!Number.isFinite(item.top) || !Number.isFinite(item.bottom)) continue;
    if (item.bottom <= viewportTop) continue;
    const anchor: VisibleScrollAnchor = {
      key: item.key,
      offsetFromViewportTop: item.top - viewportTop,
      scrollTopAtCapture: scrollTop,
    };
    if (item.bottom - viewportTop >= 4) return anchor;
    if (!fallback) fallback = anchor;
  }
  return fallback;
}

/**
 * Computes the net scrollTop compensation when mounted rows strictly above the
 * active reading edge change height asynchronously (for example, when images
 * finish loading, syntax highlighting commits, or a diff/code block expands).
 *
 * Rows that intersect or sit below the reading edge expand naturally downward
 * and are excluded so user interactions inside the viewport never oscillate.
 * First-time ResizeObserver notifications (`prevHeight === undefined`) are also
 * ignored so initial measurement never triggers a spurious scroll jump.
 */
export function computeAsyncResizeScrollDelta(
  samples: readonly RowResizeSample[],
  options: AsyncResizeCompensationOptions,
): number {
  if (
    options.suspended
    || options.atTail
    || !Number.isFinite(options.viewportTop)
    || !Number.isFinite(options.scrollTop)
    || options.scrollTop <= 0
  ) {
    return 0;
  }
  const minDeltaPx = Math.max(0.5, options.minDeltaPx ?? 1);
  const referenceTop = typeof options.anchorTop === "number" && Number.isFinite(options.anchorTop)
    ? options.anchorTop
    : options.viewportTop;

  let totalDelta = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const sample = samples[i];
    if (typeof sample.prevHeight !== "number" || !Number.isFinite(sample.prevHeight) || sample.prevHeight <= 0) {
      continue;
    }
    if (!Number.isFinite(sample.nextHeight) || sample.nextHeight <= 0) continue;
    if (!Number.isFinite(sample.rectTop) || !Number.isFinite(sample.rectBottom)) continue;
    const delta = sample.nextHeight - sample.prevHeight;
    if (Math.abs(delta) < minDeltaPx) continue;
    const prevBottom = sample.rectBottom - delta;
    if (sample.rectTop < referenceTop && prevBottom <= referenceTop + 2) {
      totalDelta += delta;
    }
  }
  return Math.abs(totalDelta) >= minDeltaPx ? totalDelta : 0;
}

export function applyClampedScrollCompensation(
  currentScrollTop: number,
  delta: number,
  maxScrollTop?: number,
): number {
  if (!Number.isFinite(currentScrollTop)) return 0;
  if (!Number.isFinite(delta) || delta === 0) return Math.max(0, currentScrollTop);
  const next = Math.max(0, currentScrollTop + delta);
  if (typeof maxScrollTop === "number" && Number.isFinite(maxScrollTop) && maxScrollTop >= 0) {
    return Math.min(maxScrollTop, next);
  }
  return next;
}

function findFirstIndexWithBottomAfter(offsets: readonly number[], targetY: number, count: number): number {
  let low = 0;
  let high = count;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (offsets[mid + 1] <= targetY) low = mid + 1;
    else high = mid;
  }
  return Math.min(low, Math.max(0, count - 1));
}

function findFirstIndexWithTopAtOrAfter(offsets: readonly number[], targetY: number, count: number): number {
  let low = 0;
  let high = count;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (offsets[mid] < targetY) low = mid + 1;
    else high = mid;
  }
  return low;
}

export function computeVirtualWindow(
  items: readonly VirtualWindowItem[],
  measuredHeights: ReadonlyMap<string, number>,
  viewport: VirtualViewport,
  options: VirtualWindowOptions = {},
): VirtualWindowResult {
  const count = items.length;
  const heights = new Array<number>(count);
  const offsets = new Array<number>(count + 1);
  offsets[0] = 0;
  for (let i = 0; i < count; i += 1) {
    const item = items[i];
    const measured = measuredHeights.get(item.key);
    const height = sanitizeHeight(measured, sanitizeHeight(item.estimatedHeight, VIRTUAL_DEFAULT_ESTIMATE_PX));
    heights[i] = height;
    offsets[i + 1] = offsets[i] + height;
  }
  const totalHeight = offsets[count];

  const threshold = Math.max(0, options.threshold ?? VIRTUAL_WINDOW_THRESHOLD);
  if (count === 0 || options.suspend || count <= threshold) {
    const mountedIndices = new Set<number>();
    for (let i = 0; i < count; i += 1) mountedIndices.add(i);
    return {
      active: false,
      windowStart: 0,
      windowEnd: count,
      totalHeight,
      segments: count > 0 ? [{ kind: "mounted", startIndex: 0, endIndex: count }] : [],
      mountedCount: count,
      mountedIndices,
    };
  }

  const effectiveClientHeight = Math.max(
    Number.isFinite(viewport.clientHeight) && viewport.clientHeight > 0 ? viewport.clientHeight : 800,
    320,
  );
  const alignToTail = !viewport.initialized && options.alignToTailWhenUninitialized !== false;
  const rawLocalTop = alignToTail
    ? Math.max(0, totalHeight - effectiveClientHeight)
    : (Number.isFinite(viewport.scrollTop) ? viewport.scrollTop : 0)
      - (Number.isFinite(viewport.contentOffsetTop) ? (viewport.contentOffsetTop ?? 0) : 0);
  const localTop = Math.max(0, Math.min(totalHeight, rawLocalTop));
  const overscanPx = Math.max(0, options.overscanPx ?? VIRTUAL_OVERSCAN_PX);
  const rangeTop = Math.max(0, localTop - overscanPx);
  const rangeBottom = Math.min(totalHeight, localTop + effectiveClientHeight + overscanPx);

  const windowStart = findFirstIndexWithBottomAfter(offsets, rangeTop, count);
  const windowEnd = Math.max(
    Math.min(count, windowStart + 1),
    findFirstIndexWithTopAtOrAfter(offsets, rangeBottom, count),
  );

  const mounted = new Uint8Array(count);
  for (let i = windowStart; i < windowEnd; i += 1) mounted[i] = 1;

  const tailBufferCount = Math.max(0, options.tailBufferCount ?? VIRTUAL_TAIL_BUFFER_COUNT);
  const tailStart = Math.max(0, count - tailBufferCount);
  for (let i = tailStart; i < count; i += 1) mounted[i] = 1;

  if (options.pinnedIndices) {
    for (const index of options.pinnedIndices) {
      if (Number.isInteger(index) && index >= 0 && index < count) {
        mounted[index] = 1;
      }
    }
  }

  const segments: VirtualWindowSegment[] = [];
  const mountedIndices = new Set<number>();
  let index = 0;
  while (index < count) {
    if (mounted[index]) {
      const startIndex = index;
      while (index < count && mounted[index]) {
        mountedIndices.add(index);
        index += 1;
      }
      segments.push({ kind: "mounted", startIndex, endIndex: index });
      continue;
    }
    if (items[index].keepAnchorPlaceholder) {
      segments.push({ kind: "placeholder", index, height: heights[index] });
      index += 1;
      continue;
    }
    const startIndex = index;
    let spacerHeight = 0;
    while (index < count && !mounted[index] && !items[index].keepAnchorPlaceholder) {
      spacerHeight += heights[index];
      index += 1;
    }
    segments.push({
      kind: "spacer",
      key: `spacer-${startIndex}-${index}`,
      startIndex,
      endIndex: index,
      height: spacerHeight,
    });
  }

  return {
    active: true,
    windowStart,
    windowEnd,
    totalHeight,
    segments,
    mountedCount: mountedIndices.size,
    mountedIndices,
  };
}
