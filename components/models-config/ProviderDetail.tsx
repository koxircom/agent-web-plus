"use client";

import { useState, useEffect, useCallback, useDeferredValue, useMemo, useRef } from "react";
import type { DiscoveredModel } from "@/lib/model-discovery";
import { useI18n } from "@/hooks/useI18n";
import { useInlineConfirm } from "@/hooks/useInlineConfirm";
import { TrashConfirmIconButton } from "../TrashConfirmIconButton";
import {
  ConfigDetailActions,
  ConfigDetailHeader,
  ConfigDetailHeaderInfo,
} from "../SettingsUi";
import type { EnabledModelsController } from "../EnabledModelsSection";
import { CustomProviderModelsSection } from "./CustomProviderModelsSection";
import { API_OPTIONS, type ModelDiscoveryState, type ProviderEntry } from "./models-config-types";
import {
  Field,
  HeaderListEditor,
  SectionTitle,
  SecretTextInput,
  Select,
  TextInput,
  inputStyle,
} from "./ModelsConfigFields";

function ProviderDeleteIconAction({
  providerName,
  disabled,
  onDelete,
}: {
  providerName: string;
  disabled: boolean;
  onDelete: () => void;
}) {
  const { t } = useI18n();
  const deleteConfirm = useInlineConfirm({ disabled });
  const confirmKey = `provider:${providerName}`;
  return (
    <TrashConfirmIconButton
      confirmId={confirmKey}
      confirming={deleteConfirm.isConfirming(confirmKey)}
      idleLabel={t("i18n.delete")}
      confirmLabel={t("i18n.confirmDelete")}
      disabled={disabled}
      onClick={() => deleteConfirm.armOrConfirm(confirmKey, onDelete)}
    />
  );
}

// ── Provider detail ───────────────────────────────────────────────────────────

export function ProviderDetail({
  name,
  provider,
  onChange,
  onRename,
  onDelete,
  onAddModels,
  enabledModels,
  disabled = false,
  onAddModel,
  onSelectModel,
  onMoveModel,
  onSortModels,
  onDeleteModels,
}: {
  name: string;
  provider: ProviderEntry;
  onChange: (p: ProviderEntry) => void;
  onRename: (n: string) => void;
  onDelete: () => void;
  onAddModels: (models: DiscoveredModel[]) => void;
  enabledModels: EnabledModelsController;
  disabled?: boolean;
  onAddModel: () => void;
  onSelectModel: (index: number) => void;
  onMoveModel: (from: number, to: number) => void;
  onSortModels: () => void;
  onDeleteModels: (indices: number[]) => void;
}) {
  const { t } = useI18n();
  const [editingName, setEditingName] = useState(name);
  const [discoveryState, setDiscoveryState] = useState<ModelDiscoveryState>({ phase: "idle" });
  const [discoveryQuery, setDiscoveryQuery] = useState("");
  const [selectedModelIds, setSelectedModelIds] = useState<string[]>([]);
  const discoveryRequestIdRef = useRef(0);
  const selectShownRef = useRef<HTMLInputElement>(null);
  useEffect(() => setEditingName(name), [name]);
  const set = <K extends keyof ProviderEntry>(k: K, v: ProviderEntry[K]) => onChange({ ...provider, [k]: v });

  useEffect(() => {
    if (!provider.api) onChange({ ...provider, api: "openai-completions" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider.api]);

  useEffect(() => {
    discoveryRequestIdRef.current += 1;
    setDiscoveryState({ phase: "idle" });
    setDiscoveryQuery("");
    setSelectedModelIds([]);
  }, [name, provider.baseUrl, provider.api, provider.apiKey]);

  const handleDiscoverModels = useCallback(async () => {
    if (!provider.baseUrl?.trim() || discoveryState.phase === "loading") return;
    const requestId = ++discoveryRequestIdRef.current;
    setDiscoveryState({ phase: "loading" });
    setSelectedModelIds([]);
    try {
      const res = await fetch("/api/models-config/discover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerName: name, provider: { ...provider, models: undefined } }),
      });
      const data = await res.json() as { models?: DiscoveredModel[]; endpoint?: string; error?: string };
      if (requestId !== discoveryRequestIdRef.current) return;
      if (!res.ok || data.error || !data.models) {
        setDiscoveryState({ phase: "error", message: data.error ?? `HTTP ${res.status}` });
        return;
      }
      setDiscoveryState({ phase: "success", models: data.models, endpoint: data.endpoint ?? provider.baseUrl });
    } catch (error) {
      if (requestId !== discoveryRequestIdRef.current) return;
      setDiscoveryState({ phase: "error", message: error instanceof Error ? error.message : String(error) });
    }
  }, [discoveryState.phase, name, provider]);

  const deferredDiscoveryQuery = useDeferredValue(discoveryQuery);
  const isDiscoveryFiltering = discoveryQuery !== deferredDiscoveryQuery;
  const existingModelIds = useMemo(
    () => new Set((provider.models ?? []).map((model) => model.id)),
    [provider.models],
  );
  const selectedModelIdSet = useMemo(() => new Set(selectedModelIds), [selectedModelIds]);
  const discoveredModels = useMemo(
    () => (discoveryState.phase === "success" ? discoveryState.models : []),
    [discoveryState],
  );
  const normalizedDiscoveryQuery = deferredDiscoveryQuery.trim().toLocaleLowerCase();
  const filteredDiscoveredModels = useMemo(
    () => (!normalizedDiscoveryQuery
      ? discoveredModels
      : discoveredModels.filter((model) => model.id.toLocaleLowerCase().includes(normalizedDiscoveryQuery)
        || model.name?.toLocaleLowerCase().includes(normalizedDiscoveryQuery))),
    [discoveredModels, normalizedDiscoveryQuery],
  );
  const shownDiscoveredModels = useMemo(
    () => filteredDiscoveredModels.slice(0, 300),
    [filteredDiscoveredModels],
  );
  const selectableShownIds = useMemo(
    () => shownDiscoveredModels
      .filter((model) => !existingModelIds.has(model.id))
      .map((model) => model.id),
    [existingModelIds, shownDiscoveredModels],
  );
  const selectedCount = useMemo(
    () => selectedModelIds.filter((id) => !existingModelIds.has(id)).length,
    [existingModelIds, selectedModelIds],
  );
  const allShownSelected = useMemo(
    () => selectableShownIds.length > 0 && selectableShownIds.every((id) => selectedModelIdSet.has(id)),
    [selectableShownIds, selectedModelIdSet],
  );
  const someShownSelected = useMemo(
    () => !allShownSelected && selectableShownIds.some((id) => selectedModelIdSet.has(id)),
    [allShownSelected, selectableShownIds, selectedModelIdSet],
  );

  useEffect(() => {
    if (selectShownRef.current) selectShownRef.current.indeterminate = someShownSelected;
  }, [someShownSelected]);

  const toggleDiscoveredModel = (id: string) => {
    setSelectedModelIds((current) => current.includes(id)
      ? current.filter((entry) => entry !== id)
      : [...current, id]);
  };

  const toggleShownModels = () => {
    const shownIds = new Set(selectableShownIds);
    setSelectedModelIds((current) => allShownSelected
      ? current.filter((id) => !shownIds.has(id))
      : Array.from(new Set([...current, ...selectableShownIds])));
  };

  const addSelectedModels = () => {
    if (discoveryState.phase !== "success") return;
    const selected = new Set(selectedModelIds);
    const additions = discoveryState.models.filter((model) => selected.has(model.id) && !existingModelIds.has(model.id));
    if (additions.length === 0) return;
    onAddModels(additions);
    setSelectedModelIds([]);
  };

  const discoveryContent = discoveryState.phase === "error" ? (
    <div className="custom-models-discovery-box is-error">
      <div className="custom-models-discovery-error-row">
        <span>{discoveryState.message}</span>
        <button
          type="button"
          className="custom-models-discovery-close"
          onClick={() => setDiscoveryState({ phase: "idle" })}
          aria-label={t("i18n.close")}
        >
          {t("i18n.close")}
        </button>
      </div>
    </div>
  ) : discoveryState.phase === "success" ? (
    <div className="custom-models-discovery-box">
      <div className="custom-models-discovery-top">
        <input
          value={discoveryQuery}
          onChange={(event) => setDiscoveryQuery(event.target.value)}
          placeholder={t("models.discoveryFilterPlaceholder", { count: discoveryState.models.length })}
          aria-label={t("models.discoveryFilter")}
          style={{ ...inputStyle, flex: 1, minWidth: 0 }}
        />
        <button
          type="button"
          className="custom-models-discovery-close"
          onClick={() => {
            setDiscoveryState({ phase: "idle" });
            setSelectedModelIds([]);
          }}
        >
          {t("i18n.close")}
        </button>
      </div>

      <div aria-busy={isDiscoveryFiltering || undefined} style={{ maxHeight: 220, overflowY: "auto", border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg-panel)", opacity: isDiscoveryFiltering ? 0.72 : 1 }}>
        <label
          style={{
            minHeight: 32, padding: "5px 9px", display: "flex", alignItems: "center", gap: 8,
            position: "sticky", top: 0, zIndex: 1, borderBottom: "1px solid var(--border)",
            background: "var(--bg)", cursor: selectableShownIds.length ? "pointer" : "default",
            color: "var(--text-muted)", fontSize: 10, fontWeight: 600,
          }}
        >
          <input
            ref={selectShownRef}
            type="checkbox"
            checked={allShownSelected}
            disabled={selectableShownIds.length === 0}
            onChange={toggleShownModels}
            style={{ width: 13, height: 13, accentColor: "var(--accent)", flexShrink: 0 }}
          />
          {t("models.discoverySelectShown")}
        </label>
        {shownDiscoveredModels.length === 0 ? (
          <div style={{ padding: 12, color: "var(--text-dim)", fontSize: 11 }}>{t("models.discoveryNoMatches")}</div>
        ) : shownDiscoveredModels.map((model, index) => {
          const alreadyAdded = existingModelIds.has(model.id);
          const checked = selectedModelIdSet.has(model.id);
          return (
            <label
              key={model.id}
              style={{
                minHeight: 36, padding: "6px 9px", display: "flex", alignItems: "center", gap: 8,
                borderTop: index === 0 ? "none" : "1px solid var(--border)", cursor: alreadyAdded ? "default" : "pointer",
                opacity: alreadyAdded ? 0.65 : 1,
              }}
            >
              <input
                type="checkbox"
                checked={checked || alreadyAdded}
                disabled={alreadyAdded}
                onChange={() => toggleDiscoveredModel(model.id)}
                style={{ width: 13, height: 13, accentColor: "var(--accent)", flexShrink: 0 }}
              />
              <span style={{ minWidth: 0, flex: 1 }}>
                <span style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--text)", fontSize: 11 }}>{model.name ?? model.id}</span>
                {model.name && <code style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--text-dim)", fontSize: 10, fontFamily: "var(--font-mono)" }}>{model.id}</code>}
              </span>
              {alreadyAdded && <span style={{ color: "var(--text-dim)", fontSize: 10 }}>{t("models.discoveryAdded")}</span>}
            </label>
          );
        })}
      </div>

      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
        <span title={discoveryState.endpoint} style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--text-dim)", fontSize: 10 }}>
          {filteredDiscoveredModels.length > shownDiscoveredModels.length
            ? t("models.discoveryShowing", { shown: shownDiscoveredModels.length, total: filteredDiscoveredModels.length })
            : t("models.discoveryFetched", { count: discoveryState.models.length })}
        </span>
        <button
          type="button"
          onClick={addSelectedModels}
          disabled={selectedCount === 0}
          style={{ height: 28, padding: "0 11px", border: "none", borderRadius: 5, background: selectedCount ? "var(--accent)" : "var(--bg-panel)", color: selectedCount ? "var(--accent-contrast)" : "var(--text-dim)", cursor: selectedCount ? "pointer" : "not-allowed", fontSize: 11, fontWeight: 600, whiteSpace: "nowrap" }}
        >
          {selectedCount
            ? t("models.discoveryAddSelectedCount", { count: selectedCount })
            : t("models.discoveryAddSelected")}
        </button>
      </div>
    </div>
  ) : null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div className="config-detail-heading">
        <ConfigDetailHeader>
          <ConfigDetailHeaderInfo>
            <SectionTitle>{t("i18n.provider")}</SectionTitle>
          </ConfigDetailHeaderInfo>
          <ConfigDetailActions>
            <ProviderDeleteIconAction providerName={name} disabled={disabled} onDelete={onDelete} />
          </ConfigDetailActions>
        </ConfigDetailHeader>
      </div>

      <div className="custom-provider-fields-grid">
        <Field label={t("i18n.providerName")}>
          <TextInput value={editingName} onChange={setEditingName} placeholder="provider-name" mono />
          {editingName !== name && editingName.trim() && (
            <button onClick={() => onRename(editingName.trim())}
              style={{ marginTop: 4, padding: "3px 10px", background: "var(--accent)", border: "none", borderRadius: 4, color: "var(--accent-contrast)", cursor: "pointer", fontSize: 11, alignSelf: "flex-start" }}>
              {t("i18n.rename")}
            </button>
          )}
        </Field>

        <Field label="API">
          <Select value={provider.api ?? "openai-completions"} onChange={(v) => set("api", v)} options={API_OPTIONS} required />
        </Field>
      </div>

      <div className="custom-provider-fields-grid">
        <Field label="Base URL">
          <TextInput value={provider.baseUrl ?? ""} onChange={(v) => set("baseUrl", v || undefined)}
            placeholder="https://api.example.com/v1" mono />
        </Field>

        <Field label="API Key">
          <SecretTextInput value={provider.apiKey ?? ""} onChange={(v) => set("apiKey", v || undefined)}
            placeholder="环境变量名、!Shell命令 或密钥原文" mono />
          <span style={{ fontSize: 10, color: "var(--text-dim)", marginTop: 2 }}>
            以 <code style={{ fontFamily: "var(--font-mono)" }}>!</code> 开头可执行 Shell 命令获取密钥，也可直接填写环境变量名
          </span>
        </Field>
      </div>

      <Field label="Headers">
        <HeaderListEditor
          headers={provider.headers}
          onChange={(headers) => set("headers", headers)}
        />
        <span style={{ fontSize: 10, color: "var(--text-dim)", marginTop: 2 }}>
          Added to every request from this provider (e.g. User-Agent). Useful for gateways with bot detection.
        </span>
      </Field>

      <CustomProviderModelsSection
        providerName={name}
        models={provider.models ?? []}
        enabledModels={enabledModels}
        disabled={disabled}
        canDiscover={Boolean(provider.baseUrl?.trim())}
        discoveryLoading={discoveryState.phase === "loading"}
        onDiscover={handleDiscoverModels}
        discoveryContent={discoveryContent}
        onAddModel={onAddModel}
        onSelectModel={onSelectModel}
        onMoveModel={onMoveModel}
        onSortModels={onSortModels}
        onDeleteModels={onDeleteModels}
      />

    </div>
  );
}
