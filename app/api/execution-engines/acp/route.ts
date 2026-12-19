import {
  invalidateAcpSessionListCache,
  logoutAcp,
  probeAcpEnvironment,
  readAcpLocalCliStatus,
  refreshActiveAcpRuntimeSettings,
  resetAcpDiscoveryCaches,
  startAcpOAuthLogin,
  submitAcpOAuthLoginCode,
} from "@/lib/execution-engines/acp-engine";
import { readAcpSettings, saveAcpSettings, toPublicAcpSettings } from "@/lib/execution-engines/acp-settings";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { resolveRequestWebUser } from "@/lib/web-users";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!isApiRequestAllowed(request)) return Response.json({ error: "请求来源不受信任" }, { status: 403 });
  const params = new URL(request.url).searchParams;
  const localOnly = params.get("localOnly") === "1";
  const force = params.get("probe") === "1";
  try {
    if (localOnly) {
      const localStatus = await readAcpLocalCliStatus();
      return Response.json(localStatus, { headers: { "Cache-Control": "no-store" } });
    }
    const [settings, status] = await Promise.all([readAcpSettings(), probeAcpEnvironment(force)]);
    return Response.json(
      { settings: toPublicAcpSettings(settings), status },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Antigravity ACP 状态检测失败" },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export async function PUT(request: Request) {
  if (!isApiRequestAllowed(request)) return Response.json({ error: "请求来源不受信任" }, { status: 403 });
  const webUser = resolveRequestWebUser(request);
  if (webUser?.role === "member") return Response.json({ error: "仅管理员可修改 Antigravity ACP 配置" }, { status: 403 });
  if (!hasJsonContentType(request)) return Response.json({ error: "请使用 JSON 配置" }, { status: 415 });
  try {
    const body = await request.json() as Record<string, unknown>;
    const settings = await saveAcpSettings(body);
    resetAcpDiscoveryCaches();
    invalidateAcpSessionListCache();
    refreshActiveAcpRuntimeSettings(await readAcpSettings());
    const status = await probeAcpEnvironment(true);
    return Response.json({ settings, status }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Antigravity ACP 配置保存失败" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export async function POST(request: Request) {
  if (!isApiRequestAllowed(request)) return Response.json({ error: "请求来源不受信任" }, { status: 403 });
  const webUser = resolveRequestWebUser(request);
  if (webUser?.role === "member") return Response.json({ error: "仅管理员可执行 Antigravity ACP 认证操作" }, { status: 403 });
  if (!hasJsonContentType(request)) return Response.json({ error: "请使用 JSON 请求" }, { status: 415 });
  try {
    const body = await request.json() as { action?: unknown; flowId?: unknown; codeOrUrl?: unknown };
    switch (body.action) {
      case "oauth_start": {
        const flow = await startAcpOAuthLogin();
        return Response.json(flow, { headers: { "Cache-Control": "no-store" } });
      }
      case "oauth_code": {
        const flowId = typeof body.flowId === "string" ? body.flowId : "";
        const codeOrUrl = typeof body.codeOrUrl === "string" ? body.codeOrUrl : "";
        const result = await submitAcpOAuthLoginCode(flowId, codeOrUrl);
        const status = await probeAcpEnvironment(true);
        return Response.json({ ...result, status }, {
          status: result.ok ? 200 : 400,
          headers: { "Cache-Control": "no-store" },
        });
      }
      case "logout": {
        await logoutAcp();
        const status = await probeAcpEnvironment(true);
        return Response.json({ ok: true, status }, { headers: { "Cache-Control": "no-store" } });
      }
      case "probe": {
        const status = await probeAcpEnvironment(true);
        return Response.json({ ok: true, status }, { headers: { "Cache-Control": "no-store" } });
      }
      default:
        return Response.json({ error: "不支持的 ACP 操作" }, { status: 400, headers: { "Cache-Control": "no-store" } });
    }
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Antigravity ACP 操作失败" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }
}
