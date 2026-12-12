export interface SubagentDispatchRemoteDeps {
  clientId: string;
  prefKey: string;
  originSessionKey: string;
  resumeTokenKey: string;
  moduleId: string;
  getCurrentSessionId: () => string;
  isModuleEnabled: (id: string) => boolean;
  setModuleEnabled: (id: string, enabled: boolean) => void;
  generateDecorationOpUuid: () => string;
  getDurableStateBaseUrl: () => string;
  getDurableStateInstanceParam: () => string;
  fetchSubagentJson: (url: string, options?: Record<string, unknown>) => Promise<Record<string, unknown>>;
}

let subagentDispatchGeneration = 0;

function isNativeStateApiEnabled(): boolean {
  if (typeof window === "undefined") return true;
  return (window as unknown as Record<string, unknown>).__PI_ENH_NATIVE_STATE_API__ !== false;
}

export function getSubagentDispatchOriginSessionId(getCurrentSessionId: () => string): string {
  try {
    let raw = String(getCurrentSessionId?.() || "");
    if (!raw && typeof window !== "undefined" && window.location) {
      raw = new URLSearchParams(window.location.search).get("session") || "";
    }
    const match = raw.trim().match(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    return match ? match[0] : "";
  } catch {
    return "";
  }
}

export async function syncSubagentDispatchRemoteState(deps: SubagentDispatchRemoteDeps): Promise<boolean> {
  const currentGen = ++subagentDispatchGeneration;
  try {
    const isNative = isNativeStateApiEnabled();
    const url = isNative
      ? `${deps.getDurableStateBaseUrl()}/enhancement-state`
      : `${deps.getDurableStateBaseUrl()}/enhancement-state?instance=${deps.getDurableStateInstanceParam()}`;
    const data = (await deps.fetchSubagentJson(url, { timeoutMs: 20000 })) as Record<string, unknown>;
    if (currentGen !== subagentDispatchGeneration) return false;
    const stateObj = data?.state as Record<string, unknown> | undefined;
    const clients = stateObj?.enhancementSettingsByClient as Record<string, unknown> | undefined;
    if (
      !data ||
      data.ok !== true ||
      !Number.isInteger(data.revision) ||
      Number(data.revision) < 0 ||
      !clients ||
      typeof clients !== "object" ||
      Array.isArray(clients)
    ) {
      return false;
    }
    const remoteSettings = clients[deps.clientId] as Record<string, unknown> | undefined;
    let remoteEnabled = true;
    if (remoteSettings !== undefined) {
      if (!remoteSettings || typeof remoteSettings !== "object" || Array.isArray(remoteSettings)) return false;
      if (deps.prefKey in remoteSettings) {
        const rawVal = remoteSettings[deps.prefKey];
        if (rawVal !== "true" && rawVal !== "false") return false;
        remoteEnabled = rawVal === "true";
      }
    }
    if (currentGen !== subagentDispatchGeneration) return false;
    if (deps.isModuleEnabled(deps.moduleId) !== remoteEnabled) {
      deps.setModuleEnabled(deps.moduleId, remoteEnabled);
    }
    return true;
  } catch {
    return false;
  }
}

export async function commitSubagentDispatchRemoteState(
  enabled: boolean,
  deps: SubagentDispatchRemoteDeps,
): Promise<boolean> {
  const isCurrentlyEnabled = deps.isModuleEnabled(deps.moduleId);
  const opId = deps.generateDecorationOpUuid();
  const timestamp = Date.now();
  const isNative = isNativeStateApiEnabled();
  const url = isNative
    ? `${deps.getDurableStateBaseUrl()}/enhancement-state/operations`
    : `${deps.getDurableStateBaseUrl()}/enhancement-state/operations?instance=${deps.getDurableStateInstanceParam()}`;
  const originSession = getSubagentDispatchOriginSessionId(deps.getCurrentSessionId);

  const values: Record<string, string> = {
    [deps.prefKey]: String(enabled),
    [deps.originSessionKey]: originSession,
  };
  if (!enabled || (enabled && !isCurrentlyEnabled)) {
    values[deps.resumeTokenKey] = !enabled ? "" : opId;
  }

  const payload = {
    operations: [
      {
        opId,
        type: "preferences_snapshot",
        timestamp,
        clientId: deps.clientId,
        values,
      },
    ],
  };

  const result = (await deps.fetchSubagentJson(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    timeoutMs: 20000,
  })) as Record<string, unknown>;

  if (!result || result.ok !== true) {
    throw new Error(String(result?.error || "服务端写入状态失败"));
  }
  const revision = Number(result?.revision);
  const ackOps = Array.isArray(result?.acknowledgedOpIds) ? result.acknowledgedOpIds : [];
  const stateObj = result?.state as Record<string, unknown> | undefined;
  const clients = stateObj?.enhancementSettingsByClient as Record<string, unknown> | undefined;
  const clientPrefs = clients?.[deps.clientId] as Record<string, unknown> | undefined;

  if (
    !Number.isInteger(revision) ||
    revision <= 0 ||
    !ackOps.includes(opId) ||
    !clientPrefs ||
    typeof clientPrefs !== "object" ||
    Array.isArray(clientPrefs)
  ) {
    throw new Error("服务端未确认写入或落盘状态不完整");
  }

  for (const [key, expectedVal] of Object.entries(values)) {
    if (clientPrefs[key] !== expectedVal) {
      throw new Error("服务端未确认写入或落盘状态不完整");
    }
  }

  subagentDispatchGeneration++;
  deps.setModuleEnabled(deps.moduleId, enabled);
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    try {
      window.dispatchEvent(new CustomEvent("pi-enh-durable-state-mutated"));
    } catch {}
  }
  return true;
}
