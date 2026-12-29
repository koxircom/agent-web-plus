import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const PI_WEB_AUTH_USERNAME = "pi";
export const PI_WEB_SESSION_COOKIE = "pi_web_session";
export const PI_WEB_SESSION_MAX_AGE = 60 * 60 * 24 * 30;
export const PI_WEB_BASIC_AUTH_CHALLENGE = 'Basic realm="Agent Web Plus", charset="UTF-8"';

export type HeadersLike = {
  get(name: string): string | null | undefined;
};

export interface RequestCookieContext {
  headers?: HeadersLike | null;
  url?: string | null;
}

function firstCommaToken(value: string | null | undefined): string {
  if (!value) return "";
  return value.split(",", 1)[0]?.trim() ?? "";
}

function isValidPortNumber(raw: string, secure: boolean): string {
  if (!/^\d{1,5}$/.test(raw)) return "";
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 1 || num > 65535) return "";
  if ((!secure && num === 80) || (secure && num === 443)) return "";
  return String(num);
}

export function isSecureRequest(
  requestOrInput: Request | RequestCookieContext,
): boolean {
  const forwardedProto = firstCommaToken(requestOrInput.headers?.get("x-forwarded-proto")).toLowerCase();
  if (forwardedProto === "https") return true;
  const rawUrl = requestOrInput.url;
  if (!rawUrl) return false;
  try {
    return new URL(rawUrl).protocol === "https:";
  } catch {
    return false;
  }
}

export function parseExplicitPort(
  authority: string | null | undefined,
  secure: boolean,
): string {
  const token = firstCommaToken(authority);
  if (!token || /[\s/@\\]/.test(token)) return "";
  try {
    const parsed = new URL(`${secure ? "https" : "http"}://${token}`);
    if (parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) {
      return "";
    }
    return parsed.port ? isValidPortNumber(parsed.port, secure) : "";
  } catch {
    return "";
  }
}

export function resolveRequestPort(
  input: Request | RequestCookieContext,
  secure: boolean,
): string {
  const forwardedHostPort = parseExplicitPort(input.headers?.get("x-forwarded-host"), secure);
  if (forwardedHostPort) return forwardedHostPort;

  const hostPort = parseExplicitPort(input.headers?.get("host"), secure);
  if (hostPort) return hostPort;

  const forwardedPort = isValidPortNumber(firstCommaToken(input.headers?.get("x-forwarded-port")), secure);
  if (forwardedPort) return forwardedPort;

  const rawUrl = input.url;
  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.port) {
        return isValidPortNumber(parsed.port, secure);
      }
    } catch {
      // Ignore malformed URLs and keep empty port.
    }
  }
  return "";
}

function formatScopedCookieName(port: string, secure: boolean): string {
  if (port) {
    return secure ? `${PI_WEB_SESSION_COOKIE}_s${port}` : `${PI_WEB_SESSION_COOKIE}_${port}`;
  }
  return secure ? `${PI_WEB_SESSION_COOKIE}_s` : PI_WEB_SESSION_COOKIE;
}

export function resolveSessionCookieName(
  input?: Request | RequestCookieContext | null,
  configuredName = process.env.PI_WEB_SESSION_COOKIE_NAME,
): string {
  const override = configuredName?.trim();
  if (override && /^[A-Za-z0-9_-]{1,64}$/.test(override)) {
    return override;
  }
  if (!input) {
    return PI_WEB_SESSION_COOKIE;
  }
  const secure = isSecureRequest(input);
  const port = resolveRequestPort(input, secure);
  return formatScopedCookieName(port, secure);
}

export function getSessionCookieCandidates(
  input?: Request | RequestCookieContext | null,
  options?: { includeSecureVariant?: boolean; configuredName?: string },
): string[] {
  const primary = resolveSessionCookieName(input, options?.configuredName);
  const candidates = [primary];
  const hasValidOverride = Boolean(
    options?.configuredName === undefined
      ? process.env.PI_WEB_SESSION_COOKIE_NAME?.trim().match(/^[A-Za-z0-9_-]{1,64}$/)
      : options.configuredName?.trim().match(/^[A-Za-z0-9_-]{1,64}$/),
  );
  if (!hasValidOverride && options?.includeSecureVariant && input && !isSecureRequest(input)) {
    const securePort = resolveRequestPort(input, true);
    const secureVariant = formatScopedCookieName(securePort, true);
    if (!candidates.includes(secureVariant)) {
      candidates.push(secureVariant);
    }
  }
  if (!candidates.includes(PI_WEB_SESSION_COOKIE)) {
    candidates.push(PI_WEB_SESSION_COOKIE);
  }
  return candidates;
}

export function extractSessionTokenExpirySeconds(token: string | undefined): number | null {
  if (!token) return null;
  const match = /^(?:v1|v2\.[A-Za-z0-9_-]+)\.(\d+)\.[a-f0-9]{32}\.[a-f0-9]{64}$/.exec(token);
  if (!match) return null;
  const expiresAt = Number(match[1]);
  return Number.isSafeInteger(expiresAt) && expiresAt > 0 ? expiresAt : null;
}

export function shouldSendBasicAuthChallenge(request: Request): boolean {
  const headers = request.headers;
  if (
    headers.get("sec-fetch-mode")
    || headers.get("sec-fetch-site")
    || headers.get("sec-fetch-dest")
    || headers.get("origin")
    || headers.get("referer")
  ) {
    return false;
  }
  const accept = (headers.get("accept") ?? "").toLowerCase();
  if (accept.includes("text/event-stream")) {
    return false;
  }
  const userAgent = (headers.get("user-agent") ?? "").toLowerCase();
  if (userAgent.includes("mozilla/")) {
    return false;
  }
  return true;
}

export function buildUnauthorizedHeaders(
  request: Request,
  baseHeaders: Record<string, string> = { "Cache-Control": "no-store" },
): Record<string, string> {
  if (shouldSendBasicAuthChallenge(request)) {
    return {
      ...baseHeaders,
      "WWW-Authenticate": PI_WEB_BASIC_AUTH_CHALLENGE,
    };
  }
  return { ...baseHeaders };
}

function hashSecret(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function secretsEqual(actual: string, expected: string): boolean {
  return timingSafeEqual(hashSecret(actual), hashSecret(expected));
}

export function isWebPasswordEnabled(
  password: string | undefined = process.env.PI_WEB_PASSWORD,
): password is string {
  return typeof password === "string" && password.length > 0;
}

export function isValidWebPassword(
  suppliedPassword: string,
  password = process.env.PI_WEB_PASSWORD,
): boolean {
  return isWebPasswordEnabled(password) && secretsEqual(suppliedPassword, password);
}

export function isValidBasicAuthorization(
  authorization: string | null,
  password = process.env.PI_WEB_PASSWORD,
): boolean {
  if (!isWebPasswordEnabled(password) || !authorization) return false;

  const match = /^Basic\s+(\S+)$/i.exec(authorization);
  if (!match) return false;

  let credentials: string;
  try {
    const decoded = Buffer.from(match[1], "base64");
    if (decoded.toString("base64") !== match[1]) return false;
    credentials = new TextDecoder("utf-8", { fatal: true }).decode(decoded);
  } catch {
    return false;
  }

  const separator = credentials.indexOf(":");
  if (separator === -1) return false;

  const username = credentials.slice(0, separator);
  const suppliedPassword = credentials.slice(separator + 1);
  const usernameMatches = secretsEqual(username, PI_WEB_AUTH_USERNAME);
  const passwordMatches = isValidWebPassword(suppliedPassword, password);
  return usernameMatches && passwordMatches;
}

function sessionSignature(payload: string, password: string): string {
  return createHmac("sha256", password).update(`pi-web-session:${payload}`, "utf8").digest("hex");
}

export function createWebSessionToken(
  password: string,
  now = Date.now(),
  nonce = randomBytes(16).toString("hex"),
): string {
  const payload = `v1.${Math.floor(now / 1000) + PI_WEB_SESSION_MAX_AGE}.${nonce}`;
  return `${payload}.${sessionSignature(payload, password)}`;
}

export function isValidWebSessionToken(
  token: string | undefined,
  password = process.env.PI_WEB_PASSWORD,
  now = Date.now(),
): boolean {
  if (!token || !isWebPasswordEnabled(password)) return false;

  const match = /^(v1\.(\d+)\.[a-f0-9]{32})\.([a-f0-9]{64})$/.exec(token);
  if (!match) return false;

  const expiresAt = Number(match[2]);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= Math.floor(now / 1000)) return false;
  return secretsEqual(match[3], sessionSignature(match[1], password));
}
