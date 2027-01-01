"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/hooks/useI18n";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useLiquidGlassMenu } from "@/hooks/useLiquidGlassMenu";
import { composerModelLabel } from "@/lib/composer-model-label";
import { resolveProviderGroupBrand } from "@/lib/model-brand";
import {
  findModelQuotaLock,
  formatQuotaLockHint,
  formatQuotaLockTrailing,
  isModelQuotaExhausted,
  type ModelQuotaLockItem,
} from "@/lib/model-quota-locks";
import { useModelQuotaLocks } from "@/hooks/useModelQuotaLocks";
import { ModelLogo } from "./ModelLogo";

export interface ModelSelectorOption {
  provider: string;
  modelId: string;
  name: string;
  disabled?: boolean;
}

export interface ModelSelectorAnchorRect {
  top: number;
  right: number;
  bottom: number;
  left: number;
  width: number;
}

interface ModelSelectorProps {
  options: ModelSelectorOption[];
  value?: { provider: string; modelId: string } | null;
  onChange: (provider: string, modelId: string) => void;
  onAfterSelect?: () => void;
  onClear?: () => void;
  emptyLabel?: string;
  selectedLabel?: string;
  loading?: boolean;
  disabled?: boolean;
  busy?: boolean;
  isAutoSelection?: boolean;
  ariaLabel?: string;
  title?: string;
  variant?: "toolbar" | "field";
  placement?: "up" | "down" | "auto";
  showIcon?: boolean;
  showChevron?: boolean;
  renderLabel?: (label: string, id?: string) => ReactNode;
  renderOptionLabel?: (label: string, id?: string) => ReactNode;
  panelMinWidth?: number;
  compactMenu?: boolean;
  defaultOpen?: boolean;
  initialAnchorRect?: ModelSelectorAnchorRect | null;
  quotaLocks?: ModelQuotaLockItem[];
}

const MODEL_FILTER_THRESHOLD = 8;
const MODEL_OPTION_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const PRE_SORTED_OPTION_ARRAYS = new WeakSet<ModelSelectorOption[]>();

function compareModelOptions(a: ModelSelectorOption, b: ModelSelectorOption): number {
  return MODEL_OPTION_COLLATOR.compare(a.name || a.modelId, b.name || b.modelId)
    || MODEL_OPTION_COLLATOR.compare(a.provider, b.provider)
    || MODEL_OPTION_COLLATOR.compare(a.modelId, b.modelId);
}

export function groupAndSortModelOptions(
  options: ModelSelectorOption[],
): { provider: string; options: ModelSelectorOption[] }[] {
  const alreadySorted = PRE_SORTED_OPTION_ARRAYS.has(options);
  const groups = new Map<string, ModelSelectorOption[]>();
  for (const option of options) {
    const existing = groups.get(option.provider);
    if (existing) existing.push(option);
    else groups.set(option.provider, [option]);
  }
  return [...groups.entries()]
    .sort(([providerA], [providerB]) => MODEL_OPTION_COLLATOR.compare(providerA, providerB))
    .map(([provider, groupOptions]) => ({
      provider,
      options: alreadySorted ? groupOptions : [...groupOptions].sort(compareModelOptions),
    }));
}

export function filterModelOptions(options: ModelSelectorOption[], query: string): ModelSelectorOption[] {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  if (!normalizedQuery) return options;

  return options.filter((option) => (
    `${option.name} ${option.modelId}`
      .toLocaleLowerCase()
      .includes(normalizedQuery)
  ));
}

export function ModelSelector({
  options,
  value,
  onChange,
  onAfterSelect,
  onClear,
  emptyLabel,
  selectedLabel,
  loading = false,
  disabled = false,
  busy = false,
  isAutoSelection = false,
  ariaLabel,
  title,
  variant = "toolbar",
  placement = "up",
  showIcon = true,
  showChevron = variant === "field",
  renderLabel,
  renderOptionLabel,
  panelMinWidth,
  compactMenu = false,
  defaultOpen = false,
  initialAnchorRect = null,
  quotaLocks,
}: ModelSelectorProps) {
  const { t } = useI18n();
  const quotaState = useModelQuotaLocks();
  const activeQuotaLocks = quotaLocks ?? quotaState.locks;
  const isMobile = useIsMobile();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const locked = disabled || busy;
  const [open, setOpen] = useState(() => Boolean(defaultOpen && !locked));
  const [anchorRect, setAnchorRect] = useState<ModelSelectorAnchorRect | null>(() => initialAnchorRect ?? null);
  const [filter, setFilter] = useState("");
  useLiquidGlassMenu({
    open: open && Boolean(anchorRect),
    panelRef,
    listRef,
    syncKey: `${filter}:${value?.provider ?? ""}:${value?.modelId ?? ""}`,
  });
  const sortedIndexedOptions = useMemo(() => {
    const sorted = [...options].sort(compareModelOptions);
    return sorted.map((option) => ({
      option,
      searchText: `${option.name} ${option.modelId}`.toLocaleLowerCase(),
    }));
  }, [options]);
  const sortedOptions = useMemo(() => {
    const arr = sortedIndexedOptions.map((item) => item.option);
    PRE_SORTED_OPTION_ARRAYS.add(arr);
    return arr;
  }, [sortedIndexedOptions]);
  const filteredOptions = useMemo(() => {
    const normalizedQuery = filter.trim().toLocaleLowerCase();
    if (!normalizedQuery) return sortedOptions;
    const out: ModelSelectorOption[] = [];
    for (const item of sortedIndexedOptions) {
      if (item.searchText.includes(normalizedQuery)) out.push(item.option);
    }
    PRE_SORTED_OPTION_ARRAYS.add(out);
    return out;
  }, [sortedIndexedOptions, sortedOptions, filter]);
  const showFilter = sortedOptions.length > MODEL_FILTER_THRESHOLD;
  const modelsByProvider = useMemo(() => groupAndSortModelOptions(filteredOptions), [filteredOptions]);

  const quotaLocksByKey = useMemo(() => {
    const map = new Map<string, ModelQuotaLockItem | null>();
    if (activeQuotaLocks.length === 0) return map;
    for (const opt of sortedOptions) {
      const k = `${opt.provider}\0${opt.modelId}`;
      if (!map.has(k)) {
        map.set(k, findModelQuotaLock(activeQuotaLocks, opt.provider, opt.modelId));
      }
    }
    return map;
  }, [activeQuotaLocks, sortedOptions]);

  const exhaustedProviders = useMemo(() => {
    const set = new Set<string>();
    if (activeQuotaLocks.length === 0) return set;
    const byProvider = new Map<string, ModelSelectorOption[]>();
    for (const opt of sortedOptions) {
      if (opt.provider !== "workbuddy2api") continue;
      const list = byProvider.get(opt.provider);
      if (list) list.push(opt);
      else byProvider.set(opt.provider, [opt]);
    }
    for (const [provider, list] of byProvider) {
      if (
        list.length > 0
        && list.every((opt) => isModelQuotaExhausted(quotaLocksByKey.get(`${opt.provider}\0${opt.modelId}`) ?? null))
      ) {
        set.add(provider);
      }
    }
    return set;
  }, [activeQuotaLocks.length, quotaLocksByKey, sortedOptions]);

  const selectedOption = value
    ? sortedOptions.find((option) => option.modelId === value.modelId && option.provider === value.provider)
    : undefined;
  const rawName = selectedLabel ?? (value
    ? selectedOption?.name ?? value.modelId
    : emptyLabel ?? (loading ? "加载模型…" : sortedOptions.length > 0 ? t("chat.selectModel") : t("chat.noAvailableModels")));
  const currentName = variant === "toolbar" && value && !selectedLabel ? composerModelLabel(rawName) : rawName;
  const nowMs = Date.now();
  const selectedLock = findModelQuotaLock(activeQuotaLocks, value?.provider, value?.modelId);
  const selectedExhausted = isModelQuotaExhausted(selectedLock);
  const selectedLockHint = selectedExhausted && selectedLock ? formatQuotaLockHint(selectedLock, nowMs) : null;

  useEffect(() => {
    if (!locked) return;
    setOpen(false);
    setFilter("");
  }, [locked]);

  useEffect(() => {
    if (!open || quotaLocks !== undefined) return;
    void quotaState.refresh(false);
  }, [open, quotaLocks, quotaState.refresh]);

  useLayoutEffect(() => {
    if (!open || anchorRect) return;
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    setAnchorRect({ top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left, width: rect.width });
  }, [open, anchorRect]);

  useEffect(() => {
    if (!open) return;

    const updateAnchorRect = (force = false) => {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      setAnchorRect((current) => !force && current
        && current.top === rect.top
        && current.right === rect.right
        && current.bottom === rect.bottom
        && current.left === rect.left
        && current.width === rect.width
        ? current
        : { top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left, width: rect.width });
    };
    const updateForViewportChange = () => updateAnchorRect(true);
    const updateOnScroll = () => updateAnchorRect();

    // An open menu owns Escape before the document's running-task guard.
    const handleMenuEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();
      setFilter("");
      setOpen(false);
      triggerRef.current?.focus({ preventScroll: true });
    };
    const handleOutsideClick = (event: PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (target && !target.isConnected) return;
      if (
        panelRef.current?.contains(target) ||
        triggerRef.current?.contains(target)
      ) {
        return;
      }
      setFilter("");
      setOpen(false);
    };
    window.addEventListener("pointerdown", handleOutsideClick, true);
    window.addEventListener("keydown", handleMenuEscape, true);
    const viewport = window.visualViewport;
    window.addEventListener("resize", updateForViewportChange);
    window.addEventListener("scroll", updateOnScroll, true);
    viewport?.addEventListener("resize", updateForViewportChange);
    viewport?.addEventListener("scroll", updateForViewportChange);

    return () => {
      window.removeEventListener("pointerdown", handleOutsideClick, true);
      window.removeEventListener("keydown", handleMenuEscape, true);
      window.removeEventListener("resize", updateForViewportChange);
      window.removeEventListener("scroll", updateOnScroll, true);
      viewport?.removeEventListener("resize", updateForViewportChange);
      viewport?.removeEventListener("scroll", updateForViewportChange);
    };
  }, [open]);

  const buttonStyle: CSSProperties = variant === "field"
    ? {
        display: "flex",
        alignItems: "center",
        gap: 7,
        width: "100%",
        minWidth: 0,
        height: 34,
        padding: "0 9px",
        overflow: "hidden",
        border: "1px solid var(--border)",
        borderRadius: 5,
        background: locked ? "var(--bg-panel)" : "var(--bg)",
        color: locked ? "var(--text-dim)" : "var(--text)",
        cursor: locked ? "default" : "pointer",
        fontSize: 12,
        textAlign: "left",
      }
    : {
        display: "flex",
        alignItems: "center",
        justifyContent: isMobile && !compactMenu ? "flex-start" : undefined,
        gap: 6,
        width: isMobile && !compactMenu ? "100%" : undefined,
        maxWidth: isMobile ? "100%" : 220,
        height: "var(--model-selector-height, 32px)",
        padding: isMobile ? "var(--model-selector-padding-block, 8px) 10px" : "var(--model-selector-padding-block, 8px) 12px",
        paddingInlineStart: `var(--model-selector-padding-start, ${isMobile ? "10px" : "12px"})`,
        paddingInlineEnd: `var(--model-selector-padding-end, ${isMobile ? "10px" : "12px"})`,
        overflow: "hidden",
        border: "none",
        borderRadius: "var(--model-selector-radius, 9px)",
        background: open ? "var(--bg-hover)" : "none",
        color: "var(--model-selector-color, var(--text-muted))",
        cursor: locked ? "not-allowed" : "pointer",
        fontSize: 12,
        opacity: locked ? 0.5 : 1,
        transition: "background 0.12s, color 0.12s",
      };

  const choose = (option: ModelSelectorOption) => {
    if (option.disabled) return;
    const active = option.modelId === value?.modelId && option.provider === value?.provider;
    setOpen(false);
    setFilter("");
    if (!active || isAutoSelection) onChange(option.provider, option.modelId);
    onAfterSelect?.();
  };

  return (
    <div
      ref={rootRef}
      data-pi-native-model-selector="true"
      className={`model-selector is-${variant}${locked ? " is-disabled" : ""}`}
      style={{ position: "relative", width: variant === "field" || (isMobile && !compactMenu) ? "100%" : undefined, minWidth: 0, flex: variant === "toolbar" && isMobile && !compactMenu ? "1 1 auto" : undefined }}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-label={ariaLabel ?? (variant === "toolbar" && value && rawName !== currentName ? rawName : undefined)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-busy={busy || undefined}
        disabled={locked}
        title={busy ? t("chat.switchingModel") : selectedLockHint ?? (title ?? (locked ? rawName : variant === "toolbar" && value && rawName !== currentName ? rawName : sortedOptions.length > 0 || onClear ? t("chat.changeModel") : t("chat.noAvailableModels")))}
        style={buttonStyle}
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          setAnchorRect({ top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left, width: rect.width });
          setOpen((current) => {
            if (current) setFilter("");
            return !current;
          });
        }}
        onMouseEnter={(event) => {
          if (locked) return;
          event.currentTarget.style.background = "var(--bg-hover)";
          event.currentTarget.style.color = "var(--text)";
        }}
        onMouseLeave={(event) => {
          if (locked) {
            event.currentTarget.style.background = variant === "field" ? "var(--bg-panel)" : "none";
            event.currentTarget.style.color = variant === "field" ? "var(--text-dim)" : "var(--text-muted)";
            return;
          }
          event.currentTarget.style.background = open ? "var(--bg-hover)" : variant === "field" ? "var(--bg)" : "none";
          event.currentTarget.style.color = variant === "field" ? "var(--text)" : "var(--model-selector-color, var(--text-muted))";
        }}
      >
        {showIcon && (busy ? (
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" style={{ animation: "spin 0.8s linear infinite", flexShrink: 0 }} aria-hidden="true">
            <path d="M21 12a9 9 0 1 1-2.64-6.36" />
          </svg>
        ) : (
          <ModelLogo
            provider={value?.provider}
            modelId={value?.modelId}
            name={value ? selectedOption?.name ?? currentName : undefined}
            size={14}
            exhausted={selectedExhausted}
          />
        ))}
        <span style={{ flex: "var(--model-selector-label-flex, 1)", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", lineHeight: 1.45 }}>{renderLabel?.(currentName, value?.modelId) ?? currentName}</span>
        {showChevron && (
          <svg data-menu-chevron="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0, color: "var(--text-dim)" }}>
            <polyline points="6 9 12 15 18 9" />
          </svg>
        )}
      </button>

      {open && anchorRect && typeof document !== "undefined" && (() => {
        const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
        const viewportWidth = window.visualViewport?.width ?? window.innerWidth;
        const spaceAbove = Math.max(0, anchorRect.top - 8);
        const spaceBelow = Math.max(0, viewportHeight - anchorRect.bottom - 8);
        const openAbove = placement === "up" || (placement !== "down" && spaceAbove > spaceBelow);
        const availableSpace = openAbove ? spaceAbove : spaceBelow;
        const maxHeight = Math.max(80, Math.min(availableSpace, viewportHeight * 0.6));
        const verticalPosition = openAbove
          ? { bottom: viewportHeight - anchorRect.top + 6 }
          : { top: anchorRect.bottom + 6 };
        const maxPanelWidth = Math.max(148, Math.min(360, viewportWidth - 16));
        const resolvedMinWidth = Math.min(panelMinWidth ?? 240, maxPanelWidth);
        const alignRightEdge = variant === "toolbar" && anchorRect.right > viewportWidth * 0.55;
        const horizontalPosition: CSSProperties = isMobile && !compactMenu
          ? { left: 8, right: 8, maxWidth: "calc(100vw - 16px)" }
          : alignRightEdge
            ? {
                right: Math.max(8, Math.min(viewportWidth - resolvedMinWidth - 8, viewportWidth - anchorRect.right)),
                width: "max-content",
                minWidth: resolvedMinWidth,
                maxWidth: Math.min(maxPanelWidth, Math.max(resolvedMinWidth, anchorRect.right - 8)),
              }
            : {
                left: Math.max(8, Math.min(anchorRect.left, viewportWidth - Math.min(Math.max(resolvedMinWidth + 16, 168), maxPanelWidth) - 8)),
                width: variant === "field" ? anchorRect.width : "max-content",
                minWidth: variant === "field" ? anchorRect.width : resolvedMinWidth,
                maxWidth: variant === "field" ? Math.max(anchorRect.width, viewportWidth - anchorRect.left - 8) : maxPanelWidth,
              };

        return createPortal(
          <div
            ref={panelRef}
            className="pi-native-menu-motion"
            role="listbox"
            data-pi-native-model-menu="true"
            data-pi-compact-menu={compactMenu ? "true" : undefined}
            aria-label={ariaLabel}
            style={{
              position: "fixed",
              ...verticalPosition,
              ...horizontalPosition,
              zIndex: 1200,
              display: "flex",
              flexDirection: "column",
              maxHeight,
              overflow: "hidden",
              border: "1px solid var(--ow-menu-border, var(--border))",
              borderRadius: compactMenu ? 12 : 16,
              background: "var(--ow-menu-bg, var(--bg))",
              boxShadow: "var(--ow-menu-shadow, 0 12px 32px rgba(0,0,0,0.20))",
              backdropFilter: "blur(14px)",
            }}
          >
            {showFilter && (
              <div style={{ flexShrink: 0, padding: "6px 8px", borderBottom: "1px solid var(--ow-border, var(--border))" }}>
                <input
                  name="model-filter"
                  value={filter}
                  onChange={(event) => setFilter(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing) return;
                    if (event.key === "Enter") {
                      const firstEnabled = modelsByProvider.flatMap((group) => group.options).find((opt) => !opt.disabled);
                      if (firstEnabled) {
                        event.preventDefault();
                        event.currentTarget.blur();
                        choose(firstEnabled);
                      }
                    } else if (event.key === "ArrowDown") {
                      const firstBtn = listRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)");
                      if (firstBtn) {
                        event.preventDefault();
                        firstBtn.focus();
                      }
                    }
                  }}
                  placeholder={t("chat.filterModels")}
                  aria-label={t("chat.filterModels")}
                  autoComplete="off"
                  spellCheck={false}
                  style={{
                    boxSizing: "border-box",
                    width: "100%",
                    minWidth: isMobile ? 0 : 220,
                    padding: "6px 9px",
                    border: "1px solid var(--ow-border, var(--border))",
                    borderRadius: 10,
                    outline: "none",
                    background: "var(--ow-input-bg, var(--bg))",
                    color: "var(--text)",
                    fontFamily: "var(--font-sans)",
                    fontSize: 12,
                  }}
                />
              </div>
            )}
            <div ref={listRef} style={{ minHeight: 0, overflowY: "auto", padding: compactMenu ? "3px 0" : "4px 0" }}>
              {onClear && !filter.trim() && (
                <ModelOptionButton active={!value} label={emptyLabel ?? "Default"} onClick={() => {
                  setOpen(false);
                  setFilter("");
                  onClear();
                  onAfterSelect?.();
                }} />
              )}
              {modelsByProvider.length === 0 ? (
                <div style={{ padding: "8px 12px", color: "var(--text-dim)", fontSize: 12, whiteSpace: "nowrap" }}>
                  {filter.trim() ? t("chat.noMatchingModels") : loading ? "加载模型…" : t("chat.noAvailableModels")}
                </div>
              ) : modelsByProvider.map((group, index) => {
                const groupBrand = showIcon ? resolveProviderGroupBrand(group.provider, group.options) : null;
                const showGroupHeader = modelsByProvider.length > 1 || (showIcon && !compactMenu && group.provider !== "unknown");
                const groupExhausted = exhaustedProviders.has(group.provider);
                return (
                <div key={group.provider} data-model-provider-group={group.provider}>
                  {showGroupHeader && (
                    <div data-model-provider-header={group.provider} style={{ display: "flex", alignItems: "center", gap: 6, padding: "8px 12px 4px", borderTop: index > 0 || onClear ? "1px solid var(--ow-border, var(--border))" : "none", color: "var(--text-dim)", fontSize: 10.5, fontWeight: 600, letterSpacing: "0.04em", textTransform: "uppercase" }}>
                      {groupBrand && <ModelLogo brand={groupBrand} size={11} exhausted={groupExhausted} />}
                      <span>{group.provider}</span>
                    </div>
                  )}
                  {group.options.map((option) => {
                    const optionLock = activeQuotaLocks.length === 0
                      ? null
                      : (quotaLocksByKey.get(`${option.provider}\0${option.modelId}`)
                        ?? findModelQuotaLock(activeQuotaLocks, option.provider, option.modelId));
                    const optionExhausted = isModelQuotaExhausted(optionLock);
                    const optionHint = optionLock ? formatQuotaLockHint(optionLock, nowMs) : null;
                    const optionTrailing = optionLock ? formatQuotaLockTrailing(optionLock, nowMs) : null;
                    return (
                      <ModelOptionButton
                        key={`${option.provider}:${option.modelId}`}
                        active={option.modelId === value?.modelId && option.provider === value?.provider}
                        disabled={option.disabled}
                        compact={compactMenu}
                        label={option.name}
                        title={optionHint ?? option.name}
                        dimmed={optionExhausted}
                        trailing={optionTrailing ? (
                          <span style={{ flexShrink: 0, fontSize: 10.5, color: "var(--text-dim)", whiteSpace: "nowrap" }}>{optionTrailing}</span>
                        ) : undefined}
                        icon={showIcon ? <ModelLogo provider={option.provider} modelId={option.modelId} name={option.name} size={14} exhausted={optionExhausted} /> : undefined}
                        onClick={() => choose(option)}
                      >
                        {(renderOptionLabel ?? renderLabel)?.(option.name, option.modelId)}
                      </ModelOptionButton>
                    );
                  })}
                </div>
                );
              })}
            </div>
          </div>,
          document.body,
        );
      })()}
    </div>
  );
}

function ModelOptionButton({ active, disabled = false, compact = false, label, icon, children, trailing, title, dimmed = false, onClick }: { active: boolean; disabled?: boolean; compact?: boolean; label: string; icon?: ReactNode; children?: ReactNode; trailing?: ReactNode; title?: string; dimmed?: boolean; onClick: () => void }) {
  const activeColor = compact ? "var(--pi-brand-fg, var(--text))" : "var(--text)";
  const restingColor = disabled || dimmed ? "var(--text-dim)" : "var(--text-muted)";
  return (
    <button
      type="button"
      role="option"
      aria-selected={active}
      aria-disabled={disabled || undefined}
      disabled={disabled}
      title={title ?? label}
      onClick={onClick}
      style={{ display: "flex", alignItems: "center", gap: compact ? 7 : 8, width: "calc(100% - 8px)", margin: "1px 4px", padding: compact ? "5px 8px" : "7px 9px", border: "none", borderRadius: compact ? 7 : 8, background: active ? "var(--ow-menu-selected, var(--ow-hover, var(--bg-hover)))" : "none", color: active ? activeColor : restingColor, cursor: disabled ? "not-allowed" : "pointer", opacity: disabled ? 0.55 : 1, fontSize: 12, fontWeight: active ? 600 : 450, textAlign: "left", whiteSpace: "nowrap", transition: "background-color 130ms ease, color 130ms ease" }}
      onMouseEnter={(event) => { if (!active && !disabled) { event.currentTarget.style.background = "var(--ow-hover, var(--bg-hover))"; event.currentTarget.style.color = activeColor; } }}
      onMouseLeave={(event) => { if (!active && !disabled) { event.currentTarget.style.background = "none"; event.currentTarget.style.color = restingColor; } }}
    >
      {icon}
      <span title={title ?? label} style={{ flex: 1, display: compact ? "inline-flex" : undefined, alignItems: compact ? "center" : undefined, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>{children ?? label}</span>
      {trailing}
      {active
        ? <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke={activeColor} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }} aria-hidden="true"><polyline points="1.5 5 4 7.5 8.5 2.5" /></svg>
        : <span style={{ width: 10, flexShrink: 0 }} />}
    </button>
  );
}
