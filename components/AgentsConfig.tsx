"use client";

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useInlineConfirm } from "@/hooks/useInlineConfirm";
import { TrashConfirmIconButton } from "./TrashConfirmIconButton";
import { formatWorkspaceConfigError } from "@/lib/workspace-error-message";
import { useIsMobile } from "@/hooks/useIsMobile";
import type { ProjectTrustStatus, SubagentProfilesResponse, SubagentSettingsResponse } from "@/lib/api-types";
import { sendAgentCommand } from "@/lib/agent-client";
import { displayPathWithin, shortenPath } from "@/lib/display-path";
import type { ModelsData } from "@/lib/models-cache";
import { isSubagentProfileOverridden } from "@/lib/subagent-profile-precedence";
import type { SubagentProfile, SubagentScope, SubagentWritableScope } from "@/lib/subagents";
import {
  getLastSettingsSelection,
  setLastSettingsSelection,
} from "@/lib/settings-navigation";
import {
  readCachedSettingsJson,
  writeCachedSettingsJson,
} from "@/lib/settings-tab-prefetch";
import {
  ConfigButton,
  ConfigDetail,
  ConfigDetailActions,
  ConfigDetailHeader,
  ConfigDetailHeaderInfo,
  ConfigDetailStack,
  ConfigEmptyState,
  ConfigField,
  ConfigFooter,
  ConfigPanelShell,
  ConfigSaveTarget,
  ConfigScopeTag,
  ConfigSidebarGroupLabel,
  ConfigSplitView,
  ConfigStatusDot,
  ConfigSwitch,
} from "./SettingsUi";
import { ConfigEntityOption, ConfigEntityPicker } from "./ConfigEntityPicker";
import { ModelSelector } from "./ModelSelector";
import { projectTrustReloadKey } from "./settings-ui-helpers";

const TOOL_OPTIONS = ["read", "bash", "edit", "write", "grep", "find", "ls"];
const THINKING_OPTIONS = ["", "off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

type EditableProfile = Omit<SubagentProfile, "scope" | "filePath">;
type EditorMode = "view" | "edit" | "create";

const EMPTY_PROFILE: EditableProfile = {
  name: "custom-agent",
  displayName: "Custom agent",
  description: "",
  systemPrompt: "",
  tools: ["read", "bash", "edit", "write", "grep", "find", "ls"],
  loadSkills: false,
  loadExtensions: false,
  promptMode: "append",
  inheritContext: false,
  runInBackground: false,
  enabled: true,
};

const inputStyle: CSSProperties = {
  width: "100%",
  minWidth: 0,
  height: 34,
  padding: "0 9px",
  border: "1px solid var(--border)",
  borderRadius: 5,
  background: "var(--bg)",
  color: "var(--text)",
  fontSize: 12,
  outline: "none",
};

const disabledInputStyle: CSSProperties = {
  background: "var(--bg-panel)",
  color: "var(--text-dim)",
  cursor: "default",
};

function editableProfile(profile: SubagentProfile): EditableProfile {
  return {
    name: profile.name,
    displayName: profile.displayName,
    description: profile.description,
    systemPrompt: profile.systemPrompt,
    tools: [...profile.tools],
    loadSkills: profile.loadSkills,
    loadExtensions: profile.loadExtensions,
    promptMode: profile.promptMode,
    ...(profile.model ? { model: profile.model } : {}),
    ...(profile.thinking ? { thinking: profile.thinking } : {}),
    ...(profile.maxTurns ? { maxTurns: profile.maxTurns } : {}),
    inheritContext: profile.inheritContext,
    runInBackground: profile.runInBackground,
    enabled: profile.enabled,
  };
}

function profileKey(profile: Pick<SubagentProfile, "scope" | "name">): string {
  return `${profile.scope}:${profile.name}`;
}

function duplicateProfileName(name: string, profiles: readonly SubagentProfile[]): string {
  const existing = new Set(profiles.map((profile) => profile.name.toLowerCase()));
  const base = `${name}-copy`;
  let candidate = base;
  let suffix = 2;
  while (existing.has(candidate.toLowerCase())) candidate = `${base}-${suffix++}`;
  return candidate;
}

function isWritableScope(scope: SubagentScope): scope is SubagentWritableScope {
  return scope === "global" || scope === "project";
}

/**
 * A built-in has no file to edit, so its fields stay read-only, but its switch is
 * live: the server records the name in `agents/settings.json` instead of writing a
 * copy of the profile to disk.
 */
function isTogglableScope(scope: SubagentScope): boolean {
  return isWritableScope(scope) || scope === "builtin";
}

function displayProfilePath(profile: SubagentProfile, cwd: string): string | null {
  if (!profile.filePath) return null;
  return profile.scope === "project" || profile.scope === "workspace"
    ? displayPathWithin(profile.filePath, cwd)
    : shortenPath(profile.filePath);
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <ConfigField label={label}>{children}</ConfigField>;
}

function Toggle({ checked, disabled, label, onChange }: { checked: boolean; disabled: boolean; label: string; onChange: (checked: boolean) => void }) {
  return (
    <label style={{ display: "flex", alignItems: "center", gap: 7, color: disabled ? "var(--text-dim)" : "var(--text-muted)", fontSize: 12, cursor: disabled ? "default" : "pointer" }}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      {label}
    </label>
  );
}

export function AgentsConfig({
  cwd,
  sessionId = null,
  onClose,
  onReloaded,
  embedded = false,
  trust,
}: {
  cwd: string;
  sessionId?: string | null;
  onClose: () => void;
  onReloaded?: () => void;
  embedded?: boolean;
  /** The page's trust status for `cwd`; a new decision loads the model list again. */
  trust?: ProjectTrustStatus | null;
}) {
  const isMobile = useIsMobile();
  const { locale, t } = useI18n();
  const [initialAgentSeed] = useState(() => {
    const profilesHit = cwd
      ? readCachedSettingsJson<Partial<SubagentProfilesResponse>>(`/api/subagents/profiles?cwd=${encodeURIComponent(cwd)}`)
      : null;
    const settingsHit = readCachedSettingsJson<Partial<SubagentSettingsResponse>>("/api/subagents/settings");
    const modelsHit = cwd
      ? readCachedSettingsJson<Partial<ModelsData>>(`/api/models?cwd=${encodeURIComponent(cwd)}`)
      : null;
    const list = profilesHit?.profiles ?? null;
    const remembered = getLastSettingsSelection("agents", cwd);
    const chosen = list
      ? (list.find((p) => profileKey(p) === remembered)
        ?? list.find((p) => p.scope === "project")
        ?? list.find((p) => p.scope === "global")
        ?? list[0]
        ?? null)
      : null;
    return { list, chosen, settingsHit, modelsHit };
  });
  const [profiles, setProfiles] = useState<SubagentProfile[]>(() => initialAgentSeed.list ?? []);
  const [pickerQuery, setPickerQuery] = useState("");
  const deferredPickerQuery = useDeferredValue(pickerQuery);
  const [modelOptions, setModelOptions] = useState<ModelsData["modelList"]>(() => initialAgentSeed.modelsHit?.modelList ?? []);
  const [modelsLoading, setModelsLoading] = useState(() => !initialAgentSeed.modelsHit);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(() =>
    initialAgentSeed.list
      ? (initialAgentSeed.chosen ? profileKey(initialAgentSeed.chosen) : null)
      : getLastSettingsSelection("agents", cwd),
  );
  const [draft, setDraft] = useState<EditableProfile>(() =>
    initialAgentSeed.chosen ? editableProfile(initialAgentSeed.chosen) : EMPTY_PROFILE,
  );
  const [mode, setMode] = useState<EditorMode>(() =>
    initialAgentSeed.chosen && isWritableScope(initialAgentSeed.chosen.scope) ? "edit" : "view",
  );
  const [targetScope, setTargetScope] = useState<SubagentWritableScope>(() =>
    initialAgentSeed.chosen && isWritableScope(initialAgentSeed.chosen.scope) ? initialAgentSeed.chosen.scope : "global",
  );
  const [loading, setLoading] = useState(() => !initialAgentSeed.list);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [savedOk, setSavedOk] = useState(false);
  const [toggling, setToggling] = useState(false);
  const deleteConfirm = useInlineConfirm({ disabled: saving || toggling || deleting });
  const resetDeleteConfirm = deleteConfirm.reset;
  const [error, setError] = useState<string | null>(null);
  const [builtInEnabled, setBuiltInEnabled] = useState(() =>
    typeof initialAgentSeed.settingsHit?.enabled === "boolean" ? initialAgentSeed.settingsHit.enabled : false,
  );
  const [maxConcurrent, setMaxConcurrent] = useState(() =>
    typeof initialAgentSeed.settingsHit?.maxConcurrent === "number" ? initialAgentSeed.settingsHit.maxConcurrent : 10,
  );
  const [maxConcurrentInput, setMaxConcurrentInput] = useState(() =>
    typeof initialAgentSeed.settingsHit?.maxConcurrent === "number" ? String(initialAgentSeed.settingsHit.maxConcurrent) : "10",
  );
  const [settingsLoading, setSettingsLoading] = useState(() => typeof initialAgentSeed.settingsHit?.enabled !== "boolean");
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [reloadNeeded, setReloadNeeded] = useState(false);
  const [reloading, setReloading] = useState(false);

  const mountedRef = useRef(true);
  const editSeqRef = useRef(0);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingEditRef = useRef<{ profile: EditableProfile; scope: SubagentWritableScope; seq: number } | null>(null);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const draftRef = useRef<EditableProfile>(EMPTY_PROFILE);
  draftRef.current = draft;

  const selected = useMemo(
    () => profiles.find((profile) => profileKey(profile) === selectedKey) ?? null,
    [profiles, selectedKey],
  );
  const modelSelectorOptions = useMemo(() => modelOptions.map((model) => ({
    provider: model.provider,
    modelId: model.id,
    name: model.name,
  })), [modelOptions]);

  const loadProfiles = useCallback(async (preferredKey?: string) => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    pendingEditRef.current = null;
    if (!readCachedSettingsJson(`/api/subagents/profiles?cwd=${encodeURIComponent(cwd)}`)) {
      setLoading(true);
    }
    setError(null);
    try {
      const url = `/api/subagents/profiles?cwd=${encodeURIComponent(cwd)}`;
      const response = await fetch(url, { cache: "no-store" });
      const data = await response.json() as Partial<SubagentProfilesResponse> & { error?: string };
      if (!response.ok || data.error) throw new Error(data.error ?? `HTTP ${response.status}`);
      writeCachedSettingsJson(url, data);
      const next = data.profiles ?? [];
      setProfiles(next);
      const rememberedKey = preferredKey ?? getLastSettingsSelection("agents", cwd);
      const chosen = next.find((profile) => profileKey(profile) === rememberedKey)
        ?? next.find((profile) => profile.scope === "project")
        ?? next.find((profile) => profile.scope === "global")
        ?? next[0]
        ?? null;
      setSelectedKey(chosen ? profileKey(chosen) : null);
      if (chosen) {
        setDraft(editableProfile(chosen));
        setMode(isWritableScope(chosen.scope) ? "edit" : "view");
        if (isWritableScope(chosen.scope)) setTargetScope(chosen.scope);
      }
    } catch (cause) {
      setError(formatWorkspaceConfigError(cause));
    } finally {
      setLoading(false);
    }
  }, [cwd]);

  useEffect(() => {
    void loadProfiles();
  }, [loadProfiles]);

  useEffect(() => {
    const controller = new AbortController();
    setSettingsLoading(true);
    setSettingsError(null);
    void (async () => {
      try {
        const response = await fetch("/api/subagents/settings", {
          cache: "no-store",
          signal: controller.signal,
        });
        const data = await response.json() as Partial<SubagentSettingsResponse> & { error?: string };
        if (!response.ok || data.error || typeof data.enabled !== "boolean") {
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        writeCachedSettingsJson("/api/subagents/settings", data);
        setBuiltInEnabled(data.enabled);
        if (typeof data.maxConcurrent === "number") {
          setMaxConcurrent(data.maxConcurrent);
          setMaxConcurrentInput(String(data.maxConcurrent));
        }
      } catch (cause) {
        if (controller.signal.aborted) return;
        setSettingsError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        if (!controller.signal.aborted) setSettingsLoading(false);
      }
    })();
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (selectedKey) setLastSettingsSelection("agents", selectedKey, cwd);
  }, [cwd, selectedKey]);

  useEffect(() => {
    resetDeleteConfirm();
  }, [selectedKey, mode, resetDeleteConfirm]);

  // The model list follows the folder's trust: GET /api/models leaves out an
  // untrusted project's extensions, which can register providers. Trust can
  // change while this section stays mounted (hidden) in Settings, by trusting
  // from Settings › MCP; a new decision loads the list again in place, keeping
  // any profile draft.
  const trustKey = projectTrustReloadKey(trust);
  useEffect(() => {
    const controller = new AbortController();
    setModelsLoading(true);
    setModelsError(null);
    void (async () => {
      try {
        const response = await fetch(`/api/models?cwd=${encodeURIComponent(cwd)}`, { signal: controller.signal });
        const data = await response.json() as Partial<ModelsData> & { error?: string };
        if (!response.ok || data.error) throw new Error(data.error ?? `HTTP ${response.status}`);
        writeCachedSettingsJson(`/api/models?cwd=${encodeURIComponent(cwd)}`, data);
        setModelOptions(data.modelList ?? []);
        setModelsError(data.modelError ?? null);
      } catch (cause) {
        if (controller.signal.aborted) return;
        setModelsError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        if (!controller.signal.aborted) setModelsLoading(false);
      }
    })();
    return () => controller.abort();
  }, [cwd, trustKey]);

  const persistEditProfile = useCallback((profileSnapshot: EditableProfile, scope: SubagentWritableScope, seq: number) => {
    saveQueueRef.current = saveQueueRef.current.then(async () => {
      if (mountedRef.current) {
        setSaving(true);
        setError(null);
      }
      try {
        const response = await fetch("/api/subagents/profiles", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cwd, scope, profile: profileSnapshot }),
        });
        const data = await response.json() as { profile?: SubagentProfile; error?: string };
        if (!response.ok || data.error || !data.profile) throw new Error(data.error ?? `HTTP ${response.status}`);
        const saved = data.profile;
        if (mountedRef.current) {
          setProfiles((current) => current.map((item) => (profileKey(item) === profileKey(saved) ? saved : item)));
          if (seq === editSeqRef.current) {
            setSavedOk(true);
            if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
            savedTimerRef.current = setTimeout(() => {
              savedTimerRef.current = null;
              if (mountedRef.current) setSavedOk(false);
            }, 2000);
          }
        }
      } catch (cause) {
        if (mountedRef.current && seq === editSeqRef.current) {
          setError(cause instanceof Error ? cause.message : String(cause));
        }
      } finally {
        if (mountedRef.current && seq === editSeqRef.current) {
          setSaving(false);
        }
      }
    });
    return saveQueueRef.current;
  }, [cwd]);

  const flushPendingEdit = useCallback(() => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const pending = pendingEditRef.current;
    if (!pending) return;
    pendingEditRef.current = null;
    void persistEditProfile(pending.profile, pending.scope, pending.seq);
  }, [persistEditProfile]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (savedTimerRef.current) {
        clearTimeout(savedTimerRef.current);
        savedTimerRef.current = null;
      }
      flushPendingEdit();
    };
  }, [flushPendingEdit]);

  const selectProfile = (profile: SubagentProfile) => {
    flushPendingEdit();
    setSelectedKey(profileKey(profile));
    setDraft(editableProfile(profile));
    setMode(isWritableScope(profile.scope) ? "edit" : "view");
    if (isWritableScope(profile.scope)) setTargetScope(profile.scope);
    setSavedOk(false);
    setError(null);
  };

  const beginCreate = () => {
    flushPendingEdit();
    let name = "custom-agent";
    let suffix = 2;
    while (profiles.some((profile) => profile.name === name)) name = `custom-agent-${suffix++}`;
    setSelectedKey(null);
    setDraft({ ...EMPTY_PROFILE, name, displayName: name });
    setMode("create");
    setTargetScope("global");
    setSavedOk(false);
    setError(null);
  };

  const beginDuplicate = () => {
    if (!selected) return;
    flushPendingEdit();
    const name = duplicateProfileName(selected.name, profiles);
    setSelectedKey(null);
    setDraft({
      ...editableProfile(selected),
      name,
      displayName: t("agents.copyName", { name: selected.displayName }),
    });
    setMode("create");
    setTargetScope(isWritableScope(selected.scope) ? selected.scope : "global");
    setSavedOk(false);
    setError(null);
  };

  const save = async () => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    pendingEditRef.current = null;
    editSeqRef.current += 1;
    setSaving(true);
    setError(null);
    setSavedOk(false);
    try {
      const response = await fetch("/api/subagents/profiles", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd, scope: targetScope, profile: draft }),
      });
      const data = await response.json() as { profile?: SubagentProfile; error?: string };
      if (!response.ok || data.error || !data.profile) throw new Error(data.error ?? `HTTP ${response.status}`);
      await loadProfiles(profileKey(data.profile));
      if (!mountedRef.current) return;
      setSavedOk(true);
      if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
      savedTimerRef.current = setTimeout(() => {
        savedTimerRef.current = null;
        if (mountedRef.current) setSavedOk(false);
      }, 2000);
    } catch (cause) {
      if (mountedRef.current) {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const remove = async () => {
    if (!selected || !isWritableScope(selected.scope) || deleting) return;
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    pendingEditRef.current = null;
    editSeqRef.current += 1;
    setDeleting(true);
    setError(null);
    try {
      await saveQueueRef.current.catch(() => {});
      const response = await fetch("/api/subagents/profiles", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd, scope: selected.scope, name: selected.name }),
      });
      const data = await response.json() as { error?: string };
      if (!response.ok || data.error) throw new Error(data.error ?? `HTTP ${response.status}`);
      await loadProfiles();
    } catch (cause) {
      if (mountedRef.current) {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    } finally {
      if (mountedRef.current) setDeleting(false);
    }
  };

  const editing = mode !== "view";
  const creating = mode === "create";
  const disabled = !editing || (creating && saving) || toggling || deleting;
  const displayedScope = creating ? targetScope : selected?.scope;
  const displayedPath = creating
    ? targetScope === "global"
      ? `~/.pi/agent/agents/${draft.name || "..."}.md`
      : `./.pi/agents/${draft.name || "..."}.md`
    : selected
      ? displayProfilePath(selected, cwd) ?? t("agents.builtinPath")
      : "";
  const fullPath = creating ? displayedPath : selected?.filePath ?? displayedPath;
  const selectedModelAvailable = !draft.model || modelOptions.some((model) => `${model.provider}/${model.id}` === draft.model);
  const selectedModel = (() => {
    if (!draft.model) return null;
    const separator = draft.model.indexOf("/");
    return separator < 0
      ? { provider: "", modelId: draft.model }
      : { provider: draft.model.slice(0, separator), modelId: draft.model.slice(separator + 1) };
  })();
  const controlStyle = disabled ? { ...inputStyle, ...disabledInputStyle } : inputStyle;
  const switchDisabled = creating
    ? disabled
    : !selected || !isTogglableScope(selected.scope) || toggling || deleting;
  const update = <K extends keyof EditableProfile>(
    key: K,
    value: EditableProfile[K],
    options?: { immediate?: boolean },
  ) => {
    const nextDraft = { ...draftRef.current, [key]: value };
    draftRef.current = nextDraft;
    setDraft(nextDraft);
    if (mode !== "edit" || !nextDraft.name.trim()) return;
    const seq = ++editSeqRef.current;
    setSavedOk(false);
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (options?.immediate) {
      pendingEditRef.current = null;
      void persistEditProfile(nextDraft, targetScope, seq);
      return;
    }
    pendingEditRef.current = { profile: nextDraft, scope: targetScope, seq };
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      if (pendingEditRef.current?.seq === seq) {
        pendingEditRef.current = null;
        void persistEditProfile(nextDraft, targetScope, seq);
      }
    }, 600);
  };

  const toggleProfileEnabled = useCallback(async (profile: SubagentProfile, enabled: boolean) => {
    if (!isTogglableScope(profile.scope)) return;
    const targetKey = profileKey(profile);
    if (pendingEditRef.current && selectedKey === targetKey) {
      pendingEditRef.current = {
        ...pendingEditRef.current,
        profile: { ...pendingEditRef.current.profile, enabled },
      };
    }
    setToggling(true);
    setError(null);
    try {
      const response = await fetch("/api/subagents/profiles", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd, scope: profile.scope, name: profile.name, enabled }),
      });
      const data = await response.json() as { profile?: SubagentProfile; error?: string };
      if (!response.ok || data.error || !data.profile) throw new Error(data.error ?? `HTTP ${response.status}`);
      const saved = data.profile;
      const savedKey = profileKey(saved);
      if (!mountedRef.current) return;
      setProfiles((current) => current.map((item) => profileKey(item) === savedKey ? saved : item));
      if (selectedKey === savedKey && mode !== "create") {
        draftRef.current = { ...draftRef.current, enabled: saved.enabled };
        if (pendingEditRef.current) {
          pendingEditRef.current = {
            ...pendingEditRef.current,
            profile: { ...pendingEditRef.current.profile, enabled: saved.enabled },
          };
        }
        setDraft((current) => ({ ...current, enabled: saved.enabled }));
      }
    } catch (cause) {
      if (mountedRef.current) {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    } finally {
      if (mountedRef.current) setToggling(false);
    }
  }, [cwd, mode, selectedKey]);

  const toggleEnabled = async (enabled: boolean) => {
    if (creating) {
      update("enabled", enabled);
      return;
    }
    if (!selected) return;
    await toggleProfileEnabled(selected, enabled);
  };

  const toggleBuiltInSubagents = async (enabled: boolean) => {
    setSettingsSaving(true);
    setSettingsError(null);
    try {
      const response = await fetch("/api/subagents/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled }),
      });
      const data = await response.json() as Partial<SubagentSettingsResponse> & { error?: string };
      if (!response.ok || data.error || typeof data.enabled !== "boolean") {
        throw new Error(data.error ?? `HTTP ${response.status}`);
      }
      setBuiltInEnabled(data.enabled);
      setReloadNeeded(Boolean(sessionId));
    } catch (cause) {
      setSettingsError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSettingsSaving(false);
    }
  };

  const updateMaxConcurrent = async (value: number) => {
    const clamped = Math.max(1, Math.min(32, Math.round(value)));
    setMaxConcurrent(clamped);
    setMaxConcurrentInput(String(clamped));
    setSettingsError(null);
    try {
      const response = await fetch("/api/subagents/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ maxConcurrent: clamped }),
      });
      const data = await response.json() as Partial<SubagentSettingsResponse> & { error?: string };
      if (!response.ok || data.error || typeof data.maxConcurrent !== "number") throw new Error(data.error ?? `HTTP ${response.status}`);
      if (mountedRef.current) {
        setMaxConcurrent(data.maxConcurrent);
        setMaxConcurrentInput(String(data.maxConcurrent));
      }
    } catch (cause) {
      if (mountedRef.current) {
        setSettingsError(cause instanceof Error ? cause.message : String(cause));
      }
    }
  };

  const commitMaxConcurrentInput = () => {
    const parsed = Number.parseInt(maxConcurrentInput.trim(), 10);
    if (!Number.isFinite(parsed)) {
      setMaxConcurrentInput(String(maxConcurrent));
      return;
    }
    const clamped = Math.max(1, Math.min(32, parsed));
    setMaxConcurrentInput(String(clamped));
    if (clamped !== maxConcurrent) {
      void updateMaxConcurrent(clamped);
    }
  };

  const reloadSession = async () => {
    if (!sessionId) return;
    setReloading(true);
    setSettingsError(null);
    try {
      await sendAgentCommand(sessionId, { type: "reload" });
      setReloadNeeded(false);
      onReloaded?.();
    } catch (cause) {
      setSettingsError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setReloading(false);
    }
  };

  return (
    <ConfigPanelShell embedded={embedded} title={t("common.agents")} subtitle={shortenPath(cwd)} closeLabel={t("agents.close")} onClose={onClose}>
      <div className="agents-feature-setting">
        <div className="agents-feature-copy">
          <strong>{t("agents.builtInTitle")}</strong>
          <span>{t("agents.builtInDescription")}</span>
          {reloadNeeded && <span role="status" className="agents-feature-reload-notice">{t("agents.reloadRequired")}</span>}
        </div>
        <div className="agents-feature-actions">
          {reloadNeeded && sessionId && (
            <ConfigButton size="small" onClick={() => void reloadSession()} disabled={reloading || settingsSaving}>
              {reloading ? t("agents.reloading") : t("agents.reloadSession")}
            </ConfigButton>
          )}
          <label className="agents-concurrency-control" title={t("agents.maxConcurrentDescription")}>
            <span>{t("agents.maxConcurrent")}</span>
            <input
              aria-label={t("agents.maxConcurrent")}
              type="number"
              min={1}
              max={32}
              value={maxConcurrentInput}
              disabled={settingsLoading || settingsSaving}
              onChange={(event) => setMaxConcurrentInput(event.target.value)}
              onBlur={commitMaxConcurrentInput}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  commitMaxConcurrentInput();
                }
              }}
            />
          </label>
          <ConfigSwitch
            checked={builtInEnabled}
            disabled={settingsLoading || reloading}
            loading={settingsSaving}
            label={t("agents.builtInTitle")}
            onChange={(enabled) => void toggleBuiltInSubagents(enabled)}
          />
        </div>
      </div>
      <ConfigSplitView className="has-entity-picker">
        <ConfigEntityPicker
          pickerId="agents"
          ariaLabel={t("common.agents")}
          triggerLeading={creating ? undefined : selected ? <ConfigStatusDot active={selected.enabled} /> : undefined}
          triggerLabel={creating ? t("agents.new") : selected?.displayName}
          triggerSublabel={creating ? undefined : selected ? t(`agents.scope.${selected.scope}`) : undefined}
          triggerBadge={!creating && selected && isSubagentProfileOverridden(selected, profiles)
            ? <span className="agents-overridden-label">{t("agents.overridden")}</span>
            : undefined}
          placeholder={loading ? t("agents.loading") : t("agents.empty")}
          searchable={profiles.length >= 8}
          searchValue={pickerQuery}
          onSearchChange={setPickerQuery}
          searchPlaceholder={locale.startsWith("zh") ? "筛选子代理…" : "Filter subagents…"}
          actions={
            <button
              type="button"
              className={`config-entity-picker-action${creating ? " is-active" : ""}`}
              onClick={beginCreate}
            >
              {t("agents.new")}
            </button>
          }
        >
          {({ close }) => {
            if (loading) {
              return <div className="config-entity-picker-empty">{t("agents.loading")}</div>;
            }
            const needle = deferredPickerQuery.trim().toLowerCase();
            const filtered = needle
              ? profiles.filter(
                  (profile) =>
                    profile.displayName.toLowerCase().includes(needle)
                    || profile.name.toLowerCase().includes(needle)
                    || profile.description.toLowerCase().includes(needle),
                )
              : profiles;
            if (filtered.length === 0) {
              return <div className="config-entity-picker-empty">{t("agents.empty")}</div>;
            }
            return (["project", "global", "workspace", "builtin"] as const).map((scope) => {
              const scopedProfiles = filtered.filter((profile) => profile.scope === scope);
              if (scopedProfiles.length === 0) return null;
              return (
                <div key={scope} className="config-sidebar-group">
                  <ConfigSidebarGroupLabel>{t(`agents.scope.${scope}`)}</ConfigSidebarGroupLabel>
                  {scopedProfiles.map((profile) => {
                    const overridden = isSubagentProfileOverridden(profile, profiles);
                    return (
                      <ConfigEntityOption
                        key={profileKey(profile)}
                        active={selectedKey === profileKey(profile) && !creating}
                        muted={!profile.enabled}
                        leading={<ConfigStatusDot active={profile.enabled} />}
                        label={profile.displayName}
                        badge={overridden ? <span className="agents-overridden-label">{t("agents.overridden")}</span> : undefined}
                        aside={isTogglableScope(profile.scope) ? (
                          <ConfigSwitch
                            checked={profile.enabled}
                            disabled={toggling || deleting}
                            label={profile.displayName}
                            onChange={(enabled) => void toggleProfileEnabled(profile, enabled)}
                          />
                        ) : undefined}
                        onSelect={() => {
                          selectProfile(profile);
                          close();
                        }}
                      />
                    );
                  })}
                </div>
              );
            });
          }}
        </ConfigEntityPicker>

        <ConfigDetail>
          <ConfigDetailStack className="is-fill">
              {!selected && !creating ? (
                <ConfigEmptyState>{t("agents.empty")}</ConfigEmptyState>
              ) : (
                <ConfigDetailStack>
                  <ConfigDetailHeader>
                    <ConfigDetailHeaderInfo>
                      {/* A new profile chooses its scope where a saved one shows it. */}
                      {creating ? (
                        <ConfigSaveTarget
                          value={targetScope}
                          label={t("config.saveTo")}
                          options={(["global", "project"] as const).map((scope) => ({
                            value: scope,
                            label: t(`agents.scope.${scope}`),
                            disabled: saving,
                          }))}
                          path={displayedPath}
                          onChange={setTargetScope}
                        />
                      ) : (
                        <>
                          {displayedScope && (
                            <ConfigScopeTag scope={displayedScope}>{t(`agents.scope.${displayedScope}`)}</ConfigScopeTag>
                          )}
                          <span title={fullPath} className="config-detail-path">
                            {displayedPath}
                          </span>
                        </>
                      )}
                    </ConfigDetailHeaderInfo>
                    <ConfigDetailActions>
                      {selected && (mode === "view" || mode === "edit") && <ConfigButton size="small" onClick={beginDuplicate} disabled={saving || toggling || deleting}>{t("agents.duplicate")}</ConfigButton>}
                      {selected && isWritableScope(selected.scope) && mode === "edit" && (() => {
                        const agentConfirmKey = profileKey(selected);
                        const isConfirmingDelete = deleteConfirm.isConfirming(agentConfirmKey);
                        return (
                          <TrashConfirmIconButton
                            confirmId={agentConfirmKey}
                            confirming={isConfirmingDelete}
                            busy={deleting}
                            idleLabel={t("agents.delete")}
                            confirmLabel={t("i18n.confirmDelete")}
                            busyLabel={t("i18n.deleting")}
                            onClick={() => deleteConfirm.armOrConfirm(agentConfirmKey, () => { void remove(); })}
                            disabled={saving || toggling || deleting}
                          />
                        );
                      })()}
                      {editing && !creating && (saving || savedOk) && (
                        <span
                          role="status"
                          data-pi-agents-autosaved={savedOk && !saving ? "true" : undefined}
                          className="enabled-models-saved-badge"
                          style={{ fontSize: 11, whiteSpace: "nowrap" }}
                        >
                          {saving ? t("agents.saving") : "✓ 已自动保存"}
                        </span>
                      )}
                      <ConfigSwitch checked={draft.enabled} disabled={switchDisabled} label={draft.enabled ? t("agents.disable") : t("agents.enable")} onChange={(checked) => void toggleEnabled(checked)} />
                    </ConfigDetailActions>
                  </ConfigDetailHeader>

                  <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "minmax(0, 1fr) minmax(0, 1fr)", gap: 12 }}>
                    <Field label={t("agents.name")}>
                      {creating ? (
                        <input aria-label={t("agents.name")} value={draft.name} disabled={disabled} onChange={(event) => update("name", event.target.value)} style={inputStyle} />
                      ) : (
                        <code style={{ minHeight: 34, display: "flex", alignItems: "center", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--text)", fontSize: 12 }}>
                          {draft.name}
                        </code>
                      )}
                    </Field>
                    <Field label={t("agents.displayName")}>
                      <input aria-label={t("agents.displayName")} value={draft.displayName} disabled={disabled} onChange={(event) => update("displayName", event.target.value)} onBlur={flushPendingEdit} style={controlStyle} />
                    </Field>
                  </div>
                  <Field label={t("agents.description")}>
                    <input aria-label={t("agents.description")} value={draft.description} disabled={disabled} onChange={(event) => update("description", event.target.value)} onBlur={flushPendingEdit} style={controlStyle} />
                  </Field>
                  <Field label={t("agents.prompt")}>
                    <textarea className="agents-system-prompt" aria-label={t("agents.prompt")} value={draft.systemPrompt} disabled={disabled} onChange={(event) => update("systemPrompt", event.target.value)} onBlur={flushPendingEdit} style={{ ...controlStyle, height: 195, minHeight: 195, maxHeight: "60vh", padding: 9, overflow: "auto", resize: disabled ? "none" : "vertical", lineHeight: 1.5 }} />
                  </Field>

                  <Field label={t("agents.tools")}>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: "8px 16px" }}>
                      {TOOL_OPTIONS.map((tool) => (
                        <Toggle key={tool} label={tool} disabled={disabled} checked={draft.tools.includes(tool)} onChange={(checked) => update("tools", checked ? [...draft.tools, tool] : draft.tools.filter((item) => item !== tool), { immediate: true })} />
                      ))}
                    </div>
                  </Field>

                  <Field label={t("agents.resources")}>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: "8px 20px" }}>
                      <Toggle label={t("agents.loadSkills")} disabled={disabled} checked={draft.loadSkills} onChange={(checked) => update("loadSkills", checked, { immediate: true })} />
                      <Toggle label={t("agents.loadExtensions")} disabled={disabled} checked={draft.loadExtensions} onChange={(checked) => update("loadExtensions", checked, { immediate: true })} />
                    </div>
                  </Field>

                  <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "minmax(0, 1.5fr) minmax(120px, 0.75fr) minmax(100px, 0.5fr)", gap: 12 }}>
                    <Field label={t("agents.model")}>
                      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                        <ModelSelector
                          options={modelSelectorOptions}
                          value={selectedModel}
                          onChange={(provider, modelId) => update("model", `${provider}/${modelId}`, { immediate: true })}
                          onClear={() => update("model", undefined, { immediate: true })}
                          emptyLabel={modelsLoading ? t("agents.modelsLoading") : t("agents.inherit")}
                          selectedLabel={draft.model && !selectedModelAvailable ? t("agents.modelUnavailable", { model: draft.model }) : undefined}
                          disabled={disabled || modelsLoading || (modelOptions.length === 0 && !draft.model)}
                          ariaLabel={t("agents.model")}
                          variant="field"
                          placement="auto"
                        />
                        {modelsError && <span style={{ color: "#ef4444", fontSize: 10 }}>{modelsError}</span>}
                      </div>
                    </Field>
                    <Field label={t("agents.thinking")}>
                      <select aria-label={t("agents.thinking")} value={draft.thinking ?? ""} disabled={disabled} onChange={(event) => update("thinking", (event.target.value || undefined) as EditableProfile["thinking"], { immediate: true })} style={controlStyle}>
                        {THINKING_OPTIONS.map((value) => <option key={value || "default"} value={value}>{value || t("agents.inherit")}</option>)}
                      </select>
                    </Field>
                    <Field label={t("agents.maxTurns")}>
                      <input aria-label={t("agents.maxTurns")} type="number" min={1} value={draft.maxTurns ?? ""} disabled={disabled} onChange={(event) => update("maxTurns", event.target.value ? Number(event.target.value) : undefined)} onBlur={flushPendingEdit} style={controlStyle} />
                    </Field>
                  </div>

                  <div style={{ display: "flex", flexWrap: "wrap", gap: "10px 20px" }}>
                    <Toggle label={t("agents.inheritContext")} disabled={disabled} checked={draft.inheritContext} onChange={(checked) => update("inheritContext", checked, { immediate: true })} />
                    <Toggle label={t("agents.background")} disabled={disabled} checked={draft.runInBackground} onChange={(checked) => update("runInBackground", checked, { immediate: true })} />
                  </div>
                </ConfigDetailStack>
              )}
          </ConfigDetailStack>
        </ConfigDetail>
      </ConfigSplitView>
      <ConfigFooter status={(settingsError || error) && <span role="alert" style={{ color: "#ef4444" }}>{settingsError || error}</span>}>
        {(creating || Boolean(error)) && (
          <ConfigButton
            variant="primary"
            onClick={() => void save()}
            disabled={saving || savedOk || toggling || !draft.name.trim()}
            className={savedOk ? "is-success" : undefined}
          >
            {savedOk && (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" className="config-button-success-icon">
                <polyline points="20 6 9 17 4 12" />
              </svg>
            )}
            <span>{savedOk ? t("i18n.saved") : saving ? t("agents.saving") : t("agents.save")}</span>
          </ConfigButton>
        )}
      </ConfigFooter>
    </ConfigPanelShell>
  );
}
