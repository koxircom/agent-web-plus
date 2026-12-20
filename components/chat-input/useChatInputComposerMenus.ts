"use client";

import { useRef, useState, type Dispatch, type MutableRefObject, type RefObject, type SetStateAction } from "react";
import { isEnhancementPluginEnabled } from "@/lib/enhancement-chat-bridge";
import type { SessionInfo } from "@/lib/types";
import type { SessionReferenceTarget } from "@/lib/session-reference-target";
import type { HashQueryMatch } from "@/lib/session-fuzzy";
import type { AtQueryMatch, FileIndexEntry } from "@/lib/file-fuzzy";
import type { AtMentionItem, AtMentionMatch } from "@/lib/at-mention-plugins";
import type { SlashCommandInfo } from "@/hooks/useAgentSession";
import type { Props } from "./chat-input-types";
import {
  argumentCompletionSnapshotIsCurrent,
  argumentCompletionSnapshotKey,
  type ArgumentCompletionItem,
} from "./chat-input-helpers";
import { useChatInputCompletions } from "./useChatInputCompletions";

export function useChatInputComposerMenus(args: {
  cwd?: string | null;
  compact: boolean;
  isCodexEngine: boolean;
  extensionUiOpen: boolean;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  value: string;
  valueRef: MutableRefObject<string>;
  setValue: Dispatch<SetStateAction<string>>;
  draftKey?: string;
  draftKeyRef: MutableRefObject<string | undefined>;
  currentPromptSessionId?: string | null;
  executionEngine: "pi" | "codex";
  connectionId?: string | null;
  isComposingRef: MutableRefObject<boolean>;
  slashCommands?: SlashCommandInfo[];
  inputHistory: string[];
  onGetArgumentCompletions?: Props["onGetArgumentCompletions"];
  addSessionReference: (reference: SessionReferenceTarget) => void;
}) {
  const {
    cwd,
    compact,
    isCodexEngine,
    extensionUiOpen,
    textareaRef,
    value,
    valueRef,
    setValue,
    draftKey,
    draftKeyRef,
    currentPromptSessionId,
    executionEngine,
    connectionId,
    isComposingRef,
    slashCommands,
    inputHistory,
    onGetArgumentCompletions,
    addSessionReference,
  } = args;

  const [slashMenuOpen, setSlashMenuOpen] = useState(false);
  const [slashActiveIndex, setSlashActiveIndex] = useState(0);
  const [slashMenuMaxHeight, setSlashMenuMaxHeight] = useState<number | null>(null);
  const [argumentCompletions, setArgumentCompletions] = useState<ArgumentCompletionItem[]>([]);
  const [argumentCompletionIndex, setArgumentCompletionIndex] = useState(0);
  const [argumentCompletionMaxHeight, setArgumentCompletionMaxHeight] = useState<number | null>(null);
  const [argumentCaretRevision, setArgumentCaretRevision] = useState(0);
  const [atQuery, setAtQuery] = useState<AtQueryMatch | null>(null);
  const [atMenuOpen, setAtMenuOpen] = useState(false);
  const [atMenuMaxHeight, setAtMenuMaxHeight] = useState<number | null>(null);
  const [atActiveIndex, setAtActiveIndex] = useState(0);
  const [hashQuery, setHashQuery] = useState<HashQueryMatch | null>(null);
  const [hashMenuOpen, setHashMenuOpen] = useState(false);
  const [hashMenuMaxHeight, setHashMenuMaxHeight] = useState<number | null>(null);
  const [hashActiveIndex, setHashActiveIndex] = useState(0);
  const [hashSessions, setHashSessions] = useState<SessionInfo[] | null>(null);
  const [hashLoading, setHashLoading] = useState(false);
  const [atPluginEnabled, setAtPluginEnabled] = useState(() => isEnhancementPluginEnabled("at-mention-plugins"));
  const [atPluginMatch, setAtPluginMatch] = useState<AtMentionMatch | null>(null);
  const [atPluginMenuOpen, setAtPluginMenuOpen] = useState(false);
  const [atPluginActiveIndex, setAtPluginActiveIndex] = useState(0);
  const [atPluginSkillState, setAtPluginSkillState] = useState<{
    identity: string;
    items: AtMentionItem[];
    loading: boolean;
  } | null>(null);
  const [historyMenuOpen, setHistoryMenuOpen] = useState(false);
  const [historyActiveIndex, setHistoryActiveIndex] = useState(0);
  const [fileIndex, setFileIndex] = useState<{ cwd: string; executionEngine: "pi" | "codex"; entries: FileIndexEntry[]; truncated: boolean } | null>(null);
  const [fileIndexLoading, setFileIndexLoading] = useState(false);
  const [atServerResult, setAtServerResult] = useState<{ cwd: string; executionEngine: "pi" | "codex"; query: string; matches: FileIndexEntry[] } | null>(null);
  const [skillDormancyState, setSkillDormancyState] = useState<{
    cwd: string;
    values: Record<string, boolean>;
  } | null>(null);
  const skillDormancy = cwd && skillDormancyState?.cwd === cwd
    ? skillDormancyState.values
    : {};

  const historyMenuRef = useRef<HTMLDivElement>(null);
  const slashCommandsRequestedRef = useRef(false);
  const argumentCompletionRequestRef = useRef(0);
  const argumentCompletionAbortRef = useRef<AbortController | null>(null);
  const argumentCompletionSnapshotRef = useRef<string | null>(null);
  const argumentCompletionRequestSnapshotRef = useRef<string | null>(null);
  const argumentCompletionSuppressedRef = useRef<string | null>(null);
  const argumentCompletionMenuRef = useRef<HTMLDivElement>(null);
  const argumentCompletionItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const slashMenuRef = useRef<HTMLDivElement>(null);
  const slashItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const atMenuRef = useRef<HTMLDivElement>(null);
  const atItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const hashMenuRef = useRef<HTMLDivElement>(null);
  const hashItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const hashFetchingRef = useRef(false);
  const atPluginMenuRef = useRef<HTMLDivElement>(null);
  const atPluginItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const historyItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const fileIndexMetaRef = useRef<{ cwd: string; executionEngine: "pi" | "codex"; fetchedAt: number } | null>(null);

  const argumentCompletionVisible = !extensionUiOpen && !isComposingRef.current && argumentCompletions.length > 0
    && argumentCompletionSnapshotIsCurrent(argumentCompletionSnapshotRef.current, argumentCompletionSnapshotKey(
      textareaRef.current?.value ?? value,
      textareaRef.current?.selectionStart ?? 0,
      textareaRef.current?.selectionEnd ?? 0,
      draftKey,
    ));

  const completions = useChatInputCompletions({
    atPluginEnabled,
    setAtPluginEnabled,
    atQuery,
    setAtQuery,
    atPluginMatch,
    setAtPluginMatch,
    atPluginMenuOpen,
    setAtPluginMenuOpen,
    atPluginActiveIndex,
    setAtPluginActiveIndex,
    atPluginSkillState,
    setAtPluginSkillState,
    atPluginMenuRef,
    atPluginItemRefs,
    cwd,
    compact,
    isCodexEngine,
    hashQuery,
    setHashQuery,
    hashSessions,
    setHashSessions,
    hashMenuOpen,
    setHashMenuOpen,
    hashActiveIndex,
    setHashActiveIndex,
    setHashLoading,
    hashFetchingRef,
    hashItemRefs,
    hashMenuRef,
    setHashMenuMaxHeight,
    addSessionReference,
    textareaRef,
    value,
    valueRef,
    setValue,
    draftKey,
    draftKeyRef,
    currentPromptSessionId,
    executionEngine,
    connectionId,
    extensionUiOpen,
    fileIndex,
    setFileIndex,
    setFileIndexLoading,
    fileIndexMetaRef,
    atServerResult,
    setAtServerResult,
    atMenuOpen,
    setAtMenuOpen,
    atActiveIndex,
    setAtActiveIndex,
    atItemRefs,
    atMenuRef,
    setAtMenuMaxHeight,
    slashMenuOpen,
    setSlashMenuOpen,
    slashActiveIndex,
    setSlashActiveIndex,
    slashItemRefs,
    slashMenuRef,
    setSlashMenuMaxHeight,
    argumentCompletionVisible,
    argumentCompletionIndex,
    setArgumentCompletionIndex,
    setArgumentCompletions,
    argumentCompletionSnapshotRef,
    argumentCompletionAbortRef,
    argumentCompletionRequestSnapshotRef,
    argumentCompletionSuppressedRef,
    argumentCompletionRequestRef,
    argumentCompletionItemRefs,
    argumentCompletionMenuRef,
    setArgumentCompletionMaxHeight,
    setArgumentCaretRevision,
    historyMenuOpen,
    historyActiveIndex,
    inputHistory,
    historyItemRefs,
    onGetArgumentCompletions,
    isComposingRef,
    slashCommands,
    argumentCaretRevision,
    setHistoryMenuOpen,
    setHistoryActiveIndex,
  });

  return {
    slashMenuOpen,
    setSlashMenuOpen,
    slashActiveIndex,
    setSlashActiveIndex,
    slashMenuMaxHeight,
    setSlashMenuMaxHeight,
    argumentCompletions,
    setArgumentCompletions,
    argumentCompletionIndex,
    setArgumentCompletionIndex,
    argumentCompletionMaxHeight,
    setArgumentCompletionMaxHeight,
    setArgumentCaretRevision,
    atQuery,
    setAtQuery,
    atMenuOpen,
    setAtMenuOpen,
    atMenuMaxHeight,
    setAtMenuMaxHeight,
    atActiveIndex,
    setAtActiveIndex,
    hashQuery,
    setHashQuery,
    hashMenuOpen,
    setHashMenuOpen,
    hashMenuMaxHeight,
    setHashMenuMaxHeight,
    hashActiveIndex,
    setHashActiveIndex,
    hashSessions,
    hashLoading,
    atPluginEnabled,
    atPluginMatch,
    atPluginMenuOpen,
    setAtPluginMenuOpen,
    atPluginActiveIndex,
    setAtPluginActiveIndex,
    atPluginSkillState,
    historyMenuOpen,
    setHistoryMenuOpen,
    historyActiveIndex,
    setHistoryActiveIndex,
    fileIndex,
    fileIndexLoading,
    skillDormancy,
    setSkillDormancyState,
    historyMenuRef,
    slashCommandsRequestedRef,
    argumentCompletionRequestRef,
    argumentCompletionAbortRef,
    argumentCompletionSnapshotRef,
    argumentCompletionRequestSnapshotRef,
    argumentCompletionSuppressedRef,
    argumentCompletionMenuRef,
    argumentCompletionItemRefs,
    slashMenuRef,
    slashItemRefs,
    atMenuRef,
    atItemRefs,
    hashMenuRef,
    hashItemRefs,
    atPluginMenuRef,
    atPluginItemRefs,
    historyItemRefs,
    argumentCompletionVisible,
    ...completions,
  };
}
