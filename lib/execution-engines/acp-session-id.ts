export const ACP_SESSION_PREFIX = "acp:";

const ACP_RAW_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/;

export class AcpSessionIdError extends Error {
  readonly code = "INVALID_ACP_SESSION_ID";
  readonly status = 400;

  constructor(message = "Antigravity ACP 会话标识格式不正确") {
    super(message);
    this.name = "AcpSessionIdError";
  }
}

export function isAcpSessionId(sessionId: unknown): sessionId is string {
  return typeof sessionId === "string" && (sessionId === "acp" || sessionId.startsWith(ACP_SESSION_PREFIX));
}

export function encodeAcpSessionId(rawSessionId: string): string {
  if (typeof rawSessionId !== "string" || !ACP_RAW_ID_PATTERN.test(rawSessionId)) {
    throw new AcpSessionIdError();
  }
  return `${ACP_SESSION_PREFIX}${rawSessionId}`;
}

export function decodeAcpSessionId(sessionId: string): string {
  if (typeof sessionId !== "string" || !sessionId.startsWith(ACP_SESSION_PREFIX)) {
    throw new AcpSessionIdError();
  }
  const raw = sessionId.slice(ACP_SESSION_PREFIX.length);
  if (!ACP_RAW_ID_PATTERN.test(raw)) {
    throw new AcpSessionIdError();
  }
  return raw;
}
