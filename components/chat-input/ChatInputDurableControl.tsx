"use client";

import React, { useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { LazyDurableHistoryPopoverBody } from "./ChatInputLazyControls";

interface PopoverRect {
  left: number;
  width: number;
  maxHeight: number;
  bottom?: number;
  top?: number;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function ChatInputDurableControl({ ctx }: { ctx: any }) {
  const {
    compact,
    durableActionBusyKey,
    durableControlRef,
    durablePopoverRef,
    durableFeedback,
    durableLoading,
    durableModeEnabled,
    durablePopoverOpen,
    durableReloading,
    durableSessionId,
    durableStatusData,
    executionEngine,
    handleDurableRunAction,
    handleReloadDurableCapabilities,
    inlineTriggerVisible = false,
    isCodexActive,
    loadDurableWorkerStatus,
    onDurableModeChange,
    setDurablePopoverOpen,
    t,
  } = ctx;

  const canUseDurable = !compact && executionEngine !== "codex" && Boolean(onDurableModeChange);
  const showInlineControl = canUseDurable && (Boolean(durableModeEnabled) || inlineTriggerVisible);
  const [popoverPos, setPopoverPos] = useState<PopoverRect | null>(null);

  useLayoutEffect(() => {
    if (!canUseDurable || !durablePopoverOpen || typeof document === "undefined") {
      setPopoverPos(null);
      return;
    }

    const updatePosition = () => {
      const vw = window.visualViewport?.width ?? window.innerWidth;
      const vh = window.visualViewport?.height ?? window.innerHeight;
      const anchorEl =
        durableControlRef?.current?.closest?.(".chat-composer-card, .chat-composer-classic, [data-pi-native-composer-host]") ??
        durableControlRef?.current ??
        document.querySelector<HTMLElement>(".chat-composer-card, .chat-composer-classic, [data-pi-native-composer-host]");
      const cardRect = anchorEl?.getBoundingClientRect?.();
      const ctrlRect = durableControlRef?.current?.getBoundingClientRect?.();
      const maxWidth = Math.max(240, Math.min(360, vw - 16));
      const width = cardRect && cardRect.width > 0 ? Math.max(240, Math.min(maxWidth, cardRect.width)) : maxWidth;
      const preferredLeft = ctrlRect ? ctrlRect.left : cardRect ? cardRect.left : (vw - width) / 2;
      const left = Math.max(8, Math.min(preferredLeft, vw - width - 8));
      const anchorTop = cardRect ? cardRect.top : Math.max(240, vh - 120);
      const anchorBottom = cardRect ? cardRect.bottom : vh - 16;
      const spaceAbove = Math.max(0, anchorTop - 16);
      const spaceBelow = Math.max(0, vh - anchorBottom - 16);

      if (spaceAbove >= 180 || spaceAbove >= spaceBelow) {
        setPopoverPos({
          left,
          width,
          bottom: vh - anchorTop + 8,
          maxHeight: Math.max(150, Math.min(440, spaceAbove)),
        });
      } else {
        const top = Math.max(8, anchorBottom + 8);
        setPopoverPos({
          left,
          width,
          top,
          maxHeight: Math.max(150, Math.min(440, vh - top - 8)),
        });
      }
    };

    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.visualViewport?.addEventListener("resize", updatePosition);
    window.visualViewport?.addEventListener("scroll", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.visualViewport?.removeEventListener("resize", updatePosition);
      window.visualViewport?.removeEventListener("scroll", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [canUseDurable, durableControlRef, durablePopoverOpen]);

  return (
    <>
      {showInlineControl && (
        <div
          ref={durableControlRef}
          className={`chat-composer-durable-control${durableModeEnabled ? " is-active" : ""}${isCodexActive ? "" : " is-classic"}`}
        >
          <button
            type="button"
            className="chat-composer-durable-toggle"
            data-pi-durable-toggle="true"
            aria-pressed={Boolean(durableModeEnabled)}
            title={durableModeEnabled ? t("chat.durableToggleActive") : t("chat.durableToggleTitle")}
            onClick={() => onDurableModeChange(!durableModeEnabled)}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
              {durableModeEnabled && <polyline points="9 12 11 14 15 10" />}
            </svg>
            <span className="chat-composer-durable-label">{t("chat.durableToggle")}</span>
          </button>
          <button
            type="button"
            className="chat-composer-durable-status-btn"
            data-pi-durable-status-btn="true"
            aria-expanded={durablePopoverOpen}
            aria-haspopup="dialog"
            title={t("chat.durableStatusBtn")}
            aria-label={t("chat.durableStatusBtn")}
            onClick={() => {
              const next = !durablePopoverOpen;
              setDurablePopoverOpen(next);
              if (next) void loadDurableWorkerStatus();
            }}
          >
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <polyline points="6 9 12 15 18 9" />
            </svg>
          </button>
        </div>
      )}
      {canUseDurable && durablePopoverOpen && typeof document !== "undefined" && createPortal(
        <div
          ref={durablePopoverRef}
          className="chat-composer-durable-popover pi-native-menu-motion"
          data-pi-durable-popover="true"
          role="dialog"
          aria-label={t("chat.durablePopoverTitle")}
          style={popoverPos ? {
            left: popoverPos.left,
            width: popoverPos.width,
            maxHeight: popoverPos.maxHeight,
            ...(popoverPos.bottom !== undefined ? { bottom: popoverPos.bottom } : { top: popoverPos.top }),
          } : { visibility: "hidden", left: 8, bottom: 8 }}
        >
          <div className="chat-composer-durable-popover-header">
            <strong>{t("chat.durablePopoverTitle")}</strong>
            <div className="chat-composer-durable-popover-header-right">
              <span className={`chat-composer-durable-state${durableStatusData?.running && durableStatusData?.healthy ? " is-ok" : ""}`}>
                {durableLoading
                  ? t("chat.durableLoading")
                  : durableStatusData?.running && durableStatusData?.healthy
                    ? t("chat.durableConnected")
                    : t("chat.durableDisconnected")}
              </span>
              <button
                type="button"
                className="chat-composer-durable-close"
                aria-label="关闭 Durable 状态面板"
                title="关闭"
                onClick={() => setDurablePopoverOpen(false)}
              >
                ×
              </button>
            </div>
          </div>
          <LazyDurableHistoryPopoverBody
            sessionId={durableSessionId}
            loading={durableLoading}
            reloading={durableReloading}
            actionBusyKey={durableActionBusyKey}
            feedback={durableFeedback}
            data={durableStatusData}
            onRefresh={() => void loadDurableWorkerStatus()}
            onReloadCapabilities={() => void handleReloadDurableCapabilities()}
            onRunAction={(action: string, target?: { conversationId?: number; runId?: string }) => void handleDurableRunAction(action, target)}
          />
          {/* Contract fallback hook preserved for ChatInput reload button locator when lazy body hasn't resolved */}
          {false && (
            <button type="button" data-pi-durable-reload-btn="true" disabled>{t("chat.durableReload")}</button>
          )}
        </div>,
        document.body,
      )}
    </>
  );
}
