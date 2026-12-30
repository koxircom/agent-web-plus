import type { EnabledModelsModelView, EnabledModelsProviderView } from "@/lib/enabled-models";
import type { ModelCatalogPreset } from "@/lib/model-catalog";
import type { DiscoveredModel } from "@/lib/model-discovery";
import { stripModelsConfigOverlaysInPlace } from "@/lib/shared-models-config-fetch";
import type { ModelEntry } from "./models-config/models-config-types";

/**
 * Strips archive, canonical decorator, and sidebar UI-slice fields returned by GET /api/models-config
 * so saving provider/model edits never false-conflicts (HTTP 409) or overwrites concurrent pin,
 * read-watermark, or shortcut updates on disk.
 */
export function stripAuthoritativeModelsConfigFields<T extends object>(
  input: T,
): T {
  const next: Record<string, unknown> = { ...(input as Record<string, unknown>) };
  stripModelsConfigOverlaysInPlace(next, { includeUiSlices: true });
  return next as T;
}

export interface CompatEntry {
  compat?: Record<string, unknown>;
}

export interface HeaderRow {
  id: number;
  name: string;
  value: string;
}

export const MODEL_COST_KEYS = ["input", "output", "cacheRead", "cacheWrite"] as const;

export type ModelCostKey = (typeof MODEL_COST_KEYS)[number];

export type ModelCostRates = Record<ModelCostKey, number>;

export type ModelCostDraft = Record<ModelCostKey, string>;

export function modelCostToDraft(cost?: Partial<ModelCostRates>): ModelCostDraft {
  return {
    input: cost?.input === undefined ? "" : String(cost.input),
    output: cost?.output === undefined ? "" : String(cost.output),
    cacheRead: cost?.cacheRead === undefined ? "" : String(cost.cacheRead),
    cacheWrite: cost?.cacheWrite === undefined ? "" : String(cost.cacheWrite),
  };
}

export function parseCompleteModelCost(draft: ModelCostDraft): ModelCostRates | undefined {
  if (!hasModelCostDraftValue(draft)) return undefined;

  const parse = (value: string): number | undefined => {
    if (!value.trim()) return 0;
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
  };
  const input = parse(draft.input);
  const output = parse(draft.output);
  const cacheRead = parse(draft.cacheRead);
  const cacheWrite = parse(draft.cacheWrite);
  if (input === undefined || output === undefined || cacheRead === undefined || cacheWrite === undefined) {
    return undefined;
  }
  return { input, output, cacheRead, cacheWrite };
}

export function hasModelCostDraftValue(draft: ModelCostDraft): boolean {
  return MODEL_COST_KEYS.some((key) => draft[key].trim() !== "");
}

export function setCompatBool<T extends CompatEntry>(entry: T, key: string, value: boolean): T {
  return {
    ...entry,
    compat: { ...(entry.compat ?? {}), [key]: value },
  };
}

export function updateHeaderRow(
  rows: readonly HeaderRow[],
  id: number,
  changes: Partial<Pick<HeaderRow, "name" | "value">>,
): HeaderRow[] {
  return rows.map((row) => row.id === id ? { ...row, ...changes } : row);
}

export function serializeHeaderRows(rows: readonly HeaderRow[]): Record<string, string> | undefined {
  const headers: Record<string, string> = {};
  for (const row of rows) {
    const name = row.name.trim();
    if (name) headers[name] = row.value;
  }
  return Object.keys(headers).length ? headers : undefined;
}

/** The parts of models.json the rename tracking needs. */
export interface ModelsConfigDraft {
  providers?: Record<string, { models?: { id: string }[] }>;
}

/** Snapshot of the model ids models.json holds, by provider and slot. */
export function savedModelIds(config: ModelsConfigDraft): Map<string, (string | null)[]> {
  return new Map(Object.entries(config.providers ?? {}).map(([name, provider]) => [
    name,
    (provider.models ?? []).map((model) => model.id),
  ]));
}

export function trackAddedModels(slots: Map<string, (string | null)[]>, providerName: string, count: number) {
  if (count <= 0) return;
  const existing = slots.get(providerName) ?? [];
  slots.set(providerName, [...existing, ...Array.from({ length: count }, () => null)]);
}

/** A provider's models in a new order: the draft to set, and the old index now at each slot. */
export interface ModelOrderChange<T extends ModelsConfigDraft> {
  config: T;
  providerName: string;
  order: number[];
}

/** Puts a provider's models in `order` and moves its saved slots along; null when nothing moves. */
function reorderModelEntries<T extends ModelsConfigDraft>(
  config: T,
  slots: Map<string, (string | null)[]>,
  providerName: string,
  order: number[],
): ModelOrderChange<T> | null {
  const providers = config.providers ?? {};
  const provider = providers[providerName];
  const models = provider?.models;
  if (!models || order.every((index, position) => index === position)) return null;
  const saved = slots.get(providerName);
  if (saved) slots.set(providerName, order.map((index) => saved[index] ?? null));
  return {
    config: {
      ...config,
      providers: { ...providers, [providerName]: { ...provider, models: order.map((index) => models[index]) } },
    },
    providerName,
    order,
  };
}

/** Moves one model to slot `to` within its provider; mutates `slots` to match. Null when either slot is outside the list. */
export function moveModelEntry<T extends ModelsConfigDraft>(
  config: T,
  slots: Map<string, (string | null)[]>,
  providerName: string,
  from: number,
  to: number,
): ModelOrderChange<T> | null {
  const models = config.providers?.[providerName]?.models ?? [];
  if (from < 0 || from >= models.length || to < 0 || to >= models.length) return null;
  const order = [...models.keys()];
  order.splice(from, 1);
  order.splice(to, 0, from);
  return reorderModelEntries(config, slots, providerName, order);
}

/** The slot a model dragged from `from` ends up in when dropped before or after the row at `target`. */
export function modelDropIndex(from: number, target: number, after: boolean): number {
  const slot = after ? target + 1 : target;
  return from < slot ? slot - 1 : slot;
}

/** Models sidebar: a model shows its models.json name, as the selector does; the id when it has none. */
export function modelSidebarLabel(model: { id: string; name?: string }): string {
  return model.name?.trim() || model.id;
}

export function toggleModelSelection(selected: ReadonlySet<number>, index: number): Set<number> {
  const next = new Set(selected);
  if (next.has(index)) next.delete(index);
  else next.add(index);
  return next;
}

export function extendModelSelection(selected: ReadonlySet<number>, anchor: number, index: number): Set<number> {
  const next = new Set(selected);
  const start = Math.min(anchor, index);
  const end = Math.max(anchor, index);
  for (let slot = start; slot <= end; slot += 1) next.add(slot);
  return next;
}

export function modifierClickSelection(anchor: number, index: number, extend: boolean): Set<number> {
  return extend
    ? extendModelSelection(new Set([anchor]), anchor, index)
    : new Set([anchor, index]);
}

export function removeModelEntries<T extends ModelsConfigDraft>(
  config: T,
  slots: Map<string, (string | null)[]>,
  providerName: string,
  indices: readonly number[],
): T | null {
  const providers = config.providers ?? {};
  const provider = providers[providerName];
  const models = provider?.models;
  if (!models) return null;
  const removal = [...new Set(indices)]
    .filter((index) => Number.isInteger(index) && index >= 0 && index < models.length)
    .sort((left, right) => right - left);
  if (removal.length === 0) return null;
  const nextModels = [...models];
  const saved = slots.get(providerName);
  for (const index of removal) {
    nextModels.splice(index, 1);
    saved?.splice(index, 1);
  }
  return {
    ...config,
    providers: {
      ...providers,
      [providerName]: { ...provider, models: nextModels.length ? nextModels : undefined },
    },
  };
}

/** Sorts a provider's models once by shown name (natural, case-insensitive, stable); mutates `slots` to match. Null when already sorted. */
export function sortModelEntries<T extends ModelsConfigDraft>(
  config: T,
  slots: Map<string, (string | null)[]>,
  providerName: string,
): ModelOrderChange<T> | null {
  const models = config.providers?.[providerName]?.models ?? [];
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  const order = [...models.keys()].sort((left, right) =>
    collator.compare(modelSidebarLabel(models[left]), modelSidebarLabel(models[right])));
  return reorderModelEntries(config, slots, providerName, order);
}

/**
 * Model ids that changed in place since the last save, as full references.
 *
 * `from` keeps the provider id the settings file still spells, so the server
 * can rewrite the entry before it applies the provider renames.
 */
export function collectModelRenames(
  config: ModelsConfigDraft,
  slots: Map<string, (string | null)[]>,
  providerRenames: Map<string, string>,
): { from: string; to: string }[] {
  const originalProvider = (name: string) => {
    for (const [from, to] of providerRenames) if (to === name) return from;
    return name;
  };

  const renames: { from: string; to: string }[] = [];
  for (const [name, provider] of Object.entries(config.providers ?? {})) {
    const saved = slots.get(name);
    if (!saved) continue;
    (provider.models ?? []).forEach((model, index) => {
      const before = saved[index];
      if (!before || !model.id || before === model.id) return;
      renames.push({ from: `${originalProvider(name)}/${before}`, to: `${name}/${model.id}` });
    });
  }
  return renames;
}

export interface CustomModelRow {
  model: ModelEntry;
  index: number;
  runtimeModel?: EnabledModelsModelView;
}

export interface CustomModelRowsResult {
  rows: CustomModelRow[];
  runtimeRows: EnabledModelsModelView[];
  enabledCount: number;
  totalCount: number;
  unsavedCount: number;
}

/** Match draft models in models.json against runtime `enabledModels` state and filter by query. */
export function buildCustomModelRows(
  draftModels: readonly ModelEntry[],
  runtimeProvider: EnabledModelsProviderView | undefined,
  query: string,
): CustomModelRowsResult {
  const byId = new Map<string, EnabledModelsModelView>();
  for (const runtimeModel of runtimeProvider?.models ?? []) {
    byId.set(runtimeModel.id, runtimeModel);
  }

  let enabledCount = 0;
  let unsavedCount = 0;
  const allRows: CustomModelRow[] = draftModels.map((model, index) => {
    const runtimeModel = byId.get(model.id);
    if (runtimeModel?.enabled) enabledCount += 1;
    if (!runtimeModel) unsavedCount += 1;
    return { model, index, runtimeModel };
  });

  const needle = query.trim().toLowerCase();
  const rows = needle
    ? allRows.filter(({ model }) => (
        model.id.toLowerCase().includes(needle)
        || (model.name?.toLowerCase().includes(needle) ?? false)
      ))
    : allRows;

  const runtimeRows: EnabledModelsModelView[] = [];
  for (const row of rows) {
    if (row.runtimeModel) runtimeRows.push(row.runtimeModel);
  }

  return {
    rows,
    runtimeRows,
    enabledCount,
    totalCount: draftModels.length,
    unsavedCount,
  };
}

/** Convert a discovered upstream model into a full ModelEntry, preserving parsed capabilities. */
export function discoveredModelToEntry(discovered: DiscoveredModel): ModelEntry {
  const entry: ModelEntry = { id: discovered.id };
  if (discovered.name) entry.name = discovered.name;
  if (discovered.input?.length) entry.input = [...discovered.input];
  if (discovered.reasoning !== undefined) entry.reasoning = discovered.reasoning;
  if (discovered.contextWindow !== undefined) entry.contextWindow = discovered.contextWindow;
  if (discovered.maxTokens !== undefined) entry.maxTokens = discovered.maxTokens;
  if (discovered.compat && Object.keys(discovered.compat).length > 0) {
    entry.compat = { ...discovered.compat };
  }
  return entry;
}

/** Merge catalog metadata into empty fields on a custom ModelEntry, also upgrading stale text-only input when the preset supports images. */
export function fillEmptyModelFields(
  model: ModelEntry,
  preset: ModelCatalogPreset,
): { model: ModelEntry; appliedCount: number } {
  const next = { ...model };
  let appliedCount = 0;
  if (!model.name?.trim() && preset.name) {
    next.name = preset.name;
    appliedCount += 1;
  }
  if (model.reasoning === undefined && preset.reasoning === true) {
    next.reasoning = true;
    appliedCount += 1;
  }
  if (preset.input?.length) {
    if (!model.input?.length) {
      next.input = [...preset.input];
      appliedCount += 1;
    } else if (preset.input.includes("image") && !model.input.includes("image")) {
      const merged = [...model.input];
      for (const modality of preset.input) {
        if (!merged.includes(modality)) merged.push(modality);
      }
      next.input = merged;
      appliedCount += 1;
    }
  }
  if (model.contextWindow === undefined && preset.contextWindow !== undefined) {
    next.contextWindow = preset.contextWindow;
    appliedCount += 1;
  }
  if (model.maxTokens === undefined && preset.maxTokens !== undefined) {
    next.maxTokens = preset.maxTokens;
    appliedCount += 1;
  }

  if (preset.cost) {
    const cost = { ...(model.cost ?? {}) };
    let filledCostCount = 0;
    for (const key of ["input", "output", "cacheRead", "cacheWrite"] as const) {
      if (cost[key] === undefined && preset.cost[key] !== undefined) {
        cost[key] = preset.cost[key];
        filledCostCount += 1;
      }
    }
    const completeCost = parseCompleteModelCost(modelCostToDraft(cost));
    if (filledCostCount > 0 && completeCost) {
      const tiers = (preset.cost as { tiers?: unknown })?.tiers;
      next.cost = { ...cost, ...completeCost, ...(Array.isArray(tiers) ? { tiers: structuredClone(tiers) } : {}) };
      appliedCount += filledCostCount;
    }
  }
  return { model: next, appliedCount };
}
