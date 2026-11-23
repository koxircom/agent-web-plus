"use client";

import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { getFileName } from "@/lib/file-paths";

interface ExcelMerge {
  s: { r: number; c: number };
  e: { r: number; c: number };
}

interface ExcelSheet {
  "!merges"?: ExcelMerge[];
  [key: string]: unknown;
}

interface ExcelWorkbook {
  SheetNames: string[];
  Sheets: Record<string, ExcelSheet>;
}

interface ExcelApi {
  read: (data: Uint8Array | string, options: Record<string, unknown>) => ExcelWorkbook;
  utils: {
    sheet_to_json: (sheet: ExcelSheet, options: Record<string, unknown>) => unknown[][];
  };
}

type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "loaded"; workbook: ExcelWorkbook; api: ExcelApi };

type ExcelWindow = Window & {
  XLSX?: ExcelApi;
  __PI_ENH_LOAD_OPTIONAL__?: (name: string) => Promise<unknown>;
};

interface Props {
  filePath: string;
  downloadUrl: string;
  onShowSource: () => void;
}

function getExcelColName(index: number): string {
  let name = "";
  let current = index;
  while (current >= 0) {
    name = String.fromCharCode((current % 26) + 65) + name;
    current = Math.floor(current / 26) - 1;
  }
  return name;
}

function formatExcelCellValue(value: unknown): string {
  if (value == null || value === "") return "";
  if (value instanceof Date) {
    const year = value.getFullYear();
    const month = String(value.getMonth() + 1).padStart(2, "0");
    const day = String(value.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }
  return String(value);
}

async function loadExcelApi(): Promise<ExcelApi> {
  const browserWindow = window as ExcelWindow;
  if (browserWindow.XLSX && typeof browserWindow.XLSX.read === "function") {
    return browserWindow.XLSX;
  }
  if (typeof browserWindow.__PI_ENH_LOAD_OPTIONAL__ !== "function") {
    throw new Error("Excel 解析引擎不可用");
  }
  const loaded = await browserWindow.__PI_ENH_LOAD_OPTIONAL__("xlsx-engine");
  const api = (browserWindow.XLSX || loaded) as ExcelApi | undefined;
  if (!api || typeof api.read !== "function") {
    throw new Error("Excel 解析引擎初始化失败");
  }
  return api;
}

const buttonStyle: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  gap: 5,
  minHeight: 28,
  padding: "4px 9px",
  border: "1px solid var(--border)",
  borderRadius: 5,
  background: "var(--bg-panel, var(--bg))",
  color: "var(--text)",
  fontSize: 11,
  cursor: "pointer",
  whiteSpace: "nowrap",
};

export function ExcelSheetPreview({ filePath, downloadUrl, onShowSource }: Props) {
  const [retryCount, setRetryCount] = useState(0);
  const [loadState, setLoadState] = useState<LoadState>({ status: "loading" });
  const [activeSheet, setActiveSheet] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [copyMessage, setCopyMessage] = useState("");
  const [selectedCell, setSelectedCell] = useState<{ row: number; column: number } | null>(null);
  const requestGenerationRef = useRef(0);

  useEffect(() => {
    const generation = ++requestGenerationRef.current;
    const controller = new AbortController();
    let active = true;
    const isCurrentRequest = () => active
      && requestGenerationRef.current === generation
      && !controller.signal.aborted;
    setLoadState({ status: "loading" });
    setActiveSheet("");
    setSearchQuery("");
    setSelectedCell(null);

    async function load() {
      const response = await fetch(downloadUrl, { signal: controller.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      const api = await loadExcelApi();
      if (!isCurrentRequest()) return;

      const isCsv = /\.csv$/i.test(filePath);
      const options: Record<string, unknown> = isCsv
        ? { type: "array" }
        : { type: "array", cellStyles: true, cellDates: true };
      let input: Uint8Array | string = bytes;
      if (/\.(?:csv|tsv)$/i.test(filePath) && typeof TextDecoder === "function") {
        try {
          input = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
          options.type = "string";
        } catch {
          // Preserve the byte decoder for files that are not valid UTF-8.
        }
      }

      const workbook = api.read(input, options);
      if (!isCurrentRequest()) return;
      setLoadState({ status: "loaded", workbook, api });
      setActiveSheet(workbook.SheetNames?.[0] || "Sheet1");
    }

    void load().catch((error: unknown) => {
      if (!isCurrentRequest()) return;
      const message = error instanceof Error ? error.message : String(error);
      setLoadState({ status: "error", message: message || "文件读取解析失败" });
    });

    return () => {
      active = false;
      if (requestGenerationRef.current === generation) requestGenerationRef.current++;
      controller.abort();
    };
  }, [downloadUrl, filePath, retryCount]);

  const workbook = loadState.status === "loaded" ? loadState.workbook : null;
  const api = loadState.status === "loaded" ? loadState.api : null;
  const sheetNames = workbook?.SheetNames ?? [];
  const activeSheetName = sheetNames.includes(activeSheet) ? activeSheet : sheetNames[0] ?? "";
  const sheet = activeSheetName ? workbook?.Sheets[activeSheetName] : undefined;
  const rows = useMemo(
    () => sheet && api ? api.utils.sheet_to_json(sheet, { header: 1, defval: "" }) : [],
    [api, sheet],
  );

  if (loadState.status === "loading") {
    return (
      <div className="pi-enh-excel-status-spinner" data-testid="excel-preview-loading" role="status" aria-live="polite" style={{ display: "grid", placeContent: "center", gap: 8, height: "100%", color: "var(--text-muted)", fontSize: 13 }}>
        <span aria-hidden="true" style={{ fontSize: 22, textAlign: "center" }}>⏳</span>
        <span>正在解析 Excel 表格数据…</span>
      </div>
    );
  }

  if (loadState.status === "error") {
    return (
      <div className="pi-enh-excel-status-spinner" data-testid="excel-preview-error" role="alert" style={{ display: "grid", placeContent: "center", gap: 10, height: "100%", padding: 24, color: "var(--text-muted)", fontSize: 13, textAlign: "center" }}>
        <span aria-hidden="true" style={{ fontSize: 22 }}>⚠️</span>
        <span style={{ color: "#f87171" }}>无法解析该表格：{loadState.message}</span>
        <div style={{ display: "flex", justifyContent: "center", gap: 8 }}>
          <button type="button" className="pi-enh-excel-btn" data-action="retry" data-testid="excel-preview-retry" style={buttonStyle} onClick={() => setRetryCount((count) => count + 1)}>重新加载</button>
          <button type="button" className="pi-enh-excel-btn" data-action="source" data-testid="excel-error-source-toggle" style={buttonStyle} onClick={onShowSource}>查看原始文本</button>
        </div>
      </div>
    );
  }

  let maxColumns = 0;
  for (const row of rows) maxColumns = Math.max(maxColumns, row?.length ?? 0);
  if (maxColumns === 0 && rows.length === 0) maxColumns = 5;

  const mergeMap = new Map<string, { rowSpan: number; columnSpan: number; skip: boolean }>();
  for (const merge of sheet?.["!merges"] ?? []) {
    mergeMap.set(`${merge.s.r},${merge.s.c}`, {
      rowSpan: merge.e.r - merge.s.r + 1,
      columnSpan: merge.e.c - merge.s.c + 1,
      skip: false,
    });
    for (let row = merge.s.r; row <= merge.e.r; row++) {
      for (let column = merge.s.c; column <= merge.e.c; column++) {
        if (row !== merge.s.r || column !== merge.s.c) {
          mergeMap.set(`${row},${column}`, { rowSpan: 1, columnSpan: 1, skip: true });
        }
      }
    }
  }

  const query = searchQuery.trim().toLowerCase();
  const maxRenderRows = Math.min(rows.length, 1500);
  let matchCount = 0;
  if (query) {
    for (let rowIndex = 0; rowIndex < maxRenderRows; rowIndex++) {
      const row = rows[rowIndex] || [];
      for (let column = 0; column < maxColumns; column++) {
        if (mergeMap.get(`${rowIndex},${column}`)?.skip) continue;
        const text = formatExcelCellValue(row[column]);
        if (text && text.toLowerCase().includes(query)) matchCount++;
      }
    }
  }
  const headerCellStyle: CSSProperties = {
    position: "sticky",
    top: 0,
    zIndex: 2,
    minWidth: 72,
    padding: "6px 8px",
    border: "1px solid var(--border)",
    background: "var(--bg-panel, var(--bg))",
    color: "var(--text-muted)",
    fontSize: 11,
    fontWeight: 600,
    textAlign: "center",
  };
  const ext = filePath.split(".").pop()?.toUpperCase() || "XLSX";
  const tsv = rows
    .map((row) => (row || []).map((value) => formatExcelCellValue(value).replace(/\t/g, " ")).join("\t"))
    .join("\n");

  return (
    <div className="pi-enh-excel-container" data-testid="excel-preview" style={{ position: "relative", inset: "auto", zIndex: "auto", display: "flex", flexDirection: "column", width: "100%", height: "100%", minHeight: 0, overflow: "hidden" }}>
      <div className="pi-enh-excel-toolbar" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", padding: "7px 10px", borderBottom: "1px solid var(--border)", background: "var(--bg)", flexShrink: 0 }}>
        <span className="pi-enh-excel-badge">{ext}</span>
        <span className="pi-enh-excel-meta" title={activeSheetName} style={{ flex: "1 1 140px", minWidth: 100 }}>
          {activeSheetName} · {rows.length} 行 × {maxColumns} 列{sheetNames.length > 1 ? `（${sheetNames.length} 个工作表）` : ""}
        </span>
        <div className="pi-enh-excel-search">
          <input
            type="search"
            aria-label="搜索单元格"
            data-testid="excel-search"
            placeholder="搜索单元格…"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
          />
        </div>
        {query && <span style={{ color: "#34d399", fontSize: 10, whiteSpace: "nowrap" }}>{matchCount} 项</span>}
        <button
          type="button"
          className="pi-enh-excel-btn"
          data-testid="excel-copy"
          style={buttonStyle}
          onClick={() => {
            try {
              void navigator.clipboard.writeText(tsv).then(
                () => setCopyMessage("已复制当前工作表数据"),
                () => setCopyMessage("复制失败"),
              );
            } catch {
              setCopyMessage("复制失败");
            }
          }}
          title="复制当前工作表为 TSV 表格"
        >
          {copyMessage || "复制数据"}
        </button>
        <a className="pi-enh-excel-btn" href={downloadUrl} download={getFileName(filePath)} style={{ ...buttonStyle, textDecoration: "none" }} title="下载原文件">下载原件</a>
      </div>

      <div className="pi-enh-excel-grid-wrap" style={{ flex: 1, minHeight: 0, overflow: "auto" }}>
        <table className="pi-enh-excel-table" style={{ borderCollapse: "separate", borderSpacing: 0, minWidth: "100%", width: "max-content" }}>
          <thead>
            <tr>
              <th className="pi-enh-excel-th pi-enh-excel-corner" style={{ ...headerCellStyle, left: 0, zIndex: 3, minWidth: 42 }} aria-label="行列标尺" />
              {Array.from({ length: maxColumns }, (_, column) => (
                <th key={column} className="pi-enh-excel-th" style={headerCellStyle}>{getExcelColName(column)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: maxRenderRows }, (_, rowIndex) => {
              const row = rows[rowIndex] || [];
              return (
                <tr key={rowIndex} className="pi-enh-excel-tr">
                  <td className="pi-enh-excel-row-num">
                    {rowIndex + 1}
                  </td>
                  {Array.from({ length: maxColumns }, (_, column) => {
                    const merge = mergeMap.get(`${rowIndex},${column}`);
                    if (merge?.skip) return null;
                    const value = row[column];
                    const text = formatExcelCellValue(value);
                    const isMatch = Boolean(query && text && text.toLowerCase().includes(query));
                    return (
                      <td
                        key={column}
                        className={`pi-enh-excel-td${typeof value === "number" ? " num" : ""}${value instanceof Date ? " date" : ""}${isMatch ? " is-match" : ""}${selectedCell?.row === rowIndex && selectedCell?.column === column ? " is-selected" : ""}`}
                        data-r={rowIndex}
                        data-c={column}
                        title={text}
                        rowSpan={merge?.rowSpan}
                        colSpan={merge?.columnSpan}
                        aria-selected={selectedCell?.row === rowIndex && selectedCell?.column === column}
                        onClick={() => setSelectedCell({ row: rowIndex, column })}
                        style={{ cursor: "cell" }}
                      >
                        {text}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
            {rows.length > maxRenderRows && (
              <tr>
                <td data-testid="excel-row-limit" colSpan={maxColumns + 1} style={{ padding: 12, borderBottom: "1px solid var(--border)", textAlign: "center", color: "var(--text-muted)", fontSize: 11 }}>
                  ⚠️ 已显示前 {maxRenderRows} 行，更多行请下载原件查看
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {sheetNames.length > 0 && (
        <div className="pi-enh-excel-bottom-bar" data-testid="excel-sheet-tabs" role="tablist" aria-label="工作表" style={{ display: "flex", gap: 2, overflowX: "auto", padding: "5px 8px", borderTop: "1px solid var(--border)", background: "var(--bg)", flexShrink: 0 }}>
          {sheetNames.map((name) => (
            <button
              key={name}
              type="button"
              className={`pi-enh-excel-tab${name === activeSheetName ? " is-active" : ""}`}
              role="tab"
              data-testid="excel-sheet-tab"
              aria-selected={name === activeSheetName}
              onClick={() => {
                setActiveSheet(name);
                setSearchQuery("");
                setCopyMessage("");
                setSelectedCell(null);
              }}
              style={{ ...buttonStyle, background: name === activeSheetName ? "var(--bg-selected)" : "transparent", borderBottomColor: name === activeSheetName ? "var(--accent)" : "var(--border)" }}
            >
              {name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
