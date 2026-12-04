import { decodeCodexSessionId } from "@/lib/codex-connection-session-id";
import { CodexBridgeError } from "@/lib/execution-engines/codex-bridge-client";
import { resolveExecutionEngine } from "@/lib/execution-engine-context";
import { readExecutionEngineSettings } from "@/lib/execution-engine-settings";
import { stat } from "fs/promises";
import { resolve } from "path";
import { createAgentSessionServices, getAgentDir, type SettingsManager } from "@earendil-works/pi-coding-agent";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import {
  loadModelsWithCache,
  withModelRuntimeError,
  withSafeModelLoadFailure,
  type ModelsData,
} from "@/lib/models-cache";
import { resolveVisibleModels, selectInitialModelScope } from "@/lib/model-scope";
import { getAllowedFileRoots, isExistingFilePathAllowed } from "@/lib/file-access";
import { projectTrustReloadOptions } from "@/lib/project-trust";
import { isModelAllowedByPermissions } from "@/lib/web-permissions";
import { resolveEffectiveUserPermissionsForUser, resolveRequestWebUser } from "@/lib/web-users";

export const dynamic = "force-dynamic";

const modelNameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function compareModelEntries(
  a: { id: string; name: string; provider: string },
  b: { id: string; name: string; provider: string }
): number {
  return modelNameCollator.compare(a.name || a.id, b.name || b.id)
    || modelNameCollator.compare(a.provider, b.provider)
    || modelNameCollator.compare(a.id, b.id);
}

async function loadModels(cwd: string): Promise<ModelsData> {
  const nameMap = new Map<string, string>();
  let modelList: { id: string; name: string; provider: string }[] = [];
  let defaultModel: { provider: string; modelId: string } | null = null;
  const thinkingLevels: Record<string, string[]> = {};
  const thinkingLevelMaps: Record<string, Record<string, string | null>> = {};

  const agentDir = getAgentDir();
  // Gate untrusted project extensions: enumerating models still imports and
  // runs a repository's .pi/extensions factories, so honor project trust here
  // too (see lib/project-trust.ts, #236).
  const trustReloadOptions = projectTrustReloadOptions(cwd, agentDir);
  const services = await createAgentSessionServices({
    cwd,
    agentDir,
    ...(trustReloadOptions ? { resourceLoaderReloadOptions: trustReloadOptions } : {}),
  });
  const modelError = services.modelRuntime.getError();
  const settings: SettingsManager = services.settingsManager;
  // `enabledModels` supports globs and fuzzy patterns, so resolve it the same
  // way the CLI does instead of comparing pattern strings literally (#307).
  const scope = await resolveVisibleModels(
    services.modelRuntime,
    settings.getEnabledModels(),
  );
  const { visible, thinkingLevelPins, warnings } = scope;
  modelList = visible.map((m) => ({
    id: m.id,
    name: m.name,
    provider: m.provider,
    input: m.input,
  })).sort(compareModelEntries);
  for (const m of visible) {
    const key = `${m.provider}:${m.id}`;
    nameMap.set(key, m.name);
    thinkingLevels[key] = getSupportedThinkingLevels(m);
    if (m.thinkingLevelMap) thinkingLevelMaps[key] = m.thinkingLevelMap;
  }

  const defaultProvider = settings.getDefaultProvider();
  const defaultModelId = settings.getDefaultModel();
  const initial = selectInitialModelScope(scope, {
    ...(defaultProvider && defaultModelId
      ? { defaultModel: { provider: defaultProvider, modelId: defaultModelId } }
      : {}),
  });
  if (initial.model) {
    defaultModel = { provider: initial.model.provider, modelId: initial.model.id };
  }
  const defaultThinkingLevel = initial.thinkingLevel
    ?? (initial.model
      ? settings.getModelThinkingLevel(initial.model.provider, initial.model.id)
      : undefined)
    ?? settings.getDefaultThinkingLevel()
    ?? null;

  return withModelRuntimeError(
    {
      models: Object.fromEntries(nameMap),
      modelList,
      defaultModel,
      defaultThinkingLevel,
      thinkingLevels,
      thinkingLevelMaps,
      thinkingLevelPins,
      ...(warnings.length > 0 ? { modelScopeWarnings: warnings } : {}),
    },
    modelError,
  );
}

const EMPTY_MODELS: ModelsData = {
  models: {},
  modelList: [],
  defaultModel: null,
  defaultThinkingLevel: null,
  thinkingLevels: {},
  thinkingLevelMaps: {},
  thinkingLevelPins: {},
};

export async function GET(req: Request) {
  const query = new URL(req.url).searchParams;
  const sessionId = query.get("sessionId");
  const rawConnectionId = query.get("connectionId");
  if (rawConnectionId !== null && !rawConnectionId.trim()) return Response.json({ error: "connectionId 无效" }, { status: 400 });
  const requestedConnectionId = rawConnectionId || undefined;
  let engine;
  let connectionId = requestedConnectionId;
  try {
    if (requestedConnectionId && query.get("engine") === "pi") throw new Error("connectionId 仅支持 Codex");
    engine = resolveExecutionEngine(requestedConnectionId ? "codex" : query.get("engine"), (await readExecutionEngineSettings()).defaultEngine, sessionId);
    if (sessionId && (sessionId.startsWith("codex:") || sessionId === "codex")) {
      const source = decodeCodexSessionId(sessionId).connectionId;
      if (requestedConnectionId && requestedConnectionId !== source) throw new Error("connectionId 与会话来源不匹配");
      connectionId = source;
    } else if (requestedConnectionId && sessionId) {
      throw new Error("connectionId 与会话引擎不匹配");
    }
  }
  catch (error) { return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 }); }
  if (engine === "codex") {
    try {
      return Response.json(await (await import("@/lib/execution-engines/codex-engine")).codexModels(query.get("cwd") || undefined, connectionId));
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : "暂时无法获取 Codex 模型，请稍后重试。" },
        { status: error instanceof CodexBridgeError ? error.status : 503 });
    }
  }
  const requestedCwd = new URL(req.url).searchParams.get("cwd") || process.cwd();
  const cwd = resolve(requestedCwd);

  let cwdStat;
  try {
    cwdStat = await stat(cwd);
  } catch {
    return Response.json({ error: `Directory does not exist: ${cwd}` }, { status: 400 });
  }
  if (!cwdStat.isDirectory()) {
    return Response.json({ error: `Not a directory: ${cwd}` }, { status: 400 });
  }
  const allowedRoots = await getAllowedFileRoots();
  if (!isExistingFilePathAllowed(cwd, allowedRoots)) {
    return Response.json({ error: "Access denied" }, { status: 403 });
  }

  try {
    const data = await loadModelsWithCache(cwd, () => loadModels(cwd));
    const webUser = resolveRequestWebUser(req);
    if (webUser?.role === "member") {
      const effective = resolveEffectiveUserPermissionsForUser(webUser);
      if (!effective.allModels) {
        const allowedList = data.modelList.filter((m) => isModelAllowedByPermissions(m, effective));
        const allowedKeys = new Set(allowedList.map((m) => `${m.provider}:${m.id}`));
        const thinkingLevels: Record<string, string[]> = {};
        for (const [k, v] of Object.entries(data.thinkingLevels)) {
          if (allowedKeys.has(k)) thinkingLevels[k] = v;
        }
        const thinkingLevelMaps: Record<string, Record<string, string | null>> = {};
        if (data.thinkingLevelMaps) {
          for (const [k, v] of Object.entries(data.thinkingLevelMaps)) {
            if (allowedKeys.has(k)) thinkingLevelMaps[k] = v;
          }
        }
        const defaultModel = data.defaultModel && allowedKeys.has(`${data.defaultModel.provider}:${data.defaultModel.modelId}`)
          ? data.defaultModel
          : allowedList[0]
            ? { provider: allowedList[0].provider, modelId: allowedList[0].id }
            : null;
        return Response.json({
          ...data,
          modelList: allowedList,
          thinkingLevels,
          ...(data.thinkingLevelMaps ? { thinkingLevelMaps } : {}),
          defaultModel,
        });
      }
    }
    return Response.json(data);
  } catch {
    const failure = withSafeModelLoadFailure(EMPTY_MODELS);
    return Response.json({ ...failure, error: failure.modelError }, { status: 503 });
  }
}
