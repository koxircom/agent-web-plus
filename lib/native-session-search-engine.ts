/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Lazy-loaded session search LRU cache, keyword highlighter, snippet keyboard navigation,
 * and tag filter bar engine extracted from enhancement module 03.
 */

export const SEARCH_CACHE_MAX_SIZE = 120;
export const SEARCH_CACHE_TTL = 300000;

export interface SearchCacheDeps {
  getActiveSessionFilterTagId: () => string;
  readSessionTagMappings: () => Record<string, string[]>;
  isPluginEnabled: (id: string) => boolean;
  knownSessionsMap: Map<string, any>;
  getRealFetch: () => ((input: any, init?: any) => Promise<any>) | null;
  createCachedResponse: (data: any, headers?: any, source?: string) => any;
  scheduleSearchResultsHighlight: () => void;
  prewarmSessionSearchIndex: () => Promise<any>;
  getLocationHref?: () => string;
}

export interface SearchUiDeps {
  isPluginEnabled: (id: string) => boolean;
  getActiveSessionFilterTagId: () => string;
  readSessionTagMappings: () => Record<string, string[]>;
  readSessionTagsDefinitions: () => any[];
  getTagPaletteItem: (color: string) => any;
  escapeHtml: (text: unknown) => string;
  getSessionSearchInput: () => any;
  setSearchTagFilter: (id: string | null) => void;
  requestSessionListRefresh: (loading?: boolean, force?: boolean) => void;
  isDisposed: () => boolean;
  isMutatingInternally: () => boolean;
  activeCleanups: Array<() => void>;
}

export function getSearchCacheKey(query: string, tagId?: string): string {
  return `${(query || "").trim().toLowerCase()}::${tagId || "all"}`;
}

export function isSearchDataIncomplete(data: any): boolean {
  return data?.truncated === true || (Array.isArray(data?.coverage?.reasons) && data.coverage.reasons.length > 0);
}

export function getSearchCoverage(data: any): any {
  if (data?.coverage && typeof data.coverage === "object") return data.coverage;
  return data?.truncated === true ? { reasons: ["history_or_source_incomplete"] } : null;
}

export function addSearchCoverageReason(data: any, reason: string): any {
  const coverage = getSearchCoverage(data) || {};
  const reasons = new Set(Array.isArray(coverage.reasons) ? coverage.reasons : []);
  reasons.add(reason);
  return { ...coverage, reasons: [...reasons] };
}

export function createSearchCacheHandlers() {
  const SESSION_SEARCH_CACHE = new Map<string, { timestamp: number; data: any }>();
  let sessionSearchCacheGeneration = 0;
  let activeSearchAbortController: AbortController | null = null;

  function getFromSearchCache(key: string) {
    const entry = SESSION_SEARCH_CACHE.get(key);
    if (!entry) return null;
    if (Date.now() - entry.timestamp > SEARCH_CACHE_TTL) {
      SESSION_SEARCH_CACHE.delete(key);
      return null;
    }
    return entry.data;
  }

  function setToSearchCache(key: string, data: any) {
    if (!key || !data) return;
    if (SESSION_SEARCH_CACHE.size >= SEARCH_CACHE_MAX_SIZE) {
      const oldestKey = SESSION_SEARCH_CACHE.keys().next().value;
      if (oldestKey) SESSION_SEARCH_CACHE.delete(oldestKey);
    }
    SESSION_SEARCH_CACHE.set(key, { timestamp: Date.now(), data });
  }

  function invalidateSearchCache() {
    sessionSearchCacheGeneration += 1;
    SESSION_SEARCH_CACHE.clear();
  }

  function findNarrowableParentCache(query: string, tagId = "all") {
    const qClean = (query || "").trim().toLowerCase();
    if (!qClean) return null;

    for (const [cacheKey, entry] of SESSION_SEARCH_CACHE.entries()) {
      const [cachedQ, cachedTag] = cacheKey.split("::");
      if (cachedTag !== (tagId || "all")) continue;
      if (cachedQ && cachedQ.length < qClean.length && qClean.startsWith(cachedQ)) {
        if (entry && entry.data && !isSearchDataIncomplete(entry.data) && Array.isArray(entry.data.results)) {
          return { parentQuery: cachedQ, data: entry.data };
        }
      }
    }

    const keywords = qClean.split(/\s+/).filter(Boolean);
    if (keywords.length > 1) {
      for (const kw of keywords) {
        const key = getSearchCacheKey(kw, tagId);
        const entry = SESSION_SEARCH_CACHE.get(key);
        if (entry && entry.data && Array.isArray(entry.data.results)) {
          return { parentQuery: kw, data: entry.data };
        }
      }
    }
    return null;
  }

  async function handleEnhancedSessionSearch(input: any, init: any, requestUrl: string, deps: SearchCacheDeps): Promise<any> {
    const realFetch = deps.getRealFetch();
    if (!realFetch) return Promise.reject(new Error("fetch unavailable"));

    const href = deps.getLocationHref?.() || (typeof window !== "undefined" ? window.location.href : "http://localhost");
    let query = "";
    try {
      const parsedUrl = new URL(requestUrl, href);
      query = (parsedUrl.searchParams.get("q") || "").trim();
    } catch {}

    if (!query) {
      return realFetch(input, init);
    }

    const searchTagId = deps.isPluginEnabled("session-tags") ? (deps.getActiveSessionFilterTagId() || "all") : "all";
    const tagMappings = searchTagId === "all" ? null : deps.readSessionTagMappings();
    const cacheGeneration = sessionSearchCacheGeneration;
    const cacheKey = getSearchCacheKey(query, searchTagId);
    const cachedData = getFromSearchCache(cacheKey);
    if (cachedData) {
      deps.scheduleSearchResultsHighlight();
      return deps.createCachedResponse(cachedData, new Headers({ "Content-Type": "application/json" }), "ENHANCED_SEARCH_CACHE");
    }

    const keywords = query.split(/\s+/).map((k) => k.trim()).filter(Boolean);
    const narrowableParent = findNarrowableParentCache(query, searchTagId);
    if (narrowableParent) {
      const parentResults = narrowableParent.data.results || [];
      const filtered: any[] = [];
      for (const item of parentResults) {
        const fullSnippet = `${item.before || ""} ${item.match || ""} ${item.after || ""}`.toLowerCase();
        const sid = item.session?.id;
        // Prefix narrowing must never resurrect results whose session identity is gone from the current catalogue.
        if (sid && deps.knownSessionsMap.size > 0 && !deps.knownSessionsMap.has(sid)) continue;
        const sess = sid ? deps.knownSessionsMap.get(sid) : null;
        const sessMeta = `${sess?.name || ""} ${sess?.firstMessage || ""} ${sess?.id || ""}`.toLowerCase();
        const combined = `${fullSnippet} ${sessMeta}`;
        if (keywords.every((kw) => combined.includes(kw.toLowerCase()))) {
          filtered.push(sess ? { ...item, session: sess } : item);
        }
      }
      if (filtered.length > 0) {
        const narrowedJson = {
          results: filtered,
          truncated: true,
          coverage: addSearchCoverageReason(narrowableParent.data, "history_or_source_incomplete"),
        };
        if (cacheGeneration === sessionSearchCacheGeneration) setToSearchCache(cacheKey, narrowedJson);
        deps.scheduleSearchResultsHighlight();
        return deps.createCachedResponse(narrowedJson, new Headers({ "Content-Type": "application/json" }), "ENHANCED_SEARCH_NARROWED");
      }
    }

    if (activeSearchAbortController) {
      try { activeSearchAbortController.abort(); } catch {}
    }
    activeSearchAbortController = new AbortController();
    const currentAbortSignal = activeSearchAbortController.signal;

    if (deps.knownSessionsMap.size === 0) {
      await deps.prewarmSessionSearchIndex();
    }

    let nativeResults: any[] = [];
    let isTruncated = false;
    let searchCoverage: any = null;

    if (keywords.length <= 1) {
      if (init?.signal?.aborted || currentAbortSignal.aborted) {
        return new Response(JSON.stringify({ results: [], truncated: true, coverage: { reasons: ["history_or_source_incomplete"] } }), { status: 200 });
      }
      try {
        const combinedSignal = init?.signal && typeof AbortSignal.any === "function"
          ? AbortSignal.any([init.signal, currentAbortSignal])
          : currentAbortSignal;
        const fetchInit = { ...init, signal: combinedSignal };
        const realResp = await realFetch(input, fetchInit);
        if (!realResp || !realResp.ok) return realResp;
        const rawJson = await realResp.json();
        nativeResults = Array.isArray(rawJson?.results) ? rawJson.results : [];
        isTruncated = isSearchDataIncomplete(rawJson);
        searchCoverage = getSearchCoverage(rawJson);
      } catch {
        if (currentAbortSignal.aborted || init?.signal?.aborted) {
          return new Response(JSON.stringify({ results: [], truncated: true, coverage: { reasons: ["history_or_source_incomplete"] } }), { status: 200 });
        }
        return realFetch(input, init);
      }
    } else {
      if (init?.signal?.aborted || currentAbortSignal.aborted) {
        return new Response(JSON.stringify({ results: [], truncated: true, coverage: { reasons: ["history_or_source_incomplete"] } }), { status: 200 });
      }
      const primaryKeyword = keywords.reduce((a, b) => (b.length > a.length ? b : a), keywords[0]);
      const secondaryKeywords = keywords.filter((k) => k !== primaryKeyword);
      try {
        const subUrl = new URL(requestUrl, href);
        subUrl.searchParams.set("q", primaryKeyword);
        const combinedSignal = init?.signal && typeof AbortSignal.any === "function"
          ? AbortSignal.any([init.signal, currentAbortSignal])
          : currentAbortSignal;
        const fetchInit = { ...init, signal: combinedSignal };
        const realResp = await realFetch(subUrl.toString(), fetchInit);
        if (realResp && realResp.ok) {
          const rawJson = await realResp.json();
          const primaryList = Array.isArray(rawJson?.results) ? rawJson.results : [];
          if (isSearchDataIncomplete(rawJson)) isTruncated = true;
          searchCoverage = getSearchCoverage(rawJson);
          for (const item of primaryList) {
            const fullSnippet = `${item.before || ""} ${item.match || ""} ${item.after || ""}`.toLowerCase();
            const sid = item.session?.id;
            const sess = sid ? deps.knownSessionsMap.get(sid) : null;
            const sessMeta = `${sess?.name || ""} ${sess?.firstMessage || ""} ${sess?.id || ""}`.toLowerCase();
            const combined = `${fullSnippet} ${sessMeta}`;
            if (secondaryKeywords.every((sk) => combined.includes(sk.toLowerCase()))) {
              nativeResults.push(item);
            }
          }
        } else {
          isTruncated = true;
          searchCoverage = { reasons: ["history_or_source_incomplete"] };
        }
      } catch {
        if (currentAbortSignal.aborted || init?.signal?.aborted) {
          return new Response(JSON.stringify({ results: [], truncated: true, coverage: { reasons: ["history_or_source_incomplete"] } }), { status: 200 });
        }
        nativeResults = [];
        isTruncated = true;
        searchCoverage = { reasons: ["history_or_source_incomplete"] };
      }
    }

    if (keywords.length > 1) {
      isTruncated = true;
      searchCoverage = addSearchCoverageReason(
        searchCoverage ? { coverage: searchCoverage, truncated: isTruncated } : null,
        "history_or_source_incomplete",
      );
    }

    const seenSessionIds = new Set(nativeResults.map((r) => r.session?.id).filter(Boolean));
    const titleMatches: any[] = [];

    for (const [id, s] of deps.knownSessionsMap.entries()) {
      if (seenSessionIds.has(id)) continue;
      const name = (s.name || "").trim();
      const firstMsg = (s.firstMessage || "").trim();
      const idStr = (s.id || "").trim();
      const fullText = `${name} ${firstMsg} ${idStr}`.toLowerCase();
      if (!keywords.every((kw) => fullText.includes(kw.toLowerCase()))) continue;

      const primaryKw = keywords[0].toLowerCase();
      let matchText = name;
      let matchIdx = name.toLowerCase().indexOf(primaryKw);
      if (matchIdx === -1 && firstMsg.toLowerCase().includes(primaryKw)) {
        matchText = firstMsg;
        matchIdx = firstMsg.toLowerCase().indexOf(primaryKw);
      } else if (matchIdx === -1 && idStr.toLowerCase().includes(primaryKw)) {
        matchText = idStr;
        matchIdx = idStr.toLowerCase().indexOf(primaryKw);
      }
      if (matchIdx === -1) {
        matchText = name || firstMsg || idStr;
        matchIdx = 0;
      }

      const before = matchText.slice(Math.max(0, matchIdx - 40), matchIdx);
      const match = matchText.slice(matchIdx, matchIdx + keywords[0].length);
      const after = matchText.slice(matchIdx + keywords[0].length, matchIdx + keywords[0].length + 40);
      titleMatches.push({
        session: s,
        before: (matchIdx > 40 ? "..." : "") + before,
        match,
        after: after + (matchIdx + keywords[0].length + 40 < matchText.length ? "..." : ""),
        isTitleMatch: true,
      });
      seenSessionIds.add(id);
    }

    let mergedResults = [...titleMatches, ...nativeResults];
    if (tagMappings) {
      mergedResults = mergedResults.filter((r) => {
        const sid = r.session?.id;
        return sid && Array.isArray(tagMappings[sid]) && tagMappings[sid].includes(searchTagId);
      });
    }

    const mergedJson = {
      results: mergedResults,
      truncated: isTruncated,
      ...(searchCoverage ? { coverage: searchCoverage } : {}),
    };
    if (cacheGeneration === sessionSearchCacheGeneration) setToSearchCache(cacheKey, mergedJson);
    deps.scheduleSearchResultsHighlight();
    return deps.createCachedResponse(mergedJson, new Headers({ "Content-Type": "application/json" }), "ENHANCED_SEARCH");
  }

  return {
    getSearchCacheKey,
    getFromSearchCache,
    setToSearchCache,
    invalidateSearchCache,
    findNarrowableParentCache,
    handleEnhancedSessionSearch,
    keys: () => [...SESSION_SEARCH_CACHE.keys()],
  };
}

export function renderSearchHighlight(rawText: unknown, regex: RegExp, escapeHtml: (t: unknown) => string): string {
  const text = String(rawText ?? "");
  if (!text) return "";
  const flags = regex.flags.includes("g") ? regex.flags : `${regex.flags}g`;
  const matcher = new RegExp(regex.source, flags);
  let out = "";
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = matcher.exec(text)) !== null) {
    if (match[0].length === 0) {
      matcher.lastIndex += 1;
      continue;
    }
    if (match.index > lastIndex) {
      out += escapeHtml(text.slice(lastIndex, match.index));
    }
    out += `<mark class="pi-enh-search-highlight">${escapeHtml(match[0])}</mark>`;
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) {
    out += escapeHtml(text.slice(lastIndex));
  }
  return out;
}

export function searchHighlightMatches(element: any, expectedHtml: string): boolean {
  if (!element) return false;
  if (!element.querySelector?.(".is-focused-mark")) {
    return element.innerHTML === expectedHtml;
  }
  const clone = element.cloneNode(true);
  for (const mark of clone.querySelectorAll(".is-focused-mark")) {
    mark.classList.remove("is-focused-mark");
  }
  return clone.innerHTML === expectedHtml;
}

export function filterSearchResultsByTag(
  deps: Pick<SearchUiDeps, "isPluginEnabled" | "getActiveSessionFilterTagId" | "readSessionTagMappings"> & { doc?: any },
): void {
  const doc = deps.doc ?? (typeof document !== "undefined" ? document : null);
  if (!doc) return;
  const resultButtons = doc.querySelectorAll("button[data-search-session-id]");
  if (resultButtons.length === 0) return;

  const mappings = deps.readSessionTagMappings();
  const activeTagId = deps.getActiveSessionFilterTagId();
  for (const btn of resultButtons) {
    if (btn.hasAttribute("data-pi-native-search-result")) continue;
    const sid = btn.getAttribute("data-search-session-id");
    if (!sid) continue;
    let shouldShow = true;
    if (deps.isPluginEnabled("session-tags") && activeTagId && activeTagId !== "all") {
      const tagIds = mappings[sid];
      shouldShow = Array.isArray(tagIds) && tagIds.includes(activeTagId);
    }
    btn.style.display = shouldShow ? "" : "none";
  }
}

export function navigateCardSnippets(card: any, direction = 1): void {
  if (!card) return;
  const marks = Array.from(card.querySelectorAll("mark.pi-enh-search-highlight")) as any[];
  if (marks.length <= 1) return;

  let curIdx = marks.findIndex((m) => m.classList.contains("is-focused-mark"));
  if (curIdx === -1) curIdx = 0;
  marks[curIdx]?.classList.remove("is-focused-mark");

  const nextIdx = (curIdx + direction + marks.length) % marks.length;
  const targetMark = marks[nextIdx];
  if (targetMark) {
    targetMark.classList.add("is-focused-mark");
    targetMark.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
  const counter = card.querySelector(".pi-enh-snip-counter");
  if (counter) {
    counter.textContent = `${nextIdx + 1}/${marks.length}`;
  }
}

export function handleSearchSnippetKeydown(
  e: any,
  deps: { getActiveFocusedCard: () => any; navigateCardSnippets: (card: any, dir: number) => void },
): void {
  const target = e.target;
  if (target?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]')) return;
  if (target?.closest?.("[data-pi-native-search-row]")) return;
  const card = target?.closest?.("[data-search-session-id]") || deps.getActiveFocusedCard();
  if (!card) return;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    const marks = card.querySelectorAll("mark.pi-enh-search-highlight");
    if (marks.length <= 1) return;
    e.preventDefault();
    e.stopPropagation();
    deps.navigateCardSnippets(card, e.key === "ArrowDown" ? 1 : -1);
  }
}

export function highlightSearchResultsKeywords(
  deps: Pick<SearchUiDeps, "escapeHtml" | "getSessionSearchInput"> & { setActiveFocusedCard: (card: any) => void },
): void {
  const searchInput = deps.getSessionSearchInput();
  const rawQuery = (searchInput?.value || "").trim();
  const keywords = rawQuery.split(/\s+/).map((k: string) => k.trim()).filter(Boolean);
  if (keywords.length === 0) return;

  const resultCards = document.querySelectorAll("button[data-search-session-id]");
  if (resultCards.length === 0) return;

  const regexPattern = keywords.map((k: string) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const regex = new RegExp(`(${regexPattern})`, "gi");

  for (const card of resultCards as any) {
    if (card.hasAttribute("data-pi-native-search-result")) continue;
    const titleSpan = card.querySelector("span.truncate") || card.firstElementChild;
    if (titleSpan && titleSpan.tagName === "SPAN" && !titleSpan.hasAttribute("data-pi-native-search-title")) {
      const rawTitle = titleSpan.getAttribute("data-pi-enh-raw-title") || titleSpan.textContent;
      if (!titleSpan.hasAttribute("data-pi-enh-raw-title")) {
        titleSpan.setAttribute("data-pi-enh-raw-title", rawTitle);
      }
      regex.lastIndex = 0;
      if (regex.test(rawTitle)) {
        const nextTitleHtml = renderSearchHighlight(rawTitle, regex, deps.escapeHtml);
        if (!searchHighlightMatches(titleSpan, nextTitleHtml)) {
          titleSpan.innerHTML = nextTitleHtml;
        }
      }
    }

    const snippetSpan = card.querySelector("span.wrap-anywhere") || card.lastElementChild;
    if (snippetSpan && snippetSpan.tagName === "SPAN") {
      const rawSnippet = snippetSpan.getAttribute("data-pi-enh-raw-snippet") || snippetSpan.textContent;
      if (!snippetSpan.hasAttribute("data-pi-enh-raw-snippet")) {
        snippetSpan.setAttribute("data-pi-enh-raw-snippet", rawSnippet);
      }
      regex.lastIndex = 0;
      if (regex.test(rawSnippet)) {
        const nextSnippetHtml = renderSearchHighlight(rawSnippet, regex, deps.escapeHtml);
        if (!searchHighlightMatches(snippetSpan, nextSnippetHtml)) {
          snippetSpan.innerHTML = nextSnippetHtml;
        }
      }
    }

    const marks = card.querySelectorAll("mark.pi-enh-search-highlight");
    let nav = card.querySelector(".pi-enh-search-snippet-nav");
    if (marks.length > 1) {
      if (!nav) {
        nav = document.createElement("span");
        nav.className = "pi-enh-search-snippet-nav";
        nav.setAttribute("title", "使用键盘 ↑/↓ 键或点击切换定位匹配片段");
        nav.innerHTML = `
            <button type="button" class="pi-enh-snip-btn" data-snip-action="prev" title="上一处 (↑)">▲</button>
            <span class="pi-enh-snip-counter">1/${marks.length}</span>
            <button type="button" class="pi-enh-snip-btn" data-snip-action="next" title="下一处 (↓)">▼</button>
          `;
        const headerRow = card.querySelector("span.mt-1.flex") || card.children[1] || card.firstElementChild;
        if (headerRow) headerRow.appendChild(nav);
        else card.appendChild(nav);
      } else {
        const counter = nav.querySelector(".pi-enh-snip-counter");
        if (counter && !counter.textContent.endsWith(`/${marks.length}`)) {
          counter.textContent = `1/${marks.length}`;
        }
      }
      if (!card.__piEnhNavBound) {
        card.__piEnhNavBound = true;
        card.addEventListener("mouseenter", () => { deps.setActiveFocusedCard(card); });
        card.addEventListener("mouseleave", () => {
          deps.setActiveFocusedCard(null);
          card.querySelectorAll("mark.is-focused-mark").forEach((m: any) => m.classList.remove("is-focused-mark"));
        });
        card.addEventListener("click", (e: any) => {
          const btn = e.target.closest(".pi-enh-snip-btn");
          if (!btn) return;
          e.preventDefault();
          e.stopPropagation();
          const action = btn.getAttribute("data-snip-action");
          navigateCardSnippets(card, action === "prev" ? -1 : 1);
        });
      }
    } else if (nav) {
      nav.remove();
    }
  }
}

export function syncSessionSearchTagFilterBar(deps: SearchUiDeps & { doc?: any }): void {
  const doc = deps.doc ?? (typeof document !== "undefined" ? document : null);
  if (!doc) return;
  const nativeHost = doc.querySelector("[data-pi-native-tag-filter-host]");
  if (nativeHost) {
    for (const bar of doc.querySelectorAll(".pi-enh-session-tag-filter-bar")) {
      if (!nativeHost.contains(bar)) bar.remove();
    }
    return;
  }
  if (!deps.isPluginEnabled("session-tags")) {
    doc.querySelector(".pi-enh-session-tag-filter-bar")?.remove();
    return;
  }

  const allTags = deps.readSessionTagsDefinitions();
  if (allTags.length === 0) {
    doc.querySelector(".pi-enh-session-tag-filter-bar")?.remove();
    return;
  }

  const input = deps.getSessionSearchInput();
  const isSearchOpen = Boolean(input && input.isConnected && input.offsetParent !== null);
  const activeTagId = deps.getActiveSessionFilterTagId();
  const isFiltered = Boolean(activeTagId && activeTagId !== "all");
  if (!isSearchOpen && !isFiltered) {
    doc.querySelector(".pi-enh-session-tag-filter-bar")?.remove();
    return;
  }

  let anchor: any = null;
  if (isSearchOpen) {
    anchor = input;
  } else {
    const sidebar = doc.querySelector(".sidebar-container") || doc.querySelector("aside");
    if (sidebar) {
      const projectBtn = sidebar.querySelector("button[title*='选择项目'], button[aria-label*='选择项目'], button:has([title*='/'])");
      anchor = projectBtn?.parentElement
        ? projectBtn.parentElement
        : (sidebar.firstElementChild?.firstElementChild || sidebar.firstElementChild);
    }
  }
  if (!anchor) return;

  let filterBar = doc.querySelector(".pi-enh-session-tag-filter-bar");
  if (!filterBar) {
    filterBar = doc.createElement("div");
    filterBar.className = "pi-enh-session-tag-filter-bar";
  }
  if (filterBar.previousElementSibling !== anchor) {
    anchor.after(filterBar);
  }

  const pillsHtml = [
    `<button type="button" class="pi-enh-tag-filter-pill${activeTagId === "all" ? " is-active" : ""}" data-tag-filter-id="all">全部</button>`,
    ...allTags.map((tag) => {
      const isActive = activeTagId === tag.id;
      const palette = deps.getTagPaletteItem(tag.color);
      return `<button type="button" class="pi-enh-tag-filter-pill${isActive ? " is-active" : ""}" data-tag-filter-id="${tag.id}" style="--pi-tag-accent:${tag.color};--filter-pill-bg:${palette.bg};--filter-pill-border:${palette.border};--filter-pill-color:${palette.color};">
          <span class="pi-enh-tag-dot" aria-hidden="true"></span>
          <span>${deps.escapeHtml(tag.name)}</span>
        </button>`;
    }),
  ].join("");

  if (filterBar.innerHTML !== pillsHtml) {
    filterBar.innerHTML = pillsHtml;
  }

  if (!filterBar.__piEnhBound) {
    filterBar.__piEnhBound = true;
    filterBar.addEventListener("click", (e: any) => {
      const btn = e.target.closest("[data-tag-filter-id]");
      if (!btn) return;
      deps.setSearchTagFilter(btn.getAttribute("data-tag-filter-id"));
      syncSessionSearchTagFilterBar(deps);
      filterSearchResultsByTag(deps);
      const searchInp = deps.getSessionSearchInput();
      if (searchInp && searchInp.isConnected && searchInp.value.trim()) {
        searchInp.dispatchEvent(new Event("input", { bubbles: true }));
      } else {
        deps.requestSessionListRefresh(false, true);
      }
    });
  }
}

export function initSearchInputObserver(
  deps: Pick<SearchUiDeps, "isDisposed" | "isMutatingInternally" | "activeCleanups"> & {
    doc?: any;
    MutationObserverCtor?: any;
    syncBar: () => void;
  },
): void {
  const doc = deps.doc ?? (typeof document !== "undefined" ? document : null);
  const MutationObs = deps.MutationObserverCtor ?? (typeof MutationObserver !== "undefined" ? MutationObserver : null);
  if (!doc || !MutationObs || doc.querySelector("[data-pi-native-tag-filter-host]")) return;

  let searchInputObserver: any = null;
  let searchInputObservedTarget: any = null;
  let searchInputSyncFrameId: number | null = null;
  const cancelPendingFrame = () => {
    if (searchInputSyncFrameId !== null && typeof cancelAnimationFrame === "function") {
      try { cancelAnimationFrame(searchInputSyncFrameId); } catch {}
    }
    searchInputSyncFrameId = null;
  };
  const observer = new MutationObs((mutations: any[]) => {
    if (doc.querySelector("[data-pi-native-tag-filter-host]")) {
      cancelPendingFrame();
      observer.disconnect();
      searchInputObserver = null;
      return;
    }
    if (deps.isMutatingInternally()) return;
    if (searchInputObservedTarget === doc.body || searchInputObservedTarget === doc.documentElement) {
      const sidebar = doc.querySelector(".sidebar-container");
      if (sidebar && sidebar !== searchInputObservedTarget) {
        try {
          observer.disconnect();
          observer.observe(sidebar, { childList: true, subtree: true });
          searchInputObservedTarget = sidebar;
        } catch {}
      }
    }
    let hasElementChange = false;
    for (let i = 0; i < (mutations ? mutations.length : 0); i += 1) {
      const m = mutations[i];
      if (m.type !== "childList") continue;
      if ((m.addedNodes && m.addedNodes.length > 0) || (m.removedNodes && m.removedNodes.length > 0)) {
        for (let j = 0; j < (m.addedNodes ? m.addedNodes.length : 0); j += 1) {
          if (m.addedNodes[j].nodeType === 1) { hasElementChange = true; break; }
        }
        if (!hasElementChange) {
          for (let j = 0; j < (m.removedNodes ? m.removedNodes.length : 0); j += 1) {
            if (m.removedNodes[j].nodeType === 1) { hasElementChange = true; break; }
          }
        }
      }
      if (hasElementChange) break;
    }
    if (!hasElementChange) return;

    const run = () => {
      searchInputSyncFrameId = null;
      if (deps.isDisposed()) return;
      deps.syncBar();
      if (doc.querySelector("[data-pi-native-tag-filter-host]")) {
        cancelPendingFrame();
        observer.disconnect();
        searchInputObserver = null;
        searchInputObservedTarget = null;
      }
    };
    if (typeof requestAnimationFrame === "function") {
      if (searchInputSyncFrameId === null) {
        searchInputSyncFrameId = requestAnimationFrame(run);
      }
    } else {
      run();
    }
  });

  try {
    const target = doc.querySelector(".sidebar-container") || doc.body;
    searchInputObservedTarget = target;
    observer.observe(target, { childList: true, subtree: true });
    searchInputObserver = observer;
    deps.activeCleanups.push(() => {
      cancelPendingFrame();
      searchInputObserver?.disconnect();
      searchInputObserver = null;
      searchInputObservedTarget = null;
    });
  } catch {}
}

export interface NativeSessionSearchEngineApi {
  createSearchCacheHandlers: typeof createSearchCacheHandlers;
  renderSearchHighlight: typeof renderSearchHighlight;
  searchHighlightMatches: typeof searchHighlightMatches;
  filterSearchResultsByTag: typeof filterSearchResultsByTag;
  navigateCardSnippets: typeof navigateCardSnippets;
  handleSearchSnippetKeydown: typeof handleSearchSnippetKeydown;
  highlightSearchResultsKeywords: typeof highlightSearchResultsKeywords;
  syncSessionSearchTagFilterBar: typeof syncSessionSearchTagFilterBar;
  initSearchInputObserver: typeof initSearchInputObserver;
}

export function createNativeSessionSearchEngine(): NativeSessionSearchEngineApi {
  return {
    createSearchCacheHandlers,
    renderSearchHighlight,
    searchHighlightMatches,
    filterSearchResultsByTag,
    navigateCardSnippets,
    handleSearchSnippetKeydown,
    highlightSearchResultsKeywords,
    syncSessionSearchTagFilterBar,
    initSearchInputObserver,
  };
}

export function installNativeSessionSearchEngine(): NativeSessionSearchEngineApi | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as { __PI_ENH_SESSION_SEARCH_ENGINE__?: NativeSessionSearchEngineApi };
  if (win.__PI_ENH_SESSION_SEARCH_ENGINE__) return win.__PI_ENH_SESSION_SEARCH_ENGINE__;
  const api = createNativeSessionSearchEngine();
  win.__PI_ENH_SESSION_SEARCH_ENGINE__ = api;
  window.dispatchEvent(new Event("pi-enh-session-search-ready"));
  return api;
}
