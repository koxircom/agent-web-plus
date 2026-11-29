import type { SplitDiffFile, SplitDiffRow } from "./patch";

export const LARGE_OUTPUT_LINE_THRESHOLD = 200;
export const LARGE_OUTPUT_BYTE_THRESHOLD = 32 * 1024;
export const DEFAULT_INITIAL_VISIBLE_LINES = 120;
export const DEFAULT_CHUNK_STEP_LINES = 200;

export const LARGE_DIFF_ROW_THRESHOLD = 200;
export const DEFAULT_INITIAL_DIFF_ROWS = 120;
export const DEFAULT_DIFF_CHUNK_STEP_ROWS = 200;

export interface LargeTextChunkOptions {
  lineThreshold?: number;
  byteThreshold?: number;
  initialVisibleLines?: number;
  isDiff?: boolean;
}

export interface LargeTextSummary {
  lines: string[];
  totalLines: number;
  totalBytes: number;
  isLarge: boolean;
  initialVisibleLines: number;
  addedLines: number;
  removedLines: number;
}

export interface TextChunkSlice {
  visibleLines: string[];
  shownCount: number;
  totalCount: number;
  remainingCount: number;
  nextStepCount: number;
  nextVisibleCount: number;
  truncated: boolean;
}

export interface LargeDiffChunkOptions {
  rowThreshold?: number;
  byteThreshold?: number;
  initialVisibleRows?: number;
}

export interface SplitDiffFileStat {
  fileIndex: number;
  oldPath?: string;
  newPath?: string;
  rowCount: number;
  addedRows: number;
  removedRows: number;
  byteCount: number;
}

export interface SplitDiffSummary {
  totalFiles: number;
  totalRows: number;
  totalBytes: number;
  addedRows: number;
  removedRows: number;
  isLarge: boolean;
  initialVisibleRows: number;
  files: SplitDiffFileStat[];
}

export interface VisibleSplitDiffFile {
  fileIndex: number;
  file: SplitDiffFile;
  rows: SplitDiffRow[];
  shownRows: number;
  totalRows: number;
  hiddenRows: number;
  addedRows: number;
  removedRows: number;
}

export interface SplitDiffChunkSlice {
  visibleFiles: VisibleSplitDiffFile[];
  hiddenFileCount: number;
  shownRows: number;
  totalRows: number;
  remainingRows: number;
  nextStepRows: number;
  nextVisibleBudget: number;
  truncated: boolean;
}

/**
 * Fast UTF-8 byte-length estimate without allocating intermediate Buffers or
 * Uint8Arrays for large tool logs / diffs.
 */
export function estimateUtf8Bytes(text: string): number {
  if (!text) return 0;
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export function formatCompactBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(bytes >= 10 * 1024 ? 0 : 1)} KB`;
  return `${Math.round(bytes)} B`;
}

/**
 * O(N) guard that checks whether a text/patch payload exceeds the line or byte
 * threshold without allocating a line array when short-circuiting on size.
 */
export function isLargeTextPayload(text: string, options: LargeTextChunkOptions = {}): boolean {
  if (!text) return false;
  const lineThreshold = Math.max(1, options.lineThreshold ?? LARGE_OUTPUT_LINE_THRESHOLD);
  const byteThreshold = Math.max(1, options.byteThreshold ?? LARGE_OUTPUT_BYTE_THRESHOLD);
  if (text.length > byteThreshold) return true;
  if (estimateUtf8Bytes(text) > byteThreshold) return true;
  let lines = 1;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      lines += 1;
      if (lines > lineThreshold) return true;
    }
  }
  return false;
}

export function summarizeTextPayload(text: string, options: LargeTextChunkOptions = {}): LargeTextSummary {
  const lineThreshold = Math.max(1, options.lineThreshold ?? LARGE_OUTPUT_LINE_THRESHOLD);
  const byteThreshold = Math.max(1, options.byteThreshold ?? LARGE_OUTPUT_BYTE_THRESHOLD);
  const lines = text ? text.split(/\r?\n/) : [];
  const totalLines = lines.length;
  const totalBytes = estimateUtf8Bytes(text);
  let addedLines = 0;
  let removedLines = 0;
  if (options.isDiff) {
    for (let i = 0; i < totalLines; i += 1) {
      const line = lines[i];
      if (line.startsWith("+") && !line.startsWith("+++")) addedLines += 1;
      else if (line.startsWith("-") && !line.startsWith("---")) removedLines += 1;
    }
  }
  const isLarge = totalLines > lineThreshold || totalBytes > byteThreshold;
  const requestedInitial = Math.max(1, options.initialVisibleLines ?? DEFAULT_INITIAL_VISIBLE_LINES);
  // When a payload is huge by bytes (e.g. a few 50KB single-line minified blobs)
  // rather than line count, cap initial visible lines so the DOM stays responsive.
  let initialVisibleLines = isLarge ? Math.min(totalLines, requestedInitial) : totalLines;
  if (isLarge && totalBytes > byteThreshold && totalLines > 1) {
    let runningBytes = 0;
    let byteCapped = 0;
    const initialByteBudget = Math.max(8 * 1024, Math.floor(byteThreshold / 2));
    for (let i = 0; i < Math.min(totalLines, requestedInitial); i += 1) {
      const lineBytes = estimateUtf8Bytes(lines[i]) + 1;
      if (byteCapped > 0 && runningBytes + lineBytes > initialByteBudget) break;
      runningBytes += lineBytes;
      byteCapped += 1;
    }
    initialVisibleLines = Math.max(1, Math.min(initialVisibleLines, byteCapped));
  }
  return {
    lines,
    totalLines,
    totalBytes,
    isLarge,
    initialVisibleLines,
    addedLines,
    removedLines,
  };
}

export function sliceTextChunks(
  lines: readonly string[],
  visibleLineCount: number,
  stepLines = DEFAULT_CHUNK_STEP_LINES,
): TextChunkSlice {
  const totalCount = lines.length;
  const safeStep = Math.max(1, Math.floor(stepLines));
  const clampedVisible = Math.max(0, Math.min(totalCount, Math.floor(visibleLineCount)));
  const truncated = clampedVisible < totalCount;
  const remainingCount = totalCount - clampedVisible;
  const nextStepCount = truncated ? Math.min(safeStep, remainingCount) : 0;
  return {
    visibleLines: truncated ? lines.slice(0, clampedVisible) : (lines as string[]),
    shownCount: clampedVisible,
    totalCount,
    remainingCount,
    nextStepCount,
    nextVisibleCount: Math.min(totalCount, clampedVisible + nextStepCount),
    truncated,
  };
}

function countFileRowStats(file: SplitDiffFile, fileIndex: number): SplitDiffFileStat {
  let rowCount = 0;
  let addedRows = 0;
  let removedRows = 0;
  let byteCount = 0;
  for (let i = 0; i < file.rows.length; i += 1) {
    const row = file.rows[i];
    if (row.type === "hunk") continue;
    rowCount += 1;
    if (row.left.type === "removed") removedRows += 1;
    if (row.right.type === "added") addedRows += 1;
    byteCount += estimateUtf8Bytes(row.left.text) + estimateUtf8Bytes(row.right.text) + 2;
  }
  return {
    fileIndex,
    oldPath: file.oldPath,
    newPath: file.newPath,
    rowCount,
    addedRows,
    removedRows,
    byteCount,
  };
}

export function summarizeSplitDiffFiles(
  files: readonly SplitDiffFile[],
  options: LargeDiffChunkOptions = {},
): SplitDiffSummary {
  const rowThreshold = Math.max(1, options.rowThreshold ?? LARGE_DIFF_ROW_THRESHOLD);
  const byteThreshold = Math.max(1, options.byteThreshold ?? LARGE_OUTPUT_BYTE_THRESHOLD);
  const stats: SplitDiffFileStat[] = [];
  let totalRows = 0;
  let totalBytes = 0;
  let addedRows = 0;
  let removedRows = 0;
  for (let i = 0; i < files.length; i += 1) {
    const stat = countFileRowStats(files[i], i);
    stats.push(stat);
    totalRows += stat.rowCount;
    totalBytes += stat.byteCount;
    addedRows += stat.addedRows;
    removedRows += stat.removedRows;
  }
  const isLarge = totalRows > rowThreshold || totalBytes > byteThreshold;
  const requestedInitial = Math.max(1, options.initialVisibleRows ?? DEFAULT_INITIAL_DIFF_ROWS);
  return {
    totalFiles: files.length,
    totalRows,
    totalBytes,
    addedRows,
    removedRows,
    isLarge,
    initialVisibleRows: isLarge ? Math.min(totalRows, requestedInitial) : totalRows,
    files: stats,
  };
}

export function sliceSplitDiffFiles(
  files: readonly SplitDiffFile[],
  visibleRowBudget: number,
  stepRows = DEFAULT_DIFF_CHUNK_STEP_ROWS,
): SplitDiffChunkSlice {
  const safeStep = Math.max(1, Math.floor(stepRows));
  let budgetLeft = Math.max(0, Math.floor(visibleRowBudget));
  const visibleFiles: VisibleSplitDiffFile[] = [];
  let totalRows = 0;
  let shownRows = 0;
  let hiddenFileCount = 0;

  for (let fileIndex = 0; fileIndex < files.length; fileIndex += 1) {
    const file = files[fileIndex];
    const nonHunkRows: SplitDiffRow[] = [];
    let addedRows = 0;
    let removedRows = 0;
    for (let r = 0; r < file.rows.length; r += 1) {
      const row = file.rows[r];
      if (row.type === "hunk") continue;
      nonHunkRows.push(row);
      if (row.left.type === "removed") removedRows += 1;
      if (row.right.type === "added") addedRows += 1;
    }
    const fileTotal = nonHunkRows.length;
    totalRows += fileTotal;

    if (budgetLeft <= 0) {
      hiddenFileCount += 1;
      continue;
    }

    const take = Math.min(fileTotal, budgetLeft);
    budgetLeft -= take;
    shownRows += take;
    visibleFiles.push({
      fileIndex,
      file,
      rows: take < fileTotal ? nonHunkRows.slice(0, take) : nonHunkRows,
      shownRows: take,
      totalRows: fileTotal,
      hiddenRows: fileTotal - take,
      addedRows,
      removedRows,
    });
  }

  const remainingRows = Math.max(0, totalRows - shownRows);
  const truncated = remainingRows > 0 || hiddenFileCount > 0;
  const nextStepRows = remainingRows > 0 ? Math.min(safeStep, remainingRows) : 0;

  return {
    visibleFiles,
    hiddenFileCount,
    shownRows,
    totalRows,
    remainingRows,
    nextStepRows,
    nextVisibleBudget: Math.min(totalRows, shownRows + nextStepRows),
    truncated,
  };
}
