"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { EnabledModelsView } from "@/lib/enabled-models";
import {
  applyOptimisticEnabledModels,
  enabledModelsBulkActions,
  enabledModelsProviderToggle,
  filterEnabledModels,
  findProviderView,
  isLastEnabledModel,
  stalePatternsForProvider,
  type OptimisticEnabledModelsEdit,
} from "./enabled-models-helpers";
import { fetchCachedSettingsJson, invalidateSettingsPrefetch } from "@/lib/settings-tab-prefetch";
import { ConfigButton, ConfigSwitch } from "./SettingsUi";

/**
 * Model switches backed by pi's `enabledModels` setting.
 *
 * Every switch writes through `/api/models/enabled` right away, like the login
 * controls in the same panel and unlike the models.json editor around them,
 * which buffers until Save. Requests are serialized: each one is a
 * read-modify-write of one settings key, so overlapping edits from the same
 * panel could otherwise lose one of them.
 */

/** Shape of `POST /api/models/refresh`, mirroring `CatalogRefreshResult`. */
interface CatalogRefreshResponse {
  completed?: boolean;
  changed?: boolean;
  reason?: "offline" | "runtime";
  error?: string;
}

interface Failure {
  /** Translation key for a known refusal. */
  messageKey?: string;
  /** Raw server text for everything else. */
  message?: string;
}

export interface EnabledModelsController {
  view: EnabledModelsView | null;
  loading: boolean;
  /** Control currently waiting on the server, or null when idle. */
  pending: string | null;
  /** Briefly true after an immediate switch mutation persists cleanly. */
  justSaved: boolean;
  failure: Failure | null;
  setModels: (key: string, refs: string[], enabled: boolean) => void;
  setProvider: (providerId: string, enabled: boolean) => void;
  clearScope: () => void;
  pruneStale: () => void;
  /** Re-read after models.json changed under the panel. */
  refresh: () => void;
  /** Re-verify the stored patterns after models.json was saved. */
  resync: (
    renames: { from: string; to: string }[],
    modelRenames: { from: string; to: string }[],
  ) => void;
}

type MutationBody =
  | { op: "models"; refs: string[]; enabled: boolean }
  | { op: "provider"; provider: string; enabled: boolean }
  | { op: "clear" }
  | { op: "prune" }
  | {
      op: "resync";
      renames: { from: string; to: string }[];
      modelRenames: { from: string; to: string }[];
      fullyEnabled: string[];
    };

const FAILURE_KEYS: Record<string, string> = {
  "last-model": "models.enabledLastModel",
  "project-scope": "models.enabledProjectScope",
};

/** The mutations whose outcome can be shown before the server answers. */
function optimisticEditFor(body: MutationBody): OptimisticEnabledModelsEdit | null {
  if (body.op === "models") return { op: "models", refs: body.refs, enabled: body.enabled };
  if (body.op === "provider") return { op: "provider", provider: body.provider, enabled: body.enabled };
  if (body.op === "clear") return { op: "clear" };
  return null;
}

export function useEnabledModels(cwd?: string | null): EnabledModelsController {
  const [view, setView] = useState<EnabledModelsView | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<string | null>(null);
  const [justSaved, setJustSaved] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const mountedRef = useRef(true);
  const pendingRef = useRef<string | null>(null);
  const queuedRef = useRef<Array<{ key: string; body: MutationBody }>>([]);
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mutateRef = useRef<((key: string, body: MutationBody) => void) | null>(null);
  // Last view this hook rendered, so a refused mutation can put it back.
  const viewRef = useRef<EnabledModelsView | null>(null);
  useEffect(() => { viewRef.current = view; }, [view]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
    };
  }, []);

  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    const query = cwd ? `?cwd=${encodeURIComponent(cwd)}` : "";
    fetchCachedSettingsJson<EnabledModelsView>(`/api/models/enabled${query}`, {
      bypassCache: reloadKey > 0,
    })
      .then((data) => {
        if (controller.signal.aborted) return;
        setView(data);
        setFailure(null);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setFailure({ message: error instanceof Error ? error.message : String(error) });
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [cwd, reloadKey]);

  const mutate = useCallback((key: string, body: MutationBody) => {
    // Serialize read-modify-write mutations through a deduplicated FIFO queue so
    // rapid consecutive switches or resyncs never overwrite each other.
    if (pendingRef.current) {
      const idx = queuedRef.current.findIndex((item) => item.key === key);
      if (idx >= 0) queuedRef.current[idx] = { key, body };
      else queuedRef.current.push({ key, body });
      return;
    }
    if (savedTimerRef.current) {
      clearTimeout(savedTimerRef.current);
      savedTimerRef.current = null;
    }
    if (!mountedRef.current) return;
    setJustSaved(false);
    pendingRef.current = key;
    setPending(key);
    setFailure(null);
    // Move the switch now and let the server confirm: waiting for the response
    // makes every toggle look broken for the whole round trip.
    const previousView = viewRef.current;
    const optimisticEdit = optimisticEditFor(body);
    const optimisticView = optimisticEdit ? applyOptimisticEnabledModels(previousView, optimisticEdit) : null;
    if (optimisticView) {
      viewRef.current = optimisticView;
      setView(optimisticView);
    }
    void (async () => {
      try {
        invalidateSettingsPrefetch("/api/models/enabled");
        const res = await fetch("/api/models/enabled", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...body, ...(cwd ? { cwd } : {}) }),
        });
        const data = await res.json() as EnabledModelsView & { error?: string; reason?: string };
        if (!mountedRef.current) return;
        if (!res.ok || data.error) {
          const messageKey = data.reason ? FAILURE_KEYS[data.reason] : undefined;
          setFailure(messageKey ? { messageKey } : { message: data.error ?? `HTTP ${res.status}` });
          // The prediction was wrong (last model, project scope, refused write):
          // put back what the panel showed before the click.
          if (optimisticView && previousView) {
            viewRef.current = previousView;
            setView(previousView);
          }
          return;
        }
        viewRef.current = data;
        setView(data);
        if (body.op !== "resync") {
          setJustSaved(true);
          savedTimerRef.current = setTimeout(() => {
            savedTimerRef.current = null;
            if (mountedRef.current) setJustSaved(false);
          }, 2200);
        }
      } catch (error) {
        if (mountedRef.current) {
          setFailure({ message: error instanceof Error ? error.message : String(error) });
          if (optimisticView && previousView) {
            viewRef.current = previousView;
            setView(previousView);
          }
        }
      } finally {
        invalidateSettingsPrefetch("/api/models/enabled");
        pendingRef.current = null;
        if (mountedRef.current) {
          setPending(null);
          const nextQueued = queuedRef.current.shift() ?? null;
          if (nextQueued) mutateRef.current?.(nextQueued.key, nextQueued.body);
        } else {
          queuedRef.current = [];
        }
      }
    })();
  }, [cwd]);

  mutateRef.current = mutate;

  const setModels = useCallback((key: string, refs: string[], enabled: boolean) => {
    mutate(key, { op: "models", refs, enabled });
  }, [mutate]);

  const setProvider = useCallback((providerId: string, enabled: boolean) => {
    mutate(`provider:${providerId}`, { op: "provider", provider: providerId, enabled });
  }, [mutate]);

  const clearScope = useCallback(() => mutate("clear", { op: "clear" }), [mutate]);
  const pruneStale = useCallback(() => mutate("prune", { op: "prune" }), [mutate]);
  const refresh = useCallback(() => setReloadKey((key) => key + 1), []);
  // Resync writes and returns the fresh view, so it doubles as the reload
  // models.json needs after a save. The providers that are fully enabled right
  // now are the intent to preserve across whatever the save changed.
  const resync = useCallback((
    renames: { from: string; to: string }[],
    modelRenames: { from: string; to: string }[],
  ) => {
    const fullyEnabled = (view?.providers ?? [])
      .filter((provider) => provider.models.length > 0 && provider.enabledCount === provider.models.length)
      .map((provider) => provider.id);
    mutate("resync", { op: "resync", renames, modelRenames, fullyEnabled });
  }, [mutate, view]);

  return {
    view,
    loading,
    pending,
    justSaved,
    failure,
    setModels,
    setProvider,
    clearScope,
    pruneStale,
    refresh,
    resync,
  };
}

/** Panel-wide compact status strip shown while `enabledModels` narrows the selector. */
export function EnabledModelsBanner({ controller }: { controller: EnabledModelsController }) {
  const { locale, t } = useI18n();
  const [staleOpen, setStaleOpen] = useState(false);
  const { view, pending } = controller;
  const stale = view?.stalePatterns.length ?? 0;

  useEffect(() => {
    if (stale === 0) setStaleOpen(false);
  }, [stale]);

  if (!view) return null;
  const scoped = !view.allEnabled;
  if (!scoped && stale === 0) return null;

  const isZh = locale.startsWith("zh");
  const staleTitle = `${t("models.enabledStaleHint")}\n${view.stalePatterns.join("\n")}`;

  return (
    <div className="enabled-models-banner">
      <div className="enabled-models-banner-facts-row">
        <span
          className="enabled-models-banner-pill"
          title={view.settingsPath}
        >
          {isZh
            ? `已启用模型 ${view.enabledTotal}/${view.availableTotal}`
            : `enabledModels ${view.enabledTotal}/${view.availableTotal}`}
        </span>
        {stale > 0 && (
          <button
            type="button"
            className="enabled-models-banner-stale"
            aria-expanded={staleOpen}
            onClick={() => setStaleOpen((prev) => !prev)}
            title={staleTitle}
          >
            {t("models.enabledStale", { count: stale })} {staleOpen ? "▴" : "▾"}
          </button>
        )}
      </div>
      {(view.editable && (stale > 0 || scoped)) && (
        <div className="enabled-models-banner-actions">
          {view.editable && stale > 0 && (
            <ConfigButton
              size="small"
              onClick={controller.pruneStale}
              disabled={pending !== null}
              title={t("models.enabledPruneHint")}
            >
              {t("models.enabledPrune")}
            </ConfigButton>
          )}
          {view.editable && scoped && (
            <ConfigButton
              size="small"
              onClick={controller.clearScope}
              disabled={pending !== null}
              title={t("models.enabledClearHint")}
            >
              {t("models.enabledClear")}
            </ConfigButton>
          )}
        </div>
      )}
      {staleOpen && stale > 0 && (
        <div className="enabled-models-banner-stale-list" data-testid="enabled-models-stale-list">
          {view.stalePatterns.map((pattern) => (
            <code key={pattern} className="enabled-models-banner-stale-chip">
              {pattern}
            </code>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * The single switch a models.json provider gets, for its detail header next to
 * the provider's own buttons.
 *
 * Such a provider has no rows of its own — the panel edits its models directly
 * — so this switch is the whole control, and it is checked only while every one
 * of those models is enabled. Why it cannot move is the note under the detail
 * header (`EnabledModelsProviderSwitchNote`), which the switch points at: a
 * tooltip alone never shows on a touch screen.
 */
export function EnabledModelsProviderSwitch({
  providerId,
  controller,
  noteId,
}: {
  providerId: string;
  controller: EnabledModelsController;
  /** The id `EnabledModelsProviderSwitchNote` renders under the header. */
  noteId: string;
}) {
  const { t } = useI18n();
  const { view, loading, pending, failure } = controller;
  const provider = findProviderView(view, providerId);
  const message = failure ? (failure.messageKey ? t(failure.messageKey) : failure.message) : null;
  const describedBy = providerSwitchBlockKey(controller, providerId) ? noteId : undefined;

  if (loading && !view) return null;
  if (!provider) {
    return (
      <ConfigSwitch
        checked={false}
        disabled
        label={t("models.enabledProviderToggle", { provider: providerId })}
        describedBy={describedBy}
        onChange={() => {}}
      />
    );
  }

  const toggle = enabledModelsProviderToggle(view, provider);
  return (
    <>
      {message && <span className="enabled-models-switch-error">{message}</span>}
      <ConfigSwitch
        checked={toggle.checked}
        loading={pending === `provider:${provider.id}`}
        disabled={toggle.blocked}
        label={t("models.enabledProviderToggle", { provider: provider.name })}
        describedBy={describedBy}
        onChange={(checked) => controller.setProvider(provider.id, checked)}
      />
    </>
  );
}

/** Why a models.json provider's switch cannot move, as a message key, or null while it can or is not shown. */
function providerSwitchBlockKey(controller: EnabledModelsController, providerId: string): string | null {
  const { view, loading } = controller;
  if (loading && !view) return null;
  const provider = findProviderView(view, providerId);
  // Missing from the runtime: edits not saved yet, no models, or a key that
  // does not work — never a sign-in, so do not send the user looking for one.
  if (!provider) return "models.enabledCustomEmpty";
  const { reason } = enabledModelsProviderToggle(view, provider);
  return reason ? FAILURE_KEYS[reason] : null;
}

/** The note under a models.json provider's detail header saying why its switch cannot move. */
export function EnabledModelsProviderSwitchNote({
  providerId,
  controller,
  id,
}: {
  providerId: string;
  controller: EnabledModelsController;
  id: string;
}) {
  const { t } = useI18n();
  const key = providerSwitchBlockKey(controller, providerId);
  return key ? <div id={id} className="config-detail-heading-note">{t(key)}</div> : null;
}

/** Per-model switches for a provider that owns its own model list. */
/**
 * State for the "refresh catalog" button.
 *
 * pi's built-in model lists are frozen at the SDK version pi-web pins, so a
 * model a provider shipped after that release only appears once the pi.dev
 * catalog overlay has been fetched — see `lib/model-catalog-refresh.ts` (#914).
 * The button is the whole feature: nothing refreshes catalogs on its own.
 */
function useCatalogRefresh(providerId: string, onChanged: () => void) {
  const [refreshing, setRefreshing] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  // A note describes the provider it was produced for, never the next one.
  useEffect(() => setNote(null), [providerId]);

  const refresh = useCallback(() => {
    setRefreshing(true);
    setNote(null);
    void (async () => {
      try {
        const res = await fetch("/api/models/refresh", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ provider: providerId }),
        });
        const data = await res.json() as CatalogRefreshResponse;
        if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`);
        if (data.reason === "offline") setNote("models.catalogOffline");
        else if (!data.completed) setNote("models.catalogUnreachable");
        else setNote(data.changed ? "models.catalogUpdated" : "models.catalogUnchanged");
        // Reload even when nothing moved for this provider: the pass may have
        // updated another one, and a stale panel is worse than a second read.
        if (data.changed) onChanged();
      } catch {
        setNote("models.catalogUnreachable");
      } finally {
        setRefreshing(false);
      }
    })();
  }, [providerId, onChanged]);

  return { refreshing, note, refresh };
}

export function EnabledModelsSection({
  providerId,
  controller,
}: {
  providerId: string;
  controller: EnabledModelsController;
}) {
  const { locale, t } = useI18n();
  const isZh = locale.startsWith("zh");
  const [query, setQuery] = useState("");
  const { view, loading, pending, failure } = controller;
  const provider = findProviderView(view, providerId);
  const providerStale = stalePatternsForProvider(view, providerId);
  const catalog = useCatalogRefresh(providerId, controller.refresh);
  const noteId = useId();

  useEffect(() => setQuery(""), [providerId]);

  if (loading && !view) {
    return <div className="enabled-models-empty">{t("agents.modelsLoading")}</div>;
  }
  if (!provider) {
    return failure?.message
      ? <div className="enabled-models-error">{failure.message}</div>
      : <div className="enabled-models-empty">{t("models.enabledUnavailable")}</div>;
  }

  const shown = filterEnabledModels(provider.models, query);
  const bulk = enabledModelsBulkActions(view, shown);
  const filtered = shown.length !== provider.models.length;
  const busy = pending !== null;
  const bulkKey = `provider:${provider.id}`;
  // Why switches cannot move is visible text they point at: a tooltip never shows on a touch screen.
  const editable = view?.editable === true;
  const scopeNoteId = `${noteId}-scope`;
  const lastModelNoteId = `${noteId}-last`;
  const disableBlockedByLastModel = editable && !bulk.canDisable && bulk.disableRefs.length > 0;
  const showLastModelNote = disableBlockedByLastModel || (editable && shown.some((model) => isLastEnabledModel(view, model)));
  // A provider-wide action is resolved server-side so models the browser has
  // not seen yet follow it too; a filtered action names its rows explicitly.
  const runBulk = (enabled: boolean, refs: string[]) => {
    if (filtered) controller.setModels(bulkKey, refs, enabled);
    else controller.setProvider(provider.id, enabled);
  };

  return (
    <div className="enabled-models-section">
      <div className="enabled-models-header">
        <span className="enabled-models-title">{t("models.enabledSection")}</span>
        <span className="enabled-models-count">
          {t("models.enabledCount", { enabled: provider.enabledCount, total: provider.models.length })}
        </span>
        {controller.justSaved && (
          <span className="enabled-models-saved-badge" role="status" data-pi-enabled-models-autosaved="true">
            ✓ 已自动保存
          </span>
        )}
        <ConfigButton
          size="small"
          disabled={busy || !bulk.canEnable}
          aria-describedby={editable ? undefined : scopeNoteId}
          onClick={() => runBulk(true, bulk.enableRefs)}
        >
          {filtered ? t("models.enableShown") : t("models.enableAll")}
        </ConfigButton>
        <ConfigButton
          size="small"
          disabled={busy || !bulk.canDisable}
          aria-describedby={!editable ? scopeNoteId : disableBlockedByLastModel ? lastModelNoteId : undefined}
          onClick={() => runBulk(false, bulk.disableRefs)}
        >
          {filtered ? t("models.disableShown") : t("models.disableAll")}
        </ConfigButton>
        <ConfigButton
          size="small"
          disabled={busy || catalog.refreshing}
          title={t("models.refreshCatalogHint")}
          onClick={catalog.refresh}
        >
          {catalog.refreshing ? t("models.refreshingCatalog") : t("models.refreshCatalog")}
        </ConfigButton>
      </div>

      {catalog.note && <div className="enabled-models-note">{t(catalog.note)}</div>}
      {providerStale.length > 0 && (
        <div className="enabled-models-stale-note">
          {isZh ? "失配条目：" : "Unmatched entries: "}
          {providerStale.map((pattern) => (
            <code key={pattern} className="enabled-models-banner-stale-chip">{pattern}</code>
          ))}
        </div>
      )}

      {!editable && <div id={scopeNoteId} className="enabled-models-note">{t("models.enabledProjectScope")}</div>}
      {showLastModelNote && <div id={lastModelNoteId} className="enabled-models-note">{t("models.enabledLastModel")}</div>}
      {failure && (
        <div className="enabled-models-error">
          {failure.messageKey ? t(failure.messageKey) : failure.message}
        </div>
      )}

      {provider.models.length > 8 && (
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("models.enabledFilterPlaceholder", { count: provider.models.length })}
          aria-label={t("models.enabledFilter")}
          className="enabled-models-filter"
        />
      )}
      <div className="enabled-models-list">
        {shown.length === 0 ? (
          <div className="enabled-models-empty">{t("models.enabledNoMatches")}</div>
        ) : shown.map((model) => {
          const lastOne = isLastEnabledModel(view, model);
          return (
            <div key={model.ref} className="enabled-models-row">
              <span className="enabled-models-row-text">
                <span className="enabled-models-row-name">{model.name}</span>
                <code className="enabled-models-row-id">{model.id}</code>
              </span>
              {model.thinkingPin && (
                <span className="enabled-models-pin" title={t("models.enabledPinHint")}>
                  {model.thinkingPin}
                </span>
              )}
              <ConfigSwitch
                checked={model.enabled}
                loading={pending === model.ref}
                disabled={!view?.editable || lastOne}
                label={t("models.enabledToggle", { model: model.name })}
                describedBy={!editable ? scopeNoteId : lastOne ? lastModelNoteId : undefined}
                onChange={(checked) => controller.setModels(model.ref, [model.ref], checked)}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
