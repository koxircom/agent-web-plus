import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { isEnhancementPluginEnabled as isEnhancementChatPluginEnabled } from "@/lib/enhancement-chat-bridge";
import { isEnhancementPluginFastActive } from "@/lib/enhancement-settings.generated";
import {
  ENHANCEMENT_SETTINGS_STORAGE_KEY,
  SESSION_SEARCH_PREFERENCES_EVENT,
  SESSION_SEARCH_SHORTCUT_STORAGE_KEY,
} from "./SessionSidebarPrimitives";

export function useSessionSidebarSearchState(options: {
  onFocusComposer?: () => void;
  setWtDropdownOpen: Dispatch<SetStateAction<boolean>>;
}) {
  const { onFocusComposer, setWtDropdownOpen } = options;
  const [sessionSearchOpen, setSessionSearchOpen] = useState(false);
  const [sessionSearchShortcutEnabled, setSessionSearchShortcutEnabled] = useState(true);
  const [sessionSearchQuery, setSessionSearchQuery] = useState("");
  const [hasActiveSearchTagFilter, setHasActiveSearchTagFilter] = useState(false);

  useEffect(() => {
    if (sessionSearchOpen) {
      void import("../SessionSearch");
    }
  }, [sessionSearchOpen]);

  useEffect(() => {
    const syncTagFilter = () => {
      try {
        const win = window as unknown as { __PI_ENH_GET_SEARCH_TAG_FILTER_STATE__?: () => { enabled?: boolean; activeTagId?: string } };
        const state = win.__PI_ENH_GET_SEARCH_TAG_FILTER_STATE__?.();
        setHasActiveSearchTagFilter(Boolean(state?.enabled && state?.activeTagId && state.activeTagId !== "all"));
      } catch {
        setHasActiveSearchTagFilter(false);
      }
    };
    window.addEventListener("pi:session-tag-filter-change", syncTagFilter);
    return () => window.removeEventListener("pi:session-tag-filter-change", syncTagFilter);
  }, []);

  const sessionSearchInputRef = useRef<HTMLInputElement>(null);
  const selectSearchOnOpenRef = useRef(false);
  const sessionSearchActive = sessionSearchOpen && Boolean(sessionSearchQuery.trim());

  useEffect(() => {
    const syncFromPreferences = () => setSessionSearchShortcutEnabled(isEnhancementChatPluginEnabled("session-search-shortcut"));
    const syncFromStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== ENHANCEMENT_SETTINGS_STORAGE_KEY && event.key !== SESSION_SEARCH_SHORTCUT_STORAGE_KEY) return;
      setSessionSearchShortcutEnabled(isEnhancementPluginFastActive("session-search-shortcut"));
    };

    syncFromPreferences();
    window.addEventListener(SESSION_SEARCH_PREFERENCES_EVENT, syncFromPreferences);
    window.addEventListener("storage", syncFromStorage);
    return () => {
      window.removeEventListener(SESSION_SEARCH_PREFERENCES_EVENT, syncFromPreferences);
      window.removeEventListener("storage", syncFromStorage);
    };
  }, []);

  useLayoutEffect(() => {
    if (!sessionSearchOpen || !selectSearchOnOpenRef.current) return;
    selectSearchOnOpenRef.current = false;
    sessionSearchInputRef.current?.focus();
    sessionSearchInputRef.current?.select();
  }, [sessionSearchOpen]);

  useEffect(() => {
    if (!sessionSearchShortcutEnabled) return;
    const handleShortcut = (event: globalThis.KeyboardEvent) => {
      if (!isEnhancementChatPluginEnabled("session-search-shortcut")) return;
      if (event.isComposing || event.keyCode === 229 || !(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (event.key.toLowerCase() !== "f" && event.code !== "KeyF" && event.keyCode !== 70) return;
      if (document.querySelector('.settings-dialog-backdrop, [role="dialog"]')) return;
      const targetEl = event.target as HTMLElement | null;
      const hasActiveChatViewport = Boolean(document.querySelector("[data-pi-native-scroll-owner]"));
      const insideSidebar = Boolean(targetEl?.closest?.("#session-sidebar"));
      // Ctrl+Shift+F always toggles sidebar search; plain Ctrl+F defers to in-session find when a chat is open unless already focused inside sidebar.
      if (!event.shiftKey && hasActiveChatViewport && !insideSidebar) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      if (sessionSearchOpen) {
        setSessionSearchOpen(false);
        onFocusComposer?.();
      } else {
        selectSearchOnOpenRef.current = true;
        setSessionSearchOpen(true);
      }
      setWtDropdownOpen(false);
    };
    document.addEventListener("keydown", handleShortcut, true);
    return () => document.removeEventListener("keydown", handleShortcut, true);
  }, [onFocusComposer, sessionSearchOpen, sessionSearchShortcutEnabled, setWtDropdownOpen]);

  return {
    sessionSearchOpen,
    setSessionSearchOpen,
    sessionSearchShortcutEnabled,
    sessionSearchQuery,
    setSessionSearchQuery,
    hasActiveSearchTagFilter,
    sessionSearchInputRef,
    sessionSearchActive,
  };
}
