import { fetchSharedModelsConfig, invalidateSharedModelsConfigCache } from "./shared-models-config-fetch.ts";
import { isRestrictedMemberClient } from "./web-user-client.ts";
export interface ModelScopeWarningPattern {
  modelRef: string;
  provider: string;
  modelName: string;
  rawPatterns: Set<string>;
}

export interface TagDefinition {
  id: string;
  name: string;
  color: string;
  createdAt?: number;
}

export interface OdooAddonSourceInfo {
  sessionId?: string;
  updatedAt?: string;
  version?: string;
  engine?: string;
  sessionTitle?: string;
}

export interface OdooAddonItem {
  technical: string;
  status: string;
  updatedAt?: string;
  name?: string;
  version?: string;
  latestVersion?: string;
  testVersion?: string;
  latestSource?: OdooAddonSourceInfo;
  isLatest?: boolean;
  releaseState?: string;
  tone?: string;
}

export interface OdooAddonsManifest {
  revision?: number;
  updatedAt?: string;
  latestByAddon?: Record<string, OdooAddonSourceInfo>;
  latestVersions?: Record<string, string>;
  testVersions?: Record<string, string>;
  testVersionsCheckedAt?: string | null;
  latestSources?: Record<string, OdooAddonSourceInfo>;
  sessions?: Record<string, Array<{ technical?: string; status?: string; updatedAt?: string; name?: string; version?: string } | string>>;
}

export function extractOdooAddonVersion(text: unknown): string | undefined {
  const raw = typeof text === "string" ? text : "";
  const matches = [...raw.matchAll(/v?(\d+(?:\.\d+){1,})/gi)].map((m) => m[1]);
  return matches.length ? matches[matches.length - 1] : undefined;
}

export function compareOdooAddonVersions(a: string | undefined, b: string | undefined): number {
  if (!a || !b) return 0;
  const pa = a.split(".").map((n) => Number(n) || 0);
  const pb = b.split(".").map((n) => Number(n) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

export function resolveOdooAddonReleaseState(
  itemVersion: string | undefined,
  productionVersion: string | undefined,
  testVersion: string | undefined,
): "latest" | "test-pending" | "stale" | "unknown" {
  if (!itemVersion) return "unknown";
  if (productionVersion) {
    const prodCmp = compareOdooAddonVersions(itemVersion, productionVersion);
    const testAhead = Boolean(testVersion) && compareOdooAddonVersions(testVersion, productionVersion) > 0;
    const reachesTest = testAhead && compareOdooAddonVersions(itemVersion, testVersion) >= 0;
    if (prodCmp < 0) {
      if (reachesTest) return "test-pending";
      return "stale";
    }
    if (reachesTest) return "test-pending";
    return "latest";
  }
  if (testVersion) {
    return compareOdooAddonVersions(itemVersion, testVersion) >= 0 ? "latest" : "stale";
  }
  return "unknown";
}

export interface SessionGroupEntry {
  root?: {
    id?: string;
    pinned?: boolean;
    nativeTagRow?: boolean;
  };
  visibleWorkgroupChildren?: SessionGroupEntry[];
}

export interface SessionLayoutSnapshot {
  groups: SessionGroupEntry[];
  groupsLength: number;
  rawPinned: string | null;
  pinnedManifestSig: string | null;
  nativePinnedSig: string;
  rawTagMappings: string | null;
  rawTagDefs: string | null;
  tagsEnabled: boolean;
  addonsEnabled: boolean;
  pinArchiveEnabled: boolean;
  sectionHeadersEnabled: boolean;
  manifest: unknown;
  pinnedCount: number;
  headersHeight: number;
  itemHeightsMap: Map<string, number>;
  itemTops: number[];
  recentsHeaderTop: number;
}

export interface SidebarMetadataEngineDeps {
  isDisposed: () => boolean;
  isLoginPage?: () => boolean;
  isPluginEnabled: (id: string) => boolean;
  getBaseFetch?: () => typeof fetch | null | undefined;
  getCrossDeviceSyncChannel?: () => BroadcastChannel | null | undefined;
  runWithModelsConfigLock: <T>(task: () => Promise<T>) => Promise<T>;
  isDurableStateEnabled: () => boolean;
  syncDurableState: (force?: boolean) => Promise<void>;
  persistDecorationsToServer: () => Promise<boolean>;
  applyDecorationOperations: (config: Record<string, unknown>, ops: unknown[]) => { updatedConfig: Record<string, unknown>; tagIdRemap?: Map<string, string> };
  applyLocalTagRemap: (remap: Map<string, string>) => void;
  getPendingDecorationOperations: () => unknown[];
  recordDecorationOperation: (op: Record<string, unknown>) => void;
  readSessionTagsDefinitions: () => TagDefinition[];
  writeSessionTagsDefinitions: (defs: TagDefinition[]) => void;
  readSessionTagMappings: () => Record<string, string[]>;
  writeSessionTagMappings: (mappings: Record<string, string[]>) => void;
  getLocalSessionTagsRevision: () => number;
  setLocalSessionTagsRevision: (rev: number) => void;
  getLocalDurableStateRevision: () => number;
  syncSessionTags: () => void;
  readStoredSessionIds: (storageKey: string) => Set<string>;
  getPinnedStorageKey: () => string;
  getTagMappingStorageKey: () => string;
  getTagDefsStorageKey: () => string;
  getLatestKnownSessionGroups: () => SessionGroupEntry[] | null;
  activeCleanups?: Array<() => void>;
}

const MODEL_SCOPE_WARNING_MARKER = "data-pi-enh-model-scope-warning";
const MODEL_SCOPE_WARNING_ORIGINAL_DISPLAY = "data-pi-enh-model-scope-warning-display";
const MODEL_SCOPE_WARNING_ICON_SELECTOR = ".pi-enh-model-scope-warning-icon";
const MODEL_SCOPE_WARNING_TEXT_MARKERS = [
  "模型范围警告",
  "model scope warning",
  "no models match pattern",
];
const MODEL_SCOPE_WARNING_PATTERN_RE = /no models match(?:es)? pattern\s+(?:["“'‘]([^"”'’\r\n]+)["”'’]|([^\s,;]+))/gi;
const MODEL_SCOPE_WARNING_REASONING_SUFFIX_RE = /:(?:none|off|minimal|low|medium|high|xhigh|max)$/i;

const RECENTLY_RESTORED_ARCHIVED_KEY = "pi-enh-recently-restored-archived-v1";
const RECENTLY_ARCHIVED_COOLDOWN_KEY = "pi-enh-recently-archived-cooldown-v1";
const SESSION_TAGS_BACKUP_SNAPSHOT_KEY = "pi-enh-session-tags-backup-snapshot-v1";
const SESSION_TAGS_BACKUP_LATEST_SNAPSHOT_KEY = "pi-enh-session-tags-backup-latest-snapshot-v1";

const DEFAULT_TAG_PALETTE = [
  { name: "天蓝", color: "#38bdf8", bg: "rgba(56, 189, 248, 0.16)", border: "rgba(56, 189, 248, 0.35)" },
  { name: "翠绿", color: "#34d399", bg: "rgba(52, 211, 153, 0.16)", border: "rgba(52, 211, 153, 0.35)" },
  { name: "珊瑚橙", color: "#fb923c", bg: "rgba(251, 146, 60, 0.16)", border: "rgba(251, 146, 60, 0.35)" },
  { name: "玫红", color: "#f472b6", bg: "rgba(244, 114, 182, 0.16)", border: "rgba(244, 114, 182, 0.35)" },
  { name: "紫罗兰", color: "#a78bfa", bg: "rgba(167, 139, 250, 0.16)", border: "rgba(167, 139, 250, 0.35)" },
  { name: "青碧", color: "#2dd4bf", bg: "rgba(45, 212, 191, 0.16)", border: "rgba(45, 212, 191, 0.35)" },
  { name: "琥珀黄", color: "#facc15", bg: "rgba(250, 204, 21, 0.16)", border: "rgba(250, 204, 21, 0.35)" },
  { name: "朱红", color: "#fb7185", bg: "rgba(251, 113, 133, 0.16)", border: "rgba(251, 113, 133, 0.35)" },
  { name: "靛蓝", color: "#818cf8", bg: "rgba(129, 140, 248, 0.16)", border: "rgba(129, 140, 248, 0.35)" },
  { name: "薄荷绿", color: "#4ade80", bg: "rgba(74, 222, 128, 0.16)", border: "rgba(74, 222, 128, 0.35)" },
  { name: "洋红", color: "#e879f9", bg: "rgba(232, 121, 249, 0.16)", border: "rgba(232, 121, 249, 0.35)" },
  { name: "石墨灰", color: "#9ca3af", bg: "rgba(156, 163, 175, 0.16)", border: "rgba(156, 163, 175, 0.35)" },
];

const SESSION_ODOO_ADDON_BASE_MARGIN = 4;
const SESSION_ODOO_ADDON_ROW_HEIGHT = 24;
const SESSION_ODOO_ADDONS_MANIFEST_URL = "/api/session-addon-updates";
const SESSION_ODOO_ADDONS_FALLBACK_URL = "/pi-odoo-addons-manifest.json";
const SESSION_ODOO_ADDONS_POLL_INTERVAL_MS = 15000;
const SESSION_ODOO_ADDONS_MIN_REFRESH_GAP_MS = 3000;

const SESSION_PINNED_HEADER_HEIGHT = 28;
const SESSION_RECENTS_HEADER_HEIGHT = 34;
const SESSION_NORMAL_ITEM_HEIGHT = 36;
const SESSION_TAG_ROW_EXTRA = 24;

const activeModelsConfigAbortControllers = new Set<AbortController>();
let activeSessionTagsSyncPromise: Promise<void> | null = null;
let activeOdooAddonsRefreshPromise: Promise<Record<string, unknown>> | null = null;
let activeOdooAddonsAbortController: AbortController | null = null;
let odooAddonsPollTimer: ReturnType<typeof setInterval> | null = null;
let lastOdooAddonsRefreshAttemptAt = 0;
let hasSyncedAuthoritativeOdooAddonsManifest = false;
let isOdooAddonsRefreshDisposed = false;
let sessionLayoutSnapshot: SessionLayoutSnapshot | null = null;

export function resetSidebarMetadataEngineForTest(): void {
  activeModelsConfigAbortControllers.clear();
  activeSessionTagsSyncPromise = null;
  activeOdooAddonsRefreshPromise = null;
  activeOdooAddonsAbortController = null;
  if (odooAddonsPollTimer) {
    clearInterval(odooAddonsPollTimer);
    odooAddonsPollTimer = null;
  }
  lastOdooAddonsRefreshAttemptAt = 0;
  hasSyncedAuthoritativeOdooAddonsManifest = false;
  isOdooAddonsRefreshDisposed = false;
  sessionLayoutSnapshot = null;
}

function getWinRecord(): Record<string, unknown> {
  return typeof window !== "undefined" ? (window as unknown as Record<string, unknown>) : {};
}

// ── Model scope warning helpers ──────────────────────────────────────
function isModelScopeWarningCard(card: Element | null): boolean {
  if (!card || card.getAttribute?.("role") !== "alert") return false;
  const text = String(card.textContent || "").toLocaleLowerCase();
  return MODEL_SCOPE_WARNING_TEXT_MARKERS.some((marker) => text.includes(marker.toLocaleLowerCase()));
}

function restoreModelScopeWarningCard(card: HTMLElement): void {
  if (!card?.hasAttribute?.(MODEL_SCOPE_WARNING_MARKER)) return;
  if (card.style) {
    card.style.display = card.getAttribute(MODEL_SCOPE_WARNING_ORIGINAL_DISPLAY) || "";
  }
  card.removeAttribute(MODEL_SCOPE_WARNING_MARKER);
  card.removeAttribute(MODEL_SCOPE_WARNING_ORIGINAL_DISPLAY);
}

function removeModelScopeWarningIndicators(): void {
  if (typeof document === "undefined") return;
  for (const icon of document.querySelectorAll(MODEL_SCOPE_WARNING_ICON_SELECTOR)) {
    icon.remove();
  }
}

export function clearModelScopeWarningVisibility(): void {
  if (typeof document === "undefined") return;
  for (const card of document.querySelectorAll<HTMLElement>('[role="alert"]')) {
    restoreModelScopeWarningCard(card);
  }
  removeModelScopeWarningIndicators();
  document.documentElement?.classList?.remove("pi-enh-model-scope-warning-hidden");
}

function normalizeModelScopeIdentity(value: unknown): string {
  return String(value || "").toLocaleLowerCase().replace(/[^a-z0-9]/g, "");
}

export function collectModelScopeWarningPatterns(cards: ArrayLike<Element>): ModelScopeWarningPattern[] {
  const patternsByModel = new Map<string, ModelScopeWarningPattern>();
  for (const card of Array.from(cards)) {
    const text = String(card.textContent || "");
    MODEL_SCOPE_WARNING_PATTERN_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = MODEL_SCOPE_WARNING_PATTERN_RE.exec(text))) {
      const rawPattern = String(match[1] || match[2] || "").trim().replace(/[.!?]+$/, "");
      const modelRef = rawPattern.replace(MODEL_SCOPE_WARNING_REASONING_SUFFIX_RE, "").trim();
      if (!modelRef) continue;
      const key = modelRef.toLocaleLowerCase();
      let warning = patternsByModel.get(key);
      if (!warning) {
        const parts = modelRef.split("/").filter(Boolean);
        warning = {
          modelRef,
          provider: parts.length > 1 ? parts[0] : "",
          modelName: parts[parts.length - 1] || modelRef,
          rawPatterns: new Set(),
        };
        patternsByModel.set(key, warning);
      }
      warning.rawPatterns.add(rawPattern);
    }
  }
  return Array.from(patternsByModel.values());
}

function getModelScopeOptionProvider(option: Element, listbox: Element): string {
  const group = option?.parentElement;
  if (!group || group === listbox) return "";
  for (const child of Array.from(group.children || [])) {
    if (child === option || child.matches?.('button[role="option"]')) continue;
    if (child.querySelector?.('button[role="option"]')) continue;
    const label = String(child.textContent || "").trim();
    if (label) return label;
  }
  return "";
}

function modelScopeWarningMatchesOption(option: Element, listbox: Element, warning: ModelScopeWarningPattern): boolean {
  const modelNameIdentity = normalizeModelScopeIdentity(warning.modelName);
  const modelRefIdentity = normalizeModelScopeIdentity(warning.modelRef);
  const explicitModel = option.getAttribute("data-model-id") ||
    option.getAttribute("data-model") ||
    option.getAttribute("data-provider-model") ||
    option.getAttribute("value") || "";
  if (explicitModel) {
    const explicitIdentity = normalizeModelScopeIdentity(explicitModel.replace(MODEL_SCOPE_WARNING_REASONING_SUFFIX_RE, ""));
    if (explicitIdentity === modelRefIdentity || explicitIdentity === modelNameIdentity) {
      const explicitProvider = option.getAttribute("data-provider") || "";
      return !warning.provider || !explicitProvider ||
        normalizeModelScopeIdentity(explicitProvider) === normalizeModelScopeIdentity(warning.provider);
    }
  }

  const labelNode = option.querySelector?.("[title]");
  const label = String(labelNode?.getAttribute("title") || labelNode?.textContent || option.textContent || "").trim();
  const labelIdentity = normalizeModelScopeIdentity(label);
  if (!modelNameIdentity || !labelIdentity.includes(modelNameIdentity)) return false;

  const provider = option.getAttribute("data-provider") || getModelScopeOptionProvider(option, listbox);
  return !warning.provider || !provider ||
    normalizeModelScopeIdentity(provider) === normalizeModelScopeIdentity(warning.provider);
}

function createModelScopeWarningIcon(): SVGSVGElement {
  const svgNamespace = "http://www.w3.org/2000/svg";
  const icon = document.createElementNS(svgNamespace, "svg");
  icon.classList.add("pi-enh-model-scope-warning-icon");
  icon.setAttribute("viewBox", "0 0 24 24");
  icon.setAttribute("width", "15");
  icon.setAttribute("height", "15");
  icon.setAttribute("fill", "none");
  icon.setAttribute("stroke", "#eab308");
  icon.setAttribute("stroke-width", "2");
  icon.setAttribute("stroke-linecap", "round");
  icon.setAttribute("stroke-linejoin", "round");
  icon.setAttribute("role", "img");
  icon.style.cssText = "display:block;width:15px;height:15px;flex:0 0 15px;margin-left:6px;color:#eab308";

  const triangle = document.createElementNS(svgNamespace, "path");
  triangle.setAttribute("d", "M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z");
  const exclamation = document.createElementNS(svgNamespace, "path");
  exclamation.setAttribute("d", "M12 9v4");
  const dot = document.createElementNS(svgNamespace, "circle");
  dot.setAttribute("cx", "12");
  dot.setAttribute("cy", "17");
  dot.setAttribute("r", "0.5");
  dot.setAttribute("fill", "#eab308");
  dot.setAttribute("stroke", "none");
  icon.append(triangle, exclamation, dot);
  return icon;
}

function syncModelScopeWarningIndicators(warnings: ModelScopeWarningPattern[]): number {
  if (typeof document === "undefined") return 0;
  const matchedOptions = new Set<Element>();
  if (warnings.length) {
    for (const listbox of document.querySelectorAll('.model-selector div[role="listbox"]')) {
      for (const option of listbox.querySelectorAll('[role="option"]')) {
        const matchedWarnings = warnings.filter((warning) => modelScopeWarningMatchesOption(option, listbox, warning));
        if (!matchedWarnings.length) continue;
        matchedOptions.add(option);
        let icon = option.querySelector(MODEL_SCOPE_WARNING_ICON_SELECTOR);
        if (!icon) {
          icon = createModelScopeWarningIcon();
          option.appendChild(icon);
        }
        const tooltip = `模型范围警告：${matchedWarnings.flatMap((warning) =>
          Array.from(warning.rawPatterns, (pattern) => `No models match pattern "${pattern}"`)
        ).join("；")}`;
        if (icon.getAttribute("title") !== tooltip) icon.setAttribute("title", tooltip);
        if (icon.getAttribute("aria-label") !== tooltip) icon.setAttribute("aria-label", tooltip);
      }
    }
  }
  for (const icon of document.querySelectorAll(MODEL_SCOPE_WARNING_ICON_SELECTOR)) {
    if (!icon.parentElement || !matchedOptions.has(icon.parentElement)) icon.remove();
  }
  return matchedOptions.size;
}

export function syncModelScopeWarnings(deps: Pick<SidebarMetadataEngineDeps, "isPluginEnabled">): void {
  if (typeof document === "undefined") return;
  const matchingCards: HTMLElement[] = [];
  for (const card of document.querySelectorAll<HTMLElement>('[role="alert"]')) {
    if (isModelScopeWarningCard(card)) matchingCards.push(card);
    else restoreModelScopeWarningCard(card);
  }
  if (!deps.isPluginEnabled("model-scope-warning")) {
    for (const card of matchingCards) restoreModelScopeWarningCard(card);
    removeModelScopeWarningIndicators();
    document.documentElement?.classList?.remove("pi-enh-model-scope-warning-hidden");
    return;
  }
  for (const card of matchingCards) {
    if (!card.hasAttribute(MODEL_SCOPE_WARNING_MARKER)) {
      card.setAttribute(MODEL_SCOPE_WARNING_ORIGINAL_DISPLAY, card.style?.display || "");
    }
    card.setAttribute(MODEL_SCOPE_WARNING_MARKER, "true");
    if (card.style && card.style.display !== "none") card.style.display = "none";
  }
  const warningPatterns = collectModelScopeWarningPatterns(matchingCards);
  syncModelScopeWarningIndicators(warningPatterns);
  document.documentElement?.classList?.toggle("pi-enh-model-scope-warning-hidden", matchingCards.length > 0);
}

// ── Recently restored / archived cooldowns ───────────────────────────
export function getRecentlyRestoredArchivedIds(): Set<string> {
  try {
    const raw = localStorage.getItem(RECENTLY_RESTORED_ARCHIVED_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return new Set();
    const now = Date.now();
    const valid = new Set<string>();
    for (const [id, ts] of Object.entries(parsed)) {
      if (id && typeof ts === "number" && now - ts < 120000) valid.add(id);
    }
    return valid;
  } catch {
    return new Set();
  }
}

export function markSessionAsRecentlyRestored(sessionId: string): void {
  if (!sessionId) return;
  try {
    const raw = localStorage.getItem(RECENTLY_RESTORED_ARCHIVED_KEY);
    const parsed: Record<string, number> = raw ? JSON.parse(raw) : {};
    parsed[sessionId] = Date.now();
    const now = Date.now();
    for (const [id, ts] of Object.entries(parsed)) {
      if (now - Number(ts) >= 120000) delete parsed[id];
    }
    localStorage.setItem(RECENTLY_RESTORED_ARCHIVED_KEY, JSON.stringify(parsed));
  } catch {}
  const win = getWinRecord();
  if (win.__PI_ENH_RECENTLY_RESTORED_ARCHIVED_IDS__ instanceof Set) {
    win.__PI_ENH_RECENTLY_RESTORED_ARCHIVED_IDS__.add(sessionId);
  }
}

export function unmarkSessionAsRecentlyRestored(sessionId: string): void {
  if (!sessionId) return;
  try {
    const raw = localStorage.getItem(RECENTLY_RESTORED_ARCHIVED_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (typeof parsed === "object" && parsed !== null && sessionId in parsed) {
        delete parsed[sessionId];
        localStorage.setItem(RECENTLY_RESTORED_ARCHIVED_KEY, JSON.stringify(parsed));
      }
    }
  } catch {}
  const win = getWinRecord();
  if (win.__PI_ENH_RECENTLY_RESTORED_ARCHIVED_IDS__ instanceof Set) {
    win.__PI_ENH_RECENTLY_RESTORED_ARCHIVED_IDS__.delete(sessionId);
  }
}

export function isSessionRecentlyArchived(sessionId: string): boolean {
  if (!sessionId) return false;
  try {
    const raw = localStorage.getItem(RECENTLY_ARCHIVED_COOLDOWN_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return false;
    const ts = Number(parsed[sessionId]);
    return Boolean(ts && Date.now() - ts < 25000);
  } catch {
    return false;
  }
}

export function markSessionAsRecentlyArchived(sessionId: string): void {
  if (!sessionId) return;
  try {
    const raw = localStorage.getItem(RECENTLY_ARCHIVED_COOLDOWN_KEY);
    const parsed: Record<string, number> = raw ? JSON.parse(raw) : {};
    parsed[sessionId] = Date.now();
    const now = Date.now();
    for (const [id, ts] of Object.entries(parsed)) {
      if (now - Number(ts) >= 60000) delete parsed[id];
    }
    localStorage.setItem(RECENTLY_ARCHIVED_COOLDOWN_KEY, JSON.stringify(parsed));
  } catch {}
  const win = getWinRecord();
  if (win.__PI_ENH_RECENTLY_ARCHIVED_COOLDOWN_IDS__ instanceof Set) {
    win.__PI_ENH_RECENTLY_ARCHIVED_COOLDOWN_IDS__.add(sessionId);
  }
}

export function unmarkSessionAsRecentlyArchived(sessionId: string): void {
  if (!sessionId) return;
  try {
    const raw = localStorage.getItem(RECENTLY_ARCHIVED_COOLDOWN_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (typeof parsed === "object" && parsed !== null && sessionId in parsed) {
        delete parsed[sessionId];
        localStorage.setItem(RECENTLY_ARCHIVED_COOLDOWN_KEY, JSON.stringify(parsed));
      }
    }
  } catch {}
  const win = getWinRecord();
  if (win.__PI_ENH_RECENTLY_ARCHIVED_COOLDOWN_IDS__ instanceof Set) {
    win.__PI_ENH_RECENTLY_ARCHIVED_COOLDOWN_IDS__.delete(sessionId);
  }
}

// ── Bounded fetch for /api/models-config ─────────────────────────────
export async function fetchModelsConfigBounded(
  url: string,
  options: RequestInit & { readJson?: boolean } = {},
  timeoutMs = 15000,
  deps?: Pick<SidebarMetadataEngineDeps, "isDisposed" | "getBaseFetch">,
): Promise<{ resp: Response; json: unknown }> {
  if (deps?.isDisposed?.()) throw new Error("Instance disposed");
  const activeFetch = deps?.getBaseFetch?.() || (typeof window !== "undefined" && typeof window.fetch === "function" ? window.fetch.bind(window) : (typeof fetch === "function" ? fetch : null));
  if (!activeFetch) throw new Error("Fetch unavailable");

  const controller = new AbortController();
  activeModelsConfigAbortControllers.add(controller);

  let timedOut = false;
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let abortHandler: (() => void) | null = null;

  const timeoutPromise = new Promise<never>((_, reject) => {
    timerId = setTimeout(() => {
      timedOut = true;
      try { controller.abort(); } catch {}
      reject(new Error("MODELS_CONFIG_TIMEOUT"));
    }, timeoutMs);
  });

  const abortPromise = new Promise<never>((_, reject) => {
    if (controller.signal.aborted) {
      reject(new Error("MODELS_CONFIG_ABORTED"));
    } else {
      abortHandler = () => reject(new Error("MODELS_CONFIG_ABORTED"));
      try { controller.signal.addEventListener("abort", abortHandler, { once: true }); } catch {}
    }
  });

  try {
    const fetchPromise = (async () => {
      const { readJson, ...rest } = options;
      const method = (rest.method || "GET").toUpperCase();
      if (method === "GET" && (url === "/api/models-config" || url === "/api/user-ui-state")) {
        const shared = await fetchSharedModelsConfig(url, { ...rest, signal: controller.signal }, activeFetch);
        return readJson === false ? { resp: shared.resp, json: null } : shared;
      }
      if (method !== "GET" && (url === "/api/models-config" || url === "/api/user-ui-state")) {
        invalidateSharedModelsConfigCache(url);
      }
      const resp = await activeFetch(url, { ...rest, signal: controller.signal });
      let json: unknown = null;
      if (readJson !== false && resp && (resp.ok || resp.status === 200)) {
        json = await resp.json();
      }
      if (method !== "GET" && (url === "/api/models-config" || url === "/api/user-ui-state")) {
        invalidateSharedModelsConfigCache(url);
      }
      return { resp, json };
    })();

    return await Promise.race([fetchPromise, timeoutPromise, abortPromise]);
  } catch (err) {
    const e = err as Error;
    if (timedOut || e?.message === "MODELS_CONFIG_TIMEOUT" || e?.message === "MODELS_CONFIG_ABORTED" || e?.name === "AbortError") {
      const wrapped = new Error(timedOut ? "Network timeout (15s) while accessing models-config" : (e?.message || "Aborted")) as Error & { isTimeout?: boolean; isAbort?: boolean };
      wrapped.isTimeout = timedOut;
      wrapped.isAbort = true;
      throw wrapped;
    }
    throw err;
  } finally {
    if (timerId !== null) clearTimeout(timerId);
    if (abortHandler) {
      try { controller.signal.removeEventListener("abort", abortHandler); } catch {}
    }
    activeModelsConfigAbortControllers.delete(controller);
  }
}

export function abortAllModelsConfigRequests(): void {
  for (const ctrl of Array.from(activeModelsConfigAbortControllers)) {
    try { ctrl.abort(); } catch {}
  }
  activeModelsConfigAbortControllers.clear();
}

// ── Session Tags persistence, backup & CRUD ──────────────────────────
export async function persistSessionTagsToServer(deps: SidebarMetadataEngineDeps): Promise<boolean> {
  const defs = deps.readSessionTagsDefinitions();
  const mappings = deps.readSessionTagMappings();
  const revision = deps.isDurableStateEnabled() ? deps.getLocalDurableStateRevision() : deps.getLocalSessionTagsRevision();
  try {
    deps.getCrossDeviceSyncChannel?.()?.postMessage({
      type: "session_tags_updated",
      sessionTagsDefinitions: defs,
      sessionTagMappings: mappings,
      revision,
      at: Date.now(),
    });
  } catch {}
  return deps.persistDecorationsToServer();
}

export function saveSessionTagsBackupSnapshotIfNeeded(
  localDefs: TagDefinition[],
  localMappings: Record<string, string[]>,
  localRev: number,
  remoteDefs: TagDefinition[] | null | undefined,
  remoteMappings: Record<string, string[]> | null | undefined,
): { needed: boolean; ok: boolean; error?: unknown } {
  try {
    if (typeof localStorage === "undefined" || !localStorage) {
      return { needed: false, ok: true };
    }
    const hasLocalDefs = Array.isArray(localDefs) && localDefs.length > 0;
    const hasLocalMappings = Boolean(localMappings && typeof localMappings === "object" && !Array.isArray(localMappings) && Object.keys(localMappings).length > 0);
    if (!hasLocalDefs && !hasLocalMappings) {
      return { needed: false, ok: true };
    }

    let isDifferentOrMore = false;
    if (!Array.isArray(remoteDefs) || remoteDefs.length === 0) {
      isDifferentOrMore = true;
    } else {
      const remoteTagMap = new Map<string, TagDefinition>();
      for (const t of remoteDefs) {
        if (t && t.id) remoteTagMap.set(t.id, t);
      }
      for (const t of localDefs) {
        if (!t || !t.id) continue;
        const remoteT = remoteTagMap.get(t.id);
        if (!remoteT || remoteT.name !== t.name || remoteT.color !== t.color) {
          isDifferentOrMore = true;
          break;
        }
      }
      if (!isDifferentOrMore && hasLocalMappings) {
        const safeRemoteMappings = (remoteMappings && typeof remoteMappings === "object" && !Array.isArray(remoteMappings)) ? remoteMappings : {};
        for (const [sId, tagIds] of Object.entries(localMappings)) {
          if (Array.isArray(tagIds) && tagIds.length > 0) {
            const remoteIds = Array.isArray(safeRemoteMappings[sId]) ? safeRemoteMappings[sId] : [];
            const remoteSet = new Set(remoteIds);
            for (const tid of tagIds) {
              if (!remoteSet.has(tid)) {
                isDifferentOrMore = true;
                break;
              }
            }
          }
          if (isDifferentOrMore) break;
        }
      }
    }

    if (!isDifferentOrMore) {
      return { needed: false, ok: true };
    }

    const snapshotStr = JSON.stringify({
      definitions: localDefs,
      mappings: localMappings,
      revision: localRev,
      savedAt: Date.now(),
    });
    if (!localStorage.getItem(SESSION_TAGS_BACKUP_SNAPSHOT_KEY)) {
      localStorage.setItem(SESSION_TAGS_BACKUP_SNAPSHOT_KEY, snapshotStr);
    }
    localStorage.setItem(SESSION_TAGS_BACKUP_LATEST_SNAPSHOT_KEY, snapshotStr);
    return { needed: true, ok: true };
  } catch (e) {
    console.error("[pi-enh] Failed to save session tags backup snapshot:", e);
    return { needed: true, ok: false, error: e };
  }
}

export function replayPendingDecorationOperations(
  baseDefs: TagDefinition[],
  baseMappings: Record<string, string[]>,
  operations: unknown[] | undefined,
  deps: SidebarMetadataEngineDeps,
): { defs: TagDefinition[]; mappings: Record<string, string[]>; tagIdRemap?: Map<string, string> } {
  const { updatedConfig, tagIdRemap } = deps.applyDecorationOperations(
    { sessionTagsDefinitions: baseDefs, sessionTagMappings: baseMappings },
    operations ?? deps.getPendingDecorationOperations() ?? [],
  );
  if (tagIdRemap && tagIdRemap.size > 0) {
    deps.applyLocalTagRemap(tagIdRemap);
  }
  return {
    defs: (updatedConfig.sessionTagsDefinitions as TagDefinition[]) || [],
    mappings: (updatedConfig.sessionTagMappings as Record<string, string[]>) || {},
    tagIdRemap,
  };
}

export function syncManifestSessionTags(force = false, deps: SidebarMetadataEngineDeps): Promise<void> {
  if (deps.isDurableStateEnabled()) return deps.syncDurableState(force);
  if (deps.isDisposed()) return Promise.resolve();
  if (activeSessionTagsSyncPromise) return activeSessionTagsSyncPromise;

  activeSessionTagsSyncPromise = deps.runWithModelsConfigLock(async () => {
    if (deps.isDisposed()) return;
    try {
      const activeFetch = typeof window !== "undefined" && typeof window.fetch === "function"
        ? window.fetch.bind(window)
        : (typeof fetch === "function" ? fetch : null);
      if (!activeFetch) return;

      let remoteDefs: TagDefinition[] | null = null;
      let remoteMappings: Record<string, string[]> = {};
      let remoteRevision = 0;
      let isAuthoritativeRemote = false;

      try {
        const useMemberState = await isRestrictedMemberClient();
        const { resp, json } = await fetchModelsConfigBounded(useMemberState ? "/api/user-ui-state" : "/api/models-config", { cache: "no-store", readJson: true }, 15000, deps);
        const data = json as Record<string, unknown> | null;
        const hasProviderScope = useMemberState || (data?.providers && typeof data.providers === "object" && !Array.isArray(data.providers));
        if (
          resp?.ok && data && typeof data === "object" && !Array.isArray(data) &&
          hasProviderScope &&
          Array.isArray(data.sessionTagsDefinitions) &&
          data.sessionTagMappings && typeof data.sessionTagMappings === "object" && !Array.isArray(data.sessionTagMappings)
        ) {
          remoteDefs = data.sessionTagsDefinitions as TagDefinition[];
          remoteMappings = data.sessionTagMappings as Record<string, string[]>;
          remoteRevision = Number(data.sessionTagsRevision) || 0;
          isAuthoritativeRemote = true;
        }
      } catch {}

      const currentLocalDefs = deps.readSessionTagsDefinitions();
      const currentLocalMappings = deps.readSessionTagMappings();
      const localRev = deps.getLocalSessionTagsRevision();
      const isLocalEmpty = currentLocalDefs.length === 0 && Object.keys(currentLocalMappings).length === 0;

      if (!isAuthoritativeRemote) {
        if (!isLocalEmpty) return;
        try {
          const res = await activeFetch("/pi-tags-manifest.json?v=" + Date.now(), { cache: "no-store" });
          if (res?.ok) {
            const json = await res.json();
            if (Array.isArray(json?.definitions)) {
              remoteDefs = json.definitions;
              remoteMappings = (json?.mappings && typeof json.mappings === "object" && !Array.isArray(json.mappings)) ? json.mappings : {};
              remoteRevision = Number(json?.revision) || 0;
            }
          }
        } catch {}

        const win = getWinRecord();
        if (!Array.isArray(remoteDefs) && win.__PI_ENH_TAGS_MANIFEST__) {
          const injected = win.__PI_ENH_TAGS_MANIFEST__ as Record<string, unknown>;
          if (Array.isArray(injected?.definitions)) {
            remoteDefs = injected.definitions as TagDefinition[];
            remoteMappings = (injected?.mappings && typeof injected.mappings === "object" && !Array.isArray(injected.mappings))
              ? (injected.mappings as Record<string, string[]>)
              : {};
            remoteRevision = Number(injected?.revision) || 0;
          }
        }
      }

      if (!Array.isArray(remoteDefs)) return;
      if (remoteRevision > 0 && remoteRevision < localRev && !force) return;

      const shouldApply = force || isLocalEmpty || isAuthoritativeRemote || (remoteRevision > 0 && remoteRevision >= localRev);
      if (!shouldApply) return;

      const backupResult = saveSessionTagsBackupSnapshotIfNeeded(currentLocalDefs, currentLocalMappings, localRev, remoteDefs, remoteMappings);
      if (backupResult && backupResult.needed && !backupResult.ok) {
        console.error("[pi-enh] 放弃应用远端配置：本地标签快照备份写入失败，防止数据丢失", backupResult.error);
        return;
      }

      const { defs: replayedDefs, mappings: replayedMappings } = replayPendingDecorationOperations(remoteDefs, remoteMappings, undefined, deps);
      deps.writeSessionTagsDefinitions(replayedDefs);
      deps.writeSessionTagMappings(replayedMappings);
      if (remoteRevision > 0) deps.setLocalSessionTagsRevision(remoteRevision);
      deps.syncSessionTags();
      try { window.dispatchEvent(new CustomEvent("pi-enh-session-tags-change")); } catch {}
    } catch {
    } finally {
      activeSessionTagsSyncPromise = null;
    }
  });
  return activeSessionTagsSyncPromise;
}

export function getRecommendedTagColor(existingTags: TagDefinition[] | undefined, deps?: Pick<SidebarMetadataEngineDeps, "readSessionTagsDefinitions">): { name: string; color: string; bg: string; border: string } {
  const tags = Array.isArray(existingTags) ? existingTags : (deps?.readSessionTagsDefinitions() || []);
  const counts = new Map<string, number>();
  for (const item of DEFAULT_TAG_PALETTE) counts.set(item.color.toLowerCase(), 0);
  for (const t of tags) {
    if (t?.color) {
      const c = t.color.toLowerCase();
      counts.set(c, (counts.get(c) || 0) + 1);
    }
  }
  let minCount = Infinity;
  let candidates: typeof DEFAULT_TAG_PALETTE = [];
  for (const item of DEFAULT_TAG_PALETTE) {
    const count = counts.get(item.color.toLowerCase()) || 0;
    if (count < minCount) {
      minCount = count;
      candidates = [item];
    } else if (count === minCount) {
      candidates.push(item);
    }
  }
  return candidates[Math.floor(Math.random() * candidates.length)] || DEFAULT_TAG_PALETTE[0];
}

export function createSessionTag(name: string, color: string | null | undefined, deps: SidebarMetadataEngineDeps): TagDefinition | null {
  const trimmed = (name || "").trim();
  if (!trimmed) return null;
  const existingTags = deps.readSessionTagsDefinitions();
  const found = existingTags.find((t) => t.name.toLowerCase() === trimmed.toLowerCase());
  if (found) return found;

  const newTag: TagDefinition = {
    id: "tag_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7),
    name: trimmed,
    color: color || getRecommendedTagColor(existingTags, deps).color,
    createdAt: Date.now(),
  };
  existingTags.push(newTag);
  deps.writeSessionTagsDefinitions(existingTags);
  deps.syncSessionTags();
  deps.recordDecorationOperation({ type: "tag_create", tag: { ...newTag } });
  void persistSessionTagsToServer(deps);
  return newTag;
}

export function updateSessionTag(tagId: string, updates: Partial<TagDefinition>, deps: SidebarMetadataEngineDeps): boolean {
  if (!tagId || !updates) return false;
  const existingTags = deps.readSessionTagsDefinitions();
  const idx = existingTags.findIndex((t) => t.id === tagId);
  if (idx === -1) return false;

  const appliedUpdates: Partial<TagDefinition> = {};
  if (typeof updates.name === "string" && updates.name.trim()) {
    existingTags[idx].name = updates.name.trim();
    appliedUpdates.name = existingTags[idx].name;
  }
  if (typeof updates.color === "string" && updates.color.trim()) {
    existingTags[idx].color = updates.color.trim();
    appliedUpdates.color = existingTags[idx].color;
  }
  deps.writeSessionTagsDefinitions(existingTags);
  deps.syncSessionTags();
  deps.recordDecorationOperation({ type: "tag_update", tagId, updates: appliedUpdates });
  void persistSessionTagsToServer(deps);
  return true;
}

export function deleteSessionTag(tagId: string, deps: SidebarMetadataEngineDeps): boolean {
  if (!tagId) return false;
  const existingTags = deps.readSessionTagsDefinitions();
  deps.writeSessionTagsDefinitions(existingTags.filter((t) => t.id !== tagId));
  const mappings = deps.readSessionTagMappings();
  let changed = false;
  for (const sessionId of Object.keys(mappings)) {
    if (Array.isArray(mappings[sessionId]) && mappings[sessionId].includes(tagId)) {
      mappings[sessionId] = mappings[sessionId].filter((id) => id !== tagId);
      if (mappings[sessionId].length === 0) delete mappings[sessionId];
      changed = true;
    }
  }
  if (changed) deps.writeSessionTagMappings(mappings);
  deps.syncSessionTags();
  deps.recordDecorationOperation({ type: "tag_delete", tagId });
  void persistSessionTagsToServer(deps);
  return true;
}

export function getSessionTagIds(sessionId: string, deps: Pick<SidebarMetadataEngineDeps, "readSessionTagMappings" | "readSessionTagsDefinitions">): string[] {
  if (!sessionId) return [];
  const mappings = deps.readSessionTagMappings();
  const ids = mappings[sessionId];
  if (!Array.isArray(ids)) return [];
  const validIdSet = new Set(deps.readSessionTagsDefinitions().map((t) => t.id));
  return ids.filter((id) => validIdSet.has(id));
}

export function getSessionTags(sessionId: string, deps: Pick<SidebarMetadataEngineDeps, "isPluginEnabled" | "readSessionTagMappings" | "readSessionTagsDefinitions">): TagDefinition[] {
  if (!sessionId || !deps.isPluginEnabled("session-tags")) return [];
  const validMap = new Map(deps.readSessionTagsDefinitions().map((t) => [t.id, t]));
  return getSessionTagIds(sessionId, deps).map((id) => validMap.get(id)).filter((x): x is TagDefinition => Boolean(x));
}

export function toggleSessionTag(sessionId: string, tagId: string, deps: SidebarMetadataEngineDeps): boolean {
  if (!sessionId || !tagId) return false;
  const mappings = deps.readSessionTagMappings();
  const current = Array.isArray(mappings[sessionId]) ? [...mappings[sessionId]] : [];
  const idx = current.indexOf(tagId);
  let isAdded = false;
  if (idx >= 0) current.splice(idx, 1);
  else {
    current.push(tagId);
    isAdded = true;
  }
  if (current.length === 0) delete mappings[sessionId];
  else mappings[sessionId] = current;
  deps.writeSessionTagMappings(mappings);
  deps.syncSessionTags();
  deps.recordDecorationOperation({ type: isAdded ? "session_tag_add" : "session_tag_remove", sessionId, tagId });
  void persistSessionTagsToServer(deps);
  return isAdded;
}

export function addSessionTag(sessionId: string, tagId: string, deps: SidebarMetadataEngineDeps): boolean {
  if (!sessionId || !tagId) return false;
  const mappings = deps.readSessionTagMappings();
  const current = Array.isArray(mappings[sessionId]) ? [...mappings[sessionId]] : [];
  if (!current.includes(tagId)) {
    current.push(tagId);
    mappings[sessionId] = current;
    deps.writeSessionTagMappings(mappings);
    deps.syncSessionTags();
    deps.recordDecorationOperation({ type: "session_tag_add", sessionId, tagId });
    void persistSessionTagsToServer(deps);
  }
  return true;
}

export function clearSessionTags(sessionId: string, deps: SidebarMetadataEngineDeps): boolean {
  if (!sessionId) return false;
  const mappings = deps.readSessionTagMappings();
  if (!mappings[sessionId]) return false;
  delete mappings[sessionId];
  deps.writeSessionTagMappings(mappings);
  deps.syncSessionTags();
  deps.recordDecorationOperation({ type: "session_tag_clear", sessionId });
  void persistSessionTagsToServer(deps);
  return true;
}

// ── Odoo Addons manifest normalization & auto-refresh ────────────────
export function getSessionOdooAddonsExtraHeight(addonsCount: number): number {
  if (!addonsCount || addonsCount <= 0) return 0;
  return SESSION_ODOO_ADDON_BASE_MARGIN + addonsCount * SESSION_ODOO_ADDON_ROW_HEIGHT;
}

export function normalizeOdooAddonsLatestByAddon(latestByAddon: unknown): Record<string, OdooAddonSourceInfo> {
  if (!latestByAddon || typeof latestByAddon !== "object" || Array.isArray(latestByAddon)) return {};
  const normalized: Record<string, OdooAddonSourceInfo> = {};
  for (const [tech, entry] of Object.entries(latestByAddon as Record<string, unknown>)) {
    if (typeof tech !== "string" || !/^[a-z][a-z0-9_]*$/.test(tech)) continue;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const rec = entry as Record<string, unknown>;
    const sessionId = typeof rec.sessionId === "string" ? rec.sessionId.trim() : "";
    if (!sessionId) continue;
    const updatedAt = typeof rec.updatedAt === "string" ? rec.updatedAt.trim() : "";
    const clean: OdooAddonSourceInfo = { sessionId, updatedAt };
    if (typeof rec.version === "string" && rec.version.trim()) clean.version = rec.version.trim();
    if (typeof rec.engine === "string" && rec.engine.trim()) clean.engine = rec.engine.trim();
    if (typeof rec.sessionTitle === "string" && rec.sessionTitle.trim()) clean.sessionTitle = rec.sessionTitle.trim();
    normalized[tech] = clean;
  }
  return normalized;
}

export function isLatestSessionForOdooAddon(sessionId: string, technical: string, manifest?: OdooAddonsManifest | null): boolean {
  if (typeof sessionId !== "string" || !sessionId.trim()) return false;
  if (typeof technical !== "string" || !/^[a-z][a-z0-9_]*$/.test(technical)) return false;
  const effectiveManifest = manifest ?? (getWinRecord().__PI_ENH_ODOO_ADDONS_MANIFEST__ as OdooAddonsManifest | undefined);
  const latestSid = effectiveManifest?.latestByAddon?.[technical]?.sessionId;
  return typeof latestSid === "string" && latestSid.trim() !== "" && latestSid.trim() === sessionId.trim();
}

export function isConfirmedOdooAddonStatus(status: unknown): boolean {
  if (typeof status !== "string") return false;
  const s = status.trim();
  if (!s) return false;
  if (/未安装|uninstalled|not\s+installed/i.test(s)) return false;
  if (/需人工审核|待讨论|未成功|部署失败|升级失败|failed/i.test(s)) return false;
  if (/未改动|未改|未更新|未升级|无变动|无变化|未变动|unchanged/i.test(s)) return false;
  if (/兼容但未改|保持兼容[，,\s]+未改|兼容[，,\s]+无变动/i.test(s)) return false;

  const hasUpdateWord = /已更新|已升级|已部署|已发布|已修改|updated|upgraded/i.test(s);
  const hasCompatWord = /保持兼容|已保持兼容|兼容|compatible/i.test(s);
  const hasVersionChange =
    /(?:\d+\.)+\d+.*?(?:->|→|至|=>).*?(?:\d+\.)+\d+/i.test(s) ||
    /v?\d+(?:\.\d+)+.*?(?:->|→|至|=>).*?v?\d+(?:\.\d+)+/i.test(s);

  return hasUpdateWord || (hasCompatWord && hasVersionChange);
}

export function normalizeSessionOdooAddonItems(items: unknown, sessionId = "", manifest?: OdooAddonsManifest | null): OdooAddonItem[] {
  if (!Array.isArray(items)) return [];
  const effectiveManifest = manifest ?? (getWinRecord().__PI_ENH_ODOO_ADDONS_MANIFEST__ as OdooAddonsManifest | undefined);
  const unique = new Map<string, OdooAddonItem>();
  for (const item of items) {
    const technical = typeof item === "string" ? item : item?.technical;
    if (typeof technical !== "string" || !/^[a-z][a-z0-9_]*$/.test(technical)) continue;
    const status = typeof item?.status === "string" ? item.status : "";
    if (!isConfirmedOdooAddonStatus(status)) continue;

    const normalizedItem: OdooAddonItem = { technical, status };
    if (item?.updatedAt) normalizedItem.updatedAt = item.updatedAt;
    if (item?.name) normalizedItem.name = item.name;
    const itemVersion = (typeof item?.version === "string" && item.version.trim())
      ? item.version.trim()
      : extractOdooAddonVersion(status);
    const latestByAddonEntry = effectiveManifest?.latestByAddon?.[technical];
    const latestVersion = (typeof effectiveManifest?.latestVersions?.[technical] === "string" && effectiveManifest.latestVersions[technical].trim())
      ? effectiveManifest.latestVersions[technical].trim()
      : (typeof latestByAddonEntry?.version === "string" && latestByAddonEntry.version.trim()
        ? latestByAddonEntry.version.trim()
        : undefined);
    const testVersion = (typeof effectiveManifest?.testVersions?.[technical] === "string" && effectiveManifest.testVersions[technical].trim())
      ? effectiveManifest.testVersions[technical].trim()
      : undefined;
    let isLatest: boolean;
    let releaseState: string;
    if (itemVersion && (latestVersion || testVersion)) {
      releaseState = resolveOdooAddonReleaseState(itemVersion, latestVersion, testVersion);
      isLatest = releaseState === "latest";
    } else {
      isLatest = sessionId ? isLatestSessionForOdooAddon(sessionId, technical, effectiveManifest) : false;
      releaseState = isLatest ? "latest" : "unknown";
    }
    let tone = "default";
    if (releaseState === "latest") tone = "latest";
    else if (releaseState === "test-pending") tone = "test-pending";
    else if (/兼容|compat/i.test(status)) tone = "compat";
    else if (/待|需|warn|fail/i.test(status)) tone = "warning";
    const latestSourceRaw = effectiveManifest?.latestSources?.[technical] || latestByAddonEntry;
    const latestSource: OdooAddonSourceInfo | undefined = latestSourceRaw
      ? {
          ...(latestSourceRaw.sessionId ? { sessionId: latestSourceRaw.sessionId } : {}),
          ...(latestSourceRaw.updatedAt ? { updatedAt: latestSourceRaw.updatedAt } : {}),
          ...(latestSourceRaw.version ? { version: latestSourceRaw.version } : {}),
          ...(latestSourceRaw.engine ? { engine: latestSourceRaw.engine } : {}),
          ...(latestSourceRaw.sessionTitle ? { sessionTitle: latestSourceRaw.sessionTitle } : {}),
        }
      : undefined;
    Object.defineProperties(normalizedItem, {
      isLatest: { value: isLatest, enumerable: false, configurable: true, writable: true },
      tone: { value: tone, enumerable: false, configurable: true, writable: true },
      version: { value: itemVersion, enumerable: false, configurable: true, writable: true },
      latestVersion: { value: latestVersion, enumerable: false, configurable: true, writable: true },
      testVersion: { value: testVersion, enumerable: false, configurable: true, writable: true },
      releaseState: { value: releaseState, enumerable: false, configurable: true, writable: true },
      latestSource: { value: latestSource, enumerable: false, configurable: true, writable: true },
    });
    unique.set(technical, normalizedItem);
  }
  return [...unique.values()];
}

export function isValidOdooAddonsManifestPayload(data: unknown): data is OdooAddonsManifest {
  if (!data || typeof data !== "object" || Array.isArray(data)) return false;
  const sessions = (data as OdooAddonsManifest).sessions;
  if (!sessions || typeof sessions !== "object" || Array.isArray(sessions)) return false;
  for (const val of Object.values(sessions)) {
    if (val !== null && val !== undefined && !Array.isArray(val)) return false;
  }
  return true;
}

export function computeOdooAddonsSessionsSignature(manifest: unknown): string {
  if (!isValidOdooAddonsManifestPayload(manifest) || !manifest.sessions) return "";
  const sessions = manifest.sessions;
  const keys = Object.keys(sessions).sort();
  const parts: string[] = [];
  for (const sid of keys) {
    const normalized = normalizeSessionOdooAddonItems(sessions[sid], sid, manifest);
    if (normalized.length === 0) continue;
    const itemStr = normalized.map((it) => `${it.technical}:${it.status}:${it.version || ""}:${it.latestVersion || ""}:${it.testVersion || ""}:${it.releaseState || ""}${it.isLatest ? "@latest" : ""}`).join(",");
    parts.push(`${sid}=[${itemStr}]`);
  }
  if (parts.length === 0) return "";
  const latestMap = normalizeOdooAddonsLatestByAddon(manifest.latestByAddon);
  const latestKeys = Object.keys(latestMap).sort();
  if (latestKeys.length > 0) {
    const latestStr = latestKeys.map((tech) => {
      const e = latestMap[tech];
      return `${tech}:${e.sessionId}:${e.updatedAt}:${e.version || ""}:${e.engine || ""}:${e.sessionTitle || ""}`;
    }).join(",");
    parts.push(`__latest__=[${latestStr}]`);
  }
  const liveVersions = manifest.latestVersions && typeof manifest.latestVersions === "object" && !Array.isArray(manifest.latestVersions)
    ? manifest.latestVersions
    : null;
  if (liveVersions) {
    const liveKeys = Object.keys(liveVersions).sort();
    if (liveKeys.length > 0) {
      parts.push(`__live__=[${liveKeys.map((tech) => `${tech}:${String(liveVersions[tech] ?? "")}`).join(",")}]`);
    }
  }
  const testVersions = manifest.testVersions && typeof manifest.testVersions === "object" && !Array.isArray(manifest.testVersions)
    ? manifest.testVersions
    : null;
  if (testVersions) {
    const testKeys = Object.keys(testVersions).sort();
    if (testKeys.length > 0) {
      parts.push(`__test__=[${testKeys.map((tech) => `${tech}:${String(testVersions[tech] ?? "")}`).join(",")}]`);
    }
  }
  const liveSources = manifest.latestSources && typeof manifest.latestSources === "object" && !Array.isArray(manifest.latestSources)
    ? manifest.latestSources
    : null;
  if (liveSources) {
    const sourceKeys = Object.keys(liveSources).sort();
    if (sourceKeys.length > 0) {
      parts.push(`__sources__=[${sourceKeys.map((tech) => {
        const e = liveSources[tech] || {};
        return `${tech}:${e.sessionId || ""}:${e.engine || ""}:${e.sessionTitle || ""}:${e.version || ""}:${e.updatedAt || ""}`;
      }).join(",")}]`);
    }
  }
  return parts.join("|");
}

export function getSessionOdooAddons(sessionId: string, isPluginEnabled: (id: string) => boolean): OdooAddonItem[] {
  if (!sessionId || !isPluginEnabled("session-odoo-addons")) return [];
  const manifest = getWinRecord().__PI_ENH_ODOO_ADDONS_MANIFEST__ as OdooAddonsManifest | undefined;
  return normalizeSessionOdooAddonItems(manifest?.sessions?.[sessionId], sessionId, manifest);
}

function isOdooAddonsPageHidden(): boolean {
  try {
    if (typeof document !== "undefined" && (document.visibilityState === "hidden" || document.hidden === true)) {
      return true;
    }
  } catch {}
  return false;
}

export function cancelSessionOdooAddonsRefresh(): void {
  if (activeOdooAddonsAbortController) {
    try { activeOdooAddonsAbortController.abort(); } catch {}
    activeOdooAddonsAbortController = null;
  }
  activeOdooAddonsRefreshPromise = null;
}

export function refreshSessionOdooAddonsManifest(
  options: boolean | { force?: boolean; allowHidden?: boolean; minGapMs?: number; reason?: string } = {},
  deps?: Pick<SidebarMetadataEngineDeps, "isDisposed" | "isPluginEnabled" | "isLoginPage">,
): Promise<Record<string, unknown>> {
  const opts = typeof options === "boolean" ? { force: options } : (options || {});
  const force = Boolean(opts.force);

  if (deps?.isDisposed?.() || isOdooAddonsRefreshDisposed) {
    return Promise.resolve({ updated: false, changed: false, skipped: true, reason: "disposed" });
  }
  if (deps && !deps.isPluginEnabled("session-odoo-addons") && !force) {
    return Promise.resolve({ updated: false, changed: false, skipped: true, reason: "plugin-disabled" });
  }
  if (deps?.isLoginPage?.()) {
    return Promise.resolve({ updated: false, changed: false, skipped: true, reason: "login-page" });
  }
  if (isOdooAddonsPageHidden() && !opts.allowHidden) {
    return Promise.resolve({ updated: false, changed: false, skipped: true, reason: "hidden" });
  }
  if (activeOdooAddonsRefreshPromise) return activeOdooAddonsRefreshPromise;

  const now = Date.now();
  const minGap = typeof opts.minGapMs === "number" ? opts.minGapMs : SESSION_ODOO_ADDONS_MIN_REFRESH_GAP_MS;
  if (!force && lastOdooAddonsRefreshAttemptAt > 0 && (now - lastOdooAddonsRefreshAttemptAt) < minGap) {
    return Promise.resolve({ updated: false, changed: false, skipped: true, reason: "throttled" });
  }
  lastOdooAddonsRefreshAttemptAt = now;

  let currentPromise: Promise<Record<string, unknown>> | null = null;
  currentPromise = (async () => {
    let controller: AbortController | null = null;
    try {
      const activeFetch = typeof window !== "undefined" && typeof window.fetch === "function"
        ? window.fetch.bind(window)
        : (typeof fetch === "function" ? fetch : null);
      if (!activeFetch) return { updated: false, changed: false, skipped: true, reason: "no-fetch" };

      if (typeof AbortController === "function") {
        controller = new AbortController();
        activeOdooAddonsAbortController = controller;
      }
      const fetchOpts: RequestInit = { cache: "no-store" };
      if (controller?.signal) fetchOpts.signal = controller.signal;

      let res = await activeFetch(`${SESSION_ODOO_ADDONS_MANIFEST_URL}?v=${Date.now()}`, fetchOpts);
      if (!res || !res.ok) res = await activeFetch(`${SESSION_ODOO_ADDONS_FALLBACK_URL}?v=${Date.now()}`, fetchOpts);
      if (deps?.isDisposed?.() || isOdooAddonsRefreshDisposed || controller?.signal?.aborted) {
        return { updated: false, changed: false, skipped: true, reason: "aborted" };
      }
      if (!res || !res.ok) return { updated: false, changed: false, error: `HTTP_${res ? res.status : "NO_RESPONSE"}` };

      const nextManifest = await res.json();
      if (deps?.isDisposed?.() || isOdooAddonsRefreshDisposed || controller?.signal?.aborted) {
        return { updated: false, changed: false, skipped: true, reason: "aborted" };
      }
      if (!isValidOdooAddonsManifestPayload(nextManifest)) {
        return { updated: false, changed: false, error: "INVALID_PAYLOAD" };
      }

      const win = getWinRecord();
      const currentManifest = win.__PI_ENH_ODOO_ADDONS_MANIFEST__;
      const curValid = isValidOdooAddonsManifestPayload(currentManifest);
      const curRev = curValid ? (Number(currentManifest.revision) || 0) : 0;
      const nextRev = Number(nextManifest.revision) || 0;
      const curUpdatedAt = curValid && typeof currentManifest.updatedAt === "string" ? currentManifest.updatedAt : "";
      const nextUpdatedAt = typeof nextManifest.updatedAt === "string" ? nextManifest.updatedAt : "";
      const curSig = computeOdooAddonsSessionsSignature(currentManifest);
      const nextSig = computeOdooAddonsSessionsSignature(nextManifest);

      const nextSessionKeysCount = Object.keys(nextManifest.sessions || {}).length;
      if (curSig !== "" && nextSig === "" && nextSessionKeysCount === 0 && nextRev <= 0) {
        return { updated: false, changed: false, error: "EMPTY_UNVERSIONED_MANIFEST" };
      }
      if (hasSyncedAuthoritativeOdooAddonsManifest && curSig !== "" && nextSig === "" && nextRev > 0 && nextRev < curRev) {
        return { updated: false, changed: false, skipped: true, reason: "stale-revision" };
      }

      hasSyncedAuthoritativeOdooAddonsManifest = true;
      const contentChanged = !curValid || curSig !== nextSig;
      const versionChanged = !curValid || curRev !== nextRev || curUpdatedAt !== nextUpdatedAt;
      if (!contentChanged && !versionChanged) {
        return { updated: false, changed: false, revision: curRev };
      }

      win.__PI_ENH_ODOO_ADDONS_MANIFEST__ = nextManifest;
      if (contentChanged || versionChanged) {
        try { (win.__PI_ENH_RERENDER_SESSIONS__ as (() => void) | undefined)?.(); } catch {}
        try { (win.dispatchEvent as ((ev: Event) => boolean) | undefined)?.(new Event("pi:odoo-addons-change")); } catch {}
      }
      return { updated: true, changed: contentChanged, versionChanged, revision: nextRev };
    } catch (err) {
      return { updated: false, changed: false, error: (err as Error)?.message || "FETCH_ERROR" };
    } finally {
      if (activeOdooAddonsAbortController === controller) activeOdooAddonsAbortController = null;
      if (activeOdooAddonsRefreshPromise === currentPromise) activeOdooAddonsRefreshPromise = null;
    }
  })();

  activeOdooAddonsRefreshPromise = currentPromise;
  return currentPromise;
}

export function setupSessionOdooAddonsAutoRefresh(
  deps?: Pick<SidebarMetadataEngineDeps, "isDisposed" | "isPluginEnabled" | "isLoginPage" | "activeCleanups"> | null,
): () => void {
  if (!deps) return () => {};
  const win = getWinRecord();
  const prevCtrl = win.__PI_ENH_ODOO_ADDONS_REFRESH_CONTROLLER__ as { cleanup?: () => void } | undefined;
  if (prevCtrl?.cleanup) {
    try { prevCtrl.cleanup(); } catch {}
  }

  isOdooAddonsRefreshDisposed = false;

  const onVisibilityChange = () => {
    if (!isOdooAddonsPageHidden() && deps.isPluginEnabled("session-odoo-addons")) {
      void refreshSessionOdooAddonsManifest({ reason: "visibility" }, deps);
    }
  };
  const onWindowFocus = () => {
    if (!isOdooAddonsPageHidden() && deps.isPluginEnabled("session-odoo-addons")) {
      void refreshSessionOdooAddonsManifest({ reason: "focus" }, deps);
    }
  };
  const onWindowOnline = () => {
    if (!isOdooAddonsPageHidden() && deps.isPluginEnabled("session-odoo-addons")) {
      void refreshSessionOdooAddonsManifest({ force: true, reason: "online" }, deps);
    }
  };

  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("focus", onWindowFocus);
    window.addEventListener("online", onWindowOnline);
  }

  if (odooAddonsPollTimer) {
    clearInterval(odooAddonsPollTimer);
    odooAddonsPollTimer = null;
  }
  if (typeof setInterval === "function") {
    odooAddonsPollTimer = setInterval(() => {
      if (deps.isDisposed() || isOdooAddonsRefreshDisposed || isOdooAddonsPageHidden()) return;
      if (!deps.isPluginEnabled("session-odoo-addons")) return;
      if (deps.isLoginPage?.()) return;
      void refreshSessionOdooAddonsManifest({ reason: "poll" }, deps);
    }, SESSION_ODOO_ADDONS_POLL_INTERVAL_MS);
  }

  const cleanup = () => {
    isOdooAddonsRefreshDisposed = true;
    cancelSessionOdooAddonsRefresh();
    if (odooAddonsPollTimer) {
      clearInterval(odooAddonsPollTimer);
      odooAddonsPollTimer = null;
    }
    if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
      try { document.removeEventListener("visibilitychange", onVisibilityChange); } catch {}
    }
    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      try { window.removeEventListener("focus", onWindowFocus); } catch {}
      try { window.removeEventListener("online", onWindowOnline); } catch {}
    }
  };

  if (Array.isArray(deps.activeCleanups)) deps.activeCleanups.push(cleanup);

  if (typeof window !== "undefined") {
    win.__PI_ENH_ODOO_ADDONS_REFRESH_CONTROLLER__ = {
      refresh: (opts: boolean | { force?: boolean; allowHidden?: boolean; minGapMs?: number; reason?: string } = {}) =>
        refreshSessionOdooAddonsManifest(opts, deps),
      cancel: cancelSessionOdooAddonsRefresh,
      cleanup,
      getPollTimer: () => odooAddonsPollTimer,
    };
  }

  if (!isOdooAddonsPageHidden() && deps.isPluginEnabled("session-odoo-addons") && !deps.isLoginPage?.()) {
    void refreshSessionOdooAddonsManifest({ force: true, reason: "bootstrap-reconcile" }, deps);
  }

  return cleanup;
}

// ── Virtual session layout snapshot & geometry ───────────────────────
function safeGetLocalStorageItem(key: string): string | null {
  try {
    return (typeof localStorage !== "undefined" && typeof localStorage?.getItem === "function")
      ? localStorage.getItem(key)
      : null;
  } catch {
    return null;
  }
}

function getPinnedManifestSignature(): string | null {
  const m = getWinRecord().__PI_ENH_PINNED_MANIFEST__ || null;
  if (!m) return null;
  if (Array.isArray(m)) {
    return m.map((item) => (typeof item === "string" ? item : ((item as Record<string, string>)?.id || ""))).join(",");
  }
  if (typeof m === "object" && Array.isArray((m as Record<string, unknown>).pinned)) {
    return ((m as Record<string, unknown>).pinned as unknown[])
      .map((item) => (typeof item === "string" ? item : ((item as Record<string, string>)?.id || ""))).join(",");
  }
  return String(m);
}

function getNativePinnedSignature(groups?: SessionGroupEntry[] | null): string {
  if (!Array.isArray(groups)) return "";
  const parts: string[] = [];
  for (const group of groups) {
    const root = group?.root;
    if (root && root.id && (root.id.startsWith("codex:") || typeof root.pinned === "boolean")) {
      parts.push(root.id + ":" + (root.pinned === true ? "1" : "0"));
    }
  }
  return parts.join(",");
}

function isSessionLayoutSnapshotValid(snapshot: SessionLayoutSnapshot | null, groups: SessionGroupEntry[] | undefined, deps: SidebarMetadataEngineDeps): boolean {
  if (!snapshot) return false;
  const rawPinned = safeGetLocalStorageItem(deps.getPinnedStorageKey());
  if (snapshot.rawPinned !== rawPinned) return false;
  if (rawPinned === null && snapshot.pinnedManifestSig !== getPinnedManifestSignature()) return false;
  if (snapshot.nativePinnedSig !== getNativePinnedSignature(groups)) return false;

  if (snapshot.rawTagMappings !== safeGetLocalStorageItem(deps.getTagMappingStorageKey())) return false;
  if (snapshot.rawTagDefs !== safeGetLocalStorageItem(deps.getTagDefsStorageKey())) return false;
  if (snapshot.tagsEnabled !== deps.isPluginEnabled("session-tags")) return false;
  if (snapshot.addonsEnabled !== deps.isPluginEnabled("session-odoo-addons")) return false;
  if (snapshot.pinArchiveEnabled !== deps.isPluginEnabled("session-pin-archive")) return false;
  if (snapshot.sectionHeadersEnabled !== deps.isPluginEnabled("session-section-headers")) return false;
  if (snapshot.manifest !== (getWinRecord().__PI_ENH_ODOO_ADDONS_MANIFEST__ || null)) return false;
  return true;
}

export function ensureSessionLayoutSnapshot(groups: SessionGroupEntry[], deps: SidebarMetadataEngineDeps): SessionLayoutSnapshot | null {
  if (!Array.isArray(groups)) return null;
  if (
    sessionLayoutSnapshot &&
    sessionLayoutSnapshot.groups === groups &&
    sessionLayoutSnapshot.groupsLength === groups.length &&
    isSessionLayoutSnapshotValid(sessionLayoutSnapshot, groups, deps)
  ) {
    return sessionLayoutSnapshot;
  }

  const rawPinned = safeGetLocalStorageItem(deps.getPinnedStorageKey());
  const pinnedManifestSig = rawPinned === null ? getPinnedManifestSignature() : null;
  const nativePinnedSig = getNativePinnedSignature(groups);
  const rawTagMappings = safeGetLocalStorageItem(deps.getTagMappingStorageKey());
  const rawTagDefs = safeGetLocalStorageItem(deps.getTagDefsStorageKey());

  const tagsEnabled = deps.isPluginEnabled("session-tags");
  const addonsEnabled = deps.isPluginEnabled("session-odoo-addons");
  const pinArchiveEnabled = deps.isPluginEnabled("session-pin-archive");
  const sectionHeadersEnabled = deps.isPluginEnabled("session-section-headers");
  const manifest = getWinRecord().__PI_ENH_ODOO_ADDONS_MANIFEST__ || null;

  let pinnedCount = 0;
  if (pinArchiveEnabled && sectionHeadersEnabled) {
    const pinnedIds = deps.readStoredSessionIds(deps.getPinnedStorageKey());
    for (const group of groups) {
      const root = group?.root;
      const rootId = root?.id;
      if (!rootId) break;
      const pinnedNow = (rootId.startsWith("codex:") || typeof root.pinned === "boolean")
        ? root.pinned === true
        : Boolean(pinnedIds && pinnedIds.has(rootId));
      if (pinnedNow) pinnedCount += 1;
      else break;
    }
  }

  let tagMappings: Record<string, string[]> | null = null;
  let validTagIds: Set<string> | null = null;
  if (tagsEnabled) {
    try { tagMappings = deps.readSessionTagMappings(); } catch {}
    try {
      const validTags = deps.readSessionTagsDefinitions();
      if (Array.isArray(validTags) && validTags.length > 0) {
        validTagIds = new Set(validTags.map((t) => t?.id).filter(Boolean));
      }
    } catch {}
  }

  const total = groups.length;
  let baseHeadersHeight = 0;
  if (pinnedCount > 0) {
    baseHeadersHeight = pinnedCount < total
      ? (SESSION_PINNED_HEADER_HEIGHT + SESSION_RECENTS_HEADER_HEIGHT)
      : SESSION_PINNED_HEADER_HEIGHT;
  }

  const itemHeightsMap = new Map<string, number>();
  const itemTops = new Array<number>(total + 1);
  let extraHeight = 0;
  let currentTop = pinnedCount > 0 ? SESSION_PINNED_HEADER_HEIGHT : 0;
  itemTops[0] = currentTop;
  let recentsHeaderTop = 0;

  const measureRow = (sessionId?: string, nativeTagRow?: boolean): number => {
    let height = SESSION_NORMAL_ITEM_HEIGHT;
    if (sessionId) {
      if (typeof nativeTagRow === "boolean") {
        if (nativeTagRow) height += SESSION_TAG_ROW_EXTRA;
      } else if (tagsEnabled && tagMappings && validTagIds) {
        const tIds = tagMappings[sessionId];
        if (Array.isArray(tIds) && tIds.some((id) => validTagIds!.has(id))) height += SESSION_TAG_ROW_EXTRA;
      }
      if (addonsEnabled) {
        try {
          const addons = getSessionOdooAddons(sessionId, deps.isPluginEnabled);
          if (addons.length > 0) height += getSessionOdooAddonsExtraHeight(addons.length);
        } catch {}
      }
      itemHeightsMap.set(sessionId, height);
    }
    return height;
  };

  for (let i = 0; i < total; i++) {
    const group = groups[i];
    let h = measureRow(group?.root?.id, group?.root?.nativeTagRow);
    if (Array.isArray(group?.visibleWorkgroupChildren)) {
      for (const child of group.visibleWorkgroupChildren) {
        h += measureRow(child?.root?.id, child?.root?.nativeTagRow);
      }
    }
    if (h > SESSION_NORMAL_ITEM_HEIGHT) extraHeight += (h - SESSION_NORMAL_ITEM_HEIGHT);
    currentTop += h;
    if (pinnedCount > 0 && i === pinnedCount - 1 && pinnedCount < total) {
      recentsHeaderTop = currentTop;
      currentTop += SESSION_RECENTS_HEADER_HEIGHT;
    }
    itemTops[i + 1] = currentTop;
  }

  sessionLayoutSnapshot = {
    groups,
    groupsLength: total,
    rawPinned,
    pinnedManifestSig,
    nativePinnedSig,
    rawTagMappings,
    rawTagDefs,
    tagsEnabled,
    addonsEnabled,
    pinArchiveEnabled,
    sectionHeadersEnabled,
    manifest,
    pinnedCount,
    headersHeight: baseHeadersHeight + extraHeight,
    itemHeightsMap,
    itemTops,
    recentsHeaderTop,
  };
  return sessionLayoutSnapshot;
}

export function getSessionItemHeight(sessionId: string, deps: SidebarMetadataEngineDeps): number {
  if (!sessionId) return SESSION_NORMAL_ITEM_HEIGHT;
  if (sessionLayoutSnapshot && isSessionLayoutSnapshotValid(sessionLayoutSnapshot, undefined, deps)) {
    if (sessionLayoutSnapshot.itemHeightsMap.has(sessionId)) {
      return sessionLayoutSnapshot.itemHeightsMap.get(sessionId)!;
    }
  } else {
    sessionLayoutSnapshot = null;
  }
  let h = SESSION_NORMAL_ITEM_HEIGHT;
  if (deps.isPluginEnabled("session-tags")) {
    try {
      const tagIds = deps.readSessionTagMappings()[sessionId];
      if (Array.isArray(tagIds) && tagIds.length > 0) {
        const validIds = new Set(deps.readSessionTagsDefinitions().map((t) => t.id));
        if (tagIds.some((id) => validIds.has(id))) h += SESSION_TAG_ROW_EXTRA;
      }
    } catch {}
  }
  if (deps.isPluginEnabled("session-odoo-addons")) {
    try {
      const addons = getSessionOdooAddons(sessionId, deps.isPluginEnabled);
      if (addons.length > 0) h += getSessionOdooAddonsExtraHeight(addons.length);
    } catch {}
  }
  return h;
}

export function getSessionItemTop(
  index: number,
  groups: SessionGroupEntry[],
  deps: SidebarMetadataEngineDeps,
  getPinnedCountFn: (g: SessionGroupEntry[]) => number,
): number {
  if (Array.isArray(groups)) {
    const snapshot = ensureSessionLayoutSnapshot(groups, deps);
    if (snapshot && Array.isArray(snapshot.itemTops)) {
      if (index <= 0) return snapshot.itemTops[0] || 0;
      if (index < snapshot.itemTops.length) return snapshot.itemTops[index];
      return snapshot.itemTops[snapshot.itemTops.length - 1];
    }
  }
  const pinnedCount = getPinnedCountFn(groups);
  const defaultTop = SESSION_NORMAL_ITEM_HEIGHT * index;
  if (pinnedCount <= 0) return defaultTop;
  if (index < pinnedCount) return SESSION_PINNED_HEADER_HEIGHT + defaultTop;
  return SESSION_PINNED_HEADER_HEIGHT + SESSION_RECENTS_HEADER_HEIGHT + defaultTop;
}

export function getSessionHeaders(
  r: { jsx?: (type: string, props: Record<string, unknown>) => unknown } | null,
  groups: SessionGroupEntry[],
  getSectionLayoutFn: (g: SessionGroupEntry[]) => { pinnedCount: number; pinnedHeaderHeight: number; recentsTop: number | null; recentsHeaderHeight: number },
): unknown[] {
  const { pinnedCount, pinnedHeaderHeight, recentsTop, recentsHeaderHeight } = getSectionLayoutFn(groups);
  if (pinnedCount <= 0 || !r || typeof r.jsx !== "function") return [];
  const total = Array.isArray(groups) ? groups.length : 0;
  const headers: unknown[] = [];
  headers.push(r.jsx("div", {
    key: "pi-enh-header-pinned",
    className: "pi-enh-session-section-header pi-enh-session-section-pinned",
    "data-pi-enh-section": "pinned",
    style: { position: "absolute", top: 0, left: 0, right: 0, height: pinnedHeaderHeight, display: "flex", alignItems: "center", paddingLeft: 14, paddingRight: 8, fontSize: 12, fontWeight: 500, color: "var(--text, #f4f4f5)", userSelect: "none", pointerEvents: "none", letterSpacing: "0.01em" },
    children: "Pinned",
  }));
  if (recentsTop !== null && pinnedCount < total) {
    headers.push(r.jsx("div", {
      key: "pi-enh-header-recents",
      className: "pi-enh-session-section-header pi-enh-session-section-recents",
      "data-pi-enh-section": "recents",
      style: { position: "absolute", top: recentsTop, left: 0, right: 0, height: recentsHeaderHeight, display: "flex", alignItems: "flex-end", paddingLeft: 14, paddingRight: 8, paddingBottom: 5, fontSize: 12, fontWeight: 500, color: "var(--text, #f4f4f5)", userSelect: "none", pointerEvents: "none", letterSpacing: "0.01em" },
      children: "Recents",
    }));
  }
  return headers;
}

export function resolveVirtualContainerSessionGroups(
  entries: Array<{ sid?: string }>,
  latestKnownSessionGroups: SessionGroupEntry[] | null,
): { groups: SessionGroupEntry[]; indices: Map<string, number> } | null {
  if (!Array.isArray(entries) || entries.length === 0) return null;
  if (!Array.isArray(latestKnownSessionGroups) || latestKnownSessionGroups.length === 0 || !latestKnownSessionGroups.every((g) => Boolean(g?.root?.id))) {
    return null;
  }
  const indices = new Map(latestKnownSessionGroups.map((group, index) => [group.root!.id!, index]));
  for (const entry of entries) {
    if (!entry.sid || !indices.has(entry.sid)) return null;
  }
  return { groups: latestKnownSessionGroups, indices };
}

export interface PluginStateChangeDeps {
  isPluginEnabled: (id: string) => boolean;
  syncBottomShortcutsBar?: (force?: boolean) => void;
  applyNotificationVisibility?: () => void;
  initNotificationCapture?: () => void;
  syncModelScopeWarnings?: () => void;
  syncAllDurationBadges?: () => void;
  syncAllModelSpeedBadges?: () => void;
  syncToolCardLayoutStability?: () => void;
  syncSubagentDispatchCards?: () => void;
  syncTaskToolCollapseActiveState?: () => void;
  syncAllTaskToolAutoCollapse?: () => void;
  removeOrphanProcessBars?: () => void;
  syncHistoryScrollStability?: () => void;
  cleanupHistoryScrollStability?: () => void;
  syncSessionScrollTracking?: () => void;
  cancelActiveScrollRestore?: (reason: string) => void;
  syncSessionVirtualScroll?: () => void;
  syncWorkspacePickerHover?: () => void;
  syncCompactionActiveState?: () => void;
  syncCompactionCards?: () => void;
  removeCompactionEnhancements?: () => void;
  syncPiMailActiveState?: () => void;
  syncPiMailCards?: () => void;
  removePiMailEnhancements?: () => void;
  hideUsageTooltip?: () => void;
  syncAllUsageBadges?: () => void;
  cancelQuickQuoteIfInFlight?: () => void;
  hideQuoteBar?: () => void;
  removeAnnotationUi?: () => void;
  syncAnnotationComposer?: () => void;
  closeMenu?: () => void;
  setProjectStatusMonitoring?: (enabled: boolean) => void;
  removeProjectStatusIndicators?: () => void;
  syncProjectStatusIndicators?: () => void;
  disposeApprovalSound?: () => void;
  unlockApprovalSound?: () => Promise<unknown> | void;
  disposeDesktopAttention?: () => void;
  onQuickActionsEnabledChange?: (enabled: boolean) => void;
  removeQuickActionButtons?: () => void;
  syncQuickActionButtons?: () => void;
  syncScrollbarPlugin?: () => void;
  syncNativeMessageFont?: () => void;
  syncMinimapEnhancements?: () => void;
  removeScrollBottomButton?: () => void;
  syncScrollBottomButton?: () => void;
  removeLocalPathLauncher?: () => void;
  syncLocalPathLauncher?: () => void;
  clearDomSessionSnapshots?: () => void;
  clearSessionCaches?: () => Promise<unknown> | void;
  syncCrossDeviceSessionSync?: (enabled: boolean) => void;
  clearHistorySyncWarning?: () => void;
  clearSessionHistoryOrderState?: () => void;
  startCodeBlockScanGuard?: () => void;
  stopCodeBlockScanGuard?: () => void;
  syncStreamingThinkingGuard?: (enabled: boolean) => void;
  removeSessionSectionHeaders?: () => void;
  reconcileUnreadSessions?: () => void;
  syncManifestPinnedEntries?: () => Promise<unknown> | void;
  syncManifestArchivedEntries?: () => Promise<unknown> | void;
  syncSessionSectionHeaders?: () => void;
  requestSessionListRefresh?: () => void;
  stopSessionModelRequests?: () => void;
  removeSessionItemCompact?: () => void;
  syncSessionItemCompact?: () => void;
  removeSessionColorEffects?: () => void;
  syncSessionColorEffects?: () => void;
  closeSessionTagsPopover?: () => void;
  syncSessionTags?: () => void;
  refreshSessionOdooAddonsManifest?: (opts?: Record<string, unknown>) => Promise<unknown> | void;
  stopComposerDraftCache?: () => void;
  restoreComposerDraftIfNeeded?: () => void;
  removeComposerFilePaste?: () => void;
  syncComposerFilePaste?: () => void;
  removeComposerImageZoom?: () => void;
  syncComposerImageZoom?: () => void;
  removeComposerCleanPlaceholder?: () => void;
  syncComposerCleanPlaceholder?: () => void;
  syncComposerQueuePanel?: () => void;
  removeComposerQueuePanel?: () => void;
  syncComposerMarkdownFormat?: () => void;
  syncComposerToolButtons?: () => void;
  restoreRunningModelSwitch?: () => void;
  syncRunningModelSwitch?: () => void;
  removeComposerMarkdownFormat?: () => void;
  handleComposerModesDisabled?: () => void;
  syncComposerModes?: () => void;
  syncAtMentionPluginsPluginState?: (enabled: boolean) => void;
  removeImageDblClickPreview?: () => void;
  syncImageDblClickPreview?: () => void;
  markHasStoredEnhancementConfigInitially?: () => void;
  queuePreferencesSnapshotIfNeeded?: () => void;
  setSessionBatchMode?: (enabled: boolean) => void;
}

export function runPluginStateChanged(id: string, enabled: boolean, deps: PluginStateChangeDeps): void {
  const win = typeof window !== "undefined" ? window : null;
  const dispatch = (name: string, detail?: unknown) => {
    if (!win || typeof win.dispatchEvent !== "function") return;
    try {
      win.dispatchEvent(detail !== undefined ? new CustomEvent(name, { detail }) : new Event(name));
    } catch {
      win.dispatchEvent(new Event(name));
    }
  };
  const winRec = win as unknown as Record<string, unknown> | null;
  if (id === "settings-tab-shortcuts") deps.syncBottomShortcutsBar?.(true);
  if (id === "stop-fast-response") {
    dispatch("pi-native-composer-preferences-change");
  }
  if (id === "client-crash-diagnostics") {
    dispatch("pi:crash-diagnostics-preferences-change", { enabled });
  } else if (id === "notification-center") {
    deps.applyNotificationVisibility?.();
    dispatch("pi-native-notification-policy-change");
    if (enabled) deps.initNotificationCapture?.();
  } else if (id === "pi-agent-update-notice") {
    dispatch("pi:agent-update-preferences-change");
  } else if (id === "obsidian-markdown-viewer") {
    dispatch("pi:obsidian-markdown-viewer-preferences-change", { enabled });
  } else if (id === "excel-sheet-preview") {
    dispatch("pi:excel-sheet-preview-preferences-change", { enabled });
  } else if (id === "model-scope-warning") {
    deps.syncModelScopeWarnings?.();
  } else if (id === "turn-duration") {
    if (!enabled && typeof document !== "undefined") {
      for (const badge of document.querySelectorAll(".pi-enh-duration-badge")) badge.remove();
    } else if (enabled) deps.syncAllDurationBadges?.();
  } else if (id === "turn-number-indicator") {
    dispatch("pi-native-composer-preferences-change");
  } else if (id === "model-generation-speed") {
    if (!enabled && typeof document !== "undefined") {
      for (const badge of document.querySelectorAll(".pi-enh-model-speed:not([data-pi-native-model-speed])")) badge.remove();
    } else if (enabled) deps.syncAllModelSpeedBadges?.();
    dispatch("pi:native-model-speed-change");
  } else if (id === "tool-card-layout-stability") {
    deps.syncToolCardLayoutStability?.();
  } else if (id === "subagent-dispatch-cards") {
    deps.syncSubagentDispatchCards?.();
  } else if (id === "task-tool-auto-collapse") {
    if (winRec?.__PI_ENH_NATIVE_PROCESS_COLLAPSE__ === 1) dispatch("pi-enh-process-collapse-change");
    deps.syncTaskToolCollapseActiveState?.();
    if (enabled) deps.syncAllTaskToolAutoCollapse?.();
    else deps.removeOrphanProcessBars?.();
  } else if (id === "history-scroll-stability") {
    if (enabled) deps.syncHistoryScrollStability?.();
    else deps.cleanupHistoryScrollStability?.();
  } else if (id === "session-scroll-restore") {
    deps.syncSessionScrollTracking?.();
    if (!enabled) deps.cancelActiveScrollRestore?.("plugin-disabled");
  } else if (id === "session-virtual-scroll") {
    deps.syncSessionVirtualScroll?.();
  } else if (id === "workspace-picker-hover") {
    deps.syncWorkspacePickerHover?.();
  } else if (id === "compaction-auto-collapse") {
    deps.syncCompactionActiveState?.();
    if (enabled) deps.syncCompactionCards?.();
    else deps.removeCompactionEnhancements?.();
    dispatch("pi:compaction-preferences-change");
  } else if (id === "pi-mail-auto-collapse") {
    if (deps.syncPiMailActiveState) deps.syncPiMailActiveState();
    else if (typeof winRec?.__PI_ENH_SYNC_PI_MAIL_ACTIVE_STATE__ === "function") (winRec.__PI_ENH_SYNC_PI_MAIL_ACTIVE_STATE__ as () => void)();
    if (enabled) {
      if (deps.syncPiMailCards) deps.syncPiMailCards();
      else if (typeof winRec?.__PI_ENH_SYNC_PI_MAIL_CARDS__ === "function") (winRec.__PI_ENH_SYNC_PI_MAIL_CARDS__ as () => void)();
    } else if (deps.removePiMailEnhancements) deps.removePiMailEnhancements();
    else if (typeof winRec?.__PI_ENH_REMOVE_PI_MAIL_ENHANCEMENTS__ === "function") (winRec.__PI_ENH_REMOVE_PI_MAIL_ENHANCEMENTS__ as () => void)();
  } else if (id === "live-stopwatch") {
    if (!enabled && typeof document !== "undefined") {
      for (const timer of document.querySelectorAll(".pi-enh-live-timer")) timer.remove();
    }
  } else if (id === "turn-usage-total") {
    if (!enabled) deps.hideUsageTooltip?.();
    deps.syncAllUsageBadges?.();
  } else if (id === "quick-quote") {
    if (!enabled && deps.hideQuoteBar) {
      deps.cancelQuickQuoteIfInFlight?.();
      deps.hideQuoteBar();
      deps.removeAnnotationUi?.();
    } else if (enabled) deps.syncAnnotationComposer?.();
  } else if (id === "context-menu") {
    if (!enabled) deps.closeMenu?.();
  } else if (id === "ask-user-web-native") {
    dispatch("pi-native-composer-preferences-change");
  } else if (id === "project-status-indicator") {
    deps.setProjectStatusMonitoring?.(enabled);
    if (!enabled) deps.removeProjectStatusIndicators?.();
    else deps.syncProjectStatusIndicators?.();
  } else if (id === "session-attention-sound") {
    if (!enabled) deps.disposeApprovalSound?.();
    else void deps.unlockApprovalSound?.();
    deps.setProjectStatusMonitoring?.(deps.isPluginEnabled("project-status-indicator"));
  } else if (id === "session-attention-desktop") {
    if (!enabled) deps.disposeDesktopAttention?.();
    deps.setProjectStatusMonitoring?.(deps.isPluginEnabled("project-status-indicator"));
  } else if (id === "quick-action-buttons") {
    deps.onQuickActionsEnabledChange?.(Boolean(enabled));
    if (!enabled) deps.removeQuickActionButtons?.();
    else deps.syncQuickActionButtons?.();
  } else if (id === "empty-send-continue") {
    dispatch("pi-enh-composer-submission-state-change");
  } else if (id === "chat-scrollbar") {
    deps.syncScrollbarPlugin?.();
  } else if (id === "native-message-font") {
    deps.syncNativeMessageFont?.();
  } else if (id === "minimap-full-nav") {
    deps.syncMinimapEnhancements?.();
  } else if (id === "scroll-to-bottom") {
    if (!enabled) deps.removeScrollBottomButton?.();
    else deps.syncScrollBottomButton?.();
  } else if (id === "local-path-launcher") {
    if (!enabled) deps.removeLocalPathLauncher?.();
    else deps.syncLocalPathLauncher?.();
    dispatch("pi:local-path-preferences-change");
  } else if (id === "session-memory-cache") {
    dispatch("pi:session-cache-change");
    if (!enabled) {
      if (!deps.isPluginEnabled("session-history-integrity") && typeof winRec?.__PI_ENH_CLEAR_TERMINAL_RECONCILE_TIMERS__ === "function") {
        (winRec.__PI_ENH_CLEAR_TERMINAL_RECONCILE_TIMERS__ as () => void)();
      }
      deps.clearDomSessionSnapshots?.();
      void deps.clearSessionCaches?.();
    }
  } else if (id === "cross-device-session-sync") {
    deps.syncCrossDeviceSessionSync?.(enabled);
  } else if (id === "session-history-integrity") {
    deps.clearHistorySyncWarning?.();
    if (!enabled && !deps.isPluginEnabled("session-memory-cache") && typeof winRec?.__PI_ENH_CLEAR_TERMINAL_RECONCILE_TIMERS__ === "function") {
      (winRec.__PI_ENH_CLEAR_TERMINAL_RECONCILE_TIMERS__ as () => void)();
    }
    if (enabled) void deps.clearSessionCaches?.();
  } else if (id === "session-history-order-guard") {
    if (!enabled) deps.clearSessionHistoryOrderState?.();
  } else if (id === "code-block-scan-guard") {
    if (enabled) deps.startCodeBlockScanGuard?.();
    else deps.stopCodeBlockScanGuard?.();
  } else if (id === "streaming-thinking-guard") {
    deps.syncStreamingThinkingGuard?.(enabled);
  } else if (id === "session-pin-archive") {
    if (!enabled) deps.removeSessionSectionHeaders?.();
    else {
      deps.reconcileUnreadSessions?.();
      void deps.syncManifestPinnedEntries?.();
      void deps.syncManifestArchivedEntries?.();
    }
    deps.syncSessionSectionHeaders?.();
    if (typeof winRec?.__PI_ENH_RERENDER_SESSIONS__ === "function") (winRec.__PI_ENH_RERENDER_SESSIONS__ as () => void)();
    deps.requestSessionListRefresh?.();
    dispatch("pi:session-search-preferences-change");
  } else if (id === "session-section-headers") {
    if (!enabled) deps.removeSessionSectionHeaders?.();
    deps.syncSessionSectionHeaders?.();
    if (typeof winRec?.__PI_ENH_RERENDER_SESSIONS__ === "function") (winRec.__PI_ENH_RERENDER_SESSIONS__ as () => void)();
    deps.requestSessionListRefresh?.();
  } else if (id === "session-model-label") {
    if (!enabled) deps.stopSessionModelRequests?.();
  } else if (id === "session-item-compact") {
    if (!enabled) deps.removeSessionItemCompact?.();
    else deps.syncSessionItemCompact?.();
  } else if (id === "session-color") {
    if (!enabled) deps.removeSessionColorEffects?.();
    else deps.syncSessionColorEffects?.();
  } else if (id === "session-tags") {
    if (!enabled) deps.closeSessionTagsPopover?.();
    deps.syncSessionTags?.();
  } else if (id === "session-odoo-addons") {
    if (enabled) void deps.refreshSessionOdooAddonsManifest?.({ force: true, reason: "plugin-toggle" });
    try { if (typeof winRec?.__PI_ENH_RERENDER_SESSIONS__ === "function") (winRec.__PI_ENH_RERENDER_SESSIONS__ as () => void)(); } catch {}
    deps.requestSessionListRefresh?.();
  } else if (id === "composer-draft-cache") {
    if (!enabled) deps.stopComposerDraftCache?.();
    else deps.restoreComposerDraftIfNeeded?.();
  } else if (id === "composer-file-paste") {
    if (!enabled) deps.removeComposerFilePaste?.();
    else deps.syncComposerFilePaste?.();
    dispatch("pi:composer-file-paste-preferences-change", { enabled });
  } else if (id === "composer-image-zoom") {
    if (!enabled) deps.removeComposerImageZoom?.();
    else deps.syncComposerImageZoom?.();
    dispatch("pi:composer-image-zoom-preferences-change");
  } else if (id === "codex-composer-layout" || id === "composer-model-reasoning-pill") {
    dispatch("pi-native-composer-preferences-change");
  } else if (id === "composer-clean-placeholder") {
    if (!enabled) deps.removeComposerCleanPlaceholder?.();
    else deps.syncComposerCleanPlaceholder?.();
  } else if (id === "composer-queue-panel") {
    if (enabled) deps.syncComposerQueuePanel?.();
    else deps.removeComposerQueuePanel?.();
  } else if (id === "composer-format-toggle") {
    deps.syncComposerMarkdownFormat?.();
  } else if (id === "composer-compact-button" || id === "composer-tool-preset") {
    deps.syncComposerToolButtons?.();
  } else if (id === "running-model-switch") {
    if (!enabled) deps.restoreRunningModelSwitch?.();
    else deps.syncRunningModelSwitch?.();
  } else if (id === "composer-markdown-format") {
    if (!enabled) deps.removeComposerMarkdownFormat?.();
    else deps.syncComposerMarkdownFormat?.();
  } else if (id === "composer-modes") {
    dispatch("pi-native-composer-preferences-change");
    if (!enabled) deps.handleComposerModesDisabled?.();
    else deps.syncComposerModes?.();
  } else if (id === "at-mention-plugins") {
    deps.syncAtMentionPluginsPluginState?.(Boolean(enabled));
  } else if (id === "image-dblclick-preview") {
    if (!enabled) deps.removeImageDblClickPreview?.();
    else deps.syncImageDblClickPreview?.();
  } else if (id === "thinking-persistence") {
    dispatch("pi:thinking-persistence-change", { enabled: Boolean(enabled) });
  } else if (id === "enhancement-settings-archive") {
    if (enabled) {
      deps.markHasStoredEnhancementConfigInitially?.();
      deps.queuePreferencesSnapshotIfNeeded?.();
    }
  } else if (id === "session-search-shortcut" || id === "session-search-project-folding") {
    dispatch("pi:session-search-preferences-change");
  } else if (id === "session-batch-actions") {
    if (!enabled) deps.setSessionBatchMode?.(false);
  } else if (id === "pi-web-plus-branding") {
    dispatch("pi-web-plus-branding-change", { enabled });
  }
}

export interface NativeSidebarMetadataEngineApi {
  DEFAULT_TAG_PALETTE: typeof DEFAULT_TAG_PALETTE;
  clearModelScopeWarningVisibility: typeof clearModelScopeWarningVisibility;
  syncModelScopeWarnings: typeof syncModelScopeWarnings;
  getRecentlyRestoredArchivedIds: typeof getRecentlyRestoredArchivedIds;
  markSessionAsRecentlyRestored: typeof markSessionAsRecentlyRestored;
  unmarkSessionAsRecentlyRestored: typeof unmarkSessionAsRecentlyRestored;
  isSessionRecentlyArchived: typeof isSessionRecentlyArchived;
  markSessionAsRecentlyArchived: typeof markSessionAsRecentlyArchived;
  unmarkSessionAsRecentlyArchived: typeof unmarkSessionAsRecentlyArchived;
  fetchModelsConfigBounded: typeof fetchModelsConfigBounded;
  abortAllModelsConfigRequests: typeof abortAllModelsConfigRequests;
  persistSessionTagsToServer: typeof persistSessionTagsToServer;
  saveSessionTagsBackupSnapshotIfNeeded: typeof saveSessionTagsBackupSnapshotIfNeeded;
  replayPendingDecorationOperations: typeof replayPendingDecorationOperations;
  syncManifestSessionTags: typeof syncManifestSessionTags;
  getRecommendedTagColor: typeof getRecommendedTagColor;
  createSessionTag: typeof createSessionTag;
  updateSessionTag: typeof updateSessionTag;
  deleteSessionTag: typeof deleteSessionTag;
  getSessionTagIds: typeof getSessionTagIds;
  getSessionTags: typeof getSessionTags;
  toggleSessionTag: typeof toggleSessionTag;
  addSessionTag: typeof addSessionTag;
  clearSessionTags: typeof clearSessionTags;
  getSessionOdooAddonsExtraHeight: typeof getSessionOdooAddonsExtraHeight;
  normalizeOdooAddonsLatestByAddon: typeof normalizeOdooAddonsLatestByAddon;
  isLatestSessionForOdooAddon: typeof isLatestSessionForOdooAddon;
  isConfirmedOdooAddonStatus: typeof isConfirmedOdooAddonStatus;
  normalizeSessionOdooAddonItems: typeof normalizeSessionOdooAddonItems;
  isValidOdooAddonsManifestPayload: typeof isValidOdooAddonsManifestPayload;
  computeOdooAddonsSessionsSignature: typeof computeOdooAddonsSessionsSignature;
  getSessionOdooAddons: typeof getSessionOdooAddons;
  cancelSessionOdooAddonsRefresh: typeof cancelSessionOdooAddonsRefresh;
  refreshSessionOdooAddonsManifest: typeof refreshSessionOdooAddonsManifest;
  setupSessionOdooAddonsAutoRefresh: typeof setupSessionOdooAddonsAutoRefresh;
  ensureSessionLayoutSnapshot: typeof ensureSessionLayoutSnapshot;
  getSessionItemHeight: typeof getSessionItemHeight;
  getSessionItemTop: typeof getSessionItemTop;
  getSessionHeaders: typeof getSessionHeaders;
  resolveVirtualContainerSessionGroups: typeof resolveVirtualContainerSessionGroups;
  runPluginStateChanged: typeof runPluginStateChanged;
}

export function createNativeSidebarMetadataEngine(): NativeSidebarMetadataEngineApi {
  return {
    DEFAULT_TAG_PALETTE,
    clearModelScopeWarningVisibility,
    syncModelScopeWarnings,
    getRecentlyRestoredArchivedIds,
    markSessionAsRecentlyRestored,
    unmarkSessionAsRecentlyRestored,
    isSessionRecentlyArchived,
    markSessionAsRecentlyArchived,
    unmarkSessionAsRecentlyArchived,
    fetchModelsConfigBounded,
    abortAllModelsConfigRequests,
    persistSessionTagsToServer,
    saveSessionTagsBackupSnapshotIfNeeded,
    replayPendingDecorationOperations,
    syncManifestSessionTags,
    getRecommendedTagColor,
    createSessionTag,
    updateSessionTag,
    deleteSessionTag,
    getSessionTagIds,
    getSessionTags,
    toggleSessionTag,
    addSessionTag,
    clearSessionTags,
    getSessionOdooAddonsExtraHeight,
    normalizeOdooAddonsLatestByAddon,
    isLatestSessionForOdooAddon,
    isConfirmedOdooAddonStatus,
    normalizeSessionOdooAddonItems,
    isValidOdooAddonsManifestPayload,
    computeOdooAddonsSessionsSignature,
    getSessionOdooAddons,
    cancelSessionOdooAddonsRefresh,
    refreshSessionOdooAddonsManifest,
    setupSessionOdooAddonsAutoRefresh,
    ensureSessionLayoutSnapshot,
    getSessionItemHeight,
    getSessionItemTop,
    getSessionHeaders,
    resolveVirtualContainerSessionGroups,
    runPluginStateChanged,
  };
}

