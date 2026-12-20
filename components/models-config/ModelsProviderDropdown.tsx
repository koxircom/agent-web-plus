"use client";

import { useDeferredValue, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { EnabledModelsView } from "@/lib/enabled-models";
import { resolveProviderGroupBrand } from "@/lib/model-brand";
import {
  providerBadgeLabel,
  stalePatternProvider,
  stalePatternsForProvider,
} from "../enabled-models-helpers";
import { ModelLogo } from "../ModelLogo";
import { ProviderIcon } from "../ProviderIcon";
import type {
  ApiKeyProvider,
  OAuthProvider,
  ProviderEntry,
  Selection,
} from "./models-config-types";

interface ModelsProviderDropdownProps {
  activeOAuth: OAuthProvider[];
  activeApiKey: ApiKeyProvider[];
  allOAuth?: OAuthProvider[];
  allApiKey?: ApiKeyProvider[];
  customProviders: [string, ProviderEntry][];
  selection: Selection | null;
  loading: boolean;
  enabledModelsView: EnabledModelsView | null;
  onSelect: (next: Selection) => void;
  onAddProvider: () => void;
}

export function ModelsProviderDropdown({
  activeOAuth,
  activeApiKey,
  allOAuth,
  allApiKey,
  customProviders,
  selection,
  loading,
  enabledModelsView,
  onSelect,
  onAddProvider,
}: ModelsProviderDropdownProps) {
  const { locale, t } = useI18n();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const barRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listboxId = useId();
  const [menuMaxHeight, setMenuMaxHeight] = useState<number | null>(null);
  const isZh = locale.startsWith("zh");
  const addShortLabel = isZh ? "添加" : "Add";

  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    const onPointerDown = (event: PointerEvent) => {
      if (!barRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open) {
      setMenuMaxHeight(null);
      return;
    }
    const updateMaxHeight = () => {
      const bar = barRef.current;
      if (!bar) return;
      const barRect = bar.getBoundingClientRect();
      const container = bar.closest(".config-split-view, .config-panel-surface");
      const containerBottom = container ? container.getBoundingClientRect().bottom : window.innerHeight;
      const viewportBottom = window.visualViewport?.height ?? window.innerHeight;
      const availableBottom = Math.min(containerBottom, viewportBottom) - barRect.bottom;
      setMenuMaxHeight(Math.max(120, Math.min(360, Math.floor(availableBottom - 12))));
    };
    updateMaxHeight();
    window.addEventListener("resize", updateMaxHeight, { passive: true });
    window.visualViewport?.addEventListener("resize", updateMaxHeight, { passive: true });
    return () => {
      window.removeEventListener("resize", updateMaxHeight);
      window.visualViewport?.removeEventListener("resize", updateMaxHeight);
    };
  }, [open]);

  const customProviderEntries = useMemo(
    () =>
      customProviders.map(([name, data]) => {
        const models = data.models ?? [];
        const brand = resolveProviderGroupBrand(
          name,
          models.map((m) => ({ provider: name, modelId: m.id, name: m.name })),
        );
        return { name, data, models, brand };
      }),
    [customProviders],
  );

  const totalProviderCount =
    activeOAuth.length + activeApiKey.length + customProviderEntries.length;
  const showSearch = totalProviderCount >= 8;
  const needle = showSearch ? deferredQuery.trim().toLowerCase() : "";

  const filteredOAuth = useMemo(
    () =>
      needle
        ? activeOAuth.filter(
            (p) => p.name.toLowerCase().includes(needle) || p.id.toLowerCase().includes(needle),
          )
        : activeOAuth,
    [activeOAuth, needle],
  );

  const filteredApiKey = useMemo(
    () =>
      needle
        ? activeApiKey.filter(
            (p) =>
              p.displayName.toLowerCase().includes(needle) || p.id.toLowerCase().includes(needle),
          )
        : activeApiKey,
    [activeApiKey, needle],
  );

  const filteredCustom = useMemo(
    () =>
      needle
        ? customProviderEntries.filter((entry) => entry.name.toLowerCase().includes(needle))
        : customProviderEntries,
    [customProviderEntries, needle],
  );

  const activeSummary = useMemo(() => {
    if (!selection) return null;
    if (selection.type === "oauth") {
      const found =
        activeOAuth.find((p) => p.id === selection.providerId)
        ?? allOAuth?.find((p) => p.id === selection.providerId);
      if (!found) return null;
      return {
        kind: "managed" as const,
        providerId: found.id,
        label: found.name,
        modelId: null as string | null,
        badge: providerBadgeLabel(enabledModelsView, found.id),
      };
    }
    if (selection.type === "apikey") {
      const found =
        activeApiKey.find((p) => p.id === selection.providerId)
        ?? allApiKey?.find((p) => p.id === selection.providerId);
      if (!found) return null;
      return {
        kind: "managed" as const,
        providerId: found.id,
        label: found.displayName,
        modelId: null as string | null,
        badge: providerBadgeLabel(enabledModelsView, found.id),
      };
    }
    const providerName = selection.type === "provider" ? selection.name : selection.providerName;
    const found = customProviderEntries.find((entry) => entry.name === providerName);
    if (!found) return null;
    const modelId =
      selection.type === "model" ? found.models[selection.index]?.id ?? null : null;
    return {
      kind: "custom" as const,
      providerId: providerName,
      brand: found.brand,
      label: providerName,
      modelId,
      badge: providerBadgeLabel(enabledModelsView, providerName),
    };
  }, [activeApiKey, activeOAuth, allApiKey, allOAuth, customProviderEntries, enabledModelsView, selection]);

  const handleChoose = (next: Selection) => {
    onSelect(next);
    setOpen(false);
  };

  const hasManaged = filteredOAuth.length > 0 || filteredApiKey.length > 0;
  const hasCustom = filteredCustom.length > 0;
  const stalePatterns = enabledModelsView?.stalePatterns ?? [];
  const filteredStalePatterns = useMemo(
    () =>
      needle
        ? stalePatterns.filter((pattern) => pattern.toLowerCase().includes(needle))
        : stalePatterns,
    [needle, stalePatterns],
  );

  const resolveStaleSelection = (pattern: string): Selection | null => {
    const prov = stalePatternProvider(pattern)?.toLowerCase();
    if (!prov) return null;
    const oauthMatch = activeOAuth.find((p) => p.id.toLowerCase() === prov);
    if (oauthMatch) return { type: "oauth", providerId: oauthMatch.id };
    const apiMatch = activeApiKey.find((p) => p.id.toLowerCase() === prov);
    if (apiMatch) return { type: "apikey", providerId: apiMatch.id };
    const customMatch = customProviderEntries.find((entry) => entry.name.toLowerCase() === prov);
    if (customMatch) return { type: "provider", name: customMatch.name };
    return null;
  };

  return (
    <div ref={barRef} className="models-provider-dropdown-bar">
      <button
        ref={triggerRef}
        type="button"
        className="models-provider-dropdown-trigger"
        data-models-provider-dropdown-trigger="true"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        onClick={() => setOpen((prev) => !prev)}
      >
        {activeSummary ? (
          activeSummary.kind === "managed" ? (
            <ProviderIcon id={activeSummary.providerId} size={15} />
          ) : (
            <ModelLogo
              brand={activeSummary.brand}
              provider={activeSummary.providerId}
              size={14}
              style={{ color: "var(--text-dim)" }}
            />
          )
        ) : null}
        <span className="models-provider-dropdown-label">
          {activeSummary ? (
            <>
              <span className="models-provider-dropdown-name">{activeSummary.label}</span>
              {activeSummary.modelId && (
                <span className="models-provider-dropdown-sub">{`/ ${activeSummary.modelId}`}</span>
              )}
            </>
          ) : (
            <span className="models-provider-dropdown-placeholder">
              {loading ? t("i18n.loading") : t("i18n.selectProviderModel")}
            </span>
          )}
        </span>
        {activeSummary?.badge && (
          <span className="models-sidebar-badge">{activeSummary.badge}</span>
        )}
        <svg
          className={`models-provider-dropdown-chevron${open ? " is-open" : ""}`}
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>

      <button
        type="button"
        className="models-provider-dropdown-add"
        data-models-provider-dropdown-add="true"
        onClick={() => {
          setOpen(false);
          onAddProvider();
        }}
        title={t("i18n.addProvider")}
        aria-label={t("i18n.addProvider")}
      >
        <svg
          width="13"
          height="13"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <line x1="12" y1="5" x2="12" y2="19" />
          <line x1="5" y1="12" x2="19" y2="12" />
        </svg>
        <span>{addShortLabel}</span>
      </button>

      {open && (
        <div
          id={listboxId}
          role="listbox"
          aria-label={t("common.models")}
          className="models-provider-dropdown-menu"
          data-models-provider-dropdown-menu="true"
          style={menuMaxHeight !== null ? { maxHeight: menuMaxHeight } : undefined}
        >
          {showSearch && (
            <div className="config-entity-picker-search-wrap">
              <svg
                className="config-entity-picker-search-icon"
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="11" cy="11" r="8" />
                <path d="m21 21-4.3-4.3" />
              </svg>
              <input
                type="search"
                data-config-entity-picker-filter="true"
                className="config-entity-picker-search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={isZh ? "筛选 Provider…" : "Filter providers…"}
                aria-label={isZh ? "筛选 Provider" : "Filter providers"}
              />
            </div>
          )}
          <div className="models-provider-dropdown-list">
            {filteredOAuth.map((p) => {
              const isSelected = selection?.type === "oauth" && selection.providerId === p.id;
              const badge = providerBadgeLabel(enabledModelsView, p.id);
              const staleList = stalePatternsForProvider(enabledModelsView, p.id);
              return (
                <button
                  key={`oauth:${p.id}`}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className={`models-provider-dropdown-option${isSelected ? " is-active" : ""}`}
                  onClick={() => handleChoose({ type: "oauth", providerId: p.id })}
                >
                  <ProviderIcon id={p.id} size={15} />
                  <span className="models-provider-dropdown-option-name">{p.name}</span>
                  {badge && <span className="models-sidebar-badge">{badge}</span>}
                  {staleList.length > 0 && (
                    <span className="models-sidebar-badge is-stale" title={staleList.join("\n")}>
                      {isZh ? `${staleList.length} 失配` : `${staleList.length} unmatched`}
                    </span>
                  )}
                  {isSelected && <OptionCheckIcon />}
                </button>
              );
            })}

            {filteredApiKey.map((p) => {
              const isSelected = selection?.type === "apikey" && selection.providerId === p.id;
              const badge = providerBadgeLabel(enabledModelsView, p.id);
              const staleList = stalePatternsForProvider(enabledModelsView, p.id);
              return (
                <button
                  key={`apikey:${p.id}`}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className={`models-provider-dropdown-option${isSelected ? " is-active" : ""}`}
                  onClick={() => handleChoose({ type: "apikey", providerId: p.id })}
                >
                  <ProviderIcon id={p.id} size={15} />
                  <span className="models-provider-dropdown-option-name">{p.displayName}</span>
                  {badge && <span className="models-sidebar-badge">{badge}</span>}
                  {staleList.length > 0 && (
                    <span className="models-sidebar-badge is-stale" title={staleList.join("\n")}>
                      {isZh ? `${staleList.length} 失配` : `${staleList.length} unmatched`}
                    </span>
                  )}
                  {isSelected && <OptionCheckIcon />}
                </button>
              );
            })}

            {hasManaged && hasCustom && <div className="models-provider-dropdown-divider" />}

            {loading ? (
              <div className="models-provider-dropdown-empty">{t("i18n.loading")}</div>
            ) : !hasManaged && !hasCustom && filteredStalePatterns.length === 0 ? (
              <div className="models-provider-dropdown-empty">
                {needle ? (isZh ? "无匹配 Provider" : "No matching providers") : t("i18n.selectProviderModel")}
              </div>
            ) : (
              filteredCustom.map(({ name, brand }) => {
                const isSelected =
                  (selection?.type === "provider" && selection.name === name) ||
                  (selection?.type === "model" && selection.providerName === name);
                const badge = providerBadgeLabel(enabledModelsView, name);
                const staleList = stalePatternsForProvider(enabledModelsView, name);
                return (
                  <button
                    key={`custom:${name}`}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    className={`models-provider-dropdown-option${isSelected ? " is-active" : ""}`}
                    onClick={() => handleChoose({ type: "provider", name })}
                  >
                    <ModelLogo
                      brand={brand}
                      provider={name}
                      size={14}
                      style={{ color: "var(--text-dim)" }}
                    />
                    <span className="models-provider-dropdown-option-name">{name}</span>
                    {badge && <span className="models-sidebar-badge">{badge}</span>}
                    {staleList.length > 0 && (
                      <span className="models-sidebar-badge is-stale" title={staleList.join("\n")}>
                        {isZh ? `${staleList.length} 失配` : `${staleList.length} unmatched`}
                      </span>
                    )}
                    {isSelected && <OptionCheckIcon />}
                  </button>
                );
              })
            )}

            {filteredStalePatterns.length > 0 && (
              <>
                {(hasManaged || hasCustom) && <div className="models-provider-dropdown-divider" />}
                <div className="models-provider-dropdown-stale-header">
                  {isZh ? `失配条目 (${filteredStalePatterns.length})` : `Unmatched entries (${filteredStalePatterns.length})`}
                </div>
                {filteredStalePatterns.map((pattern) => {
                  const target = resolveStaleSelection(pattern);
                  if (target) {
                    return (
                      <button
                        key={`stale:${pattern}`}
                        type="button"
                        className="models-provider-dropdown-option is-stale-item"
                        data-stale-pattern={pattern}
                        title={pattern}
                        onClick={() => handleChoose(target)}
                      >
                        <code className="models-provider-dropdown-option-name">{pattern}</code>
                        <span className="models-sidebar-badge is-stale">{isZh ? "失配" : "unmatched"}</span>
                      </button>
                    );
                  }
                  return (
                    <div
                      key={`stale:${pattern}`}
                      className="models-provider-dropdown-stale-item"
                      data-stale-pattern={pattern}
                      title={pattern}
                    >
                      <code className="models-provider-dropdown-option-name">{pattern}</code>
                      <span className="models-sidebar-badge is-stale">{isZh ? "已缺失" : "missing"}</span>
                    </div>
                  );
                })}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function OptionCheckIcon() {
  return (
    <svg
      className="models-provider-dropdown-check"
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}
