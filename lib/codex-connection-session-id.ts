export const LEGACY_CONNECTION_ID = "legacy";
export const NATIVE_CODEX_CONNECTION_ID = "native";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NATIVE_THREAD_ID_PATTERN = /^[0-9A-Za-z][0-9A-Za-z._-]{3,127}$/;
const CONNECTION_ID_PATTERN = /^cc_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type CodexSessionIdFormat = "legacy" | "connection" | "native";

export interface DecodedCodexSessionId {
  kind: "codex";
  format: CodexSessionIdFormat;
  connectionId: string;
  threadId: string;
}

export type SessionIdClassification =
  | DecodedCodexSessionId
  | { kind: "pi"; sessionId: string }
  | { kind: "invalid-codex"; sessionId: string }
  | { kind: "invalid"; value: unknown };

export class CodexSessionIdError extends Error {
  readonly code: "INVALID_SESSION_ID" | "CONNECTION_SOURCE_MISSING";
  readonly status: number;

  constructor(code: "INVALID_SESSION_ID" | "CONNECTION_SOURCE_MISSING", message: string) {
    super(message);
    this.name = "CodexSessionIdError";
    this.code = code;
    this.status = code === "CONNECTION_SOURCE_MISSING" ? 409 : 400;
  }
}

function invalidSessionId(): never {
  throw new CodexSessionIdError("INVALID_SESSION_ID", "Codex 会话标识格式不正确");
}

/** Compatibility-only encoder for the existing codex:<thread UUID> identity. */
export function encodeLegacyCodexSessionId(threadId: string): string {
  if (typeof threadId !== "string" || !UUID_PATTERN.test(threadId)) invalidSessionId();
  return "codex:" + threadId;
}

/** Native built-in Codex session ID (no HTTP bridge connection). */
export function encodeNativeCodexSessionId(threadId: string): string {
  if (typeof threadId !== "string" || !NATIVE_THREAD_ID_PATTERN.test(threadId)) invalidSessionId();
  return `codex:${NATIVE_CODEX_CONNECTION_ID}:${threadId}`;
}

export function isNativeCodexSessionId(value: unknown): value is string {
  if (typeof value !== "string" || !value.startsWith(`codex:${NATIVE_CODEX_CONNECTION_ID}:`)) return false;
  const threadId = value.slice(`codex:${NATIVE_CODEX_CONNECTION_ID}:`.length);
  return NATIVE_THREAD_ID_PATTERN.test(threadId);
}

/** New session IDs always carry their immutable cc_<uuid> source. */
export function encodeCodexSessionId(connectionId: string, threadId: string): string {
  if (
    typeof connectionId !== "string"
    || !CONNECTION_ID_PATTERN.test(connectionId)
    || typeof threadId !== "string"
    || !UUID_PATTERN.test(threadId)
  ) {
    invalidSessionId();
  }
  return "codex:" + connectionId + ":" + threadId;
}

export function decodeCodexSessionId(sessionId: string): DecodedCodexSessionId {
  if (typeof sessionId !== "string") invalidSessionId();

  const parts = sessionId.split(":");
  if (parts[0] !== "codex") invalidSessionId();

  if (parts.length === 2 && UUID_PATTERN.test(parts[1])) {
    return {
      kind: "codex",
      format: "legacy",
      connectionId: LEGACY_CONNECTION_ID,
      threadId: parts[1],
    };
  }

  if (
    parts.length === 3
    && parts[1] === NATIVE_CODEX_CONNECTION_ID
    && NATIVE_THREAD_ID_PATTERN.test(parts[2])
  ) {
    return {
      kind: "codex",
      format: "native",
      connectionId: NATIVE_CODEX_CONNECTION_ID,
      threadId: parts[2],
    };
  }

  if (
    parts.length === 3
    && CONNECTION_ID_PATTERN.test(parts[1])
    && UUID_PATTERN.test(parts[2])
  ) {
    return {
      kind: "codex",
      format: "connection",
      connectionId: parts[1],
      threadId: parts[2],
    };
  }

  invalidSessionId();
}

/**
 * Reserve the codex: namespace. Malformed Codex-looking IDs stay invalid rather
 * than falling through to Pi session handling.
 */
export function classifySessionId(value: unknown): SessionIdClassification {
  if (typeof value !== "string" || value.length === 0) {
    return { kind: "invalid", value };
  }
  if (value === "codex" || value.startsWith("codex:")) {
    try {
      return decodeCodexSessionId(value);
    } catch {
      return { kind: "invalid-codex", sessionId: value };
    }
  }
  return { kind: "pi", sessionId: value };
}

/** Resolve only the source encoded in the session ID; never substitute a selected/default connection. */
export function resolveCodexSessionConnectionId(
  sessionId: string,
  registeredConnectionIds: readonly string[],
): string {
  if (!Array.isArray(registeredConnectionIds)) invalidSessionId();
  const decoded = decodeCodexSessionId(sessionId);
  if (!registeredConnectionIds.includes(decoded.connectionId)) {
    throw new CodexSessionIdError(
      "CONNECTION_SOURCE_MISSING",
      "会话来源连接不存在，不能回退到其他连接",
    );
  }
  return decoded.connectionId;
}
