"use client";

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type Dispatch, type MutableRefObject, type RefObject, type SetStateAction } from "react";
import { isEnhancementPluginEnabled } from "@/lib/enhancement-chat-bridge";
import type { SessionInfo } from "@/lib/types";
import type { SessionReferenceTarget } from "@/lib/session-reference-target";
import { extractHashQuery, filterSessionEntries, HASH_RESULT_LIMIT, type HashQueryMatch } from "@/lib/session-fuzzy";
import { buildEntriesFromFiles, buildAtInsertText, extractAtQuery, filterFileEntries, type AtQueryMatch, type FileIndexEntry } from "@/lib/file-fuzzy";
import { buildAtMentionSkillItems, extractAtMentionMatch as extractPluginAtMentionMatch, filterAtMentionItems, replaceAtMentionText, type AtMentionItem, type AtMentionMatch } from "@/lib/at-mention-plugins";
import { focusEditable } from "@/hooks/useIsMobile";
import type { SlashCommandInfo } from "@/hooks/useAgentSession";
import {
  type ArgumentCompletionItem,
  type SlashCommandPaletteItem,
  applySlashCommandToValue,
  argumentCompletionSnapshotKey,
  argumentCompletionIsSuppressed,
  getArgumentCompletionTarget,
  ownsArgumentCompletionRequest,
  replaceArgumentCompletion,
  resizeChatInputTextarea,
  subscribeUpwardMenuMaxHeight,
} from "./chat-input-helpers";

export interface UseChatInputCompletionsContext {
  atPluginEnabled: boolean;
  setAtPluginEnabled: Dispatch<SetStateAction<boolean>>;
  atQuery: AtQueryMatch | null;
  setAtQuery: Dispatch<SetStateAction<AtQueryMatch | null>>;
  atPluginMatch: AtMentionMatch | null;
  setAtPluginMatch: Dispatch<SetStateAction<AtMentionMatch | null>>;
  atPluginMenuOpen: boolean;
  setAtPluginMenuOpen: Dispatch<SetStateAction<boolean>>;
  atPluginActiveIndex: number;
  setAtPluginActiveIndex: Dispatch<SetStateAction<number>>;
  atPluginSkillState: { identity: string; items: AtMentionItem[]; loading: boolean } | null;
  setAtPluginSkillState: Dispatch<SetStateAction<{ identity: string; items: AtMentionItem[]; loading: boolean } | null>>;
  atPluginMenuRef: RefObject<HTMLDivElement | null>;
  atPluginItemRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  cwd?: string | null;
  compact?: boolean;
  isCodexEngine: boolean;
  hashQuery: HashQueryMatch | null;
  setHashQuery: Dispatch<SetStateAction<HashQueryMatch | null>>;
  hashSessions: SessionInfo[] | null;
  setHashSessions: Dispatch<SetStateAction<SessionInfo[] | null>>;
  hashMenuOpen: boolean;
  setHashMenuOpen: Dispatch<SetStateAction<boolean>>;
  hashActiveIndex: number;
  setHashActiveIndex: Dispatch<SetStateAction<number>>;
  setHashLoading: Dispatch<SetStateAction<boolean>>;
  hashFetchingRef: MutableRefObject<boolean>;
  hashItemRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  hashMenuRef: RefObject<HTMLDivElement | null>;
  setHashMenuMaxHeight: Dispatch<SetStateAction<number | null>>;
  addSessionReference: (reference: SessionReferenceTarget) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  value: string;
  valueRef: MutableRefObject<string>;
  setValue: Dispatch<SetStateAction<string>>;
  draftKey?: string;
  draftKeyRef: MutableRefObject<string | undefined>;
  currentPromptSessionId?: string | null;
  executionEngine: "pi" | "codex";
  connectionId?: string | null;
  extensionUiOpen: boolean;
  fileIndex: { cwd: string; executionEngine: "pi" | "codex"; entries: FileIndexEntry[]; truncated: boolean } | null;
  setFileIndex: Dispatch<SetStateAction<{ cwd: string; executionEngine: "pi" | "codex"; entries: FileIndexEntry[]; truncated: boolean } | null>>;
  setFileIndexLoading: Dispatch<SetStateAction<boolean>>;
  fileIndexMetaRef: MutableRefObject<{ cwd: string; executionEngine: "pi" | "codex"; fetchedAt: number } | null>;
  atServerResult: { cwd: string; executionEngine: "pi" | "codex"; query: string; matches: FileIndexEntry[] } | null;
  setAtServerResult: Dispatch<SetStateAction<{ cwd: string; executionEngine: "pi" | "codex"; query: string; matches: FileIndexEntry[] } | null>>;
  atMenuOpen: boolean;
  setAtMenuOpen: Dispatch<SetStateAction<boolean>>;
  atActiveIndex: number;
  setAtActiveIndex: Dispatch<SetStateAction<number>>;
  atItemRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  atMenuRef: RefObject<HTMLDivElement | null>;
  setAtMenuMaxHeight: Dispatch<SetStateAction<number | null>>;
  slashMenuOpen: boolean;
  setSlashMenuOpen: Dispatch<SetStateAction<boolean>>;
  slashActiveIndex: number;
  setSlashActiveIndex: Dispatch<SetStateAction<number>>;
  slashItemRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  slashMenuRef: RefObject<HTMLDivElement | null>;
  setSlashMenuMaxHeight: Dispatch<SetStateAction<number | null>>;
  argumentCompletionVisible: boolean;
  argumentCompletionIndex: number;
  setArgumentCompletionIndex: Dispatch<SetStateAction<number>>;
  setArgumentCompletions: Dispatch<SetStateAction<ArgumentCompletionItem[]>>;
  argumentCompletionSnapshotRef: MutableRefObject<string | null>;
  argumentCompletionAbortRef: MutableRefObject<AbortController | null>;
  argumentCompletionRequestSnapshotRef: MutableRefObject<string | null>;
  argumentCompletionSuppressedRef: MutableRefObject<string | null>;
  argumentCompletionRequestRef: MutableRefObject<number>;
  argumentCompletionItemRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  argumentCompletionMenuRef: RefObject<HTMLDivElement | null>;
  setArgumentCompletionMaxHeight: Dispatch<SetStateAction<number | null>>;
  setArgumentCaretRevision: Dispatch<SetStateAction<number>>;
  historyMenuOpen: boolean;
  historyActiveIndex: number;
  inputHistory: readonly string[];
  historyItemRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  onGetArgumentCompletions?: (commandName: string, prefix: string, signal: AbortSignal) => Promise<ArgumentCompletionItem[] | null | undefined>;
  isComposingRef: MutableRefObject<boolean>;
  slashCommands?: SlashCommandInfo[];
  argumentCaretRevision: number;
  setHistoryMenuOpen: Dispatch<SetStateAction<boolean>>;
  setHistoryActiveIndex: Dispatch<SetStateAction<number>>;
}

export function useChatInputCompletions(ctx: UseChatInputCompletionsContext) {
  const updateAtQuery = useCallback((
    text: string,
    cursor: number | null,
    selectionEnd: number | null = cursor,
  ) => {
    if (ctx.atPluginEnabled) {
      ctx.setAtQuery(null);
      ctx.setAtPluginMatch(extractPluginAtMentionMatch(text, cursor, selectionEnd));
      return;
    }
    ctx.setAtPluginMatch(null);
    if (!ctx.cwd) {
      ctx.setAtQuery(null);
      return;
    }
    const pos = cursor ?? text.length;
    ctx.setAtQuery(extractAtQuery(text.slice(0, pos)));
  }, [ctx.atPluginEnabled, ctx.cwd]);
  const updateHashQuery = useCallback((text: string, cursor: number | null) => {
    if (ctx.compact || ctx.isCodexEngine) {
      ctx.setHashQuery(null);
      return;
    }
    const pos = cursor ?? text.length;
    ctx.setHashQuery(extractHashQuery(text.slice(0, pos)));
  }, [ctx.compact, ctx.isCodexEngine]);

  const currentProjectRoot = useMemo(() => {
    if (!ctx.cwd || !ctx.hashSessions) return undefined;
    return ctx.hashSessions.find((s) => s.cwd === ctx.cwd)?.projectRoot ?? undefined;
  }, [ctx.cwd, ctx.hashSessions]);

  const hashMatches = useMemo(() => (
    ctx.hashQuery !== null && ctx.hashSessions
      ? filterSessionEntries(ctx.hashSessions, ctx.hashQuery.query, HASH_RESULT_LIMIT, currentProjectRoot)
      : []
  ), [ctx.hashQuery, ctx.hashSessions, currentProjectRoot]);

  const hashGaveUp = ctx.hashQuery !== null && ctx.hashSessions !== null && hashMatches.length === 0 && /\s/.test(ctx.hashQuery.query);
  const hashTokenKey = ctx.hashQuery === null || hashGaveUp ? null : `${ctx.hashQuery.start}:${ctx.hashQuery.query}`;
  useEffect(() => {
    if (hashTokenKey === null) {
      ctx.setHashMenuOpen(false);
      ctx.setHashActiveIndex(0);
      return;
    }
    ctx.setHashMenuOpen(true);
    ctx.setHashActiveIndex(0);
  }, [hashTokenKey]);

  const hashEngine = ctx.executionEngine || "pi";
  const lastHashEngineRef = useRef(hashEngine);
  useEffect(() => {
    if (lastHashEngineRef.current !== hashEngine) {
      lastHashEngineRef.current = hashEngine;
      ctx.setHashSessions(null);
    }
  }, [hashEngine]);

  useEffect(() => {
    if (!ctx.hashMenuOpen || ctx.hashSessions !== null || ctx.hashFetchingRef.current) return;
    const requestedEngine = hashEngine;
    ctx.hashFetchingRef.current = true;
    ctx.setHashLoading(true);
    fetch(`/api/sessions?engine=${encodeURIComponent(requestedEngine)}`, { cache: "no-store" })
      .then((res) => {
        if (!res.ok) throw new Error(`sessions fetch failed: ${res.status}`);
        return res.json() as Promise<{ sessions?: SessionInfo[] }>;
      })
      .then((data) => {
        if (lastHashEngineRef.current === requestedEngine) {
          ctx.setHashSessions(data.sessions ?? []);
        }
      })
      .catch(() => {})
      .finally(() => {
        ctx.hashFetchingRef.current = false;
        ctx.setHashLoading(false);
      });
  }, [ctx.hashMenuOpen, ctx.hashSessions, hashEngine]);

  const applyHashCompletion = useCallback((session: SessionInfo) => {
    if (!ctx.hashQuery) return;
    const ta = ctx.textareaRef.current;
    const caret = ta?.selectionStart ?? ctx.value.length;
    const next = `${ctx.value.slice(0, ctx.hashQuery.start)}${ctx.value.slice(caret)}`;
    ctx.valueRef.current = next;
    ctx.setValue(next);
    if (ta) {
      ta.value = next;
      ta.setSelectionRange(ctx.hashQuery.start, ctx.hashQuery.start);
    }
    ctx.setHashMenuOpen(false);
    ctx.setHashActiveIndex(0);
    ctx.addSessionReference({
      id: session.id,
      title: session.name || session.firstMessage || session.id,
      cwd: session.cwd,
      modified: session.modified,
    });
  }, [ctx.hashQuery, ctx.addSessionReference, ctx.value]);

  useEffect(() => {
    if (ctx.hashActiveIndex >= hashMatches.length) {
      ctx.setHashActiveIndex(Math.max(0, hashMatches.length - 1));
    }
  }, [hashMatches.length, ctx.hashActiveIndex]);

  useEffect(() => {
    ctx.hashItemRefs.current.length = hashMatches.length;
  }, [hashMatches.length]);

  useEffect(() => {
    if (!ctx.hashMenuOpen || ctx.extensionUiOpen) return;
    ctx.hashItemRefs.current[ctx.hashActiveIndex]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [ctx.hashActiveIndex, ctx.hashMenuOpen, ctx.extensionUiOpen]);

  useLayoutEffect(() => {
    if (!ctx.hashMenuOpen || ctx.hashQuery === null || ctx.extensionUiOpen) {
      ctx.setHashMenuMaxHeight(null);
      return;
    }
    const menu = ctx.hashMenuRef.current;
    if (!menu) return;
    return subscribeUpwardMenuMaxHeight(menu, (nextHeight) => {
      ctx.setHashMenuMaxHeight((current) => current === nextHeight ? current : nextHeight);
    });
  }, [ctx.hashMenuOpen, ctx.hashQuery, ctx.extensionUiOpen]);

  const refreshAtQueryFromTextarea = useCallback((textarea: HTMLTextAreaElement, reopenPluginMenu = false) => {
    updateAtQuery(textarea.value, textarea.selectionStart, textarea.selectionEnd);
    if (reopenPluginMenu && ctx.atPluginEnabled
      && extractPluginAtMentionMatch(textarea.value, textarea.selectionStart, textarea.selectionEnd)) {
      ctx.setAtPluginMenuOpen(true);
    }
  }, [ctx.atPluginEnabled, updateAtQuery]);

  const atPluginContextIdentity = JSON.stringify([
    ctx.currentPromptSessionId ?? null,
    ctx.draftKey ?? null,
    ctx.executionEngine,
    ctx.connectionId ?? null,
  ]);
  const atPluginContextIdentityRef = useRef(atPluginContextIdentity);
  atPluginContextIdentityRef.current = atPluginContextIdentity;
  const atPluginExtraItems = ctx.atPluginSkillState?.identity === atPluginContextIdentity
    ? ctx.atPluginSkillState.items
    : [];
  const atPluginMatches = React.useMemo(
    () => filterAtMentionItems(ctx.atPluginMatch?.query ?? "", atPluginExtraItems),
    [atPluginExtraItems, ctx.atPluginMatch?.query],
  );

  useEffect(() => {
    const syncPreference = () => {
      ctx.setAtPluginEnabled(isEnhancementPluginEnabled("at-mention-plugins"));
    };
    window.addEventListener("pi-native-composer-preferences-change", syncPreference);
    // Let the legacy enhancement retire its DOM menu/style after this native
    // composer has mounted and published its host marker.
    window.dispatchEvent(new Event("pi-native-composer-preferences-change"));
    return () => window.removeEventListener("pi-native-composer-preferences-change", syncPreference);
  }, []);

  useEffect(() => {
    const textarea = ctx.textareaRef.current;
    const text = ctx.valueRef.current;
    const cursor = textarea?.selectionStart ?? text.length;
    const selectionEnd = textarea?.selectionEnd ?? cursor;
    if (ctx.atPluginEnabled) {
      ctx.setAtQuery(null);
      ctx.setAtPluginMatch(extractPluginAtMentionMatch(text, cursor, selectionEnd));
    } else {
      ctx.setAtPluginMatch(null);
      ctx.setAtPluginMenuOpen(false);
      ctx.setAtQuery(ctx.cwd ? extractAtQuery(text.slice(0, cursor)) : null);
    }
  }, [ctx.atPluginEnabled, ctx.cwd]);

  const atPluginTokenKey = ctx.atPluginMatch === null
    ? null
    : `${ctx.atPluginMatch.start}:${ctx.atPluginMatch.query}:${ctx.atPluginMatch.cursor}:${ctx.atPluginMatch.selectionEnd}`;
  useEffect(() => {
    if (!ctx.atPluginEnabled || atPluginTokenKey === null) {
      ctx.setAtPluginMenuOpen(false);
      ctx.setAtPluginActiveIndex(0);
      return;
    }
    ctx.setAtPluginMenuOpen(true);
    ctx.setAtPluginActiveIndex(0);
  }, [ctx.atPluginEnabled, atPluginTokenKey]);

  // Dynamic candidates are the existing Pi skill names returned by
  // get_commands. Codex and sessionless drafts deliberately do not request or
  // synthesize dynamic commands. Aborting plus identity-scoping keeps late
  // session/connection/draft responses out of the current menu.
  useEffect(() => {
    if (!ctx.atPluginEnabled || !ctx.atPluginMenuOpen || !ctx.atPluginMatch) return;
    if (ctx.executionEngine !== "pi" || !ctx.currentPromptSessionId) return;
    const identity = atPluginContextIdentity;
    const sessionId = ctx.currentPromptSessionId;
    const controller = new AbortController();
    ctx.setAtPluginSkillState({ identity, items: [], loading: true });
    fetch(`/api/agent/${encodeURIComponent(sessionId)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "get_commands" }),
      cache: "no-store",
      signal: controller.signal,
    })
      .then((response) => {
        if (!response.ok) throw new Error(`command list failed: ${response.status}`);
        return response.json() as Promise<{ data?: { commands?: unknown } }>;
      })
      .then((data) => {
        if (controller.signal.aborted) return;
        const commands = Array.isArray(data?.data?.commands) ? data.data.commands : [];
        const items = buildAtMentionSkillItems(commands);
        ctx.setAtPluginSkillState({ identity, items, loading: false });
      })
      .catch(() => {
        if (!controller.signal.aborted) ctx.setAtPluginSkillState({ identity, items: [], loading: false });
      });
    return () => controller.abort();
  }, [
    atPluginContextIdentity,
    ctx.atPluginEnabled,
    ctx.atPluginMatch !== null,
    ctx.atPluginMenuOpen,
    ctx.currentPromptSessionId,
    ctx.executionEngine,
  ]);

  useEffect(() => {
    if (ctx.atPluginActiveIndex >= atPluginMatches.length) {
      ctx.setAtPluginActiveIndex(Math.max(0, atPluginMatches.length - 1));
    }
  }, [ctx.atPluginActiveIndex, atPluginMatches.length]);
  useEffect(() => {
    ctx.atPluginItemRefs.current.length = atPluginMatches.length;
  }, [atPluginMatches.length]);
  useEffect(() => {
    if (!ctx.atPluginMenuOpen) return;
    ctx.atPluginItemRefs.current[ctx.atPluginActiveIndex]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [ctx.atPluginActiveIndex, ctx.atPluginMenuOpen]);

  const atQueryText = ctx.atQuery?.query ?? null;
  const atLocalMatches: FileIndexEntry[] = React.useMemo(() => (
    atQueryText !== null && ctx.fileIndex && ctx.fileIndex.cwd === ctx.cwd && ctx.fileIndex.executionEngine === ctx.executionEngine
      ? filterFileEntries(ctx.fileIndex.entries, atQueryText)
      : []
  ), [atQueryText, ctx.executionEngine, ctx.fileIndex, ctx.cwd]);

  // When the client index is truncated (repo larger than the index cap),
  // local filtering cannot see deep files, so queries are also ranked
  // server-side against the full listing. Local matches render immediately
  // and are replaced when the (debounced) server result for the current
  // query arrives; stale responses are ignored via the query/cwd tag.
  const needsServerSearch = Boolean(atQueryText && ctx.fileIndex?.truncated && ctx.fileIndex.cwd === ctx.cwd && ctx.fileIndex.executionEngine === ctx.executionEngine);
  useEffect(() => {
    if (!needsServerSearch || !ctx.cwd || !atQueryText) return;
    const fetchCwd = ctx.cwd;
    const query = atQueryText;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch(`/api/file-index?cwd=${encodeURIComponent(fetchCwd)}&engine=${ctx.executionEngine}${ctx.connectionId && ctx.connectionId !== "legacy" ? `&connectionId=${encodeURIComponent(ctx.connectionId)}` : ""}&q=${encodeURIComponent(query)}`, { signal: controller.signal })
        .then((res) => {
          if (!res.ok) throw new Error(`file search failed: ${res.status}`);
          return res.json() as Promise<{ matches?: FileIndexEntry[] }>;
        })
        .then((data) => {
          if (!controller.signal.aborted) ctx.setAtServerResult({ cwd: fetchCwd, executionEngine: ctx.executionEngine, query, matches: data.matches ?? [] });
        })
        .catch(() => {
          // Keep showing local matches; the next keystroke retries.
        });
    }, 150);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [needsServerSearch, atQueryText, ctx.cwd, ctx.executionEngine, ctx.connectionId]);

  const serverResultInUse = needsServerSearch
    && ctx.atServerResult !== null
    && ctx.atServerResult.cwd === ctx.cwd
    && ctx.atServerResult.executionEngine === ctx.executionEngine
    && ctx.atServerResult.query === atQueryText;
  const atMatches: FileIndexEntry[] = serverResultInUse && ctx.atServerResult ? ctx.atServerResult.matches : atLocalMatches;

  // Open/reset the menu whenever the @token appears or changes (mirrors the
  // slash menu: Escape closes it, the next keystroke re-opens it).
  const atTokenKey = ctx.atQuery === null ? null : `${ctx.atQuery.start}:${ctx.atQuery.quoted ? 1 : 0}:${ctx.atQuery.query}`;
  useEffect(() => {
    if (atTokenKey === null) {
      ctx.setAtMenuOpen(false);
      ctx.setAtActiveIndex(0);
      return;
    }
    ctx.setAtMenuOpen(true);
    ctx.setAtActiveIndex(0);
  }, [atTokenKey]);

  // Fetch the file index when the menu opens. The server caches per cwd for
  // ~10s, so re-opening refreshes cheaply; while typing nothing refetches.
  const atTokenActive = ctx.atQuery !== null;
  useEffect(() => {
    if (!atTokenActive || !ctx.cwd) { ctx.setFileIndexLoading(false); return; }
    const meta = ctx.fileIndexMetaRef.current;
    if (meta && meta.cwd === ctx.cwd && meta.executionEngine === ctx.executionEngine && Date.now() - meta.fetchedAt < 10_000) {
      ctx.setFileIndexLoading(false);
      return;
    }
    const controller = new AbortController();
    const fetchCwd = ctx.cwd;
    ctx.setFileIndexLoading(true);
    fetch(`/api/file-index?cwd=${encodeURIComponent(fetchCwd)}&engine=${ctx.executionEngine}${ctx.connectionId && ctx.connectionId !== "legacy" ? `&connectionId=${encodeURIComponent(ctx.connectionId)}` : ""}`, { signal: controller.signal })
      .then((res) => {
        if (!res.ok) throw new Error(`file index failed: ${res.status}`);
        return res.json() as Promise<{ files?: string[]; truncated?: boolean }>;
      })
      .then((data) => {
        if (controller.signal.aborted) return;
        ctx.setFileIndex({ cwd: fetchCwd, executionEngine: ctx.executionEngine, entries: buildEntriesFromFiles(data.files ?? []), truncated: !!data.truncated });
        ctx.fileIndexMetaRef.current = { cwd: fetchCwd, executionEngine: ctx.executionEngine, fetchedAt: Date.now() };
      })
      .catch(() => {
        // Leave the scoped index in place; next open retries.
        if (!controller.signal.aborted) ctx.fileIndexMetaRef.current = null;
      })
      .finally(() => {
        if (!controller.signal.aborted) ctx.setFileIndexLoading(false);
      });
    return () => controller.abort();
  }, [atTokenActive, ctx.cwd, ctx.executionEngine, ctx.connectionId]);

  const applyAtCompletion = useCallback((entry: FileIndexEntry) => {
    if (!ctx.atQuery) return;
    const ta = ctx.textareaRef.current;
    const cursor = ta?.selectionStart ?? ctx.value.length;
    const before = ctx.value.slice(0, ctx.atQuery.start);
    let after = ctx.value.slice(cursor);
    // Completing inside a quoted token (@"my dir/… with the caret before the
    // closing quote): the replacement carries its own closing quote, so drop
    // the old one right after the caret (mirrors the TUI's applyCompletion).
    if (ctx.atQuery.quoted && after.startsWith('"')) {
      after = after.slice(1);
    }
    const insert = buildAtInsertText(entry.path, entry.isDir, ctx.atQuery.quoted);
    const newValue = before + insert.text + after;
    const newPos = before.length + insert.cursorOffset;
    ctx.setValue(newValue);
    // setValue alone does not fire onChange — re-derive the token here. Files
    // end with a space (token closes, menu hides); directories end with "/"
    // before the caret (token stays open for drill-down into the directory).
    ctx.setAtQuery(extractAtQuery(newValue.slice(0, newPos)));
    requestAnimationFrame(() => {
      const el = ctx.textareaRef.current;
      if (!el) return;
      focusEditable(el);
      el.setSelectionRange(newPos, newPos);
      resizeChatInputTextarea(el);
    });
  }, [ctx.atQuery, ctx.value]);

  const applyAtPluginCompletion = useCallback((item: AtMentionItem) => {
    const ta = ctx.textareaRef.current;
    const match = ctx.atPluginMatch;
    if (!ctx.atPluginEnabled || !ta || !match || !atPluginMatches.some((candidate) => candidate.id === item.id)) return;

    // Re-read the controlled textarea's live selection before applying. The
    // suggestion replaces the @ token and the complete native selection.
    const liveMatch = extractPluginAtMentionMatch(ta.value, ta.selectionStart, ta.selectionEnd);
    if (!liveMatch || liveMatch.start !== match.start || liveMatch.query !== match.query) return;
    const next = replaceAtMentionText(ta.value, liveMatch, item.insertText);
    const ownerKey = ctx.draftKeyRef.current;
    const ownerIdentity = atPluginContextIdentity;

    try { ta.setSelectionRange(liveMatch.start, liveMatch.selectionEnd); } catch { /* fallback below */ }
    try { window.document.execCommand("insertText", false, item.insertText); } catch { /* controlled fallback below */ }
    if (ta.value !== next.value) {
      const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
      if (nativeSetter) nativeSetter.call(ta, next.value);
      else ta.value = next.value;
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    }

    ctx.valueRef.current = next.value;
    ctx.setValue(next.value);
    ctx.setAtQuery(null);
    ctx.setAtPluginMatch(null);
    ctx.setAtPluginMenuOpen(false);
    ctx.setAtPluginActiveIndex(0);
    ctx.setHistoryMenuOpen(false);
    requestAnimationFrame(() => {
      if (!ta.isConnected || ctx.textareaRef.current !== ta || ctx.draftKeyRef.current !== ownerKey
        || atPluginContextIdentityRef.current !== ownerIdentity || ctx.valueRef.current !== next.value) return;
      focusEditable(ta);
      ta.setSelectionRange(next.cursor, next.cursor);
      resizeChatInputTextarea(ta);
    });
  }, [atPluginContextIdentity, ctx.atPluginEnabled, ctx.atPluginMatch, atPluginMatches]);

  useEffect(() => {
    if (ctx.atActiveIndex >= atMatches.length) {
      ctx.setAtActiveIndex(Math.max(0, atMatches.length - 1));
    }
  }, [atMatches.length, ctx.atActiveIndex]);

  useEffect(() => {
    ctx.atItemRefs.current.length = atMatches.length;
  }, [atMatches.length]);

  useEffect(() => {
    if (!ctx.atMenuOpen) return;
    ctx.atItemRefs.current[ctx.atActiveIndex]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [ctx.atActiveIndex, ctx.atMenuOpen]);

  useEffect(() => {
    if (ctx.historyActiveIndex >= ctx.inputHistory.length) {
      ctx.setHistoryActiveIndex(Math.max(0, ctx.inputHistory.length - 1));
    }
  }, [ctx.inputHistory.length, ctx.historyActiveIndex]);

  useEffect(() => {
    ctx.historyItemRefs.current.length = ctx.inputHistory.length;
  }, [ctx.inputHistory.length]);

  useEffect(() => {
    if (!ctx.historyMenuOpen) return;
    ctx.historyItemRefs.current[ctx.historyActiveIndex]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [ctx.historyActiveIndex, ctx.historyMenuOpen]);

  const invalidateArgumentCompletion = useCallback(() => {
    ctx.argumentCompletionRequestRef.current += 1;
    ctx.argumentCompletionAbortRef.current?.abort();
    ctx.argumentCompletionAbortRef.current = null;
    ctx.argumentCompletionRequestSnapshotRef.current = null;
    ctx.argumentCompletionSnapshotRef.current = null;
    ctx.setArgumentCompletions([]);
    ctx.setArgumentCaretRevision((revision) => revision + 1);
  }, []);

  useLayoutEffect(() => {
    if (!ctx.argumentCompletionVisible || ctx.extensionUiOpen) {
      ctx.setArgumentCompletionMaxHeight(null);
      return;
    }
    const menu = ctx.argumentCompletionMenuRef.current;
    if (!menu) return;
    return subscribeUpwardMenuMaxHeight(menu, (height) =>
      ctx.setArgumentCompletionMaxHeight((current) => current === height ? current : height));
  }, [ctx.argumentCompletionVisible, ctx.extensionUiOpen]);

  useEffect(() => {
    if (ctx.argumentCompletionVisible) {
      ctx.argumentCompletionItemRefs.current[ctx.argumentCompletionIndex]?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [ctx.argumentCompletionIndex, ctx.argumentCompletionVisible]);

  useEffect(() => {
    const textarea = ctx.textareaRef.current;
    ctx.setArgumentCompletions([]);
    ctx.argumentCompletionSnapshotRef.current = null;
    ctx.argumentCompletionAbortRef.current?.abort();
    ctx.argumentCompletionAbortRef.current = null;
    ctx.argumentCompletionRequestSnapshotRef.current = null;
    if (!ctx.onGetArgumentCompletions || !ctx.draftKey || ctx.extensionUiOpen || ctx.isComposingRef.current || !textarea) return;
    const snapshot = argumentCompletionSnapshotKey(ctx.value, textarea.selectionStart, textarea.selectionEnd, ctx.draftKey);
    if (argumentCompletionIsSuppressed(snapshot, ctx.argumentCompletionSuppressedRef.current) || textarea.selectionStart !== textarea.selectionEnd) return;
    const target = getArgumentCompletionTarget(ctx.value, textarea.selectionStart);
    if (!target || !ctx.slashCommands?.some((command) => command.name === target.commandName && command.source === "extension")) return;
    const requestId = ++ctx.argumentCompletionRequestRef.current;
    const controller = new AbortController();
    ctx.argumentCompletionAbortRef.current = controller;
    ctx.argumentCompletionRequestSnapshotRef.current = snapshot;
    const timer = window.setTimeout(() => {
      ctx.onGetArgumentCompletions?.(target.commandName, target.prefix, controller.signal).then((items) => {
        const current = ctx.textareaRef.current;
        const currentSnapshot = current
          ? argumentCompletionSnapshotKey(current.value, current.selectionStart, current.selectionEnd, ctx.draftKeyRef.current)
          : null;
        const isCurrentRequest = ownsArgumentCompletionRequest(
          requestId,
          ctx.argumentCompletionRequestRef.current,
          controller,
          ctx.argumentCompletionAbortRef.current,
        );
        if (isCurrentRequest) {
          ctx.argumentCompletionRequestSnapshotRef.current = null;
          ctx.argumentCompletionAbortRef.current = null;
        }
        if (!isCurrentRequest || controller.signal.aborted || ctx.isComposingRef.current || currentSnapshot !== snapshot) return;
        ctx.argumentCompletionSnapshotRef.current = snapshot;
        ctx.setArgumentCompletions(items ?? []);
        ctx.setArgumentCompletionIndex(0);
      }).catch(() => {
        const isCurrentRequest = ownsArgumentCompletionRequest(
          requestId,
          ctx.argumentCompletionRequestRef.current,
          controller,
          ctx.argumentCompletionAbortRef.current,
        );
        if (isCurrentRequest) {
          ctx.argumentCompletionRequestSnapshotRef.current = null;
          ctx.argumentCompletionAbortRef.current = null;
        }
        if (isCurrentRequest && !controller.signal.aborted) ctx.setArgumentCompletions([]);
      });
    }, 100);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
      if (ctx.argumentCompletionAbortRef.current === controller) {
        ctx.argumentCompletionAbortRef.current = null;
        ctx.argumentCompletionRequestSnapshotRef.current = null;
      }
    };
  }, [ctx.value, ctx.draftKey, ctx.slashCommands, ctx.onGetArgumentCompletions, ctx.extensionUiOpen, ctx.argumentCaretRevision]);

  const applyArgumentCompletion = useCallback((item: ArgumentCompletionItem) => {
    const textarea = ctx.textareaRef.current;
    if (!textarea) return;
    const caret = textarea.selectionStart;
    const snapshot = argumentCompletionSnapshotKey(textarea.value, caret, textarea.selectionEnd, ctx.draftKeyRef.current);
    if (ctx.argumentCompletionSnapshotRef.current !== snapshot || caret !== textarea.selectionEnd) return;
    const target = getArgumentCompletionTarget(textarea.value, caret);
    if (!target) return;
    replaceArgumentCompletion(textarea, target, item.value, ctx.draftKeyRef.current, (nextSnapshot) => {
      ctx.argumentCompletionSuppressedRef.current = nextSnapshot;
    });
    ctx.valueRef.current = textarea.value;
    ctx.setValue(textarea.value);
    ctx.setArgumentCompletions([]);
    requestAnimationFrame(() => {
      focusEditable(textarea);
      resizeChatInputTextarea(textarea);
    });
  }, []);

  const applyHistoryInput = useCallback((text: string) => {
    ctx.setValue(text);
    ctx.setHistoryMenuOpen(false);
    ctx.setHistoryActiveIndex(0);
    ctx.setAtQuery(null);
    requestAnimationFrame(() => {
      const ta = ctx.textareaRef.current;
      if (!ta) return;
      focusEditable(ta);
      ta.setSelectionRange(text.length, text.length);
      resizeChatInputTextarea(ta);
    });
  }, []);

  const applySlashCommand = useCallback((command: SlashCommandPaletteItem) => {
    const nextValue = applySlashCommandToValue(ctx.valueRef.current, command.name);
    ctx.setValue(nextValue);
    ctx.setSlashMenuOpen(false);
    ctx.setSlashActiveIndex(0);
    requestAnimationFrame(() => {
      const ta = ctx.textareaRef.current;
      if (!ta) return;
      focusEditable(ta);
      ta.setSelectionRange(nextValue.length, nextValue.length);
      resizeChatInputTextarea(ta);
    });
  }, []);

  return {
    atPluginContextIdentity,
    needsServerSearch,
    serverResultInUse,
    updateAtQuery,
    updateHashQuery,
    hashMatches,
    hashGaveUp,
    applyHashCompletion,
    refreshAtQueryFromTextarea,
    atPluginExtraItems,
    atPluginMatches,
    atMatches,
    applyAtCompletion,
    applyAtPluginCompletion,
    invalidateArgumentCompletion,
    applyArgumentCompletion,
    applyHistoryInput,
    applySlashCommand,
  };
}
