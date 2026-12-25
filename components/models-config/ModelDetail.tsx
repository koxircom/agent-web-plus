"use client";

import { useState, useEffect, useCallback, useId, useRef } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useInlineConfirm } from "@/hooks/useInlineConfirm";
import { TrashConfirmIconButton } from "../TrashConfirmIconButton";
import type { ModelCatalogPreset, ModelCatalogRecommendation } from "@/lib/model-catalog";
import {
  fillEmptyModelFields,
  hasModelCostDraftValue,
  modelCostToDraft,
  parseCompleteModelCost,
  setCompatBool,
  type ModelCostDraft,
  type ModelCostKey,
} from "../models-config-helpers";
import {
  ConfigButton,
  ConfigDetail,
  ConfigDetailActions,
  ConfigDetailHeader,
  ConfigDetailHeaderInfo,
  ConfigDetailStack,
} from "../SettingsUi";
import {
  API_OPTIONS,
  type ModelCatalogState,
  type ModelEntry,
  type ModelTestState,
  type ProviderEntry,
} from "./models-config-types";
import {
  Check,
  Field,
  HeaderListEditor,
  NumInput,
  SectionTitle,
  Select,
  TextInput,
  effectiveCompat,
  hasDeepseekCompat,
  setDeepseekCompat,
} from "./ModelsConfigFields";
import { ThinkingLevelMapEditor } from "./ThinkingLevelMapEditor";

export { fillEmptyModelFields } from "../models-config-helpers";

function ModelDeleteIconAction({
  modelKey,
  onDelete,
}: {
  modelKey: string;
  onDelete: () => void;
}) {
  const { t } = useI18n();
  const deleteConfirm = useInlineConfirm();
  const confirmKey = `model:${modelKey}`;
  return (
    <TrashConfirmIconButton
      confirmId={confirmKey}
      confirming={deleteConfirm.isConfirming(confirmKey)}
      idleLabel={t("i18n.remove")}
      confirmLabel={t("i18n.confirmDelete")}
      onClick={() => deleteConfirm.armOrConfirm(confirmKey, onDelete)}
    />
  );
}

export function ModelDetail({
  providerName,
  provider,
  model,
  onChange,
  onDelete,
  onBack,
}: {
  providerName: string;
  provider: ProviderEntry;
  model: ModelEntry;
  onChange: (m: ModelEntry) => void;
  onDelete: () => void;
  onBack?: () => void;
}) {
  const [testState, setTestState] = useState<ModelTestState>({ phase: "idle" });
  const { t } = useI18n();
  const [catalogState, setCatalogState] = useState<ModelCatalogState>({ phase: "idle" });
  const [costEditing, setCostEditing] = useState(false);
  const [costDraft, setCostDraft] = useState<ModelCostDraft>(() => modelCostToDraft(model.cost));
  const [builtinPricingState, setBuiltinPricingState] = useState<{ phase: "idle" | "loading" | "done" | "error"; message?: string }>({ phase: "idle" });
  const costDraftRef = useRef(costDraft);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const catalogRequestIdRef = useRef(0);
  const catalogUndoRef = useRef<ModelEntry | null>(null);
  const pricingRequestIdRef = useRef(0);
  const pricingAbortRef = useRef<AbortController | null>(null);
  const costTemplateRef = useRef(model.cost);
  const set = <K extends keyof ModelEntry>(k: K, v: ModelEntry[K]) => onChange({ ...model, [k]: v });
  const setCost = (key: ModelCostKey, value: string) => {
    const nextDraft = { ...costDraftRef.current, [key]: value };
    const completeCost = parseCompleteModelCost(nextDraft);
    const nextModel = { ...model };
    costDraftRef.current = nextDraft;
    setCostDraft(nextDraft);
    if (completeCost) {
      nextModel.cost = { ...(costTemplateRef.current ?? {}), ...completeCost };
      costTemplateRef.current = nextModel.cost;
    } else {
      delete nextModel.cost;
    }
    onChange(nextModel);
  };
  const applyPricingMatch = useCallback((match: {
    cost: { input: number; output: number; cacheRead: number; cacheWrite: number; tiers?: unknown[] };
    contextWindow?: number;
    maxTokens?: number;
  }) => {
    const nextModel: ModelEntry = {
      ...model,
      cost: structuredClone(match.cost),
      ...(model.contextWindow === undefined && match.contextWindow !== undefined ? { contextWindow: match.contextWindow } : {}),
      ...(model.maxTokens === undefined && match.maxTokens !== undefined ? { maxTokens: match.maxTokens } : {}),
    };
    onChange(nextModel);
    const nextDraft = modelCostToDraft(nextModel.cost);
    costDraftRef.current = nextDraft;
    setCostDraft(nextDraft);
    setCostEditing(false);
  }, [model, onChange]);

  const handleRefreshOfficialPricing = useCallback(async () => {
    const query = model.id.trim();
    if (!query || builtinPricingState.phase === "loading") return;
    const requestId = ++pricingRequestIdRef.current;
    pricingAbortRef.current?.abort();
    const controller = new AbortController();
    pricingAbortRef.current = controller;
    setBuiltinPricingState({ phase: "loading" });
    try {
      const params = new URLSearchParams({
        pricing: "1",
        refresh: "1",
        q: query,
        provider: providerName,
        ...(provider.baseUrl ? { baseUrl: provider.baseUrl } : {}),
      });
      const res = await fetch(`/api/models-config/catalog?${params}`, { signal: controller.signal });
      const data = await res.json() as {
        source?: string;
        match?: {
          provider: string;
          modelId: string;
          contextWindow?: number;
          maxTokens?: number;
          cost: { input: number; output: number; cacheRead: number; cacheWrite: number; tiers?: unknown[] };
        } | null;
        remoteError?: string;
        error?: string;
      };
      if (controller.signal.aborted || requestId !== pricingRequestIdRef.current) return;
      if (!res.ok || data.error) {
        setBuiltinPricingState({ phase: "error", message: data.error ?? `HTTP ${res.status}` });
        return;
      }
      if (!data.match) {
        setBuiltinPricingState({ phase: "error", message: t("models.builtinPricingNotFound") });
        return;
      }
      applyPricingMatch(data.match);
      const isFallback = data.source !== "models.dev";
      setBuiltinPricingState({
        phase: "done",
        message: t(isFallback ? "models.officialPricingFallback" : "models.officialPricingRefreshed", {
          provider: data.match.provider,
          modelId: data.match.modelId,
          tiers: Array.isArray(data.match.cost.tiers) && data.match.cost.tiers.length > 0 ? t("models.builtinPricingWithTiers") : "",
        }),
      });
    } catch (error) {
      if (controller.signal.aborted || requestId !== pricingRequestIdRef.current) return;
      setBuiltinPricingState({ phase: "error", message: error instanceof Error ? error.message : String(error) });
    } finally {
      if (pricingAbortRef.current === controller) pricingAbortRef.current = null;
    }
  }, [applyPricingMatch, builtinPricingState.phase, model.id, provider.baseUrl, providerName, t]);

  const handleApplyBuiltinPricing = useCallback(async () => {
    const query = model.id.trim();
    if (!query || builtinPricingState.phase === "loading") return;
    const requestId = ++pricingRequestIdRef.current;
    pricingAbortRef.current?.abort();
    const controller = new AbortController();
    pricingAbortRef.current = controller;
    setBuiltinPricingState({ phase: "loading" });
    try {
      const params = new URLSearchParams({ builtin: "1", q: query, provider: providerName });
      const res = await fetch(`/api/models-config/catalog?${params}`, { signal: controller.signal });
      const data = await res.json() as {
        match?: {
          provider: string;
          modelId: string;
          contextWindow?: number;
          maxTokens?: number;
          cost: { input: number; output: number; cacheRead: number; cacheWrite: number; tiers?: unknown[] };
        } | null;
        error?: string;
      };
      if (controller.signal.aborted || requestId !== pricingRequestIdRef.current) return;
      if (!res.ok || data.error) {
        setBuiltinPricingState({ phase: "error", message: data.error ?? `HTTP ${res.status}` });
        return;
      }
      if (!data.match) {
        setBuiltinPricingState({ phase: "error", message: t("models.builtinPricingNotFound") });
        return;
      }
      applyPricingMatch(data.match);
      setBuiltinPricingState({
        phase: "done",
        message: t("models.builtinPricingApplied", {
          provider: data.match.provider,
          modelId: data.match.modelId,
          tiers: Array.isArray(data.match.cost.tiers) && data.match.cost.tiers.length > 0 ? t("models.builtinPricingWithTiers") : "",
        }),
      });
    } catch (error) {
      if (controller.signal.aborted || requestId !== pricingRequestIdRef.current) return;
      setBuiltinPricingState({ phase: "error", message: error instanceof Error ? error.message : String(error) });
    } finally {
      if (pricingAbortRef.current === controller) pricingAbortRef.current = null;
    }
  }, [applyPricingMatch, builtinPricingState.phase, model.id, providerName, t]);

  const toggleCostEditing = () => {
    if (costEditing) {
      setCostEditing(false);
      return;
    }
    costTemplateRef.current = model.cost;
    const nextDraft = modelCostToDraft(model.cost);
    costDraftRef.current = nextDraft;
    setCostDraft(nextDraft);
    setCostEditing(true);
  };
  const testSummary = (() => {
    if (testState.phase === "idle") return null;
     if (testState.phase === "testing") return t("i18n.testingModel");
    const meta = [
      testState.latencyMs !== undefined ? `${testState.latencyMs}ms` : null,
      testState.status !== undefined ? `HTTP ${testState.status}` : null,
    ].filter(Boolean);
    if (testState.phase === "success") {
       return [t("i18n.connected"), ...meta, testState.responseText || null].filter(Boolean).join(" · ");
    }
     return [t("i18n.failed"), ...meta, testState.message].filter(Boolean).join(" · ");
  })();

  useEffect(() => {
    pricingRequestIdRef.current += 1;
    pricingAbortRef.current?.abort();
    pricingAbortRef.current = null;
    setTestState({ phase: "idle" });
    setBuiltinPricingState({ phase: "idle" });
    return () => {
      pricingAbortRef.current?.abort();
    };
  }, [providerName, provider.baseUrl, provider.api, provider.apiKey, model.id, model.api]);

  useEffect(() => {
    catalogRequestIdRef.current += 1;
    setCatalogState({ phase: "idle" });
    catalogUndoRef.current = null;
  }, [providerName, provider.baseUrl, model.id]);

  const handleTest = useCallback(async () => {
    if (!model.id.trim() || testState.phase === "testing") return;
    setTestState({ phase: "testing" });
    try {
      const res = await fetch("/api/models-config/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerName, provider, model }),
      });
      const d = await res.json() as {
        ok?: boolean;
        error?: string;
        latencyMs?: number;
        status?: number;
        responseText?: string;
      };
      if (!res.ok || !d.ok) {
        setTestState({
          phase: "error",
          message: d.error ?? `HTTP ${res.status}`,
          latencyMs: d.latencyMs,
          status: d.status,
        });
        return;
      }
      setTestState({
        phase: "success",
        latencyMs: d.latencyMs,
        status: d.status,
        responseText: d.responseText,
      });
    } catch (e) {
      setTestState({ phase: "error", message: e instanceof Error ? e.message : String(e) });
    }
  }, [model, provider, providerName, testState.phase]);

  const handleCatalogFill = useCallback(async () => {
    const query = model.id.trim();
    if (!query || catalogState.phase === "loading") return;
    const requestId = ++catalogRequestIdRef.current;
    setCatalogState({ phase: "loading" });
    try {
      const params = new URLSearchParams({ q: query, provider: providerName, limit: "50" });
      if (provider.baseUrl?.trim()) params.set("baseUrl", provider.baseUrl.trim());
      const res = await fetch(`/api/models-config/catalog?${params}`);
      const data = await res.json() as { recommendation?: ModelCatalogRecommendation; error?: string };
      if (requestId !== catalogRequestIdRef.current) return;
      if (!res.ok || data.error || !data.recommendation) {
        setCatalogState({ phase: "error", message: data.error ?? `HTTP ${res.status}` });
        return;
      }
      const filled = fillEmptyModelFields(model, data.recommendation.preset);
      if (filled.appliedCount > 0) {
        catalogUndoRef.current = model;
        onChange(filled.model);
      }
      setCostEditing(false);
      setCatalogState({
        phase: "success",
        recommendation: data.recommendation,
        appliedCount: filled.appliedCount,
      });
    } catch (error) {
      if (requestId !== catalogRequestIdRef.current) return;
      setCatalogState({ phase: "error", message: error instanceof Error ? error.message : String(error) });
    }
  }, [catalogState.phase, model, onChange, provider.baseUrl, providerName]);

  const undoCatalogFill = () => {
    const previous = catalogUndoRef.current;
    if (!previous) return;
    catalogUndoRef.current = null;
    onChange(previous);
    setCatalogState({ phase: "idle" });
  };

  const catalogResultSummary = (() => {
    if (catalogState.phase !== "success") return null;
    const { recommendation, appliedCount } = catalogState;
    const applied = appliedCount > 0
      ? t("models.catalogFilled", { count: appliedCount })
      : t("models.catalogNoEmptyFields");
    if (recommendation.price.status === "unreliable") {
      const price = recommendation.price.reason === "no-exact-match"
        ? t("models.catalogNoExactMatch")
        : t("models.catalogPriceUnreliable");
      return `${applied} · ${price}`;
    }
    const price = recommendation.price.method === "provider"
      ? t("models.catalogPriceProvider", { provider: recommendation.price.providerName ?? recommendation.price.providerId ?? providerName })
      : recommendation.price.method === "base-url"
        ? t("models.catalogPriceBaseUrl", { provider: recommendation.price.providerName ?? recommendation.price.providerId ?? providerName })
        : t("models.catalogPriceConsensus", {
            support: recommendation.price.support,
            total: recommendation.price.total,
          });
    return `${applied} · ${price}`;
  })();
  const catalogStatusText = catalogState.phase === "error"
    ? catalogState.message
    : catalogResultSummary;
  const catalogStatusColor = catalogState.phase === "error"
    ? "#ef4444"
    : catalogState.phase === "success" && catalogState.recommendation.price.status === "unreliable"
      ? "#d97706"
      : "var(--text-dim)";
  const costFields = [
    { key: "input", label: t("models.costInput") },
    { key: "output", label: t("models.costOutput") },
    { key: "cacheRead", label: t("models.costCacheRead") },
    { key: "cacheWrite", label: t("models.costCacheWrite") },
  ] as const;
  const formatCost = (key: ModelCostKey): string => {
    const value = model.cost?.[key];
    return value === undefined ? t("models.notProvided") : `$${String(value)}`;
  };
  const remainingCompatKeys = new Set(Object.keys(model.compat ?? {}));
  let compatibilityOverrideCount = 0;
  if (hasDeepseekCompat(model)) {
    compatibilityOverrideCount += 1;
    remainingCompatKeys.delete("thinkingFormat");
    remainingCompatKeys.delete("requiresReasoningContentOnAssistantMessages");
  }
  if (Object.prototype.hasOwnProperty.call(model.compat ?? {}, "supportsDeveloperRole")) {
    compatibilityOverrideCount += 1;
    remainingCompatKeys.delete("supportsDeveloperRole");
  }
  compatibilityOverrideCount += remainingCompatKeys.size;
  const advancedSummaryParts = [
    model.api ? `API: ${model.api}` : null,
    Object.keys(model.headers ?? {}).length
      ? t("models.headersSummary", { count: Object.keys(model.headers ?? {}).length })
      : null,
    compatibilityOverrideCount
      ? t("models.compatSummary", { count: compatibilityOverrideCount })
      : null,
    Object.keys(model.thinkingLevelMap ?? {}).length
      ? t("models.thinkingSummary", { count: Object.keys(model.thinkingLevelMap ?? {}).length })
      : null,
  ].filter((part): part is string => Boolean(part));
  const advancedSummary = advancedSummaryParts.length
    ? advancedSummaryParts.join(" · ")
    : t("models.providerDefaults");

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <ConfigDetailHeader>
        <ConfigDetailHeaderInfo>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            {onBack && (
              <ConfigButton
                size="small"
                className="models-detail-back-button"
                onClick={onBack}
                title={t("models.backToProvider", { provider: providerName })}
              >
                ← {providerName}
              </ConfigButton>
            )}
            <SectionTitle>{t("i18n.model")}</SectionTitle>
          </div>
        </ConfigDetailHeaderInfo>
        <ConfigDetailActions>
          {testSummary && (
            <span
              title={testSummary}
              style={{
                maxWidth: 260,
                height: 28,
                padding: "0 8px",
                border: `1px solid ${testState.phase === "error" ? "#fecaca" : testState.phase === "success" ? "#bbf7d0" : "var(--border)"}`,
                borderRadius: 4,
                background: testState.phase === "error" ? "#fee2e2" : testState.phase === "success" ? "#dcfce7" : "#e5e7eb",
                color: "#111827",
                fontSize: 11,
                display: "inline-flex",
                alignItems: "center",
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
                boxSizing: "border-box",
              }}
            >
              {testSummary}
            </span>
          )}
          <ConfigButton
            size="small"
            variant={testState.phase === "success" ? "primary" : "secondary"}
            onClick={testState.phase === "success" ? () => setTestState({ phase: "idle" }) : handleTest}
            disabled={!model.id.trim() || testState.phase === "testing"}
            title={t("i18n.testConnection")}
            className={testState.phase === "success" ? "is-success" : undefined}
          >
            {testState.phase === "success" && (
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="20 6 9 17 4 12" />
              </svg>
            )}
             {testState.phase === "testing" ? t("i18n.checking") : testState.phase === "success" ? t("common.ok") : t("i18n.test")}
          </ConfigButton>
          <ModelDeleteIconAction modelKey={`${providerName}:${model.id}`} onDelete={onDelete} />
        </ConfigDetailActions>
      </ConfigDetailHeader>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
        <Field label="ID *"><TextInput value={model.id} onChange={(v) => set("id", v)} placeholder="model-id" mono /></Field>
        <Field label="Name"><TextInput value={model.name ?? ""} onChange={(v) => set("name", v || undefined)} placeholder="Display name" /></Field>
      </div>

      <div style={{ padding: "2px 0" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <button
            onClick={() => void handleCatalogFill()}
            disabled={!model.id.trim() || catalogState.phase === "loading"}
            style={{
              height: 28, padding: "0 10px", border: "1px solid var(--border)", borderRadius: 5,
              background: "var(--bg-panel)",
              color: !model.id.trim() || catalogState.phase === "loading" ? "var(--text-dim)" : "var(--text-muted)",
              cursor: !model.id.trim() || catalogState.phase === "loading" ? "not-allowed" : "pointer",
              fontSize: 11,
            }}
          >
            {catalogState.phase === "loading" ? t("models.catalogFilling") : t("models.catalogFill")}
          </button>
          <a
            href="https://github.com/anomalyco/models.dev"
            target="_blank"
            rel="noreferrer"
            style={{ marginLeft: "auto", color: "var(--text-dim)", fontSize: 10, textDecoration: "none" }}
          >
            {t("models.catalogSource")}
          </a>
        </div>

        {catalogStatusText && (
          <div
            aria-live="polite"
            style={{
              marginTop: 8, display: "flex", alignItems: "center",
              justifyContent: "space-between", gap: 8, color: catalogStatusColor, fontSize: 10,
            }}
          >
            <span
              title={catalogStatusText}
              style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
            >
              {catalogStatusText}
            </span>
            {catalogUndoRef.current && (
              <button
                onClick={undoCatalogFill}
                style={{ flexShrink: 0, padding: "0 2px", border: "none", background: "none", color: "var(--accent)", cursor: "pointer", fontSize: 10 }}
              >
                {t("models.catalogUndo")}
              </button>
            )}
          </div>
        )}
      </div>

      <div>
        <SectionTitle>{t("models.capabilities")}</SectionTitle>
        <div style={{ display: "flex", gap: 20, flexWrap: "wrap", marginTop: 8 }}>
          <Check label={t("models.reasoning")} checked={model.reasoning ?? false} onChange={(v) => set("reasoning", v || undefined)} />
          <Check label={t("models.imageInput")} checked={model.input?.includes("image") ?? false}
            onChange={(v) => set("input", v ? ["text", "image"] : undefined)} />
        </div>
      </div>

      <section>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
          <SectionTitle>{t("models.modelSpecs")}</SectionTitle>
          <button
            type="button"
            onClick={toggleCostEditing}
            aria-expanded={costEditing}
            style={{ padding: "2px 4px", border: "none", background: "transparent", color: "var(--accent)", cursor: "pointer", fontSize: 10 }}
          >
            {costEditing ? t("models.finishEditingCosts") : t("models.editCosts")}
          </button>
        </div>

        <div style={{ marginTop: 10, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 10 }}>
          <Field label={t("models.contextWindow")}>
            <NumInput value={model.contextWindow !== undefined ? String(model.contextWindow) : ""}
              onChange={(v) => set("contextWindow", v ? parseInt(v) : undefined)} placeholder="128000" />
          </Field>
          <Field label={t("models.maxOutputTokens")}>
            <NumInput value={model.maxTokens !== undefined ? String(model.maxTokens) : ""}
              onChange={(v) => set("maxTokens", v ? parseInt(v) : undefined)} placeholder="16384" />
          </Field>
        </div>

        <div style={{ marginTop: 16 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
            <div style={{ fontSize: 10, color: "var(--text-dim)", fontWeight: 600, textTransform: "uppercase" }}>
              {t("models.costPerMillion")}
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <button
                type="button"
                data-pi-apply-builtin-pricing="true"
                onClick={() => void handleApplyBuiltinPricing()}
                disabled={!model.id.trim() || builtinPricingState.phase === "loading"}
                style={{ padding: "2px 6px", border: "1px solid var(--border)", borderRadius: 4, background: "var(--bg-panel)", color: "var(--text-muted)", cursor: !model.id.trim() || builtinPricingState.phase === "loading" ? "not-allowed" : "pointer", fontSize: 10 }}
              >
                {builtinPricingState.phase === "loading" ? t("models.applyingBuiltinPricing") : t("models.applyBuiltinPricing")}
              </button>
              <button
                type="button"
                data-pi-refresh-official-pricing="true"
                onClick={() => void handleRefreshOfficialPricing()}
                disabled={!model.id.trim() || builtinPricingState.phase === "loading"}
                style={{ padding: "2px 6px", border: "1px solid var(--border)", borderRadius: 4, background: "var(--bg-panel)", color: "var(--text-muted)", cursor: !model.id.trim() || builtinPricingState.phase === "loading" ? "not-allowed" : "pointer", fontSize: 10 }}
              >
                {builtinPricingState.phase === "loading" ? t("models.refreshingOfficialPricing") : t("models.refreshOfficialPricing")}
              </button>
            </div>
          </div>
          {builtinPricingState.message && (
            <div style={{ marginTop: 4, fontSize: 10, color: builtinPricingState.phase === "error" ? "#d97706" : "var(--text-dim)" }}>
              {builtinPricingState.message}
            </div>
          )}
          {costEditing ? (
            <div style={{ marginTop: 8, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(110px, 1fr))", gap: 8 }}>
              {costFields.map(({ key, label }) => (
                <Field key={key} label={label}>
                  <NumInput value={costDraft[key]} onChange={(v) => setCost(key, v)} placeholder="0" />
                </Field>
              ))}
              {hasModelCostDraftValue(costDraft) && !parseCompleteModelCost(costDraft) && (
                <div aria-live="polite" style={{ gridColumn: "1 / -1", color: "#d97706", fontSize: 10 }}>
                  {t("models.costAllRequired")}
                </div>
              )}
            </div>
          ) : (
            <div style={{ marginTop: 8, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(105px, 1fr))", gap: "8px 16px" }}>
              {costFields.map(({ key, label }) => {
                const missing = model.cost?.[key] === undefined;
                return (
                  <div key={key} style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 10, color: "var(--text-dim)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{label}</div>
                    <div style={{ marginTop: 3, color: missing ? "var(--text-dim)" : "var(--text)", fontSize: 12, fontFamily: "var(--font-mono)", fontVariantNumeric: "tabular-nums" }}>
                      {formatCost(key)}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      <section style={{ borderTop: "1px solid var(--border)", paddingTop: 4 }}>
        <button
          type="button"
          onClick={() => setAdvancedOpen((open) => !open)}
          aria-expanded={advancedOpen}
          aria-controls="model-advanced-settings"
          style={{
            width: "100%", minHeight: 48, padding: "8px 0", border: "none", background: "transparent",
            display: "grid", gridTemplateColumns: "minmax(0, 1fr) 18px", alignItems: "center", gap: 10,
            color: "var(--text)", cursor: "pointer", textAlign: "left",
          }}
        >
          <span style={{ minWidth: 0 }}>
            <span style={{ display: "block", fontSize: 11, fontWeight: 600 }}>{t("models.advancedSettings")}</span>
            <span style={{ display: "block", marginTop: 3, color: "var(--text-dim)", fontSize: 10, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {advancedSummary}
            </span>
          </span>
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            style={{ color: "var(--text-dim)", transform: advancedOpen ? "rotate(180deg)" : "none", transition: "transform 0.15s ease" }}
          >
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </button>

        {advancedOpen && (
          <div id="model-advanced-settings" style={{ display: "flex", flexDirection: "column", gap: 14, padding: "4px 0 16px" }}>
            <Field label={t("models.apiOverride")}>
              <Select value={model.api ?? ""} onChange={(v) => set("api", v || undefined)} options={API_OPTIONS} />
            </Field>

            <Field label={t("models.headers")}>
              <HeaderListEditor
                headers={model.headers}
                onChange={(headers) => set("headers", headers)}
              />
              <span style={{ fontSize: 10, color: "var(--text-dim)", marginTop: 2 }}>
                {t("models.headersHelp")}
              </span>
            </Field>

            {model.reasoning && (
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                <SectionTitle>{t("models.compatibility")}</SectionTitle>
                <Check
                  label={t("models.deepSeekThinkingCompat")}
                  checked={hasDeepseekCompat(model)}
                  onChange={(v) => onChange(setDeepseekCompat(model, v))}
                />
                <Check
                  label={t("models.developerRole")}
                  checked={effectiveCompat(provider, model)["supportsDeveloperRole"] !== false}
                  onChange={(v) => onChange(setCompatBool(model, "supportsDeveloperRole", v))}
                />
                <div style={{ marginTop: 4 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, marginBottom: 8 }}>
                    <SectionTitle>{t("models.thinkingLevelMap")}</SectionTitle>
                    {model.thinkingLevelMap && (
                      <button
                        type="button"
                        onClick={() => set("thinkingLevelMap", undefined)}
                        style={{ fontSize: 10, padding: "2px 5px", background: "none", border: "none", color: "var(--text-dim)", cursor: "pointer" }}
                      >
                        {t("models.clearAll")}
                      </button>
                    )}
                  </div>
                  <ThinkingLevelMapEditor
                    value={model.thinkingLevelMap}
                    onChange={(v) => set("thinkingLevelMap", v)}
                  />
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
