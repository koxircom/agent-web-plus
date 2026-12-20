import type { AgentMessage } from "./types";

export interface SessionFindMatch {
  key: string;
  entryId: string;
  messageIndex: number | null;
  occurrenceInEntry: number;
  loaded: boolean;
}

/** Extract searchable plain text from a transcript message (omits binary image data). */
export function extractSearchableMessageText(message: AgentMessage): string {
  const rec = message as unknown as {
    content?: unknown;
    summary?: unknown;
    command?: unknown;
    output?: unknown;
    text?: unknown;
  };
  const parts: string[] = [];
  if (typeof rec.content === "string") {
    parts.push(rec.content);
  } else if (Array.isArray(rec.content)) {
    for (const block of rec.content) {
      if (block && typeof block === "object") {
        const b = block as { type?: unknown; text?: unknown; thinking?: unknown };
        if (b.type === "text" && typeof b.text === "string") parts.push(b.text);
        else if (b.type === "thinking" && typeof b.thinking === "string") parts.push(b.thinking);
      }
    }
  }
  if (typeof rec.summary === "string") parts.push(rec.summary);
  if (typeof rec.command === "string") parts.push(rec.command);
  if (typeof rec.output === "string") parts.push(rec.output);
  if (typeof rec.text === "string") parts.push(rec.text);
  return parts.join("\n");
}

/** Literal case-insensitive scan across all loaded messages in chronological order. */
export function findInLoadedMessages(
  messages: readonly AgentMessage[],
  entryIds: readonly (string | undefined)[],
  query: string,
): SessionFindMatch[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const matches: SessionFindMatch[] = [];
  for (let i = 0; i < messages.length; i += 1) {
    const entryId = entryIds[i];
    if (!entryId) continue;
    const text = extractSearchableMessageText(messages[i]).toLowerCase();
    if (!text) continue;
    let from = 0;
    let occ = 0;
    while (true) {
      const idx = text.indexOf(needle, from);
      if (idx === -1) break;
      matches.push({
        key: `${entryId}#${occ}`,
        entryId,
        messageIndex: i,
        occurrenceInEntry: occ,
        loaded: true,
      });
      occ += 1;
      from = idx + needle.length;
    }
  }
  return matches;
}

/** Prepend remote unloaded-history hits (deduped by entryId) before loaded matches. */
export function mergeRemoteSessionFindMatches(
  localMatches: SessionFindMatch[],
  remoteResults: readonly { entryId?: string }[],
  loadedEntryIdSet: ReadonlySet<string>,
): SessionFindMatch[] {
  if (!remoteResults.length) return localMatches;
  const seenRemote = new Set<string>();
  const remotePrefix: SessionFindMatch[] = [];
  for (const row of remoteResults) {
    const id = typeof row.entryId === "string" ? row.entryId : "";
    if (!id || loadedEntryIdSet.has(id) || seenRemote.has(id)) continue;
    seenRemote.add(id);
    remotePrefix.push({
      key: `remote:${id}`,
      entryId: id,
      messageIndex: null,
      occurrenceInEntry: 0,
      loaded: false,
    });
  }
  return remotePrefix.length > 0 ? [...remotePrefix, ...localMatches] : localMatches;
}

const FIND_HIGHLIGHT_ALL = "awp-find-match";
const FIND_HIGHLIGHT_ACTIVE = "awp-find-active";

function getCssHighlights(): {
  clear: (name: string) => void;
  set: (name: string, ranges: Range[]) => void;
} | null {
  if (typeof CSS === "undefined") return null;
  const cssWithHighlights = CSS as unknown as {
    highlights?: Map<string, unknown>;
  };
  const HighlightCtor = (globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;
  const map = cssWithHighlights.highlights;
  if (!map || typeof HighlightCtor !== "function") return null;
  return {
    clear: (name) => { map.delete(name); },
    set: (name, ranges) => {
      if (ranges.length === 0) map.delete(name);
      else map.set(name, new HighlightCtor(...ranges));
    },
  };
}

export function clearSessionFindHighlights(scrollContainer?: HTMLElement | null): void {
  const highlights = getCssHighlights();
  if (highlights) {
    highlights.clear(FIND_HIGHLIGHT_ALL);
    highlights.clear(FIND_HIGHLIGHT_ACTIVE);
  }
  if (scrollContainer) {
    scrollContainer.querySelectorAll<HTMLElement>('[data-find-active="true"]').forEach((el) => {
      el.removeAttribute("data-find-active");
    });
  }
}

/** Apply non-destructive CSS Custom Highlights across rendered transcript text and scroll active match into view. */
export function applySessionFindHighlights(
  scrollContainer: HTMLElement | null,
  query: string,
  activeEntryId: string | null,
  activeOccurrenceInEntry: number,
  options?: { scrollIntoView?: boolean },
): { matchedInDom: boolean } {
  clearSessionFindHighlights(scrollContainer);
  const needle = query.trim().toLowerCase();
  if (!scrollContainer || !needle) return { matchedInDom: false };

  const column = scrollContainer.querySelector<HTMLElement>("[data-pi-native-message-column]") ?? scrollContainer;
  const activeEntryEl = activeEntryId
    ? scrollContainer.querySelector<HTMLElement>(`[data-entry-id="${CSS.escape(activeEntryId)}"]`)
    : null;
  if (activeEntryEl) {
    activeEntryEl.setAttribute("data-find-active", "true");
  }

  const allRanges: Range[] = [];
  const activeEntryRanges: Range[] = [];
  const walker = document.createTreeWalker(column, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (parent.closest('button, svg, [aria-hidden="true"], [data-virtual-placeholder]')) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  let current = walker.nextNode();
  while (current) {
    const textNode = current as Text;
    const raw = textNode.nodeValue ?? "";
    const lower = raw.toLowerCase();
    let from = 0;
    const inActiveEntry = Boolean(activeEntryEl && activeEntryEl.contains(textNode));
    while (true) {
      const idx = lower.indexOf(needle, from);
      if (idx === -1) break;
      try {
        const range = document.createRange();
        range.setStart(textNode, idx);
        range.setEnd(textNode, idx + needle.length);
        allRanges.push(range);
        if (inActiveEntry) activeEntryRanges.push(range);
      } catch {}
      from = idx + needle.length;
    }
    current = walker.nextNode();
  }

  const activeRange = activeEntryRanges.length > 0
    ? activeEntryRanges[Math.min(Math.max(0, activeOccurrenceInEntry), activeEntryRanges.length - 1)]
    : null;

  const highlights = getCssHighlights();
  if (highlights) {
    highlights.set(FIND_HIGHLIGHT_ALL, allRanges);
    if (activeRange) highlights.set(FIND_HIGHLIGHT_ACTIVE, [activeRange]);
  }

  if (options?.scrollIntoView !== false) {
    if (activeRange) {
      const rect = activeRange.getBoundingClientRect();
      const containerRect = scrollContainer.getBoundingClientRect();
      const topDelta = rect.top - containerRect.top - (containerRect.height / 2) + (rect.height / 2);
      scrollContainer.scrollTo({ top: Math.max(0, scrollContainer.scrollTop + topDelta), behavior: "smooth" });
    } else if (activeEntryEl) {
      activeEntryEl.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }

  return { matchedInDom: Boolean(activeRange || activeEntryEl) };
}
