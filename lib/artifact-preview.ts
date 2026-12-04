export type ArtifactKind = "html" | "svg" | "mermaid";

export interface ArtifactCanvasPayload {
  kind: ArtifactKind;
  code: string;
  lang: string;
  title?: string;
  cwd?: string;
}

export const OPEN_ARTIFACT_CANVAS_EVENT = "pi:open-artifact-canvas";

export function isHtmlArtifactLang(lang: string | undefined): boolean {
  const normalized = (lang ?? "").trim().toLowerCase();
  return normalized === "html" || normalized === "htm";
}

export function isFullHtmlDocument(code: string): boolean {
  const trimmed = code.trimStart();
  return /^<!doctype\s+html\b/i.test(trimmed) || /^<html[\s>]/i.test(trimmed);
}

export function shouldAutoPreviewHtml(code: string): boolean {
  if (isFullHtmlDocument(code)) return true;
  const trimmed = code.trim();
  if (trimmed.length < 40) return false;
  return /<(style|script|canvas|svg)\b/i.test(trimmed);
}

export function extractArtifactTitle(kind: ArtifactKind, code: string, fallback?: string): string {
  if (fallback?.trim()) return fallback.trim();
  if (kind === "html") {
    const titleMatch = /<title[^>]*>([^<\n]{1,80})<\/title>/i.exec(code);
    if (titleMatch?.[1]?.trim()) return titleMatch[1].trim();
    const h1Match = /<h1[^>]*>([^<\n]{1,80})<\/h1>/i.exec(code);
    if (h1Match?.[1]?.trim()) return h1Match[1].trim();
    return "HTML 交互画布";
  }
  if (kind === "svg") {
    const titleMatch = /<title[^>]*>([^<\n]{1,80})<\/title>/i.exec(code);
    if (titleMatch?.[1]?.trim()) return titleMatch[1].trim();
    return "SVG 矢量图形";
  }
  const titleDirective = /^\s*title\s+([^\n]{1,80})/im.exec(code);
  if (titleDirective?.[1]?.trim()) return titleDirective[1].trim();
  return "Mermaid 图表";
}

export function buildSandboxHtmlDocument(rawHtml: string): string {
  const trimmed = rawHtml.trim();
  if (isFullHtmlDocument(trimmed)) {
    if (!/<meta\b[^>]*charset/i.test(trimmed)) {
      if (/<head[^>]*>/i.test(trimmed)) {
        return trimmed.replace(/<head([^>]*)>/i, '<head$1><meta charset="utf-8" />');
      }
      return trimmed.replace(/<html([^>]*)>/i, '<html$1><head><meta charset="utf-8" /></head>');
    }
    return trimmed;
  }
  return [
    "<!doctype html>",
    '<html lang="zh-CN">',
    "<head>",
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1.0" />',
    "<style>",
    "  *, *::before, *::after { box-sizing: border-box; }",
    '  body { margin: 16px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #111827; background: #ffffff; line-height: 1.5; }',
    "</style>",
    "</head>",
    "<body>",
    trimmed,
    "</body>",
    "</html>",
  ].join("\n");
}

export function artifactDownloadFilename(kind: ArtifactKind, title?: string): string {
  const ext = kind === "html" ? "html" : kind === "svg" ? "svg" : "mmd";
  const slug = (title ?? kind)
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return `${slug || `artifact-${kind}`}.${ext}`;
}

export function dispatchOpenArtifactCanvas(payload: ArtifactCanvasPayload): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<ArtifactCanvasPayload>(OPEN_ARTIFACT_CANVAS_EVENT, { detail: payload }));
}
