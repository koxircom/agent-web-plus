import { NextResponse, type NextRequest } from "next/server";
import { logConnectionRequestFailure } from "@/lib/connection-diagnostics-server";
import {
  getAuthRetryAfterMs,
  recordAuthFailure,
  retryAfterSeconds,
} from "@/lib/auth-throttle";
import {
  isApiRequestAllowed,
  isApiRequestHostAllowed,
} from "@/lib/request-security";
import { pageFramingHeaders, sameHostFrameAncestorSources } from "@/lib/frame-ancestors";
import {
  buildUnauthorizedHeaders,
  extractSessionTokenExpirySeconds,
  isSecureRequest,
  PI_WEB_SESSION_MAX_AGE,
} from "@/lib/web-auth";
import {
  extractScopedSessionIdFromApiPath,
  extractScopedTerminalIdFromApiPath,
  isMemberAllowedApiRoute,
} from "@/lib/web-route-policy";
import {
  getSessionOwner,
  getTerminalOwner,
} from "@/lib/web-session-owners";
import {
  hasExpiredSessionCookie,
  isAnyAuthEnabled,
  type ResolvedSessionCookieUser,
  resolveEffectiveUserPermissionsForUser,
  resolveSessionCookieUser,
  type ResolvedWebUser,
  verifyAnyBasicAuthorization,
} from "@/lib/web-users";

function tooManyAttempts(retryAfterMs: number): NextResponse {
  return new NextResponse("Too many failed attempts", {
    status: 429,
    headers: {
      "Cache-Control": "no-store",
      "Retry-After": String(retryAfterSeconds(retryAfterMs)),
    },
  });
}

function isApiPath(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/");
}

function attachMigratedSessionCookie(
  response: NextResponse,
  request: NextRequest,
  cookieMatch: ResolvedSessionCookieUser | null,
): NextResponse {
  if (!cookieMatch?.fromLegacyFallback || request.nextUrl.pathname === "/api/web-auth") {
    return response;
  }
  const expiresAtSec = extractSessionTokenExpirySeconds(cookieMatch.token);
  const remaining = expiresAtSec !== null
    ? expiresAtSec - Math.floor(Date.now() / 1000)
    : PI_WEB_SESSION_MAX_AGE;
  const maxAge = Math.max(1, Math.min(PI_WEB_SESSION_MAX_AGE, remaining));
  response.cookies.set({
    name: cookieMatch.primaryCookieName,
    value: cookieMatch.token,
    httpOnly: true,
    sameSite: "lax",
    secure: isSecureRequest(request),
    path: "/",
    maxAge,
  });
  return response;
}

function handleProxy(request: NextRequest) {
  const isApiRequest = isApiPath(request.nextUrl.pathname);
  const isTrustedRequest = isApiRequest
    ? isApiRequestAllowed(request)
    : isApiRequestHostAllowed(request);

  if (!isTrustedRequest) {
    if (!isApiRequest) {
      return new NextResponse("Untrusted request", { status: 403 });
    }
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  }

  const password = process.env.PI_WEB_PASSWORD;
  if (!isAnyAuthEnabled(password)) {
    if (request.nextUrl.pathname === "/login") {
      return NextResponse.redirect(new URL("/", request.url));
    }
    return NextResponse.next();
  }

  const cookieMatch = resolveSessionCookieUser(request, password);
  let resolvedUser: ResolvedWebUser | null = cookieMatch?.user ?? null;
  const authorization = isApiRequest ? request.headers.get("authorization") : null;
  if (!resolvedUser && authorization && /^Basic\s/i.test(authorization)) {
    // Every Basic header is a password guess, so it shares the login form's
    // throttle; otherwise any API path (or GET /api/web-auth) answers guesses
    // at full speed. While blocked even the right password is refused, or the
    // answer would leak. A success does not reset the counter: Basic clients
    // authenticate on every request, and each reset would hand an interleaved
    // guesser a fresh short block.
    const retryAfterMs = getAuthRetryAfterMs();
    if (retryAfterMs > 0) return tooManyAttempts(retryAfterMs);
    resolvedUser = verifyAnyBasicAuthorization(authorization, password);
    if (!resolvedUser) recordAuthFailure();
  }
  const authenticated = Boolean(resolvedUser);
  if (request.nextUrl.pathname === "/login") {
    return authenticated
      ? attachMigratedSessionCookie(NextResponse.redirect(new URL("/", request.url)), request, cookieMatch)
      : NextResponse.next();
  }
  if (request.nextUrl.pathname === "/api/web-auth") return NextResponse.next();
  if (request.nextUrl.pathname === "/api/health" && request.method === "GET") {
    return authenticated
      ? attachMigratedSessionCookie(NextResponse.next(), request, cookieMatch)
      : NextResponse.next();
  }
  if (request.nextUrl.pathname === "/api/notifications/feishu/callback" && request.method === "POST") {
    return NextResponse.next();
  }
  const method = request.method.toUpperCase();
  const isReadOnlySharePage =
    (method === "GET" || method === "HEAD")
    && request.nextUrl.pathname.startsWith("/share/")
    && request.nextUrl.pathname.length > "/share/".length;
  if (isReadOnlySharePage) {
    return authenticated
      ? attachMigratedSessionCookie(NextResponse.next(), request, cookieMatch)
      : NextResponse.next();
  }
  const isReadOnlyShareApi =
    (method === "GET" || method === "HEAD")
    && request.nextUrl.pathname.startsWith("/api/share/")
    && request.nextUrl.pathname.length > "/api/share/".length;
  if (isReadOnlyShareApi) {
    return authenticated
      ? attachMigratedSessionCookie(NextResponse.next(), request, cookieMatch)
      : NextResponse.next();
  }

  if (!authenticated) {
    if (!isApiRequest) {
      const loginUrl = new URL("/login", request.url);
      if (request.nextUrl.search) {
        loginUrl.searchParams.set("next", `${request.nextUrl.pathname}${request.nextUrl.search}`);
      }
      return NextResponse.redirect(loginUrl);
    }
    return new NextResponse("Authentication required", {
      status: 401,
      headers: buildUnauthorizedHeaders(request, { "Cache-Control": "no-store" }),
    });
  }

  if (isApiRequest && resolvedUser && resolvedUser.role === "member") {
    const { pathname } = request.nextUrl;
    if (!isMemberAllowedApiRoute(pathname, request.method)) {
      return NextResponse.json(
        { error: "仅管理员可访问此接口" },
        { status: 403, headers: { "Cache-Control": "private, no-store" } },
      );
    }
    const { permissions } = resolveEffectiveUserPermissionsForUser(resolvedUser);
    if ((pathname === "/api/terminal" || pathname.startsWith("/api/terminal/")) && !permissions.allowTerminal) {
      return NextResponse.json(
        { error: "当前账号未开通终端访问权限" },
        { status: 403, headers: { "Cache-Control": "private, no-store" } },
      );
    }
    if ((pathname.startsWith("/api/git/") || pathname === "/api/worktrees") && !permissions.allowGit) {
      return NextResponse.json(
        { error: "当前账号未开通 Git 版本操作权限" },
        { status: 403, headers: { "Cache-Control": "private, no-store" } },
      );
    }
    if (pathname.startsWith("/api/files/") && request.method.toUpperCase() === "POST" && !permissions.allowFileWrite) {
      return NextResponse.json(
        { error: "当前账号仅有文件只读权限" },
        { status: 403, headers: { "Cache-Control": "private, no-store" } },
      );
    }
    if (pathname === "/api/skills" && !permissions.allowSkillsView) {
      return NextResponse.json(
        { error: "当前账号未开通技能目录查看权限" },
        { status: 403, headers: { "Cache-Control": "private, no-store" } },
      );
    }
    const scopedSessionId = extractScopedSessionIdFromApiPath(pathname);
    if (scopedSessionId) {
      const owner = getSessionOwner(scopedSessionId);
      if (owner && owner !== resolvedUser.username) {
        return NextResponse.json(
          { error: "Access denied" },
          { status: 403, headers: { "Cache-Control": "private, no-store" } },
        );
      }
    }
    const scopedTerminalId = extractScopedTerminalIdFromApiPath(pathname);
    if (scopedTerminalId) {
      const owner = getTerminalOwner(scopedTerminalId);
      if (owner && owner !== resolvedUser.username) {
        return NextResponse.json(
          { error: "Access denied" },
          { status: 403, headers: { "Cache-Control": "private, no-store" } },
        );
      }
    }
  }

  return attachMigratedSessionCookie(NextResponse.next(), request, cookieMatch);
}

export function proxy(request: NextRequest) {
  const response = handleProxy(request);
  if (response.status === 401 || response.status === 403 || response.status === 429) {
    // Verify the original signature at an earlier clock only to classify an
    // already rejected cookie. This never grants access or changes throttling.
    const expired = response.status === 401
      && hasExpiredSessionCookie(request, process.env.PI_WEB_PASSWORD);
    logConnectionRequestFailure(request, response.status, expired ? "authentication_expired" : undefined);
  }
  if (!isApiPath(request.nextUrl.pathname)) {
    const framingHost = request.headers.get("host") ?? request.nextUrl.host;
    for (const [key, value] of pageFramingHeaders(undefined, sameHostFrameAncestorSources(framingHost))) {
      response.headers.set(key, value);
    }
    response.headers.set("Cache-Control", "private, no-cache, no-store, max-age=0, must-revalidate");
  }
  return response;
}

export const config = { matcher: ["/", "/login", "/share/:path*", "/api/:path*"] };
