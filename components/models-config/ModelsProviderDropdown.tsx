"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { EnabledModelsView } from "@/lib/enabled-models";
import { resolveProviderGroupBrand } from "@/lib/model-brand";
import { providerBadgeLabel } from "../enabled-models-helpers";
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
  customProviders,
  selection,
  loading,
  enabledModelsView,
  onSelect,
  onAddProvider,
}: ModelsProviderDropdownProps) {
  const { locale, t } = useI18n();
  const [open, setOpen] = useState(false);
  const barRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listboxId = useId();
  const addShortLabel = locale.startsWith("zh") ? "添加" : "Add";

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!barRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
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

  const activeSummary = useMemo(() => {
    if (!selection) return null;
    if (selection.type === "oauth") {
      const found = activeOAuth.find((p) => p.id === selection.providerId);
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
      const found = activeApiKey.find((p) => p.id === selection.providerId);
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
  }, [activeApiKey, activeOAuth, customProviderEntries, enabledModelsView, selection]);

  const handleChoose = (next: Selection) => {
    onSelect(next);
    setOpen(false);
  };

  const hasManaged = activeOAuth.length > 0 || activeApiKey.length > 0;
  const hasCustom = customProviderEntries.length > 0;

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
        >
          {activeOAuth.map((p) => {
            const isSelected = selection?.type === "oauth" && selection.providerId === p.id;
            const badge = providerBadgeLabel(enabledModelsView, p.id);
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
                {isSelected && <OptionCheckIcon />}
              </button>
            );
          })}

          {activeApiKey.map((p) => {
            const isSelected = selection?.type === "apikey" && selection.providerId === p.id;
            const badge = providerBadgeLabel(enabledModelsView, p.id);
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
                {isSelected && <OptionCheckIcon />}
              </button>
            );
          })}

          {hasManaged && hasCustom && <div className="models-provider-dropdown-divider" />}

          {loading ? (
            <div className="models-provider-dropdown-empty">{t("i18n.loading")}</div>
          ) : !hasManaged && !hasCustom ? (
            <div className="models-provider-dropdown-empty">{t("i18n.selectProviderModel")}</div>
          ) : (
            customProviderEntries.map(({ name, brand }) => {
              const isSelected =
                (selection?.type === "provider" && selection.name === name) ||
                (selection?.type === "model" && selection.providerName === name);
              const badge = providerBadgeLabel(enabledModelsView, name);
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
                  {isSelected && <OptionCheckIcon />}
                </button>
              );
            })
          )}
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
