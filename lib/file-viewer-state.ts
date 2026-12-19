export type FileViewerDisplayMode = "source" | "preview" | "diff";

export interface FileViewerState {
  displayMode: FileViewerDisplayMode;
  wrapLines?: boolean;
  scrollTop: number;
  scrollLeft: number;
}

export function resolveInitialFileDisplayMode(
  initialState?: FileViewerState,
  initialDisplayMode?: FileViewerDisplayMode,
): FileViewerDisplayMode {
  return initialState?.displayMode ?? initialDisplayMode ?? "source";
}

// Prose files wrap long lines by default; code and logs stay unwrapped unless toggled.
const PROSE_WRAP_EXTENSIONS = new Set(["md", "mdx", "markdown", "txt", "rst", "adoc", "org", "tex"]);

export function wrapsByDefault(filePath: string): boolean {
  const dot = filePath.lastIndexOf(".");
  if (dot < 0) return false;
  return PROSE_WRAP_EXTENSIONS.has(filePath.slice(dot + 1).toLowerCase());
}

export function resolveInitialWrapLines(initialState: FileViewerState | undefined, filePath: string): boolean {
  return initialState?.wrapLines ?? wrapsByDefault(filePath);
}
