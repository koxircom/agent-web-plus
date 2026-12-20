"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { useEnhancementPreference } from "./useEnhancementPreference";
import {
  getSearchTagFilterState,
  getSessionModelMetadata,
  getSessionOdooAddonsNative,
  getSessionTagsForRow,
  getSidebarDecorationsRevision,
  initSidebarDecorations,
  requestSessionModelMetadata,
  subscribeSidebarDecorations,
  SESSION_TAG_FILTER_EVENT,
  type EnhancementSessionOdooAddon,
  type EnhancementSessionTag,
  type SearchTagFilterState,
  type SessionModelMetadata,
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

export function useSessionModelMetadata(sessionId: string): {
  enabled: boolean;
  metadata: SessionModelMetadata | null;
} {
  const enabled = useEnhancementPreference("session-model-label");
  const [entry, setEntry] = useState<{ id: string; metadata: SessionModelMetadata | null } | null>(null);

  useEffect(() => {
    if (!enabled || !sessionId) return;
    let active = true;
    const sync = (event?: Event) => {
      const changedId = (event as CustomEvent<{ sessionId?: string }> | undefined)?.detail?.sessionId;
      if (changedId && changedId !== sessionId) return;
      if (active) {
        setEntry({ id: sessionId, metadata: getSessionModelMetadata(sessionId) });
      }
      requestSessionModelMetadata(sessionId);
    };
    window.addEventListener("pi:session-model-metadata-change", sync);
    window.addEventListener("storage", sync);
    sync();
    return () => {
      active = false;
      window.removeEventListener("pi:session-model-metadata-change", sync);
      window.removeEventListener("storage", sync);
    };
  }, [enabled, sessionId]);

  return {
    enabled,
    metadata: enabled && entry?.id === sessionId ? entry.metadata : null,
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
