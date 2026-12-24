"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import {
  getSearchTagFilterState,
  getSessionOdooAddonsNative,
  getSessionTagsForRow,
  getSidebarDecorationsRevision,
  initSidebarDecorations,
  subscribeSidebarDecorations,
  SESSION_TAG_FILTER_EVENT,
  type EnhancementSessionOdooAddon,
  type EnhancementSessionTag,
  type SearchTagFilterState,
} from "@/lib/sidebar-decorations-store";
import type { BootstrapPinArchiveState } from "@/lib/sidebar-bootstrap";

export function useSidebarDecorations(options?: {
  initialDecorations?: unknown;
  initialPinArchive?: BootstrapPinArchiveState;
}) {
  const revision = useSyncExternalStore(
    subscribeSidebarDecorations,
    getSidebarDecorationsRevision,
    () => 0,
  );

  useEffect(() => {
    initSidebarDecorations(options);
  }, []);

  return {
    revision,
    getSessionTags: (
      sessionId: string,
      initial?: { sessionTagsDefinitions: EnhancementSessionTag[]; sessionTagMappings: Record<string, unknown> } | null,
    ) => getSessionTagsForRow(sessionId, initial ?? (options?.initialDecorations as { sessionTagsDefinitions: EnhancementSessionTag[]; sessionTagMappings: Record<string, unknown> } | null | undefined)),
    getSessionOdooAddons: (sessionId: string): EnhancementSessionOdooAddon[] =>
      getSessionOdooAddonsNative(sessionId),
  };
}

function sameSearchTagFilterState(left: SearchTagFilterState, right: SearchTagFilterState): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

const EMPTY_SEARCH_TAG_FILTER: SearchTagFilterState = {
  enabled: false,
  activeTagId: "all",
  tags: [],
  mappings: {},
};

export function useSearchTagFilterState(): SearchTagFilterState {
  const [filterState, setFilterState] = useState<SearchTagFilterState>(EMPTY_SEARCH_TAG_FILTER);
  const revision = useSyncExternalStore(
    subscribeSidebarDecorations,
    getSidebarDecorationsRevision,
    () => 0,
  );

  useEffect(() => {
    initSidebarDecorations();
    const sync = () => {
      const next = getSearchTagFilterState();
      setFilterState((current) => (sameSearchTagFilterState(current, next) ? current : next));
    };
    window.addEventListener(SESSION_TAG_FILTER_EVENT, sync);
    sync();
    return () => window.removeEventListener(SESSION_TAG_FILTER_EVENT, sync);
  }, [revision]);

  return filterState;
}
