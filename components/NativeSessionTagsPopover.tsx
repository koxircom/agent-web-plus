"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";

export interface TagDefinition {
  id: string;
  name: string;
  color: string;
}

export interface OpenSessionTagsPopoverOptions {
  sessionId: string;
  triggerItem?: HTMLElement | null;
  clientX?: number;
  clientY?: number;
  triggerRect?: DOMRect | { left: number; right: number; top: number; bottom: number; width: number } | null;
  readDefinitions: () => TagDefinition[];
  getSessionTagIds: (sessionId: string) => string[];
  getRecommendedColor: (tags: TagDefinition[]) => { color: string };
  toggleSessionTag: (sessionId: string, tagId: string) => void;
  createSessionTag: (name: string, color: string) => TagDefinition | null;
  clearSessionTags: (sessionId: string) => void;
  openManageTags: () => void;
  showToast: (msg: string) => void;
  closeMenu?: () => void;
  onSyncTriggerClass?: (item: HTMLElement | null, open: boolean) => void;
}

export function computeTagsPopoverPosition(
  popoverWidth: number,
  popoverHeight: number,
  viewport: { left: number; top: number; width: number; height: number },
  rect?: { left: number; right: number; top: number; width: number } | null,
  pointer?: { clientX?: number; clientY?: number } | null,
): { left: number; top: number } {
  const padding = 8;
  const { left, top, width, height } = viewport;
  let x = left + 100;
  let y = top + 100;
  if (rect && rect.width > 0) {
    x =
      rect.right + popoverWidth + padding <= left + width
        ? rect.right + 2
        : rect.left - popoverWidth - 2 >= left + padding
          ? rect.left - popoverWidth - 2
          : left + width - popoverWidth - padding;
    y = rect.top - 4;
  } else if (pointer) {
    x = (pointer.clientX || 0) + 4;
    y = (pointer.clientY || 0) - 4;
  }
  x = Math.max(left + padding, Math.min(x, left + width - popoverWidth - padding));
  y = Math.max(top + padding, Math.min(y, top + height - popoverHeight - padding));
  return { left: Math.round(x), top: Math.round(y) };
}

export function NativeSessionTagsPopover() {
  const [opts, setOpts] = useState<OpenSessionTagsPopoverOptions | null>(null);
  const [query, setQuery] = useState("");
  const [version, setVersion] = useState(0);
  const [pos, setPos] = useState<{ left: number; top: number; maxWidth: number; maxHeight: number }>({
    left: 100,
    top: 100,
    maxWidth: 400,
    maxHeight: 400,
  });
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const isComposingRef = useRef(false);
  const hoverCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const closePopover = useCallback(
    (alsoCloseMenu = false) => {
      if (hoverCloseTimerRef.current) {
        clearTimeout(hoverCloseTimerRef.current);
        hoverCloseTimerRef.current = null;
      }
      setOpts((prev) => {
        if (prev) {
          prev.onSyncTriggerClass?.(prev.triggerItem ?? null, false);
          if (alsoCloseMenu) prev.closeMenu?.();
        }
        return null;
      });
      setQuery("");
    },
    [],
  );

  const reposition = useCallback(() => {
    if (!opts || !popoverRef.current || typeof window === "undefined") return;
    const padding = 8;
    const vp = window.visualViewport;
    const viewport = {
      left: vp?.offsetLeft || 0,
      top: vp?.offsetTop || 0,
      width: vp?.width || window.innerWidth,
      height: vp?.height || window.innerHeight,
    };
    const rect =
      opts.triggerItem && opts.triggerItem.isConnected
        ? opts.triggerItem.getBoundingClientRect()
        : opts.triggerRect;
    const nextPos = computeTagsPopoverPosition(
      popoverRef.current.offsetWidth,
      popoverRef.current.offsetHeight,
      viewport,
      rect,
      opts.clientX !== undefined || opts.clientY !== undefined
        ? { clientX: opts.clientX, clientY: opts.clientY }
        : null,
    );
    setPos({
      left: nextPos.left,
      top: nextPos.top,
      maxWidth: Math.max(0, viewport.width - padding * 2),
      maxHeight: Math.max(0, viewport.height - padding * 2),
    });
  }, [opts]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const w = window as unknown as Record<string, unknown>;
    w.__PI_ENH_OPEN_NATIVE_SESSION_TAGS_POPOVER__ = (
      nextOpts: OpenSessionTagsPopoverOptions,
    ) => {
      if (hoverCloseTimerRef.current) {
        clearTimeout(hoverCloseTimerRef.current);
        hoverCloseTimerRef.current = null;
      }
      setOpts((prev) => {
        if (prev && prev.sessionId === nextOpts.sessionId) {
          nextOpts.onSyncTriggerClass?.(nextOpts.triggerItem ?? null, true);
          return { ...nextOpts };
        }
        prev?.onSyncTriggerClass?.(prev.triggerItem ?? null, false);
        nextOpts.onSyncTriggerClass?.(nextOpts.triggerItem ?? null, true);
        setQuery("");
        setVersion((v) => v + 1);
        return nextOpts;
      });
      return true;
    };
    w.__PI_ENH_CLOSE_NATIVE_SESSION_TAGS_POPOVER__ = (alsoCloseMenu = false) => {
      closePopover(Boolean(alsoCloseMenu));
    };
    return () => {
      delete w.__PI_ENH_OPEN_NATIVE_SESSION_TAGS_POPOVER__;
      delete w.__PI_ENH_CLOSE_NATIVE_SESSION_TAGS_POPOVER__;
    };
  }, [closePopover]);

  useEffect(() => {
    if (!opts) return;
    reposition();
    window.addEventListener("resize", reposition);
    window.visualViewport?.addEventListener("resize", reposition);
    window.visualViewport?.addEventListener("scroll", reposition);
    const onPointerDown = (evt: PointerEvent) => {
      const target = evt.target as Node | null;
      const menuEl = document.querySelector(".pi-enh-menu");
      if (
        popoverRef.current &&
        !popoverRef.current.contains(target) &&
        !opts.triggerItem?.contains?.(target) &&
        !(menuEl && menuEl.contains(target))
      ) {
        closePopover(false);
      }
    };
    const onKeyDown = (evt: KeyboardEvent) => {
      if (evt.key === "Escape") {
        evt.stopPropagation();
        closePopover(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    const onTagsChanged = () => { setVersion((v) => v + 1); };
    window.addEventListener("pi:session-tag-filter-change", onTagsChanged);
    window.addEventListener("pi-enh-session-tags-change", onTagsChanged);
    window.addEventListener("storage", onTagsChanged);
    return () => {
      window.removeEventListener("resize", reposition);
      window.visualViewport?.removeEventListener("resize", reposition);
      window.visualViewport?.removeEventListener("scroll", reposition);
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pi:session-tag-filter-change", onTagsChanged);
      window.removeEventListener("pi-enh-session-tags-change", onTagsChanged);
      window.removeEventListener("storage", onTagsChanged);
    };
  }, [opts, reposition, closePopover]);

  useEffect(() => {
    if (opts) reposition();
  }, [opts, query, version, reposition]);

  const allTags = useMemo(() => {
    void version;
    return opts ? opts.readDefinitions() : [];
  }, [opts, version]);

  const currentTagIds = useMemo(() => {
    void version;
    return new Set(opts ? opts.getSessionTagIds(opts.sessionId) : []);
  }, [opts, version]);

  const recommended = useMemo(
    () => (opts ? opts.getRecommendedColor(allTags) : { color: "#3b82f6" }),
    [opts, allTags],
  );

  if (!opts || typeof document === "undefined") return null;

  const trimmed = query.trim();
  const q = trimmed.toLowerCase();
  const filtered = allTags.filter((t) => t.name.toLowerCase().includes(q));
  const exactMatch = allTags.some((t) => t.name.toLowerCase() === q);

  const handleInputKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation();
    if (e.key === "Enter") {
      if (
        isComposingRef.current ||
        e.nativeEvent.isComposing ||
        e.keyCode === 229
      ) {
        return;
      }
      e.preventDefault();
      if (!trimmed) return;
      const exact = allTags.find((t) => t.name.toLowerCase() === q);
      if (exact) {
        opts.toggleSessionTag(opts.sessionId, exact.id);
        opts.showToast(`已为会话打上「${exact.name}」标签`);
        closePopover(true);
      } else {
        const created = opts.createSessionTag(trimmed, recommended.color);
        if (created) {
          opts.toggleSessionTag(opts.sessionId, created.id);
          setQuery("");
          setVersion((v) => v + 1);
          opts.showToast(`已创建并为会话打上「${created.name}」标签`);
          closePopover(true);
        }
      }
    } else if (e.key === "Escape") {
      e.stopPropagation();
      closePopover(false);
    }
  };

  return createPortal(
    <div
      ref={popoverRef}
      className="pi-enh-session-tags-popover"
      role="dialog"
      aria-label="会话标签选择器"
      data-session-id={opts.sessionId}
      data-pi-native-tags-popover="true"
      style={{
        left: `${pos.left}px`,
        top: `${pos.top}px`,
        maxWidth: `${pos.maxWidth}px`,
        maxHeight: `${pos.maxHeight}px`,
      }}
      onMouseEnter={() => {
        if (hoverCloseTimerRef.current) {
          clearTimeout(hoverCloseTimerRef.current);
          hoverCloseTimerRef.current = null;
        }
        opts.onSyncTriggerClass?.(opts.triggerItem ?? null, true);
      }}
      onMouseLeave={() => {
        if (
          document.activeElement &&
          popoverRef.current?.contains(document.activeElement)
        ) {
          return;
        }
        hoverCloseTimerRef.current = setTimeout(() => {
          if (
            document.activeElement &&
            popoverRef.current?.contains(document.activeElement)
          ) {
            return;
          }
          closePopover(false);
        }, 220);
      }}
    >
      <div className="pi-enh-tags-search-box">
        <input
          ref={searchInputRef}
          type="text"
          className="pi-enh-tags-search-input"
          placeholder="搜索或快速新建标签..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onCompositionStart={() => {
            isComposingRef.current = true;
          }}
          onCompositionEnd={() => {
            isComposingRef.current = false;
          }}
          onKeyDown={handleInputKeyDown}
          onKeyUp={(e) => e.stopPropagation()}
          onFocus={() => opts.onSyncTriggerClass?.(opts.triggerItem ?? null, true)}
          onBlur={() => {
            setTimeout(() => {
              const isHovering =
                popoverRef.current?.matches?.(":hover") ||
                opts.triggerItem?.matches?.(":hover");
              if (
                !isHovering &&
                (!document.activeElement ||
                  !popoverRef.current?.contains(document.activeElement))
              ) {
                closePopover(false);
              }
            }, 150);
          }}
        />
      </div>
      <div className="pi-enh-tags-list" role="listbox">
        {q && !exactMatch && (
          <div
            className="pi-enh-tag-option pi-enh-tag-create-option"
            data-tag-name={trimmed}
            onClick={() => {
              const created = opts.createSessionTag(trimmed, recommended.color);
              if (created) {
                opts.toggleSessionTag(opts.sessionId, created.id);
                opts.showToast(`已创建并为会话打上「${created.name}」标签`);
                closePopover(true);
              }
            }}
          >
            <span
              className="pi-enh-tag-dot"
              style={{ "--pi-tag-accent": recommended.color } as CSSProperties}
            />
            <span className="pi-enh-tag-name">+ 创建新标签 &quot;{trimmed}&quot;</span>
          </div>
        )}
        {filtered.length === 0 && !q ? (
          <div className="pi-enh-tag-empty">暂无标签，可输入上方文字直接创建</div>
        ) : (
          filtered.map((tag) => {
            const selected = currentTagIds.has(tag.id);
            return (
              <div
                key={tag.id}
                className={`pi-enh-tag-option${selected ? " is-selected" : ""}`}
                data-tag-id={tag.id}
                onClick={() => {
                  opts.toggleSessionTag(opts.sessionId, tag.id);
                  opts.showToast(
                    selected
                      ? `已移除会话「${tag.name}」标签`
                      : `已为会话打上「${tag.name}」标签`,
                  );
                  closePopover(true);
                }}
              >
                <span
                  className="pi-enh-tag-dot"
                  style={{ "--pi-tag-accent": tag.color } as CSSProperties}
                />
                <span className="pi-enh-tag-name">{tag.name}</span>
                <span className="pi-enh-tag-check">{selected ? "✓" : ""}</span>
              </div>
            );
          })
        )}
      </div>
      <div className="pi-enh-tags-popover-footer">
        <button
          type="button"
          className="pi-enh-tags-footer-btn pi-enh-tags-manage-btn"
          data-action="manage-tags"
          onClick={() => {
            closePopover(true);
            opts.openManageTags();
          }}
        >
          <span>标签管理</span>
        </button>
        <button
          type="button"
          className="pi-enh-tags-footer-btn pi-enh-tags-clear-btn"
          data-action="clear-tags"
          onClick={() => {
            opts.clearSessionTags(opts.sessionId);
            opts.showToast("已清除会话所有标签");
            closePopover(true);
          }}
        >
          清除所有标签
        </button>
      </div>
    </div>,
    document.body,
  );
}
