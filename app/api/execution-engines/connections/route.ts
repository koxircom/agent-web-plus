import {
  createCodexConnectionWithLegacyGuard,
  migrateLegacyCodexSettings,
  readCodexConnectionServiceSnapshot,
} from "@/lib/execution-engine-settings";
import { readNativeCodexSettings, toPublicNativeCodexSettings } from "@/lib/execution-engines/codex-native-settings";
import {
  clearCodexConnectionPassword,
  publicView,
  renameCodexConnection,
  selectCodexConnection,
  setCodexConnectionEnabled,
  updateCodexConnectionCredentials,
  type CodexConnectionCredentialUpdate,
  type CodexConnectionInput,
  type CodexConnectionRegistry,
} from "@/lib/codex-connection-registry";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";

// Explicit runtime requests bind to immutable IDs from this named connection registry.
export const dynamic = "force-dynamic";

function noStoreHeaders(): HeadersInit {
  return { "Cache-Control": "no-store" };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertFields(value: Record<string, unknown>, allowed: string[]): void {
  if (Object.keys(value).some((key) => !allowed.includes(key))) {
    throw Object.assign(new Error("请求包含不支持的字段"), { code: "INVALID_INPUT" });
  }
}

function expectedRevision(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw Object.assign(new Error("连接注册表版本号必须是非负整数"), { code: "INVALID_REVISION" });
  }
  return value as number;
}

function connectionId(value: unknown): string {
  if (typeof value !== "string") {
    throw Object.assign(new Error("连接标识格式不正确"), { code: "INVALID_INPUT" });
  }
  return value;
}

function publicResult(registry: CodexConnectionRegistry): Response {
  return Response.json({ registry: publicView(registry) }, { headers: noStoreHeaders() });
}

function errorResponse(error: unknown): Response {
  const value = error as { message?: unknown; code?: unknown; outcome?: unknown; revision?: unknown };
  if (value?.outcome === "pending" || value?.code === "COMMIT_RESULT_UNCERTAIN") {
    return Response.json(
      {
        error: typeof value.message === "string" ? value.message : "配置写入结果待确认，请先重新读取",
        outcome: "pending",
        ...(Number.isSafeInteger(value.revision) ? { revision: value.revision } : {}),
      },
      { status: 202, headers: noStoreHeaders() },
    );
  }

  const code = typeof value?.code === "string" ? value.code : "";
  const conflictCodes = new Set([
    "REVISION_CONFLICT",
    "REGISTRY_ALREADY_EXISTS",
    "LEGACY_MIGRATION_REQUIRED",
    "LEGACY_SETTINGS_MIGRATED",
    "MULTI_CONNECTION_SETTINGS_MANAGED",
    "LEGACY_CONNECTION_READ_ONLY",
    "CONNECTION_DISABLED",
    "CONNECTION_NOT_FOUND",
    "ID_COLLISION",
  ]);
  const inputCodes = new Set(["INVALID_INPUT", "INVALID_REVISION"]);
  const status = conflictCodes.has(code) ? 409 : inputCodes.has(code) ? 400 : 500;
  const message = status === 500
    ? "连接配置操作失败"
    : typeof value?.message === "string" ? value.message : "连接配置操作失败";
  return Response.json({ error: message, ...(code ? { code } : {}) }, { status, headers: noStoreHeaders() });
}

export async function GET(request: Request): Promise<Response> {
  if (!isApiRequestAllowed(request)) {
    return Response.json({ error: "请求来源不受信任" }, { status: 403, headers: noStoreHeaders() });
  }
  try {
    const [snapshot, codexNative] = await Promise.all([
      readCodexConnectionServiceSnapshot(),
      readNativeCodexSettings().catch(() => null),
    ]);
    return Response.json(
      {
        ...snapshot,
        ...(codexNative ? { codexNative: toPublicNativeCodexSettings(codexNative) } : {}),
      },
      { headers: noStoreHeaders() },
    );
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request): Promise<Response> {
  if (!isApiRequestAllowed(request)) {
    return Response.json({ error: "请求来源不受信任" }, { status: 403, headers: noStoreHeaders() });
  }
  if (!hasJsonContentType(request)) {
    return Response.json({ error: "请使用 JSON 配置" }, { status: 415, headers: noStoreHeaders() });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "JSON 格式不正确" }, { status: 400, headers: noStoreHeaders() });
  }

  try {
    if (!isRecord(body) || typeof body.operation !== "string") {
      throw Object.assign(new Error("连接操作格式不正确"), { code: "INVALID_INPUT" });
    }
    const operation = body.operation;
    const revision = expectedRevision(body.expectedRevision);
    let registry: CodexConnectionRegistry;

    switch (operation) {
      case "migrate-legacy":
        assertFields(body, ["operation", "expectedRevision"]);
        registry = await migrateLegacyCodexSettings(revision);
        break;
      case "create":
        assertFields(body, ["operation", "expectedRevision", "connection"]);
        if (!isRecord(body.connection)) throw Object.assign(new Error("连接配置格式不正确"), { code: "INVALID_INPUT" });
        registry = await createCodexConnectionWithLegacyGuard(
          body.connection as unknown as CodexConnectionInput,
          revision,
        );
        break;
      case "rename":
        assertFields(body, ["operation", "expectedRevision", "id", "name"]);
        if (typeof body.name !== "string") throw Object.assign(new Error("连接名称必须是文本"), { code: "INVALID_INPUT" });
        registry = await renameCodexConnection(connectionId(body.id), body.name, revision);
        break;
      case "update-credentials":
        assertFields(body, ["operation", "expectedRevision", "id", "credentials"]);
        if (!isRecord(body.credentials)) throw Object.assign(new Error("凭据更新格式不正确"), { code: "INVALID_INPUT" });
        registry = await updateCodexConnectionCredentials(
          connectionId(body.id),
          body.credentials as unknown as CodexConnectionCredentialUpdate,
          revision,
        );
        break;
      case "clear-password":
        assertFields(body, ["operation", "expectedRevision", "id"]);
        registry = await clearCodexConnectionPassword(connectionId(body.id), revision);
        break;
      case "set-enabled":
        assertFields(body, ["operation", "expectedRevision", "id", "enabled"]);
        if (typeof body.enabled !== "boolean") throw Object.assign(new Error("连接启用状态不正确"), { code: "INVALID_INPUT" });
        registry = await setCodexConnectionEnabled(connectionId(body.id), body.enabled, revision);
        break;
      case "select":
        assertFields(body, ["operation", "expectedRevision", "id"]);
        if (body.id !== null && typeof body.id !== "string") {
          throw Object.assign(new Error("连接标识格式不正确"), { code: "INVALID_INPUT" });
        }
        registry = await selectCodexConnection(body.id as string | null, revision);
        break;
      default:
        throw Object.assign(new Error("连接操作不受支持"), { code: "INVALID_INPUT" });
    }
    return publicResult(registry);
  } catch (error) {
    return errorResponse(error);
  }
}
