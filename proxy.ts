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
import { pageFramingHeaders } from "@/lib/frame-ancestors";
import {
  PI_WEB_SESSION_COOKIE,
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
  isAnyAuthEnabled,
  resolveEffectiveUserPermissionsForUser,
  type ResolvedWebUser,
  verifyAnyBasicAuthorization,
  verifyWebSessionTokenForUser,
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

  let resolvedUser: ResolvedWebUser | null = verifyWebSessionTokenForUser(
    request.cookies.get(PI_WEB_SESSION_COOKIE)?.value,
    password,
  );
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
      ? NextResponse.redirect(new URL("/", request.url))
      : NextResponse.next();
  }
  if (request.nextUrl.pathname === "/api/web-auth") return NextResponse.next();
  if (request.nextUrl.pathname === "/api/health" && request.method === "GET") return NextResponse.next();
  if (request.nextUrl.pathname === "/api/notifications/feishu/callback" && request.method === "POST") {
    return NextResponse.next();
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
      headers: {
        "Cache-Control": "no-store",
        "WWW-Authenticate": 'Basic realm="Pi Web", charset="UTF-8"',
      },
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

  return NextResponse.next();
}

export function proxy(request: NextRequest) {
  const response = handleProxy(request);
  if (response.status === 401 || response.status === 403 || response.status === 429) {
    const cookie = request.cookies.get(PI_WEB_SESSION_COOKIE)?.value;
    // Verify the original signature at an earlier clock only to classify an
    // already rejected cookie. This never grants access or changes throttling.
    const expired = response.status === 401
      && cookie
      && Boolean(verifyWebSessionTokenForUser(cookie, process.env.PI_WEB_PASSWORD, 0));
    logConnectionRequestFailure(request, response.status, expired ? "authentication_expired" : undefined);
  }
  if (!isApiPath(request.nextUrl.pathname)) {
    for (const [key, value] of pageFramingHeaders()) response.headers.set(key, value);
  }
  return response;
}

export const config = { matcher: ["/", "/login", "/api/:path*"] };
