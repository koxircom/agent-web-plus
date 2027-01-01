import { stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { ModelRuntime, SettingsManager, getAgentDir } from "@earendil-works/pi-coding-agent";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { isCwdCompatibleWithLocalServer } from "@/lib/cwd-os";
import { resolveVisibleModels, selectInitialModelScope } from "@/lib/model-scope";
import {
  warmModelsWithCache,
  withModelRuntimeError,
  type ModelsData,
} from "@/lib/models-cache";

const modelNameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function compareModelEntries(
  a: { id: string; name: string; provider: string },
  b: { id: string; name: string; provider: string },
): number {
  return modelNameCollator.compare(a.name || a.id, b.name || b.id)
    || modelNameCollator.compare(a.provider, b.provider)
    || modelNameCollator.compare(a.id, b.id);
}

async function loadPiModelsWithRuntime(
  cwd: string,
  agentDir: string,
  modelRuntime: ModelRuntime,
): Promise<ModelsData> {
  const nameMap = new Map<string, string>();
  let modelList: { id: string; name: string; provider: string; input?: string[] }[] = [];
  let defaultModel: { provider: string; modelId: string } | null = null;
  const thinkingLevels: Record<string, string[]> = {};
  const thinkingLevelMaps: Record<string, Record<string, string | null>> = {};

  const modelError = modelRuntime.getError();
  const settings: SettingsManager = SettingsManager.create(cwd, agentDir);
  // `enabledModels` supports globs and fuzzy patterns, so resolve it the same
  // way the CLI does instead of comparing pattern strings literally (#307).
  const scope = await resolveVisibleModels(
    modelRuntime,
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

export async function loadPiModelsForCwd(cwd: string): Promise<ModelsData> {
  const agentDir = getAgentDir();
  // Enumerating models only needs the model runtime and settings. Creating
  // full AgentSessionServices would load every extension (including MCP
  // bridges whose network timeouts can block this call for seconds) just to
  // list models, which made the model picker show "loading models" for 3-5s.
  const modelRuntime = await ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath: join(agentDir, "models.json"),
    refreshOnCreate: false,
  });
  try {
    await modelRuntime.refresh({ allowNetwork: false });
    return await loadPiModelsWithRuntime(cwd, agentDir, modelRuntime);
  } finally {
    await modelRuntime.dispose().catch(() => {});
  }
}

export async function warmPiModelsForCwds(cwds: readonly string[], maxCwds = 4): Promise<void> {
  const seen = new Set<string>();
  const targets: string[] = [];
  for (const raw of cwds) {
    if (!raw || typeof raw !== "string" || !isCwdCompatibleWithLocalServer(raw)) continue;
    const resolved = resolve(raw);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    try {
      const st = await stat(resolved);
      if (!st.isDirectory()) continue;
    } catch {
      continue;
    }
    targets.push(resolved);
    if (targets.length >= maxCwds) break;
  }
  if (targets.length === 0) return;

  const agentDir = getAgentDir();
  let sharedRuntime: ModelRuntime | null = null;
  const ensureSharedRuntime = async (): Promise<ModelRuntime> => {
    if (!sharedRuntime) {
      sharedRuntime = await ModelRuntime.create({
        authPath: join(agentDir, "auth.json"),
        modelsPath: join(agentDir, "models.json"),
        refreshOnCreate: false,
      });
      await sharedRuntime.refresh({ allowNetwork: false });
    }
    return sharedRuntime;
  };

  try {
    for (let i = 0; i < targets.length; i += 1) {
      const target = targets[i];
      await warmModelsWithCache(target, async () => {
        const runtime = await ensureSharedRuntime();
        return loadPiModelsWithRuntime(target, agentDir, runtime);
      }).catch(() => {
        console.warn("[agent-web] background Pi models warmup skipped a workspace catalog");
      });
      if (i + 1 < targets.length) {
        await new Promise((r) => setTimeout(r, 40));
      }
    }
  } finally {
    if (sharedRuntime) {
      await (sharedRuntime as ModelRuntime).dispose().catch(() => {});
    }
  }
}
