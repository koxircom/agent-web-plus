import { NextResponse } from "next/server";
import {
  getFeishuNotificationSummary,
  saveFeishuNotificationConfig,
  sendFeishuTestNotification,
} from "@/lib/feishu-webhook-notifier";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import {
  isValidBasicAuthorization,
  isValidWebSessionToken,
  isWebPasswordEnabled,
  PI_WEB_SESSION_COOKIE,
} from "@/lib/web-auth";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };

function readCookieValue(cookieHeader: string | null, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) {
      return part.slice(eq + 1).trim();
    }
  }
  return undefined;
}

function isRequestAuthenticated(req: Request): boolean {
  const password = process.env.PI_WEB_PASSWORD;
  if (!isWebPasswordEnabled(password)) return true;
  const cookieToken = readCookieValue(req.headers.get("cookie"), PI_WEB_SESSION_COOKIE);
  if (isValidWebSessionToken(cookieToken, password)) return true;
  const authorization = req.headers.get("authorization");
  if (authorization && /^Basic\s/i.test(authorization)) {
    return isValidBasicAuthorization(authorization, password);
  }
  return false;
}

function unauthorizedResponse(): NextResponse {
  return NextResponse.json(
    { error: "需要身份验证" },
    { status: 401, headers: { ...NO_STORE, "WWW-Authenticate": 'Basic realm="Pi Web", charset="UTF-8"' } },
  );
}

export async function GET(req: Request): Promise<NextResponse> {
  if (!isApiRequestAllowed(req)) {
    return NextResponse.json({ error: "请求来源不受信任" }, { status: 403, headers: NO_STORE });
  }
  if (!isRequestAuthenticated(req)) {
    return unauthorizedResponse();
  }
  try {
    return NextResponse.json(getFeishuNotificationSummary(), { headers: NO_STORE });
  } catch {
    return NextResponse.json({ error: "读取飞书通知配置失败" }, { status: 500, headers: NO_STORE });
  }
}

export async function POST(req: Request): Promise<NextResponse> {
  if (!isApiRequestAllowed(req)) {
    return NextResponse.json({ error: "请求来源不受信任" }, { status: 403, headers: NO_STORE });
  }
  if (!isRequestAuthenticated(req)) {
    return unauthorizedResponse();
  }
  if (!hasJsonContentType(req)) {
    return NextResponse.json({ error: "请使用 JSON 格式请求" }, { status: 415, headers: NO_STORE });
  }

  let body: Record<string, unknown>;
  try {
    const parsed = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return NextResponse.json({ error: "请求体必须为 JSON 对象" }, { status: 400, headers: NO_STORE });
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "请求体不是有效的 JSON" }, { status: 400, headers: NO_STORE });
  }

  const action = typeof body.action === "string" ? body.action.trim() : "save";

  try {
    if (action === "test") {
      const outcome = await sendFeishuTestNotification();
      const summary = getFeishuNotificationSummary();
      return NextResponse.json(
        { ok: outcome.ok, outcome, summary },
        { status: outcome.ok ? 200 : 502, headers: NO_STORE },
      );
    }

    if (action === "save") {
      const eventsObj =
        body.events && typeof body.events === "object" && !Array.isArray(body.events)
          ? (body.events as Record<string, unknown>)
          : undefined;
      const summary = saveFeishuNotificationConfig({
        enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
        deliveryMode:
          body.deliveryMode === "webhook" || body.deliveryMode === "app" ? body.deliveryMode : undefined,
        webhookUrl: typeof body.webhookUrl === "string" ? body.webhookUrl : undefined,
        secret: typeof body.secret === "string" ? body.secret : undefined,
        clearSecret: body.clearSecret === true,
        appId: typeof body.appId === "string" ? body.appId : undefined,
        appSecret: typeof body.appSecret === "string" ? body.appSecret : undefined,
        clearAppSecret: body.clearAppSecret === true,
        receiveIdType:
          body.receiveIdType === "chat_id" ||
          body.receiveIdType === "open_id" ||
          body.receiveIdType === "user_id" ||
          body.receiveIdType === "union_id" ||
          body.receiveIdType === "email"
            ? body.receiveIdType
            : undefined,
        receiveId: typeof body.receiveId === "string" ? body.receiveId : undefined,
        callbackVerificationToken:
          typeof body.callbackVerificationToken === "string" ? body.callbackVerificationToken : undefined,
        clearCallbackToken: body.clearCallbackToken === true,
        callbackEncryptKey:
          typeof body.callbackEncryptKey === "string" ? body.callbackEncryptKey : undefined,
        clearCallbackEncryptKey: body.clearCallbackEncryptKey === true,
        messageFormat:
          body.messageFormat === "text" || body.messageFormat === "interactive" ? body.messageFormat : undefined,
        baseUrl: typeof body.baseUrl === "string" ? body.baseUrl : undefined,
        ...(eventsObj
          ? {
              events: {
                ...(typeof eventsObj.durableCompleted === "boolean" ? { durableCompleted: eventsObj.durableCompleted } : {}),
                ...(typeof eventsObj.durableFailed === "boolean" ? { durableFailed: eventsObj.durableFailed } : {}),
                ...(typeof eventsObj.swarmCompleted === "boolean" ? { swarmCompleted: eventsObj.swarmCompleted } : {}),
                ...(typeof eventsObj.swarmFailed === "boolean" ? { swarmFailed: eventsObj.swarmFailed } : {}),
                ...(typeof eventsObj.swarmDecisionNeeded === "boolean" ? { swarmDecisionNeeded: eventsObj.swarmDecisionNeeded } : {}),
                ...(typeof eventsObj.codexAttention === "boolean" ? { codexAttention: eventsObj.codexAttention } : {}),
                ...(typeof eventsObj.askUserPending === "boolean" ? { askUserPending: eventsObj.askUserPending } : {}),
              },
            }
          : {}),
      });
      return NextResponse.json({ ok: true, summary }, { headers: NO_STORE });
    }

    return NextResponse.json({ error: `不支持的操作类型：${action}` }, { status: 400, headers: NO_STORE });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "操作飞书通知配置失败" },
      { status: 400, headers: NO_STORE },
    );
  }
}
