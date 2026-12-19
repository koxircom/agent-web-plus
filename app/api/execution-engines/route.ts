import { publicExecutionEngineSettings, readExecutionEngineSettings, saveExecutionEngineSettings } from "@/lib/execution-engine-settings";
import { readNativeCodexSettings, toPublicNativeCodexSettings } from "@/lib/execution-engines/codex-native-settings";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
export const dynamic = "force-dynamic";

function errorStatus(error: unknown): number {
  const code = (error as { code?: unknown })?.code;
  if (code === "LEGACY_SETTINGS_MIGRATED" || code === "MULTI_CONNECTION_SETTINGS_MANAGED") return 409;
  if (code === "INVALID_INPUT" || code === "CONFIG_INVALID") return 400;
  if (code === "COMMIT_RESULT_UNCERTAIN") return 202;
  return 500;
}

export async function GET(request: Request) {
  if (!isApiRequestAllowed(request)) return Response.json({ error: "请求来源不受信任" }, { status: 403 });
  try {
    const [settings, codexNative] = await Promise.all([
      readExecutionEngineSettings(),
      readNativeCodexSettings().catch(() => null),
    ]);
    return Response.json(
      {
        ...publicExecutionEngineSettings(settings),
        ...(codexNative ? { codexNative: toPublicNativeCodexSettings(codexNative) } : {}),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return Response.json({ error: "执行引擎配置读取失败" }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}

export async function PUT(request: Request) {
  if (!isApiRequestAllowed(request)) return Response.json({ error: "请求来源不受信任" }, { status: 403 });
  if (!hasJsonContentType(request)) return Response.json({ error: "请使用 JSON 配置" }, { status: 415 });
  try {
    const saved = await saveExecutionEngineSettings(await request.json());
    const codexNative = await readNativeCodexSettings().catch(() => null);
    return Response.json(
      {
        ...saved,
        ...(codexNative ? { codexNative: toPublicNativeCodexSettings(codexNative) } : {}),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const status = errorStatus(error);
    if (status === 202) {
      return Response.json(
        { error: "配置写入结果待确认；请先重新读取，不要自动重试", outcome: "pending" },
        { status, headers: { "Cache-Control": "no-store" } },
      );
    }
    const message = status < 500 ? (error as Error).message : "执行引擎配置保存失败";
    return Response.json({ error: message }, { status, headers: { "Cache-Control": "no-store" } });
  }
}
