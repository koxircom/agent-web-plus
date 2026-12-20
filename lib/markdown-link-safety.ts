/**
 * Shared URL/href/src sanitizer for Markdown anchors and images across
 * `components/MarkdownRenderer.tsx` and `components/FileViewer.tsx`.
 *
 * Strips leading/embedded ASCII control characters before inspecting URI
 * schemes so obfuscated vectors like `\tjavascript:...` or `java\nscript:...`
 * cannot slip past protocol checks.
 */

const SCHEME_RE = /^([a-z][a-z0-9+.-]*):/i;
const SAFE_ANCHOR_SCHEMES = new Set(["http", "https", "mailto", "tel"]);
const SAFE_IMAGE_SCHEMES = new Set(["http", "https", "blob"]);
const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|gif|webp|avif);base64,[a-z0-9+/=\s]+$/i;
const BARE_FILE_LINE_RE = /^[^:\s]+:\d+(?:[:\-]\d+)?$/;
const WINDOWS_DRIVE_PATH_RE = /^[a-z]:[\\/]/i;

function normalizeForSchemeCheck(raw: string): string {
  // Remove ASCII control chars (0x00-0x1f, 0x7f) and surrounding whitespace
  // that browsers strip during URL parsing.
  return raw.replace(/[\u0000-\u001f\u007f]+/g, "").trim();
}

export function isExternalHttpHref(href: string | undefined | null): boolean {
  if (typeof href !== "string") return false;
  const cleaned = normalizeForSchemeCheck(href);
  return /^https?:\/\//i.test(cleaned);
}

export interface SanitizeMarkdownHrefOptions {
  /** Allow `file:` links when an explicit in-app file opener has resolved the path. */
  allowFileScheme?: boolean;
}

/**
 * Returns a safe `href` attribute value or `undefined` when the link uses a
 * dangerous or unresolvable scheme (`javascript:`, `vbscript:`, `data:`, or
 * unapproved `file:`). Relative paths and `#anchors` are preserved.
 */
export function sanitizeMarkdownHref(
  rawHref: string | undefined | null,
  options?: SanitizeMarkdownHrefOptions,
): string | undefined {
  if (typeof rawHref !== "string") return undefined;
  const trimmed = rawHref.trim();
  if (!trimmed) return undefined;

  // Relative paths, fragments, and query links never carry an explicit scheme.
  if (
    trimmed.startsWith("#")
    || trimmed.startsWith("?")
    || trimmed.startsWith("/")
    || trimmed.startsWith("./")
    || trimmed.startsWith("../")
  ) {
    // Disallow protocol-relative `//`? Keep `//host` safe as http(s) relative,
    // no executable scheme possible.
    return trimmed;
  }

  const normalized = normalizeForSchemeCheck(trimmed);
  const match = SCHEME_RE.exec(normalized);
  if (!match) {
    // Plain relative path like `docs/guide.md`
    return trimmed;
  }

  const scheme = match[1]!.toLowerCase();
  if (SAFE_ANCHOR_SCHEMES.has(scheme)) {
    return normalized;
  }
  if (options?.allowFileScheme) {
    if (
      scheme === "file"
      || ((scheme !== "javascript" && scheme !== "vbscript" && scheme !== "data" && scheme !== "blob")
        && (BARE_FILE_LINE_RE.test(normalized) || WINDOWS_DRIVE_PATH_RE.test(normalized)))
    ) {
      return normalized;
    }
  }

  // Block javascript:, vbscript:, data:, blob:, unapproved file:, or unknown schemes.
  return undefined;
}

/**
 * Returns a safe image `src` attribute value or `undefined` for dangerous URI
 * schemes (`javascript:`, `vbscript:`, `data:text/html`, `data:image/svg+xml`).
 */
export function sanitizeMarkdownImageSrc(rawSrc: string | undefined | null): string | undefined {
  if (typeof rawSrc !== "string") return undefined;
  const trimmed = rawSrc.trim();
  if (!trimmed) return undefined;

  if (
    trimmed.startsWith("/")
    || trimmed.startsWith("./")
    || trimmed.startsWith("../")
  ) {
    return trimmed;
  }

  const normalized = normalizeForSchemeCheck(trimmed);
  const match = SCHEME_RE.exec(normalized);
  if (!match) {
    return trimmed;
  }

  const scheme = match[1]!.toLowerCase();
  if (SAFE_IMAGE_SCHEMES.has(scheme)) {
    return normalized;
  }
  if (scheme === "data") {
    return SAFE_DATA_IMAGE_RE.test(normalized) ? normalized : undefined;
  }
  return undefined;
}
