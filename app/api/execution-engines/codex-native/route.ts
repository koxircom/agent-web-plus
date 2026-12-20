import {
  cancelNativeCodexLoginFlow,
  disposeAllNativeCodexRuntimes,
  getNativeCodexLoginFlowStatus,
  invalidateNativeCodexSessionListCache,
  loginNativeCodexWithApiKey,
  logoutNativeCodex,
  probeNativeCodexEnvironment,
  resetNativeCodexDiscoveryCaches,
  startNativeCodexLogin,
} from "@/lib/execution-engines/codex-native-engine";
import {
  readNativeCodexSettings,
  saveNativeCodexSettings,
  toPublicNativeCodexSettings,
} from "@/lib/execution-engines/codex-native-settings";
import { ensureCodexSharedEnvironment } from "@/lib/execution-engines/shared-agent-env";
import { discoverCodexPiSharedCatalog } from "@/lib/execution-engines/codex-pi-shared-models";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { resolveRequestWebUser } from "@/lib/web-users";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!isApiRequestAllowed(request)) return Response.json({ error: "请求来源不受信任" }, { status: 403 });
  const params = new URL(request.url).searchParams;
  const force = params.get("probe") === "1";
  const loginFlowId = params.get("loginFlowId") || undefined;
  try {
    if (loginFlowId) {
      const flow = getNativeCodexLoginFlowStatus(loginFlowId);
      const status = flow?.completed && flow.success ? await probeNativeCodexEnvironment(true) : undefined;
      return Response.json(
        { flow, ...(status ? { status, settings: status.settings } : {}) },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    const [settings, status] = await Promise.all([
      readNativeCodexSettings(),
      probeNativeCodexEnvironment(force),
    ]);
    return Response.json(
      {
        settings: toPublicNativeCodexSettings(settings),
        status,
        loginFlow: getNativeCodexLoginFlowStatus(),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "内置 Codex 状态检测失败" },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export async function PUT(request: Request) {
  if (!isApiRequestAllowed(request)) return Response.json({ error: "请求来源不受信任" }, { status: 403 });
  const webUser = resolveRequestWebUser(request);
  if (webUser?.role === "member") return Response.json({ error: "仅管理员可修改内置 Codex 配置" }, { status: 403 });
  if (!hasJsonContentType(request)) return Response.json({ error: "请使用 JSON 配置" }, { status: 415 });
  try {
    const body = await request.json() as Record<string, unknown>;
    const settings = await saveNativeCodexSettings(body);
    resetNativeCodexDiscoveryCaches();
    invalidateNativeCodexSessionListCache();
    await disposeAllNativeCodexRuntimes();
    const status = await probeNativeCodexEnvironment(true);
    return Response.json({ settings, status }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "内置 Codex 配置保存失败" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export async function POST(request: Request) {
  if (!isApiRequestAllowed(request)) return Response.json({ error: "请求来源不受信任" }, { status: 403 });
  const webUser = resolveRequestWebUser(request);
  if (webUser?.role === "member") return Response.json({ error: "仅管理员可执行内置 Codex 认证操作" }, { status: 403 });
  if (!hasJsonContentType(request)) return Response.json({ error: "请使用 JSON 请求" }, { status: 415 });
  try {
    const body = await request.json() as {
      action?: unknown;
      flowId?: unknown;
      apiKey?: unknown;
      baseUrl?: unknown;
    };
    switch (body.action) {
      case "device_login_start": {
        const flow = await startNativeCodexLogin("device");
        return Response.json({ ok: true, flow }, { headers: { "Cache-Control": "no-store" } });
      }
      case "oauth_start": {
        const flow = await startNativeCodexLogin("oauth");
        return Response.json({ ok: true, flow }, { headers: { "Cache-Control": "no-store" } });
      }
      case "login_cancel": {
        const flowId = typeof body.flowId === "string" ? body.flowId : undefined;
        cancelNativeCodexLoginFlow(flowId);
        return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
      }
      case "api_key_login": {
        const apiKey = typeof body.apiKey === "string" ? body.apiKey : "";
        const baseUrl = typeof body.baseUrl === "string" ? body.baseUrl : undefined;
        const status = await loginNativeCodexWithApiKey(apiKey, baseUrl);
        return Response.json({ ok: true, settings: status.settings, status }, { headers: { "Cache-Control": "no-store" } });
      }
      case "logout": {
        await logoutNativeCodex();
        const status = await probeNativeCodexEnvironment(true);
        return Response.json({ ok: true, settings: status.settings, status }, { headers: { "Cache-Control": "no-store" } });
      }
      case "sync_shared_env": {
        const settings = await readNativeCodexSettings();
        const piCatalog = settings.sharePiModels !== false
          ? await discoverCodexPiSharedCatalog().catch(() => null)
          : null;
        const sharedEnv = await ensureCodexSharedEnvironment({
          codexHomeDir: settings.homeDir,
          baseUrl: settings.baseUrl,
          permissionPolicy: settings.permissionPolicy,
          defaultModel: settings.defaultModel,
          defaultReasoningEffort: settings.defaultReasoningEffort,
          piModelProviders: piCatalog?.providers ?? [],
        });
        resetNativeCodexDiscoveryCaches();
        const status = await probeNativeCodexEnvironment(true);
        return Response.json({ ok: true, sharedEnv, settings: status.settings, status }, { headers: { "Cache-Control": "no-store" } });
      }
      case "probe": {
        const status = await probeNativeCodexEnvironment(true);
        return Response.json({ ok: true, settings: status.settings, status }, { headers: { "Cache-Control": "no-store" } });
      }
      default:
        return Response.json({ error: "不支持的内置 Codex 操作" }, { status: 400, headers: { "Cache-Control": "no-store" } });
    }
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "内置 Codex 操作失败" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }
}
