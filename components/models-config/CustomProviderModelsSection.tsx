"use client";

import {
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type ReactNode,
} from "react";
import { useI18n } from "@/hooks/useI18n";
import {
  enabledModelsBulkActions,
  findProviderView,
  isLastEnabledModel,
} from "../enabled-models-helpers";
import type { EnabledModelsController } from "../EnabledModelsSection";
import { EnabledModelsSection } from "../EnabledModelsSection";
import {
  buildCustomModelRows,
  extendModelSelection,
  modelDropIndex,
  toggleModelSelection,
} from "../models-config-helpers";
import { ModelLogo } from "../ModelLogo";
import { ConfigButton, ConfigSwitch } from "../SettingsUi";
import type { ModelEntry } from "./models-config-types";

export function CustomProviderModelsSection({
  providerName,
  models,
  enabledModels,
  disabled,
  canDiscover,
  discoveryLoading,
  onDiscover,
  discoveryContent,
  onAddModel,
  onSelectModel,
  onMoveModel,
  onSortModels,
  onDeleteModels,
}: {
  providerName: string;
  models: ModelEntry[];
  enabledModels: EnabledModelsController;
  disabled: boolean;
  canDiscover: boolean;
  discoveryLoading: boolean;
  onDiscover: () => void;
  discoveryContent?: ReactNode;
  onAddModel: () => void;
  onSelectModel: (index: number) => void;
  onMoveModel: (from: number, to: number) => void;
  onSortModels: () => void;
  onDeleteModels: (indices: number[]) => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [selecting, setSelecting] = useState(false);
  const [selectedIndices, setSelectedIndices] = useState<Set<number>>(() => new Set());
  const selectionAnchorRef = useRef<number | null>(null);
  const selectAllRef = useRef<HTMLButtonElement | null>(null);
  const draggedIndexRef = useRef<number | null>(null);
  const [modelDrop, setModelDrop] = useState<{ index: number; after: boolean } | null>(null);
  const rowKeysRef = useRef(new WeakMap<ModelEntry, string>());
  const rowKeySeqRef = useRef(0);

  const noteBaseId = useId();
  const customEmptyNoteId = `${noteBaseId}-custom-empty`;
  const unsavedNoteId = `${noteBaseId}-unsaved`;
  const scopeNoteId = `${noteBaseId}-scope`;
  const lastModelNoteId = `${noteBaseId}-last`;

  useEffect(() => {
    setQuery("");
    setSelecting(false);
    setSelectedIndices(new Set());
    selectionAnchorRef.current = null;
    draggedIndexRef.current = null;
    setModelDrop(null);
  }, [providerName]);

  const { view, loading, pending, failure } = enabledModels;
  const runtimeProvider = findProviderView(view, providerName);
  const isOverrideOnly = models.length === 0 && Boolean(runtimeProvider && runtimeProvider.models.length > 0);

  const { rows, runtimeRows, enabledCount, totalCount, unsavedCount } = useMemo(
    () => buildCustomModelRows(models, runtimeProvider, deferredQuery),
    [deferredQuery, models, runtimeProvider],
  );

  const filtered = deferredQuery.trim().length > 0;
  const busy = pending !== null;
  const editable = view?.editable === true;
  const bulk = enabledModelsBulkActions(view, runtimeRows);
  const bulkKey = filtered
    ? `filter:${providerName}:${bulk.canEnable ? "enable" : "disable"}`
    : `provider:${providerName}`;
  const disableBlockedByLastModel = editable && !bulk.canDisable && bulk.disableRefs.length > 0;
  const showLastModelNote = disableBlockedByLastModel
    || (editable && runtimeRows.some((model) => isLastEnabledModel(view, model)));

  const runBulk = (enabled: boolean, refs: string[]) => {
    if (filtered) enabledModels.setModels(bulkKey, refs, enabled);
    else enabledModels.setProvider(providerName, enabled);
  };

  const exitSelection = () => {
    setSelecting(false);
    setSelectedIndices(new Set());
    selectionAnchorRef.current = null;
    draggedIndexRef.current = null;
    setModelDrop(null);
  };

  const startSelection = (initialIndex?: number) => {
    setSelecting(true);
    setSelectedIndices(initialIndex !== undefined ? new Set([initialIndex]) : new Set());
    selectionAnchorRef.current = initialIndex ?? null;
    draggedIndexRef.current = null;
    setModelDrop(null);
  };

  const toggleSelectedRow = (index: number, shiftKey: boolean) => {
    const anchor = selectionAnchorRef.current;
    if (shiftKey && anchor !== null) {
      setSelectedIndices((current) => extendModelSelection(current, anchor, index));
      return;
    }
    selectionAnchorRef.current = index;
    setSelectedIndices((current) => toggleModelSelection(current, index));
  };

  const handleSelectAll = () => {
    const next = new Set(rows.map((row) => row.index));
    setSelectedIndices(next);
    selectionAnchorRef.current = null;
  };

  const handleClearSelection = () => {
    setSelectedIndices(new Set());
    selectionAnchorRef.current = null;
  };

  const handleDeleteSelected = () => {
    if (disabled || selectedIndices.size === 0) return;
    onDeleteModels([...selectedIndices]);
    setSelectedIndices(new Set());
    selectionAnchorRef.current = null;
    selectAllRef.current?.focus({ preventScroll: true });
  };

  const rowDragHandlers = (index: number, modelId: string) => {
    if (disabled || selecting || filtered) return {};
    const computeDrop = (event: DragEvent<HTMLDivElement>) => {
      const from = draggedIndexRef.current;
      if (from === null) return null;
      const rect = event.currentTarget.getBoundingClientRect();
      const after = event.clientY >= rect.top + rect.height / 2;
      return { from, to: modelDropIndex(from, index, after), after };
    };
    const clearDrag = () => {
      draggedIndexRef.current = null;
      setModelDrop(null);
    };
    return {
      draggable: true,
      onDragStart: (event: DragEvent<HTMLDivElement>) => {
        draggedIndexRef.current = index;
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", modelId || String(index));
      },
      onDragOver: (event: DragEvent<HTMLDivElement>) => {
        const drop = computeDrop(event);
        if (!drop) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        const next = drop.to === drop.from ? null : { index, after: drop.after };
        setModelDrop((prev) => (prev?.index === next?.index && prev?.after === next?.after ? prev : next));
      },
      onDragLeave: (event: DragEvent<HTMLDivElement>) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setModelDrop((prev) => (prev?.index === index ? null : prev));
      },
      onDrop: (event: DragEvent<HTMLDivElement>) => {
        const drop = computeDrop(event);
        if (!drop) return;
        event.preventDefault();
        onMoveModel(drop.from, drop.to);
        clearDrag();
      },
      onDragEnd: clearDrag,
    };
  };

  if (isOverrideOnly) {
    return (
      <div className="enabled-models-section">
        <div className="enabled-models-header">
          <span className="enabled-models-title">{t("models.enabledSection")}</span>
          <span className="enabled-models-count" style={{ marginRight: "auto" }}>
            {t("models.enabledCount", {
              enabled: runtimeProvider?.enabledCount ?? 0,
              total: runtimeProvider?.models.length ?? 0,
            })}
          </span>
          <ConfigButton
            size="small"
            disabled={!canDiscover || discoveryLoading}
            onClick={onDiscover}
          >
            {discoveryLoading ? t("models.discoveryFetching") : t("models.discoveryFetch")}
          </ConfigButton>
          <ConfigButton size="small" disabled={disabled} onClick={onAddModel}>
            + {t("i18n.model")}
          </ConfigButton>
        </div>
        {discoveryContent}
        <EnabledModelsSection providerId={providerName} controller={enabledModels} />
      </div>
    );
  }

  return (
    <div
      className="enabled-models-section"
      onKeyDown={(event) => {
        if (!selecting || event.key !== "Escape" || event.defaultPrevented) return;
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        event.preventDefault();
        exitSelection();
      }}
    >
      <div className="enabled-models-header">
        <span className="enabled-models-title">{t("models.enabledSection")}</span>
        <span className="enabled-models-count">
          {t("models.enabledCount", { enabled: enabledCount, total: totalCount })}
        </span>
        {enabledModels.justSaved && (
          <span className="enabled-models-saved-badge" role="status" data-pi-enabled-models-autosaved="true">
            ✓ 已自动保存
          </span>
        )}

        {selecting ? (
          <>
            <button
              type="button"
              ref={selectAllRef}
              className="models-sidebar-selection-action"
              onClick={handleSelectAll}
            >
              {t("models.selectAll")}
            </button>
            <button
              type="button"
              className="models-sidebar-selection-action"
              onClick={handleClearSelection}
            >
              {t("models.clearSelection")}
            </button>
            <button
              type="button"
              className="models-sidebar-selection-action is-danger"
              disabled={disabled || selectedIndices.size === 0}
              onClick={handleDeleteSelected}
            >
              {t("models.deleteSelected", { count: selectedIndices.size })}
            </button>
            <button
              type="button"
              className="models-sidebar-selection-action"
              onClick={exitSelection}
            >
              {t("models.done")}
            </button>
          </>
        ) : (
          <>
            {models.length > 0 && (
              <>
                <ConfigButton
                  size="small"
                  disabled={busy || !bulk.canEnable}
                  aria-describedby={!editable ? scopeNoteId : !runtimeProvider ? customEmptyNoteId : undefined}
                  onClick={() => runBulk(true, bulk.enableRefs)}
                >
                  {filtered ? t("models.enableShown") : t("models.enableAll")}
                </ConfigButton>
                <ConfigButton
                  size="small"
                  disabled={busy || !bulk.canDisable}
                  aria-describedby={
                    !editable
                      ? scopeNoteId
                      : disableBlockedByLastModel
                        ? lastModelNoteId
                        : !runtimeProvider
                          ? customEmptyNoteId
                          : undefined
                  }
                  onClick={() => runBulk(false, bulk.disableRefs)}
                >
                  {filtered ? t("models.disableShown") : t("models.disableAll")}
                </ConfigButton>
              </>
            )}
            <ConfigButton
              size="small"
              disabled={!canDiscover || discoveryLoading}
              onClick={onDiscover}
            >
              {discoveryLoading ? t("models.discoveryFetching") : t("models.discoveryFetch")}
            </ConfigButton>
            <ConfigButton size="small" disabled={disabled} onClick={onAddModel}>
              + {t("i18n.model")}
            </ConfigButton>
            {models.length > 0 && (
              <>
                <button
                  type="button"
                  className="custom-models-tool-btn is-mono"
                  aria-label={t("models.sortByName")}
                  title={t("models.sortByName")}
                  disabled={disabled || models.length < 2}
                  onClick={onSortModels}
                >
                  A–Z
                </button>
                <button
                  type="button"
                  className="custom-models-tool-btn"
                  disabled={disabled}
                  onClick={() => startSelection()}
                >
                  {t("models.select")}
                </button>
              </>
            )}
          </>
        )}
      </div>

      {!loading && !runtimeProvider && models.length > 0 && (
        <div id={customEmptyNoteId} className="enabled-models-note">{t("models.enabledCustomEmpty")}</div>
      )}
      {!loading && runtimeProvider && unsavedCount > 0 && (
        <div id={unsavedNoteId} className="enabled-models-note">{t("models.enabledUnsavedHint")}</div>
      )}
      {!loading && view && !editable && models.length > 0 && (
        <div id={scopeNoteId} className="enabled-models-note">{t("models.enabledProjectScope")}</div>
      )}
      {showLastModelNote && (
        <div id={lastModelNoteId} className="enabled-models-note">{t("models.enabledLastModel")}</div>
      )}
      {failure && (
        <div className="enabled-models-error">
          {failure.messageKey ? t(failure.messageKey) : failure.message}
        </div>
      )}

      {discoveryContent}

      {models.length > 8 && (
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("models.enabledFilterPlaceholder", { count: models.length })}
          aria-label={t("models.enabledFilter")}
          className="enabled-models-filter"
        />
      )}

      <div className="enabled-models-list">
        {models.length === 0 ? (
          <div className="enabled-models-empty">{t("models.customModelsEmpty")}</div>
        ) : rows.length === 0 ? (
          <div className="enabled-models-empty">{t("models.enabledNoMatches")}</div>
        ) : rows.map(({ model, index, runtimeModel }) => {
          let rowKey = rowKeysRef.current.get(model);
          if (!rowKey) {
            rowKey = `custom-model-${++rowKeySeqRef.current}`;
            rowKeysRef.current.set(model, rowKey);
          }
          const displayName = model.name?.trim() || model.id || t("i18n.newModel");
          const modelId = model.id || t("i18n.newModel");
          const isSelected = selecting && selectedIndices.has(index);
          const drop = modelDrop?.index === index ? modelDrop : null;
          const lastOne = runtimeModel ? isLastEnabledModel(view, runtimeModel) : false;

          if (selecting) {
            return (
              <div
                key={rowKey}
                role="button"
                tabIndex={0}
                aria-pressed={isSelected}
                className={`enabled-models-row is-selecting${isSelected ? " is-model-selected" : ""}`}
                onClick={(event) => toggleSelectedRow(index, event.shiftKey)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    toggleSelectedRow(index, event.shiftKey);
                  }
                }}
              >
                <span className={`custom-model-checkbox${isSelected ? " is-checked" : ""}`} aria-hidden="true">
                  {isSelected && (
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                  )}
                </span>
                <ModelLogo provider={providerName} modelId={model.id} name={model.name} size={14} style={{ color: "var(--text-muted)" }} />
                <span className="enabled-models-row-text">
                  <span className="enabled-models-row-name">{displayName}</span>
                  <code className="enabled-models-row-id">{modelId}</code>
                </span>
                {model.reasoning && <span className="enabled-models-pin">T</span>}
              </div>
            );
          }

          return (
            <div
              key={rowKey}
              className="enabled-models-row"
              style={drop ? { boxShadow: `inset 0 ${drop.after ? "-2px" : "2px"} 0 var(--accent)` } : undefined}
              {...rowDragHandlers(index, model.id)}
            >
              <button
                type="button"
                className="custom-model-row-main"
                aria-keyshortcuts={disabled || filtered ? undefined : "Alt+ArrowUp Alt+ArrowDown"}
                onClick={(event) => {
                  if (event.shiftKey || event.ctrlKey || event.metaKey) {
                    event.preventDefault();
                    startSelection(index);
                    return;
                  }
                  onSelectModel(index);
                }}
                onKeyDown={(event) => {
                  if (disabled || filtered || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
                  const direction = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : null;
                  if (direction === null) return;
                  event.preventDefault();
                  onMoveModel(index, index + direction);
                }}
              >
                <ModelLogo
                  provider={providerName}
                  modelId={model.id}
                  name={model.name}
                  size={14}
                  style={{ color: model.id ? "var(--text-muted)" : "var(--text-dim)" }}
                />
                <span className="enabled-models-row-text">
                  <span className="enabled-models-row-name">{displayName}</span>
                  <code className="enabled-models-row-id">{modelId}</code>
                </span>
                <span className="custom-model-row-edit-hint">{t("models.editModel")}</span>
              </button>
              <div className="custom-model-row-actions">
                {model.reasoning && <span className="enabled-models-pin">T</span>}
                {runtimeModel?.thinkingPin && (
                  <span className="enabled-models-pin" title={t("models.enabledPinHint")}>
                    {runtimeModel.thinkingPin}
                  </span>
                )}
                {!loading && runtimeProvider && !runtimeModel && (
                  <span className="custom-model-unsaved-tag">{t("models.unsavedTag")}</span>
                )}
                {runtimeModel ? (
                  <ConfigSwitch
                    checked={runtimeModel.enabled}
                    loading={pending === runtimeModel.ref}
                    disabled={busy || !editable || lastOne}
                    label={t("models.enabledToggle", { model: displayName })}
                    describedBy={!editable ? scopeNoteId : lastOne ? lastModelNoteId : undefined}
                    onChange={(checked) => enabledModels.setModels(runtimeModel.ref, [runtimeModel.ref], checked)}
                  />
                ) : (
                  <ConfigSwitch
                    checked={false}
                    disabled
                    label={t("models.enabledToggle", { model: displayName })}
                    describedBy={!runtimeProvider ? customEmptyNoteId : unsavedNoteId}
                    onChange={() => {}}
                  />
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
