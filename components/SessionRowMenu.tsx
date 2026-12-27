"use client";
import dynamic from "next/dynamic";

const CodexRestoreAction = dynamic(
  () => import("@/components/CodexRestoreAction").then((mod) => mod.CodexRestoreAction),
  { ssr: false },
);
const CodexReconcileAction = dynamic(
  () => import("@/components/CodexReconcileAction").then((mod) => mod.CodexReconcileAction),
  { ssr: false },
);

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useLiquidGlassMenu } from "@/hooks/useLiquidGlassMenu";
import { isSyntheticDeleteFixtureId, readSyntheticDeleteCapability } from "@/lib/codex-synthetic-delete-client";
import { copyText } from "@/lib/clipboard";
import { archiveCodexBatch, isCodexArchiveSessionId, reconcileCodexArchiveIntents } from "@/lib/codex-archive-batch";
import { clampSessionMenu, dispatchOptimisticSessionDelete, sessionMenuCall, SESSION_MENU_DELETE_CONFIRM_MS, useSessionBatchState } from "@/lib/session-row-menu-actions";
import {
  addSessionTagNative,
  archiveSessionsNative,
  clearSessionTagsNative,
  createSessionTagNative,
  deleteSessionTagNative,
  executeSessionRowCommand,
  getArchivedManifestNative,
  isSessionRecentlyArchivedNative,
  persistDecorationsToServerNative,
  persistPinnedToServerNative,
  readSessionRowState,
  readSessionRowStateStrict,
  readSessionTagMappingsNative,
  readSessionTagsDefinitionsNative,
  toggleSessionTagNative,
  toggleSessionUnreadNative,
  updateSessionTagNative,
} from "@/lib/sidebar-decorations-store";

const DELETE_CONFIRM_MIN_ARM_MS = 180;
const MENU_VIEWPORT_MARGIN = 12;
const SUBMENU_GAP = 6;

function layoutOffsetTopWithin(element: HTMLElement, ancestor: HTMLElement): number | null {
  let offset = 0;
  let current: HTMLElement | null = element;
  while (current && current !== ancestor) {
    offset += current.offsetTop;
    const parent: Element | null = current.offsetParent;
    current = parent instanceof HTMLElement ? parent : null;
  }
  return current === ancestor ? offset : null;
}

interface Tag { id: string; name: string; color: string }
type BatchActionOutcome = true | { ok: false; message: string };
interface Props {
  id: string; title: string; x: number; y: number; executionEngine: "pi" | "codex" | "acp";
  openingPointerId?: number;
  pinned?: boolean; unread?: boolean; nativePinStateById: ReadonlyMap<string, boolean | null>;
  archiveMetaById: ReadonlyMap<string, { id: string; name: string; cwd: string }>;
  onClose: () => void; onRename: () => void; onRefresh?: () => void; onTogglePin?: (sessionId: string) => Promise<boolean>;
  onInsertIntoChat?: () => void;
  onHandoff?: () => void;
  onShare?: () => void;
  onArchiveStarted?: (sessionId: string) => void;
  onCodexUnreadSync?: (ids: string[], unread: boolean) => void;
}
const PATHS: Record<string, string> = {
  pin: "M12 17v5M8 3h8M9 3v5l-3 4v2h12v-2l-3-4V3", read: "M9 12l2 2 4-4M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0",
  rename: "M16 3l5 5L8 21H3v-5ZM14 5l5 5", reload: "M21 3v6h-6M21 9a9 9 0 1 0 0 7",
  archive: "M3 8v13h18V8M2 3h20v5H2ZM10 12h4", delete: "M3 6h18M5 6l1 15h12l1-15M9 6V3h6v3M10 10v7M14 10v7",
  tags: "M20 13l-7 7-11-11V2h7ZM7 7h.01", batch: "M3 3h6v6H3ZM3 15h6v6H3ZM13 5h8M13 17h8M13 9h5M13 21h5",
  chat: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z",
  link: "M10 13a5 5 0 0 0 7 0l4-4a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-4 4a5 5 0 0 0 7 7l2-2",
  handoff: "M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6",
  share: "M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8M16 6l-4-4-4 4M12 2v13",
};
function Icon({ name }: { name: string }) {
  return <svg className="pi-native-session-menu-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={PATHS[name] || PATHS.batch} /></svg>;
}

/** One React owner for desktop right-click, touch hold and keyboard menus. */
export function SessionRowMenu({ id, title, x, y, openingPointerId, executionEngine, pinned, unread, nativePinStateById, archiveMetaById, onClose, onRename, onRefresh, onTogglePin, onInsertIntoChat, onHandoff, onShare, onArchiveStarted, onCodexUnreadSync }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const soleTagButton = useRef<HTMLButtonElement>(null);
  const hoverOpen = useRef(false);
  const hoverClose = useRef(false);
  const returnToTagsTrigger = useRef(false);
  const editTrigger = useRef<HTMLButtonElement | null>(null);
  const mainPanelRef = useRef<HTMLDivElement>(null);
  const tagsPanelRef = useRef<HTMLDivElement>(null);
  const editorPanelRef = useRef<HTMLDivElement>(null);
  const [panelPositions, setPanelPositions] = useState<Record<string, { left: number; top: number; maxHeight: number }>>({});
  const releaseGuard = useRef<{ pointerId: number; x: number; y: number; at: number } | null>(null);
  const previousFocus = useRef(typeof document !== "undefined" ? document.activeElement as HTMLElement | null : null);
  const suppressFocusRestore = useRef(false);
  const [position, setPosition] = useState<{ x: number; y: number; maxHeight?: number }>({ x, y });
  const positionRef = useRef(position);
  positionRef.current = position;
  const fitChildrenRef = useRef<() => void>(() => {});
  const [view, setView] = useState<"main" | "tags">("main");
  const deleteArmedAt = useRef(0);
  const actionInFlight = useRef(false);
  const [confirmation, setConfirmation] = useState<"single" | "batch" | null>(null);
  const [deletingKind, setDeletingKind] = useState<"single" | "batch" | "tag" | null>(null);
  const [busy, setBusy] = useState(false);
  const [syntheticDeleteAllowedId, setSyntheticDeleteAllowedId] = useState<string | null>(null);
  useEffect(() => {
    setSyntheticDeleteAllowedId(null);
    if (executionEngine !== "codex" || !isSyntheticDeleteFixtureId(id)) return;
    const controller = new AbortController();
    void readSyntheticDeleteCapability(id, controller.signal).then(allowed => {
      if (!controller.signal.aborted) setSyntheticDeleteAllowedId(allowed ? id : null);
    }).catch(() => { if (!controller.signal.aborted) setSyntheticDeleteAllowedId(null); });
    return () => controller.abort();
  }, [id, executionEngine]);

  const isNativeCodexSession = id.startsWith("codex:native:");
  const isBridgeCodex = executionEngine === "codex" && !isNativeCodexSession;
  const [error, setError] = useState("");
  const [archiveCheckNeeded, setArchiveCheckNeeded] = useState(false);
  const [archiveNotice, setArchiveNotice] = useState("");
  const [rowState, setRowState] = useState(() => readSessionRowState(id));
  const [tags, setTags] = useState<Tag[]>([]);
  const [tagMappings, setTagMappings] = useState<Record<string, string[]>>({});
  const [batchRowStates, setBatchRowStates] = useState<Record<string, ReturnType<typeof readSessionRowStateStrict>>>({});
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [editingTag, setEditingTag] = useState<Tag | null>(null);
  const [tagName, setTagName] = useState("");
  const [tagColor, setTagColor] = useState("#60a5fa");
  const [removeTag, setRemoveTag] = useState<string | null>(null);
  const batch = useSessionBatchState();
  const batchIdsKey = JSON.stringify(batch.ids);
  const previousBatchMode = useRef(batch.active);

  useEffect(() => {
    const modeChanged = previousBatchMode.current !== batch.active;
    if (modeChanged) {
      previousBatchMode.current = batch.active;
      setView("main");
      setConfirmation(null);
    }
    setConfirmation(null);
    if (!batch.active || batch.ids.length === 0) setBatchRowStates({});
    else {
      try { setBatchRowStates(readBatchRowStates(batch.ids)); if (!archiveCheckNeeded) setError(""); }
      catch (e) { setBatchRowStates({}); if (!archiveCheckNeeded) setError(e instanceof Error ? e.message : "无法读取所选会话状态"); }
    }
    if (view === "tags" && !modeChanged) {
      try { loadTags(); setError(""); }
      catch (e) { setError(e instanceof Error ? e.message : "会话标签暂不可用"); }
    }
    if (batch.active) { setEditingTag(null); setRemoveTag(null); }
  }, [batchIdsKey, batch.active, view, archiveCheckNeeded]);
  useEffect(() => {
    if (!confirmation) return;
    const timer = setTimeout(() => setConfirmation(null), SESSION_MENU_DELETE_CONFIRM_MS);
    return () => clearTimeout(timer);
  }, [confirmation]);
  useEffect(() => {
    if (!removeTag) return;
    const timer = setTimeout(() => setRemoveTag(null), SESSION_MENU_DELETE_CONFIRM_MS);
    return () => clearTimeout(timer);
  }, [removeTag]);
  useLayoutEffect(() => {
    const main = mainPanelRef.current;
    if (!main) return;
    const viewport = window.visualViewport;
    const fitMain = () => {
      const width = viewport?.width ?? window.innerWidth;
      const height = viewport?.height ?? window.innerHeight;
      const left = viewport?.offsetLeft ?? 0;
      const top = viewport?.offsetTop ?? 0;
      const maxHeight = Math.max(0, height - MENU_VIEWPORT_MARGIN * 2);
      // offsetWidth/offsetHeight are layout sizes and ignore the panel's scale/translate animation.
      const panelWidth = main.offsetWidth || Math.min(280, width - MENU_VIEWPORT_MARGIN * 2);
      const naturalHeight = Math.max(main.scrollHeight + main.offsetHeight - main.clientHeight, main.offsetHeight);
      const clampedHeight = Math.min(naturalHeight, maxHeight);
      const anchor = clampSessionMenu(x - left, y - top, panelWidth, clampedHeight, width, height);
      // Reserve +/-8px float headroom inside the 12px safe margin when viewport permits,
      // so moving the pointer onto the bottom rows still floats smoothly like Model/Thinking menus.
      const FLOAT_HEADROOM = 8;
      let anchorY = anchor.y;
      if (height - clampedHeight >= (MENU_VIEWPORT_MARGIN + FLOAT_HEADROOM) * 2) {
        anchorY = Math.max(
          MENU_VIEWPORT_MARGIN + FLOAT_HEADROOM,
          Math.min(anchorY, height - clampedHeight - MENU_VIEWPORT_MARGIN - FLOAT_HEADROOM),
        );
      }
      const next = { x: anchor.x + left, y: anchorY + top, maxHeight };
      const current = positionRef.current;
      if (current.x !== next.x || current.y !== next.y || current.maxHeight !== next.maxHeight) {
        positionRef.current = next;
        setPosition(next);
        fitChildrenRef.current();
      }
    };
    fitMain();
    // Only the main panel's own layout size can refit its anchor. Submenus never move it.
    const observer = new ResizeObserver(fitMain);
    observer.observe(main);
    window.addEventListener("resize", fitMain);
    viewport?.addEventListener("resize", fitMain);
    viewport?.addEventListener("scroll", fitMain);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", fitMain);
      viewport?.removeEventListener("resize", fitMain);
      viewport?.removeEventListener("scroll", fitMain);
    };
  }, [x, y, batch.active, error, batch.ids.length]);
  useLayoutEffect(() => {
    const node = root.current;
    if (!node) return;
    const viewport = window.visualViewport;
    const fitChildren = () => {
      const main = mainPanelRef.current;
      if (!main) return;
      const width = viewport?.width ?? window.innerWidth;
      const height = viewport?.height ?? window.innerHeight;
      const left = viewport?.offsetLeft ?? 0;
      const top = viewport?.offsetTop ?? 0;
      const maxHeight = Math.max(0, height - MENU_VIEWPORT_MARGIN * 2);
      const next: Record<string, { left: number; top: number; maxHeight: number }> = {};
      let parentLeft = positionRef.current.x;
      let parentTop = positionRef.current.y;
      let parentWidth = main.offsetWidth;
      let parentEl: HTMLElement = main;
      for (const name of ["tags", "editor"]) {
        const child = node.querySelector<HTMLElement>(`[data-menu-panel="${name}"]`);
        if (!child) continue;
        const childWidth = child.offsetWidth || 260;
        const naturalHeight = Math.max(child.scrollHeight + child.offsetHeight - child.clientHeight, child.offsetHeight);
        const childHeight = Math.min(naturalHeight, maxHeight);
        const trigger = name === "tags" ? node.querySelector<HTMLElement>('[data-action="tags"]') : editTrigger.current;
        const triggerOffset = trigger ? layoutOffsetTopWithin(trigger, parentEl) : null;
        const triggerTop = triggerOffset === null ? parentTop : parentTop + parentEl.clientTop + triggerOffset;
        const right = parentLeft + parentWidth + SUBMENU_GAP;
        const childLeft = right + childWidth <= left + width - MENU_VIEWPORT_MARGIN ? right
          : parentLeft - childWidth - SUBMENU_GAP >= left + MENU_VIEWPORT_MARGIN ? parentLeft - childWidth - SUBMENU_GAP
          : Math.max(left + MENU_VIEWPORT_MARGIN, Math.min(parentLeft + 20, left + width - childWidth - MENU_VIEWPORT_MARGIN));
        const childHeadroom = height - childHeight >= (MENU_VIEWPORT_MARGIN + 8) * 2 ? 8 : 0;
        const childTop = Math.max(
          top + MENU_VIEWPORT_MARGIN + childHeadroom,
          Math.min(triggerTop, top + height - childHeight - MENU_VIEWPORT_MARGIN - childHeadroom),
        );
        next[name] = { left: childLeft, top: childTop, maxHeight };
        parentLeft = childLeft;
        parentTop = childTop;
        parentWidth = childWidth;
        parentEl = child;
      }
      setPanelPositions(current => JSON.stringify(current) === JSON.stringify(next) ? current : next);
    };
    fitChildrenRef.current = fitChildren;
    fitChildren();
    const observer = new ResizeObserver(fitChildren);
    for (const name of ["tags", "editor"]) {
      const child = node.querySelector<HTMLElement>(`[data-menu-panel="${name}"]`);
      if (child) observer.observe(child);
    }
    window.addEventListener("resize", fitChildren);
    viewport?.addEventListener("resize", fitChildren);
    viewport?.addEventListener("scroll", fitChildren);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", fitChildren);
      viewport?.removeEventListener("resize", fitChildren);
      viewport?.removeEventListener("scroll", fitChildren);
      if (fitChildrenRef.current === fitChildren) fitChildrenRef.current = () => {};
    };
  }, [view, editingTag, tags.length, query, removeTag, error, batch.active, batch.ids.length]);
  useLiquidGlassMenu({ open: true, panelRef: mainPanelRef, syncKey: `${batch.active ? 1 : 0}` });
  useLiquidGlassMenu({ open: view === "tags", panelRef: tagsPanelRef, syncKey: `${view}:${tags.length}:${query}:${batch.active ? 1 : 0}` });
  useLiquidGlassMenu({ open: Boolean(editingTag) && view === "tags" && !batch.active, panelRef: editorPanelRef, syncKey: `${editingTag?.id ?? ""}:${removeTag ?? ""}` });
  useEffect(() => {
    if (view !== "tags") return;
    let closeTags: ReturnType<typeof setTimeout> | undefined;
    let closeEditor: ReturnType<typeof setTimeout> | undefined;
    const track = (event: PointerEvent) => {
      if (event.pointerType !== "mouse" || busy || batch.busy) return;
      const target = event.target instanceof Element ? event.target : null;
      const inTags = Boolean(target?.closest('[data-action="tags"], [data-menu-panel="tags"], [data-menu-panel="editor"]'));
      const inEditor = Boolean(target?.closest('[data-edit-tag="true"], [data-menu-panel="editor"]'));
      if (inTags) { clearTimeout(closeTags); closeTags = undefined; }
      else if (!closeTags) closeTags = setTimeout(() => { hoverClose.current = true; setView("main"); closeTagEditor(); }, 180);
      if (inEditor) { clearTimeout(closeEditor); closeEditor = undefined; }
      else if (editingTag && !closeEditor) closeEditor = setTimeout(() => closeTagEditor(), 180);
    };
    window.addEventListener("pointermove", track);
    return () => { window.removeEventListener("pointermove", track); clearTimeout(closeTags); clearTimeout(closeEditor); };
  }, [view, editingTag, busy, batch.busy]);
  function entryFocusTarget(fallback: string) {
    const tag = soleTagButton.current;
    return tag && !tag.disabled ? tag : root.current?.querySelector<HTMLElement>(fallback);
  }
  useLayoutEffect(() => {
    if (returnToTagsTrigger.current && view === "main") { returnToTagsTrigger.current = false; hoverClose.current = false; root.current?.querySelector<HTMLElement>('[data-action="tags"]')?.focus({ preventScroll: true }); return; }
    if (hoverClose.current && view === "main") { hoverClose.current = false; return; }
    if (hoverOpen.current) { hoverOpen.current = false; return; }
    entryFocusTarget(view === "tags" ? ".pi-native-session-menu-tags input" : "button:not(:disabled)")?.focus({ preventScroll: true });
  }, [view]);
  useLayoutEffect(() => {
    if (openingPointerId === undefined) return;
    let armed = true;
    const release = (event: globalThis.PointerEvent) => {
      if (!armed || event.pointerId !== openingPointerId) return;
      armed = false;
      // Touch pointer capture can send pointerup to the original row while the
      // subsequent click is hit-tested against a menu item that appeared above it.
      releaseGuard.current = { pointerId: openingPointerId, x: event.clientX, y: event.clientY, at: performance.now() };
    };
    const cancel = (event: globalThis.PointerEvent) => { if (armed && event.pointerId === openingPointerId) { armed = false; releaseGuard.current = null; } };
    window.addEventListener("pointerup", release, true);
    window.addEventListener("pointercancel", cancel, true);
    return () => { window.removeEventListener("pointerup", release, true); window.removeEventListener("pointercancel", cancel, true); };
  }, [openingPointerId]);
  useEffect(() => {
    const before = previousFocus.current;
    const outside = (event: PointerEvent) => { if (!busy && event.target instanceof Node && !root.current?.contains(event.target)) onClose(); };
    window.addEventListener("pointerdown", outside);
    return () => {
      window.removeEventListener("pointerdown", outside);
      const active = document.activeElement;
      // Closing for inline rename transfers focus to its newly mounted input.
      // Restore only when focus was lost with the portal, not after that transfer.
      if (!suppressFocusRestore.current && before?.isConnected && (active === document.body || active === document.documentElement || root.current?.contains(active))) {
        before.focus({ preventScroll: true });
      }
    };
  }, [busy, onClose]);

  useEffect(() => {
    // Clipboard and disabled async controls can leave focus on body. Escape
    // still belongs to this mounted menu, not to the legacy global shortcuts.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault(); event.stopPropagation();
      if (busy) return;
      if (editingTag) { closeTagEditor(true); }
      else if (view === "main") onClose(); else { returnToTagsTrigger.current = true; hoverClose.current = false; setView("main"); setEditingTag(null); setRemoveTag(null); root.current?.querySelector<HTMLElement>('[data-action="tags"]')?.focus(); }
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [view, editingTag, busy, onClose]);

  function readBatchRowStates(ids: string[]) {
    const next: Record<string, ReturnType<typeof readSessionRowStateStrict>> = {};
    for (const sessionId of ids) next[sessionId] = readSessionRowStateStrict(sessionId);
    return next;
  }
  function readTagMappings() {
    const value: unknown = readSessionTagMappingsNative();
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("会话标签数据异常");
    const result: Record<string, string[]> = {};
    for (const [sessionId, tagIds] of Object.entries(value)) {
      if (!Array.isArray(tagIds) || tagIds.some(tagId => typeof tagId !== "string")) throw new Error("会话标签数据异常");
      result[sessionId] = tagIds;
    }
    return result;
  }
  function readTagDefinitions() {
    const value: unknown = readSessionTagsDefinitionsNative();
    if (!Array.isArray(value) || value.some(tag => !tag || typeof tag !== "object" || typeof tag.id !== "string" || typeof tag.name !== "string" || typeof tag.color !== "string")) {
      throw new Error("会话标签数据异常");
    }
    return value as Tag[];
  }
  function batchTargets() {
    if (!batch.active) throw new Error("请先进入批量选择模式");
    const ids = Array.from(new Set(batch.ids));
    if (!ids.length) throw new Error("请先勾选会话");
    return ids;
  }
  async function forEachTarget(ids: string[], action: (sessionId: string) => void | Promise<void>, label: string): Promise<BatchActionOutcome> {
    let applied = 0;
    let firstError = "";
    for (const sessionId of ids) {
      try { await action(sessionId); applied++; }
      catch (e) { if (!firstError) firstError = e instanceof Error ? e.message : String(e); }
    }
    if (applied !== ids.length) {
      return { ok: false, message: `${label}：已确认 ${applied}/${ids.length} 项，${ids.length - applied} 项未能确认。${firstError}` };
    }
    return true;
  }
  async function perform(action: () => unknown, close = true, decoration: "tags" | null = null) {
    if (actionInFlight.current || busy || batch.busy) return;
    actionInFlight.current = true;
    setBusy(true); setError(""); setArchiveNotice(""); setConfirmation(null);
    try {
      const result = await action();
      if (decoration) {
        const saved = await persistDecorationsToServerNative();
        if (saved !== true) throw new Error("尚未获得保存确认，请检查后重试");
        loadTags();
      }
      if (result === false) throw new Error("操作未获得完成确认");
      if (result && typeof result === "object" && (result as { ok?: unknown }).ok === false) {
        throw new Error((result as { message?: string }).message || "部分会话未能确认操作结果");
      }
      if (close) onClose();
    }
    catch (e) { setError(e instanceof Error ? e.message : "操作未完成，请重试"); }
    finally { actionInFlight.current = false; setDeletingKind(null); setBusy(false); }
  }
  function loadTags() {
    const definitions = readTagDefinitions();
    const mappings = readTagMappings();
    setTags(definitions);
    setTagMappings(mappings);
    setSelectedTags(mappings[id] || []);
  }
  function openTagEditor(tag: Tag, trigger: HTMLButtonElement) {
    editTrigger.current = trigger;
    setEditingTag(tag);
    setTagName(tag.name);
    setTagColor(tag.color);
    setRemoveTag(null);
  }
  function closeTagEditor(focusTrigger = false) {
    setEditingTag(null);
    setRemoveTag(null);
    setTagName("");
    setTagColor("#60a5fa");
    if (focusTrigger) editTrigger.current?.focus({ preventScroll: true });
  }
  async function applyTagState(ids: string[], tagId: string, desired: boolean): Promise<BatchActionOutcome> {
    return forEachTarget(ids, sessionId => {
      const before = readTagMappings();
      const hasTag = (before[sessionId] || []).includes(tagId);
      if (hasTag === desired) return;
      if (desired) {
        if (addSessionTagNative(sessionId, tagId) !== true) throw new Error("标签未能添加");
      } else if (toggleSessionTagNative(sessionId, tagId) !== false) {
        throw new Error("标签未能移除");
      }
      const after = readTagMappings();
      if ((after[sessionId] || []).includes(tagId) !== desired) throw new Error("标签状态未能确认");
    }, "标签");
  }
  async function toggleTagForTargets(tagId: string): Promise<BatchActionOutcome> {
    const ids = batch.active ? batchTargets() : [id];
    const mappings = readTagMappings();
    const desired = batch.active
      ? !ids.every(sessionId => (mappings[sessionId] || []).includes(tagId))
      : !(mappings[id] || []).includes(tagId);
    const outcome = await applyTagState(ids, tagId, desired);
    setTagMappings(readTagMappings());
    return outcome;
  }
  async function clearTagsForTargets(): Promise<BatchActionOutcome> {
    const ids = batch.active ? batchTargets() : [id];
    const outcome = await forEachTarget(ids, sessionId => {
      const before = readTagMappings();
      if (!(before[sessionId] || []).length) return;
      if (clearSessionTagsNative(sessionId) !== true) throw new Error("标签未能清除");
      const after = readTagMappings();
      if ((after[sessionId] || []).length) throw new Error("标签清除状态未能确认");
    }, "清除标签");
    setTagMappings(readTagMappings());
    return outcome;
  }
  async function saveTag() {
    const name = tagName.trim();
    if (!name) return true;
    if (editingTag && !batch.active) {
      if (updateSessionTagNative(editingTag.id, { name, color: tagColor }) !== true) throw new Error("标签未能保存");
      return true;
    }
    const tag = createSessionTagNative(name, tagColor);
    if (!tag?.id) throw new Error("标签未能创建");
    return applyTagState(batch.active ? batchTargets() : [id], tag.id, true);
  }
  function currentBatchPinStates(): boolean[] | null {
    if (!batch.ids.length) return null;
    if (executionEngine === "codex") {
      const states = batch.ids.map(sessionId => nativePinStateById.get(sessionId));
      return states.every((state): state is boolean => typeof state === "boolean") ? states : null;
    }
    const states = batch.ids.map(sessionId => batchRowStates[sessionId]?.pinned);
    return states.every((state): state is boolean => typeof state === "boolean") ? states : null;
  }
  async function toggleSinglePin() {
    const current = isBridgeCodex ? pinned === true : readSessionRowStateStrict(id).pinned;
    const target = !current;
    if (isBridgeCodex) {
      if (!onTogglePin || await onTogglePin(id) !== target) throw new Error("置顶操作未获得确认");
    } else {
      if (await executeSessionRowCommand(id, "pin") === false || readSessionRowStateStrict(id).pinned !== target) throw new Error("置顶状态未能确认");
      if (await persistPinnedToServerNative() !== true) throw new Error("置顶尚未获得保存确认");
    }
    setRowState(readSessionRowState(id));
    return true;
  }
  async function toggleBatchPin(): Promise<BatchActionOutcome> {
    const ids = batchTargets();
    const current = currentBatchPinStates();
    if (!current || current.length !== ids.length) throw new Error("无法确认全部所选会话的置顶状态");
    if (executionEngine === "codex" && !onTogglePin) throw new Error("原生置顶操作暂不可用");
    const target = !current.every(Boolean);
    const initial = new Map(ids.map((sessionId, index) => [sessionId, current[index]]));
    const outcome = await forEachTarget(ids, async sessionId => {
      if (initial.get(sessionId) === target) return;
      if (executionEngine === "codex") {
        if (await onTogglePin!(sessionId) !== target) throw new Error("原生置顶未确认");
      } else {
        if (await executeSessionRowCommand(sessionId, "pin") === false || readSessionRowStateStrict(sessionId).pinned !== target) {
          throw new Error("本地置顶状态未能确认");
        }
      }
    }, "置顶");
    if (outcome === true && executionEngine === "pi" && await persistPinnedToServerNative() !== true) {
      throw new Error("置顶尚未获得保存确认，请核对后重试");
    }
    try { setBatchRowStates(readBatchRowStates(ids)); } catch (e) { setError(e instanceof Error ? e.message : "无法刷新所选会话状态"); }
    return outcome;
  }
  async function setCodexNativeUnread(ids: string[], targetUnread: boolean): Promise<BatchActionOutcome> {
    const action = targetUnread ? "unread" : "read";
    const confirmed: string[] = [];
    const outcome = await forEachTarget(ids, async sessionId => {
      const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || body?.ok !== true || !body?.session || body.session.id !== sessionId || body.session.unread !== targetUnread) {
        throw new Error(typeof body?.error === "string" ? body.error : "原生未读状态未获得确认");
      }
      confirmed.push(sessionId);
    }, targetUnread ? "标为未读" : "标为已读");
    if (confirmed.length > 0) {
      if (onCodexUnreadSync) {
        onCodexUnreadSync(confirmed, targetUnread);
      } else {
        for (const sid of confirmed) {
          try { toggleSessionUnreadNative(sid, targetUnread); } catch { /* native state already confirmed */ }
        }
      }
      onRefresh?.();
    }
    return outcome;
  }
  async function setSingleUnread() {
    if (isBridgeCodex) {
      const currentUnread = typeof unread === "boolean" ? unread : readSessionRowState(id).unread;
      const target = !currentUnread;
      const outcome = await setCodexNativeUnread([id], target);
      if (outcome !== true) throw new Error(outcome.message);
      setRowState(readSessionRowState(id));
      return true;
    }
    const target = !readSessionRowStateStrict(id).unread;
    if (toggleSessionUnreadNative(id, target) !== target || readSessionRowStateStrict(id).unread !== target) {
      throw new Error("本地未读状态未能确认");
    }
    setRowState(readSessionRowState(id));
    return true;
  }
  async function toggleBatchUnread(): Promise<BatchActionOutcome> {
    const ids = batchTargets();
    if (executionEngine === "codex") {
      const allUnread = ids.every(sessionId => readSessionRowState(sessionId).unread);
      return setCodexNativeUnread(ids, !allUnread);
    }
    const states = ids.map(sessionId => readSessionRowStateStrict(sessionId).unread);
    const target = !states.every(Boolean);
    const outcome = await forEachTarget(ids, sessionId => {
      if (readSessionRowStateStrict(sessionId).unread === target) return;
      if (toggleSessionUnreadNative(sessionId, target) !== target || readSessionRowStateStrict(sessionId).unread !== target) {
        throw new Error("本地未读状态未能确认");
      }
    }, target ? "标为未读" : "标为已读");
    try { setBatchRowStates(readBatchRowStates(ids)); } catch (e) { setError(e instanceof Error ? e.message : "无法刷新所选会话状态"); }
    return outcome;
  }
  function blocksPermanentDelete(_ids: readonly string[]) {
    return false;
  }
  function unsupportedArchiveTargets(ids: readonly string[]) {
    return isBridgeCodex
      ? ids.some(sessionId => !isCodexArchiveSessionId(sessionId))
      : ids.some(sessionId => sessionId.startsWith("codex:") && !sessionId.startsWith("codex:native:"));
  }
  function assertArchiveTargets(ids: readonly string[]) {
    if (unsupportedArchiveTargets(ids)) throw new Error("会话来源与当前执行端不一致或格式无效；未发送归档请求，请重新选择同一来源的会话。");
  }
  async function verifyCodexArchiveTargets(ids: string[], clearBatchSelection = false) {
    assertArchiveTargets(ids);
    onArchiveStarted?.(id);
    const result = await reconcileCodexArchiveIntents(ids);
    if (clearBatchSelection) {
      for (const sessionId of result.confirmed) sessionMenuCall("TOGGLE_SESSION_BATCH_SELECT", sessionId, false, false);
    }
    if (result.confirmed.length) onRefresh?.();
    if (result.unresolved.length) {
      setArchiveCheckNeeded(true);
      throw new Error(`只读核对尚未确认 ${result.unresolved.length} 项；来源变化或列表未命中时会继续锁定，不会重发。`);
    }
    if (!result.confirmed.length) throw new Error("没有找到可核对的归档记录；请重新读取列表后再操作。");
    setArchiveCheckNeeded(false);
    setArchiveNotice(`只读核对已确认 ${result.confirmed.length} 项归档；未发送新的归档请求。`);
    return true;
  }
  async function verifyCodexArchiveBatch() {
    return verifyCodexArchiveTargets(batchTargets(), true);
  }
  async function archiveCodexTargets(ids: string[], clearBatchSelection = false) {
    assertArchiveTargets(ids);
    if (archiveCheckNeeded) throw new Error("归档结果仍待核对；请使用只读核对入口。");
    onArchiveStarted?.(id);
    const result = await archiveCodexBatch(ids);
    if (clearBatchSelection) {
      for (const sessionId of result.confirmed) sessionMenuCall("TOGGLE_SESSION_BATCH_SELECT", sessionId, false, false);
    }
    if (result.unconfirmed.length) {
      setArchiveCheckNeeded(true);
      const message = `已确认归档 ${result.confirmed.length} 项；${result.unconfirmed.length} 项结果未知，另有 ${result.notStarted.length} 项未开始。${result.error || "请只读核对，不要重发。"}`;
      setArchiveNotice(message);
      onRefresh?.();
      throw new Error(message);
    }
    if (result.error) {
      if (result.confirmed.length) onRefresh?.();
      const message = `已确认归档 ${result.confirmed.length} 项；${result.notStarted.length} 项未开始。${result.error}`;
      setArchiveNotice(message);
      throw new Error(message);
    }
    onRefresh?.();
    return true;
  }
  async function archiveBatch() {
    const ids = batchTargets();
    assertArchiveTargets(ids);
    if (executionEngine === "codex") {
      return archiveCodexTargets(ids, true);
    }
    onArchiveStarted?.(id);
    const archivedAt = Date.now();
    const targets = ids.map(sessionId => {
      const meta = archiveMetaById.get(sessionId);
      if (!meta) throw new Error("所选会话信息尚未就绪，请刷新后重试");
      return { ...meta, archivedAt };
    });
    const result = await archiveSessionsNative(targets);
    if (!result?.ok) {
      if (result?.pending) setArchiveCheckNeeded(true);
      throw new Error(result?.error || "归档未获服务端确认；本地意图已保留");
    }
    const manifest = getArchivedManifestNative();
    if (!Array.isArray(manifest) || !ids.every(sessionId => manifest.some(entry => (typeof entry === "string" ? entry : entry?.id) === sessionId))) {
      throw new Error("服务端已确认归档，但本地列表尚未同步；刷新后核对");
    }
    for (const sessionId of ids) sessionMenuCall("TOGGLE_SESSION_BATCH_SELECT", sessionId, false, false);
    onRefresh?.();
    return true;
  }
  async function archiveSingle() {
    assertArchiveTargets([id]);
    if (isBridgeCodex) {
      if (!isCodexArchiveSessionId(id)) throw new Error("Codex 会话来源格式无效；未发送归档请求");
      return archiveCheckNeeded
        ? verifyCodexArchiveTargets([id])
        : archiveCodexTargets([id]);
    }
    onArchiveStarted?.(id);
    await executeSessionRowCommand(id, "archive");
    if (isSessionRecentlyArchivedNative(id) !== true) throw new Error("归档状态未能确认");
    return true;
  }
  async function confirmDelete(kind: "single" | "batch") {
    if (blocksPermanentDelete(kind === "single" ? [id] : batch.ids)) {
      setError("测试会话删除能力未确认，未发送删除请求。");
      setConfirmation(null);
      return;
    }
    if (confirmation !== kind) { deleteArmedAt.current = performance.now(); setConfirmation(kind); return; }
    if (performance.now() - deleteArmedAt.current < DELETE_CONFIRM_MIN_ARM_MS) return;
    setDeletingKind(kind);
    setConfirmation(null);
    onArchiveStarted?.(id);
    if (kind === "single") {
      if (executionEngine === "codex" && isSyntheticDeleteFixtureId(id)) {
        void perform(async () => {
          if (executionEngine === "codex" && isSyntheticDeleteFixtureId(id) && !await readSyntheticDeleteCapability(id)) { setSyntheticDeleteAllowedId(null); throw new Error("合成会话删除能力已变化或未确认，未发送删除请求。"); }
          if (await executeSessionRowCommand(id, "delete") === false) throw new Error("删除未获得完成确认");
          if (executionEngine === "codex") onRefresh?.();
          return true;
        });
        return;
      }
      dispatchOptimisticSessionDelete([id], true);
      onClose();
      void (async () => {
        try {
          if (await executeSessionRowCommand(id, "delete") === false) throw new Error("删除未获得完成确认");
          if (executionEngine === "codex") onRefresh?.();
        } catch {
          dispatchOptimisticSessionDelete([id], false);
        }
      })();
      return;
    }
    let ids: string[];
    try { ids = batchTargets(); }
    catch (e) { setDeletingKind(null); setError(e instanceof Error ? e.message : "请先勾选会话"); return; }
    dispatchOptimisticSessionDelete(ids, true);
    try { sessionMenuCall("SET_SESSION_BATCH_MODE", false); } catch { /* ignore */ }
    onClose();
    void (async () => {
      try {
        const started = await sessionMenuCall<unknown>("EXECUTE_BATCH_DELETE_SESSIONS", ids);
        if (started === false) {
          dispatchOptimisticSessionDelete(ids, false);
          return;
        }
        const remaining = sessionMenuCall<string[]>("GET_SELECTED_BATCH_SESSION_IDS");
        const restoreIds = Array.isArray(remaining)
          ? remaining.filter(sessionId => ids.includes(sessionId))
          : [];
        if (restoreIds.length > 0) dispatchOptimisticSessionDelete(restoreIds, false);
      } catch {
        dispatchOptimisticSessionDelete(ids, false);
      }
    })();
  }
  function item(action: string, label: string, icon: string, handler: () => void, options: { danger?: boolean; confirming?: boolean; disabled?: boolean; title?: string } = {}) {
    return <button type="button" role="menuitem" data-action={action} key={action}
      title={options.confirming && (action === "delete" || action === "batch-delete") ? `永久删除所选会话${deleteIncludesChildren ? "及子会话" : ""}，无法撤销。再次确认才执行。` : options.title}
      aria-label={options.confirming && (action === "delete" || action === "batch-delete") ? `确认永久删除${action === "batch-delete" ? batch.ids.length + "个" : ""}会话${deleteIncludesChildren ? "及子会话" : ""}，无法撤销` : undefined}
      style={action === "delete" || action === "batch-delete" ? { height: 32, minHeight: 32, whiteSpace: "nowrap" } : undefined}
      aria-haspopup={action === "tags" ? "menu" : undefined}
      aria-expanded={action === "tags" ? view === action : undefined}
      onPointerEnter={event => { if (event.pointerType === "mouse" && !busy && !batch.busy && !options.disabled && (action === "tags") && view !== action) { hoverOpen.current = true; hoverClose.current = false; setConfirmation(null); handler(); } }}
      onKeyDown={event => { if ((action === "delete" || action === "batch-delete") && event.repeat) { event.preventDefault(); return; } if (event.key === "ArrowRight" && (action === "tags")) { event.preventDefault(); hoverClose.current = false; handler(); requestAnimationFrame(() => entryFocusTarget(".pi-native-session-submenu input, .pi-native-session-submenu button:not(:disabled)")?.focus()); } }}
      className={`pi-native-session-menu-item${options.danger ? " is-danger" : ""}${options.confirming ? " is-confirming" : ""}`}
      disabled={busy || batch.busy || options.disabled} onClick={event => {
        if (action === "tags" && event.detail === 0) soleTagButton.current?.focus({ preventScroll: true });
        handler();
      }}>
      <Icon name={icon} /><span>{label}</span>{(action === "tags") && <span className="pi-menu-chevron" aria-hidden="true">›</span>}
    </button>;
  }
  function group(label: string, children: ReactNode) {
    return <div role="group" aria-label={label}>{children}</div>;
  }
  const isPinned = executionEngine === "codex" ? pinned === true : rowState.pinned;
  const singleIsUnread = executionEngine === "codex" && typeof unread === "boolean" ? unread : rowState.unread;
  const batchAllUnread = batch.ids.length > 0 && batch.ids.every(sessionId => readSessionRowState(sessionId).unread);
  const batchPinStates = currentBatchPinStates();
  const batchPinReady = batchPinStates !== null && (executionEngine !== "codex" || Boolean(onTogglePin));
  const batchPinLabel = batchPinStates?.every(Boolean) ? "取消所选会话置顶" : "置顶所选会话";
  const batchHasTags = batch.ids.some(sessionId => (tagMappings[sessionId] || []).length > 0);
  const canUseBatchActions = batch.active && batch.ids.length > 0;
  const hasUnsupportedCodexArchiveTargets = unsupportedArchiveTargets(batch.ids);
  const deleteIncludesChildren = executionEngine === "codex" || (batch.active ? batch.ids : [id]).some(sessionId => sessionId.startsWith("codex:"));
  const singleDeleteBlocked = blocksPermanentDelete([id]);
  const batchDeleteBlocked = blocksPermanentDelete(batch.ids);
  return createPortal(<div ref={root} role="menu" aria-label={batch.active ? "批量会话操作" : "会话操作"} data-pi-native-session-menu="true"
    className="pi-native-session-cascade"
    onContextMenu={e => { e.preventDefault(); e.stopPropagation(); }} onClick={e => e.stopPropagation()}
    onPointerDownCapture={() => { releaseGuard.current = null; }}
    onClickCapture={event => {
      const guard = releaseGuard.current;
      if (!guard || event.detail === 0) return;
      const pointerId = (event.nativeEvent as globalThis.MouseEvent & { pointerId?: number }).pointerId;
      const matchingPointer = typeof pointerId === "number" && pointerId >= 0
        ? pointerId === guard.pointerId
        : Math.hypot(event.clientX - guard.x, event.clientY - guard.y) <= 10;
      if (performance.now() - guard.at <= 700 && matchingPointer) { event.preventDefault(); event.stopPropagation(); }
      releaseGuard.current = null;
    }}
    onKeyDown={event => {
      event.stopPropagation();
      if ((event.target as HTMLElement).matches("input")) return;
      const panel = (event.target as HTMLElement).closest("[data-menu-panel]") || root.current;
      if (event.key === "ArrowLeft" && panel !== root.current?.firstElementChild) { event.preventDefault(); if (editingTag) { closeTagEditor(true); } else { returnToTagsTrigger.current = true; hoverClose.current = false; setView("main"); closeTagEditor(); root.current?.querySelector<HTMLElement>('[data-action="tags"]')?.focus(); } return; }
      const controls = Array.from(panel?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') || []);
      const index = controls.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === "ArrowDown" ? (index + 1) % controls.length : event.key === "ArrowUp" ? (index - 1 + controls.length) % controls.length : event.key === "Home" ? 0 : event.key === "End" ? controls.length - 1 : -1;
      if (next >= 0) { event.preventDefault(); controls[next]?.focus(); }
    }}>
    <div ref={mainPanelRef} className="pi-native-session-menu pi-native-session-main" data-menu-panel="main" style={{ left: position.x, top: position.y, maxHeight: position.maxHeight }}>
    {batch.active && <div className="pi-native-session-menu-header">
      <span title={`当前勾选 ${batch.ids.length} 个会话`}>{`批量操作 · 所选 ${batch.ids.length} 项`}</span>
    </div>}
    {batch.active && batch.ids.length === 0 && <div className="pi-native-session-menu-note" role="status">当前没有勾选会话，请先在列表中选择。</div>}
    {<>

      {batch.active ? <>
        {group("批量操作", <>
          {item("batch-pin", batchPinLabel, "pin", () => void perform(toggleBatchPin), { disabled: !canUseBatchActions || !batchPinReady, title: executionEngine === "codex" && !batchPinReady ? "所选会话中有项目不支持原生置顶或状态不可用" : undefined })}
          {item("batch-unread", batchAllUnread ? "标为已读" : "标为未读", "read", () => void perform(toggleBatchUnread), { disabled: !canUseBatchActions })}
          {item("tags", "会话标签（应用于所选会话）", "tags", () => { setConfirmation(null); try { loadTags(); setView("tags"); setError(""); } catch (e) { setError(e instanceof Error ? e.message : "会话标签暂不可用"); } }, { disabled: !canUseBatchActions })}
          {item("archive", archiveCheckNeeded ? "只读核对归档结果" : executionEngine === "codex" ? "归档所选会话（可恢复）" : "归档所选会话", "archive", () => void perform(archiveCheckNeeded ? verifyCodexArchiveBatch : archiveBatch, !archiveCheckNeeded), {
            disabled: !canUseBatchActions || hasUnsupportedCodexArchiveTargets || (executionEngine !== "codex" && !batch.ids.every(sessionId => archiveMetaById.has(sessionId))),
            title: hasUnsupportedCodexArchiveTargets ? "会话来源混合或格式无效；请重新选择同一来源的会话" : archiveCheckNeeded ? "只查询同一连接版本的归档列表，不发送新请求" : undefined,
          })}
          {item("batch-copy", `复制所选会话链接（${batch.ids.length} 项）`, "link", () => void perform(async () => {
            await copyText(batchTargets().map(sessionId => `${location.origin}/?session=${encodeURIComponent(sessionId)}`).join("\n"));
            return true;
          }), { disabled: !canUseBatchActions })}
          {item("batch-delete", batchDeleteBlocked ? "永久删除（安全保护）" : deletingKind === "batch" ? "正在删除…" : confirmation === "batch" ? (deleteIncludesChildren ? "删除含子会话（不可撤销）" : "确认永久删除（不可撤销）") : `删除所选会话（${batch.ids.length} 项）`, "delete", () => void confirmDelete("batch"), { danger: true, confirming: confirmation === "batch" || deletingKind === "batch", disabled: batchDeleteBlocked || !canUseBatchActions, title: batchDeleteBlocked ? "尚不能锁定完整子会话范围，可先归档" : undefined })}
          {item("batch-all", "全选会话", "batch", () => void perform(() => { sessionMenuCall("TOGGLE_SELECT_ALL_BATCH", true); return true; }))}
          {item("exit-multi-select", "退出多选", "batch", () => {
            try {
              sessionMenuCall("SET_SESSION_BATCH_MODE", false);
              onClose();
            } catch (e) {
              setError(e instanceof Error ? e.message : "无法退出多选");
            }
          })}

        </>)}
        {group("批量操作", <>
          {item("rename", "重命名会话（请退出批量选择）", "rename", () => {}, { disabled: true })}

        </>)}
      </> : <>
        {group("常用", <>
          {item("pin", isPinned ? "取消置顶" : "置顶会话", "pin", () => void perform(toggleSinglePin))}
          {item("toggle-unread", singleIsUnread ? "标为已读" : "标为未读", "read", () => void perform(setSingleUnread))}
          {item("rename", "重命名会话", "rename", () => { onClose(); onRename(); })}
          {item("delete", singleDeleteBlocked ? "永久删除（安全保护）" : deletingKind === "single" ? "正在删除…" : confirmation === "single" ? (deleteIncludesChildren ? "删除含子会话（不可撤销）" : "确认永久删除（不可撤销）") : "删除会话", "delete", () => void confirmDelete("single"), { danger: true, confirming: confirmation === "single" || deletingKind === "single", disabled: singleDeleteBlocked, title: singleDeleteBlocked ? "尚不能锁定完整子会话范围，可先归档" : undefined })}
        </>)}
        {group("整理", <>
          {item("tags", "会话标签", "tags", () => { setConfirmation(null); try { loadTags(); setView("tags"); setError(""); } catch (e) { setError(e instanceof Error ? e.message : "会话标签暂不可用"); } })}
          {item("archive", executionEngine === "codex" && archiveCheckNeeded ? "只读核对归档结果" : executionEngine === "codex" ? "归档（可恢复）" : "归档会话", "archive", () => void perform(archiveSingle, !(executionEngine === "codex" && archiveCheckNeeded)), {
            disabled: unsupportedArchiveTargets([id]),
            title: unsupportedArchiveTargets([id]) ? "会话来源与当前执行端不一致或格式无效；未发送归档请求" : executionEngine === "codex" && archiveCheckNeeded ? "只查询同一连接版本的归档列表，不发送新请求" : undefined,
          })}
          {item("multi-select", "多选", "batch", () => {
            try {
              sessionMenuCall("SET_SESSION_BATCH_MODE", true);
              sessionMenuCall("TOGGLE_SESSION_BATCH_SELECT", id, true, false);
              onClose();
            } catch (e) {
              setError(e instanceof Error ? e.message : "多选状态暂不可用");
            }
          })}
        </>)}
        {group("分享", <>
          {onHandoff && executionEngine !== "codex" && executionEngine !== "acp" && item("handoff", "交接新会话", "handoff", () => { onClose(); onHandoff(); })}
          {onShare && !isBridgeCodex && item("share", "分享只读链接", "share", () => { onClose(); onShare(); })}
          {onInsertIntoChat && !isBridgeCodex && item("insert-into-chat", "插入到对话", "chat", () => { suppressFocusRestore.current = true; onInsertIntoChat(); onClose(); })}
          {item("copy-link", "复制会话链接", "link", () => void perform(async () => { await copyText(`${location.origin}/?session=${encodeURIComponent(id)}`); return true; }, true))}
        </>)}

      </>}
    </>}
    {!batch.active && isBridgeCodex && <><CodexReconcileAction key={id} id={id} refreshKey={busy} /><CodexRestoreAction key={"restore:"+id} id={id} refreshKey={busy} /></>}
    {archiveNotice && <div role="status">{archiveNotice}</div>}
    {error && <div role="alert" className="pi-native-session-menu-error">{error}</div>}
    </div>
    {view === "tags" && <div ref={tagsPanelRef} className="pi-native-session-menu pi-native-session-submenu pi-native-session-menu-tags" data-menu-panel="tags" style={panelPositions.tags} role="menu" aria-label="会话标签">
      <button type="button" className="pi-menu-back" onClick={() => { setView("main"); closeTagEditor(); }}>‹ 返回</button>
      {batch.active && <div className="pi-native-session-menu-note" role="note">标签归属按全部所选统一添加或移除；混合状态会统一添加。标签名称与删除影响所有会话，批量模式下不提供。</div>}
      {tags.length > 12 && <input aria-label="搜索会话标签" placeholder="搜索标签" value={query} onChange={e => setQuery(e.target.value)} />}
      {tags.filter(tag => (tags.length <= 12 || tag.name.toLocaleLowerCase().includes(query.toLocaleLowerCase()))).map(tag => {
        const selectedCount = batch.active
          ? batch.ids.filter(sessionId => (tagMappings[sessionId] || []).includes(tag.id)).length
          : (selectedTags.includes(tag.id) ? 1 : 0);
        const total = batch.active ? batch.ids.length : 1;
        const checked = total > 0 && selectedCount === total;
        const mixed = selectedCount > 0 && selectedCount < total;
        const tagLabel = batch.active ? mixed ? `${tag.name} · 统一添加` : checked ? `${tag.name} · 全部移除` : `${tag.name} · 全部添加` : tag.name;
        return <div className={`pi-native-session-menu-tag-row${checked ? " is-selected" : ""}`} key={tag.id}>
          <button ref={tags.length === 1 ? soleTagButton : undefined} type="button" role="menuitemcheckbox" aria-checked={mixed ? "mixed" : checked} disabled={busy || batch.busy || (batch.active && !canUseBatchActions)}
            onClick={() => void perform(() => toggleTagForTargets(tag.id), true, "tags")}>
            <span className="pi-native-session-menu-tag-dot" style={{ background: tag.color }} aria-hidden="true" />
            <span className="pi-native-session-menu-tag-name">{tagLabel}</span>
            <span className="pi-native-session-menu-tag-check" style={checked || mixed ? { color: checked ? tag.color : "var(--text-muted)" } : undefined} aria-hidden="true">{mixed ? "−" : checked ? "✓" : ""}</span>
          </button>
          {!batch.active && <button type="button" className="pi-native-session-menu-tag-edit" data-edit-tag="true" aria-label={`编辑标签 ${tag.name}`} title="编辑标签" disabled={busy || batch.busy}
            onClick={event => { event.stopPropagation(); openTagEditor(tag, event.currentTarget); }}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={PATHS.rename} /></svg>
          </button>}
        </div>;
      })}
      {!tags.some(tag => (tags.length <= 12 || tag.name.toLocaleLowerCase().includes(query.toLocaleLowerCase()))) && <p>没有匹配的标签</p>}
      {!editingTag && (<form className="pi-native-session-menu-tag-form" onSubmit={event => { event.preventDefault(); if (tagName.trim()) void perform(saveTag, true, "tags"); }}>
        <input aria-label="标签名称" placeholder={editingTag && !batch.active ? "编辑标签" : batch.active ? "新标签名称（添加到所选）" : "新标签名称"}
          value={tagName} onChange={e => setTagName(e.target.value)} maxLength={40} disabled={busy || batch.busy || (batch.active && Boolean(editingTag))} />
        <input type="color" aria-label="标签颜色" value={/^#[0-9a-f]{6}$/i.test(tagColor) ? tagColor : "#60a5fa"} onChange={e => setTagColor(e.target.value)} disabled={busy || batch.busy || (batch.active && Boolean(editingTag))} />
        <button type="submit" disabled={busy || batch.busy || !tagName.trim() || (batch.active && !canUseBatchActions)}>{editingTag && !batch.active ? "保存" : batch.active ? "添加到所选" : "添加"}</button>
      </form>)}
      {item("tags-clear", batch.active ? "清除所选会话的标签" : "清除此会话的标签", "tags", () => void perform(clearTagsForTargets, true, "tags"), {
        disabled: batch.active ? !canUseBatchActions || !batchHasTags : selectedTags.length === 0,
      })}
    </div>}
    {editingTag && view === "tags" && !batch.active && <div ref={editorPanelRef} className="pi-native-session-menu pi-native-session-submenu pi-native-session-editor" data-menu-panel="editor" style={panelPositions.editor} role="menu" aria-label={`编辑标签 ${editingTag.name}`}>
      <button type="button" className="pi-menu-back" onClick={() => closeTagEditor()}>‹ 返回标签</button>
      <div className="pi-native-session-menu-group-label">{`编辑标签 · ${editingTag.name}`}</div>
      <form className="pi-native-session-menu-tag-form" onSubmit={event => { event.preventDefault(); if (tagName.trim()) void perform(saveTag, true, "tags"); }}>
        <input aria-label="标签名称" placeholder={editingTag && !batch.active ? "编辑标签" : batch.active ? "新标签名称（添加到所选）" : "新标签名称"}
          value={tagName} onChange={e => setTagName(e.target.value)} maxLength={40} disabled={busy || batch.busy || (batch.active && Boolean(editingTag))} />
        <input type="color" aria-label="标签颜色" value={/^#[0-9a-f]{6}$/i.test(tagColor) ? tagColor : "#60a5fa"} onChange={e => setTagColor(e.target.value)} disabled={busy || batch.busy || (batch.active && Boolean(editingTag))} />
        <button type="submit" disabled={busy || batch.busy || !tagName.trim() || (batch.active && !canUseBatchActions)}>{editingTag && !batch.active ? "保存" : batch.active ? "添加到所选" : "添加"}</button>
      </form>
      {editingTag && !batch.active && <>
        {item("tag-edit-cancel", "取消编辑", "tags", () => closeTagEditor(true))}
        {item("tag-delete", deletingKind === "tag" ? "正在删除…" : removeTag === editingTag.id ? "确认删除标签（所有会话）" : "删除此标签（所有会话）", "delete", () => {
          if (removeTag !== editingTag.id) { setRemoveTag(editingTag.id); return; }
          setDeletingKind("tag");
          setRemoveTag(null);
          void perform(() => {
            const result = deleteSessionTagNative(editingTag.id);
            if (result !== true) throw new Error("标签未能删除");
            return true;
          }, true, "tags");
        }, { danger: true, confirming: removeTag === editingTag.id || deletingKind === "tag" })}
      </>}
    </div>}
  </div>, document.body);
}
