import type { EnabledModelsModelView, EnabledModelsProviderView, EnabledModelsView } from "@/lib/enabled-models";

/** Rows shown for the current filter, matched on model name and id. */
export function filterEnabledModels(
  models: readonly EnabledModelsModelView[],
  query: string,
): EnabledModelsModelView[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...models];
  return models.filter((model) => (
    model.id.toLowerCase().includes(needle) || model.name.toLowerCase().includes(needle)
  ));
}

export interface EnabledModelsBulkActions {
  /** References the "enable" action would send. */
  enableRefs: string[];
  /** References the "disable" action would send. */
  disableRefs: string[];
  canEnable: boolean;
  canDisable: boolean;
}

/**
 * Bulk actions for the rows currently shown.
 *
 * Mirrors the server guard: pi reads an empty scope as "no scope" and shows
 * every model again, so the UI never offers a bulk disable that would switch
 * off the last enabled model anywhere.
 */
export function enabledModelsBulkActions(
  view: EnabledModelsView | null,
  shown: readonly EnabledModelsModelView[],
): EnabledModelsBulkActions {
  const enableRefs = shown.filter((model) => !model.enabled).map((model) => model.ref);
  const disableRefs = shown.filter((model) => model.enabled).map((model) => model.ref);
  const editable = view?.editable === true;
  return {
    enableRefs,
    disableRefs,
    canEnable: editable && enableRefs.length > 0,
    canDisable: editable && disableRefs.length > 0
      && (view?.enabledTotal ?? 0) - disableRefs.length >= 1,
  };
}

export interface EnabledModelsProviderToggle {
  /** True when every model this provider offers is enabled. */
  checked: boolean;
  /** True when the switch cannot move in the direction it would go. */
  blocked: boolean;
  /** Why it cannot move, as a refusal key, or null while it can. */
  reason: "last-model" | "project-scope" | null;
}

/**
 * The single switch a models.json provider gets instead of per-model rows.
 *
 * Its two positions are "all of this provider's models" and "none of them",
 * so it reads `checked` from the full count rather than from "any enabled":
 * a partial selection left by the TUI or a hand-edited settings file shows as
 * off, next to the `1/2 enabled` count, and one click completes it. Reading it
 * the other way would make the partial state unreachable in both directions
 * whenever the last-enabled-model guard blocks the way down.
 */
export function enabledModelsProviderToggle(
  view: EnabledModelsView | null,
  provider: EnabledModelsProviderView,
): EnabledModelsProviderToggle {
  const bulk = enabledModelsBulkActions(view, provider.models);
  const checked = provider.models.length > 0 && provider.enabledCount === provider.models.length;
  const blocked = checked ? !bulk.canDisable : !bulk.canEnable;
  return {
    checked,
    blocked,
    reason: !blocked ? null : view?.editable ? "last-model" : "project-scope",
  };
}

/** True when switching this single model off would empty the scope. */
export function isLastEnabledModel(
  view: EnabledModelsView | null,
  model: EnabledModelsModelView,
): boolean {
  return model.enabled && (view?.enabledTotal ?? 0) <= 1;
}

export function findProviderView(
  view: EnabledModelsView | null,
  providerId: string,
): EnabledModelsProviderView | undefined {
  return view?.providers.find((provider) => provider.id === providerId);
}

/** `12/40` style badge for a provider row, or null while nothing is scoped. */
export function providerBadgeLabel(
  view: EnabledModelsView | null,
  providerId: string,
): string | null {
  if (!view || view.allEnabled) return null;
  const provider = findProviderView(view, providerId);
  if (!provider) return null;
  return `${provider.enabledCount}/${provider.models.length}`;
}

export function stalePatternProvider(pattern: string): string | null {
  const clean = pattern.trim().replace(/^!/, "");
  const slash = clean.indexOf("/");
  if (slash <= 0) return null;
  return clean.slice(0, slash).trim() || null;
}

export function stalePatternsForProvider(
  view: EnabledModelsView | null,
  providerId: string,
): string[] {
  if (!view?.stalePatterns?.length || !providerId) return [];
  const target = providerId.toLowerCase();
  return view.stalePatterns.filter((pattern) => stalePatternProvider(pattern)?.toLowerCase() === target);
}

/** The mutations whose outcome the panel can predict before the server answers. */
export type OptimisticEnabledModelsEdit =
  | { op: "models"; refs: readonly string[]; enabled: boolean }
  | { op: "provider"; provider: string; enabled: boolean }
  | { op: "clear" };

/**
 * The view a mutation is defined to produce, or null when it cannot be guessed.
 *
 * A switch has to move on the click, not on the round trip: the server re-reads
 * the settings file and rebuilds the whole view before it answers, so waiting
 * for the response leaves every toggle looking dead for that whole time. Only
 * the flags the mutation is defined to flip are predicted here — stale
 * patterns, pins and scope still come from the server, and a refusal rolls the
 * view back to what it was.
 *
 * `null` means "do not guess": the edit is not a flag flip (`prune`,
 * `resync`), the view is read-only, nothing matches the edit, or it would
 * empty the scope, which the server refuses anyway.
 */
export function applyOptimisticEnabledModels(
  view: EnabledModelsView | null,
  edit: OptimisticEnabledModelsEdit,
): EnabledModelsView | null {
  if (!view || view.editable !== true) return null;

  const refs = edit.op === "models"
    ? new Set(edit.refs)
    : edit.op === "provider"
      ? new Set(view.providers.find((provider) => provider.id === edit.provider)?.models.map((model) => model.ref) ?? [])
      : null;
  if (edit.op !== "clear") {
    if (!refs || refs.size === 0) return null;
    // Nothing in this view answers to the edit, so there is nothing to predict.
    const matches = view.providers.some((provider) => provider.models.some((model) => refs.has(model.ref)));
    if (!matches) return null;
  }

  const enabled = edit.op === "clear" ? true : edit.enabled;
  let enabledTotal = 0;
  const providers = view.providers.map((provider) => {
    const models = provider.models.map((model) => (
      refs ? (refs.has(model.ref) ? { ...model, enabled } : model) : { ...model, enabled: true }
    ));
    const enabledCount = models.filter((model) => model.enabled).length;
    enabledTotal += enabledCount;
    return { ...provider, models, enabledCount };
  });

  // The server refuses to empty the scope; predicting it would only show a
  // state that never lands.
  if (enabledTotal < 1) return null;

  return {
    ...view,
    providers,
    enabledTotal,
    allEnabled: enabledTotal === view.availableTotal,
  };
}
