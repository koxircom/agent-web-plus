import { NextRequest, NextResponse } from "next/server";
import {
  getScopedAuthRetryAfterMs,
  recordScopedAuthFailure,
  recordScopedAuthSuccess,
  resolveAuthThrottleScope,
  retryAfterSeconds,
} from "@/lib/auth-throttle";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import {
  isSecureRequest,
  PI_WEB_SESSION_COOKIE,
  PI_WEB_SESSION_MAX_AGE,
  resolveSessionCookieName,
} from "@/lib/web-auth";
import {
  createWebSessionTokenForUser,
  isAnyAuthEnabled,
  isMultiUserConfigured,
  resolveRequestWebUser,
  verifyUserCredentials,
  verifyWebSessionTokenForUser,
} from "@/lib/web-users";

export const dynamic = "force-dynamic";

function tooManyAttempts(retryAfterMs: number): NextResponse {
  return NextResponse.json(
    { error: "Too many failed attempts", retryAfterMs },
    {
      status: 429,
      headers: {
        "Cache-Control": "no-store",
        "Retry-After": String(retryAfterSeconds(retryAfterMs)),
      },
    },
  );
}

function clearSessionCookie(response: NextResponse, request: NextRequest): void {
  const scopedName = resolveSessionCookieName(request);
  const secure = isSecureRequest(request);
  response.cookies.set({
    name: scopedName,
    value: "",
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
    maxAge: 0,
  });
  if (scopedName !== PI_WEB_SESSION_COOKIE) {
    const legacyVal = request.cookies.get(PI_WEB_SESSION_COOKIE)?.value;
    if (legacyVal && verifyWebSessionTokenForUser(legacyVal, process.env.PI_WEB_PASSWORD)) {
      response.cookies.set({
        name: PI_WEB_SESSION_COOKIE,
        value: "",
        httpOnly: true,
        sameSite: "lax",
        secure,
        path: "/",
        maxAge: 0,
      });
    }
  }
}

export async function GET(request: NextRequest) {
  if (!isApiRequestAllowed(request)) {
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  }

  const password = process.env.PI_WEB_PASSWORD;
  const enabled = isAnyAuthEnabled(password);
  const multiUserEnabled = isMultiUserConfigured();
  const user = enabled ? resolveRequestWebUser(request, password) : null;
  const authenticated = !enabled || Boolean(user);
  return NextResponse.json(
    {
      enabled,
      authenticated,
      multiUserEnabled,
      user: user
        ? {
            id: user.id,
            username: user.username,
            displayName: user.displayName,
            role: user.role,
            allowedRoots: user.allowedRoots,
            defaultCwd: user.defaultCwd,
            isLegacyAdmin: Boolean(user.isLegacyAdmin),
          }
        : null,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(request: NextRequest) {
  if (!isApiRequestAllowed(request)) {
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  }
  if (!hasJsonContentType(request)) {
    return NextResponse.json({ error: "Content-Type must be application/json" }, { status: 415 });
  }

  const password = process.env.PI_WEB_PASSWORD;
  if (!isAnyAuthEnabled(password)) {
    return NextResponse.json({ error: "Password authentication is disabled" }, { status: 404 });
  }

  const body = await request.json().catch(() => null) as { username?: unknown; password?: unknown } | null;
  const username = typeof body?.username === "string" ? body.username : undefined;
  const suppliedPassword = typeof body?.password === "string" ? body.password : "";
  const multiUserEnabled = isMultiUserConfigured();
  const throttleScope = resolveAuthThrottleScope(request, username, multiUserEnabled);

  const retryAfterMs = getScopedAuthRetryAfterMs(throttleScope);
  if (retryAfterMs > 0) {
    return tooManyAttempts(retryAfterMs);
  }

  const matchedUser = suppliedPassword ? verifyUserCredentials(username, suppliedPassword, password) : null;
  if (!matchedUser) {
    const delayMs = recordScopedAuthFailure(throttleScope);
    console.warn(`[web-auth] Password authentication failed (${throttleScope.accountKey}); next attempt blocked for ${delayMs}ms`);
    return NextResponse.json(
      { error: username?.trim() ? "Invalid credentials" : "Invalid password", retryAfterMs: delayMs },
      { status: 401, headers: { "Retry-After": String(retryAfterSeconds(delayMs)) } },
    );
  }

  recordScopedAuthSuccess(throttleScope);
  const response = NextResponse.json({
    ok: true,
    user: {
      id: matchedUser.id,
      username: matchedUser.username,
      displayName: matchedUser.displayName,
      role: matchedUser.role,
    },
  });
  response.cookies.set({
    name: resolveSessionCookieName(request),
    value: createWebSessionTokenForUser(matchedUser, password),
    httpOnly: true,
    sameSite: "lax",
    secure: isSecureRequest(request),
    path: "/",
    maxAge: PI_WEB_SESSION_MAX_AGE,
  });
  return response;
}

export async function DELETE(request: NextRequest) {
  if (!isApiRequestAllowed(request)) {
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  }

  const response = NextResponse.json({ ok: true });
  clearSessionCookie(response, request);
  return response;
}
