/**
 * Human-readable projection of provider error payloads.
 *
 * Upstream gateways frequently wrap structured errors inside nested JSON
 * strings (`502: {"message":"{\"code\":11115,...,\"displayMsg\":{...}}"}`).
 * Rendering that raw blob is unreadable, so extract the provider's own
 * localized headline/tip plus the machine reason for display.
 */
export interface ProviderErrorDisplay {
  /** HTTP status prefix when the payload carried one (e.g. "502"). */
  status?: string;
  /** Localized headline supplied by the provider (e.g. "内容过长，请精简或新建任务"). */
  title?: string;
  /** Localized guidance supplied by the provider. */
  hint?: string;
  /** Machine-readable reason (e.g. "prompt is too long: … tokens > … maximum"). */
  detail?: string;
  /** Provider error code when present. */
  code?: string | number;
  /** True when the raw text was structured JSON that we extracted fields from. */
  structured: boolean;
  /** Original raw error text. */
  raw: string;
}

const STATUS_PREFIX_RE = /^\s*(\d{3})\s*:\s*/;

function tryParseJsonObject(value: string): Record<string, unknown> | null {
  const text = value.trim();
  if (!text.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function pickLocalized(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  for (const key of ["zh", "zh-CN", "zh-hans", "zh-Hans", "zh-hant", "zh-Hant", "en"]) {
    const candidate = record[key];
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  }
  for (const candidate of Object.values(record)) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  }
  return undefined;
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function asCode(value: unknown): string | number | undefined {
  return typeof value === "string" && value.trim() ? value.trim()
    : (typeof value === "number" && Number.isFinite(value) ? value : undefined);
}

/** Unwrap nested JSON-string payloads (gateway → upstream → error object). */
function unwrapPayload(raw: string): Record<string, unknown> | null {
  let current = tryParseJsonObject(raw);
  for (let depth = 0; current && depth < 4; depth += 1) {
    const nestedMessage = current.message;
    const nested = typeof nestedMessage === "string" ? tryParseJsonObject(nestedMessage) : null;
    if (!nested) break;
    current = nested;
  }
  return current;
}

export function formatProviderError(rawInput: string): ProviderErrorDisplay {
  const raw = typeof rawInput === "string" ? rawInput : String(rawInput ?? "");
  const statusMatch = raw.match(STATUS_PREFIX_RE);
  const status = statusMatch ? statusMatch[1] : undefined;
  const body = statusMatch ? raw.slice(statusMatch[0].length) : raw;
  const payload = unwrapPayload(body);
  if (!payload) {
    return { ...(status ? { status } : {}), structured: false, raw };
  }

  const displayMsg = pickLocalized(payload.displayMsg);
  const displayTips = pickLocalized(payload.displayTips);
  const extError = payload.extError && typeof payload.extError === "object" && !Array.isArray(payload.extError)
    ? payload.extError as Record<string, unknown>
    : null;
  const detail = asNonEmptyString(payload.msg)
    ?? asNonEmptyString(payload.message)
    ?? asNonEmptyString(payload.error)
    ?? (extError ? asNonEmptyString(extError.message) : undefined)
    ?? asNonEmptyString(payload.type);
  const code = asCode(payload.code) ?? (extError ? asCode(extError.code) : undefined);

  if (!displayMsg && !displayTips && !detail) {
    return { ...(status ? { status } : {}), structured: false, raw };
  }
  return {
    ...(status ? { status } : {}),
    ...(displayMsg ? { title: displayMsg } : {}),
    ...(displayTips ? { hint: displayTips } : {}),
    ...(detail ? { detail } : {}),
    ...(code !== undefined ? { code } : {}),
    structured: true,
    raw,
  };
}

/** Single-line readable summary used where only one string fits (titles, logs). */
export function formatProviderErrorSummary(rawInput: string): string {
  const formatted = formatProviderError(rawInput);
  if (!formatted.structured) return rawInput;
  const parts = [formatted.title ?? formatted.detail, formatted.hint, formatted.detail && formatted.title ? formatted.detail : undefined]
    .filter((part): part is string => Boolean(part && part.trim()));
  const unique = parts.filter((part, index) => parts.indexOf(part) === index);
  return unique.join(" · ") || rawInput;
}
