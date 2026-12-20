"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";

export interface ConfigEntityPickerProps {
  pickerId: string;
  ariaLabel: string;
  triggerLeading?: ReactNode;
  triggerLabel?: ReactNode;
  triggerSublabel?: ReactNode;
  triggerBadge?: ReactNode;
  placeholder?: string;
  actions?: ReactNode;
  searchable?: boolean;
  searchPlaceholder?: string;
  searchAriaLabel?: string;
  searchValue?: string;
  onSearchChange?: (next: string) => void;
  open?: boolean;
  onOpenChange?: (next: boolean) => void;
  triggerRef?: Ref<HTMLButtonElement>;
  barClassName?: string;
  menuClassName?: string;
  children: ReactNode | ((helpers: { close: () => void }) => ReactNode);
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (!ref) return;
  if (typeof ref === "function") {
    ref(value);
  } else {
    (ref as { current: T | null }).current = value;
  }
}

export function ConfigEntityPicker({
  pickerId,
  ariaLabel,
  triggerLeading,
  triggerLabel,
  triggerSublabel,
  triggerBadge,
  placeholder,
  actions,
  searchable = false,
  searchPlaceholder,
  searchAriaLabel,
  searchValue,
  onSearchChange,
  open: controlledOpen,
  onOpenChange,
  triggerRef: externalTriggerRef,
  barClassName,
  menuClassName,
  children,
}: ConfigEntityPickerProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isOpen = controlledOpen ?? uncontrolledOpen;
  const barRef = useRef<HTMLDivElement>(null);
  const internalTriggerRef = useRef<HTMLButtonElement>(null);
  const listboxId = useId();
  const [menuMaxHeight, setMenuMaxHeight] = useState<number | null>(null);

  const setOpenState = useCallback(
    (next: boolean) => {
      if (controlledOpen === undefined) {
        setUncontrolledOpen(next);
      }
      onOpenChange?.(next);
      if (!next && onSearchChange) {
        onSearchChange("");
      }
    },
    [controlledOpen, onOpenChange, onSearchChange],
  );

  const close = useCallback(() => {
    setOpenState(false);
  }, [setOpenState]);

  const setTriggerRefs = useCallback(
    (node: HTMLButtonElement | null) => {
      internalTriggerRef.current = node;
      assignRef(externalTriggerRef, node);
    },
    [externalTriggerRef],
  );

  useEffect(() => {
    if (!isOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!barRef.current?.contains(event.target as Node)) {
        close();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();
      close();
      internalTriggerRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [close, isOpen]);

  useLayoutEffect(() => {
    if (!isOpen) {
      setMenuMaxHeight(null);
      return;
    }
    const updateMaxHeight = () => {
      const bar = barRef.current;
      if (!bar) return;
      const barRect = bar.getBoundingClientRect();
      const container = bar.closest(".config-split-view, .account-wb-split, .config-panel-surface");
      const containerBottom = container ? container.getBoundingClientRect().bottom : window.innerHeight;
      const viewportBottom = window.visualViewport?.height ?? window.innerHeight;
      const availableBottom = Math.min(containerBottom, viewportBottom) - barRect.bottom;
      setMenuMaxHeight(Math.max(120, Math.min(380, Math.floor(availableBottom - 12))));
    };
    updateMaxHeight();
    window.addEventListener("resize", updateMaxHeight, { passive: true });
    window.visualViewport?.addEventListener("resize", updateMaxHeight, { passive: true });
    return () => {
      window.removeEventListener("resize", updateMaxHeight);
      window.visualViewport?.removeEventListener("resize", updateMaxHeight);
    };
  }, [isOpen]);

  return (
    <div
      ref={barRef}
      data-config-entity-picker={pickerId}
      className={["config-entity-picker-bar", barClassName].filter(Boolean).join(" ")}
    >
      <button
        ref={setTriggerRefs}
        type="button"
        className="config-entity-picker-trigger"
        data-config-entity-picker-trigger="true"
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={listboxId}
        onClick={() => setOpenState(!isOpen)}
      >
        {triggerLeading}
        <span className="config-entity-picker-label">
          {triggerLabel !== undefined && triggerLabel !== null && triggerLabel !== "" ? (
            <>
              <span className="config-entity-picker-name">{triggerLabel}</span>
              {triggerSublabel && (
                <span className="config-entity-picker-sub">{triggerSublabel}</span>
              )}
            </>
          ) : (
            <span className="config-entity-picker-placeholder">{placeholder}</span>
          )}
        </span>
        {triggerBadge && (
          <span className="config-entity-picker-trigger-badge">{triggerBadge}</span>
        )}
        <svg
          className={`config-entity-picker-chevron${isOpen ? " is-open" : ""}`}
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>

      {actions && (
        <div
          className="config-entity-picker-actions"
          onClick={() => {
            if (isOpen) close();
          }}
        >
          {actions}
        </div>
      )}

      {isOpen && (
        <div
          id={listboxId}
          role="listbox"
          aria-label={ariaLabel}
          data-config-entity-picker-menu="true"
          className={["config-entity-picker-menu", menuClassName].filter(Boolean).join(" ")}
          style={menuMaxHeight !== null ? { maxHeight: menuMaxHeight } : undefined}
        >
          {searchable && onSearchChange && (
            <div className="config-entity-picker-search-wrap">
              <svg
                className="config-entity-picker-search-icon"
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="11" cy="11" r="8" />
                <path d="m21 21-4.3-4.3" />
              </svg>
              <input
                type="search"
                data-config-entity-picker-filter="true"
                className="config-entity-picker-search"
                value={searchValue ?? ""}
                onChange={(event) => onSearchChange(event.target.value)}
                placeholder={searchPlaceholder}
                aria-label={searchAriaLabel ?? searchPlaceholder ?? ariaLabel}
              />
            </div>
          )}
          <div className="config-entity-picker-list">
            {typeof children === "function" ? children({ close }) : children}
          </div>
        </div>
      )}
    </div>
  );
}

export interface ConfigEntityOptionProps {
  active?: boolean;
  disabled?: boolean;
  muted?: boolean;
  leading?: ReactNode;
  label: ReactNode;
  sublabel?: ReactNode;
  badge?: ReactNode;
  aside?: ReactNode;
  ariaLabel?: string;
  "aria-label"?: string;
  title?: string;
  buttonRef?: Ref<HTMLButtonElement>;
  onSelect: () => void;
}

export function ConfigEntityOption({
  active = false,
  disabled = false,
  muted = false,
  leading,
  label,
  sublabel,
  badge,
  aside,
  ariaLabel,
  "aria-label": ariaLabelProp,
  title,
  buttonRef,
  onSelect,
}: ConfigEntityOptionProps) {
  return (
    <div
      className={[
        "config-entity-picker-option-row",
        active ? "is-active" : "",
        muted ? "is-muted" : "",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <button
        ref={buttonRef}
        type="button"
        role="option"
        aria-selected={active}
        aria-label={ariaLabelProp ?? ariaLabel}
        title={title}
        disabled={disabled}
        className="config-entity-picker-option-main"
        onClick={onSelect}
      >
        {leading}
        <span className="config-entity-picker-option-copy">
          <span className="config-entity-picker-option-name">{label}</span>
          {sublabel && <span className="config-entity-picker-option-sub">{sublabel}</span>}
        </span>
        {badge}
        {active && (
          <svg
            className="config-entity-picker-check"
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <polyline points="20 6 9 17 4 12" />
          </svg>
        )}
      </button>
      {aside && (
        <div
          className="config-entity-picker-option-aside"
          onClick={(event) => event.stopPropagation()}
        >
          {aside}
        </div>
      )}
    </div>
  );
}
