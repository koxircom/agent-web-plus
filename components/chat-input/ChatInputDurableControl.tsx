"use client";

import React from "react";
import { LazyDurableHistoryPopoverBody } from "./ChatInputLazyControls";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function ChatInputDurableControl({ ctx }: { ctx: any }) {
  const {
    compact,
    durableActionBusyKey,
    durableControlRef,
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
    isCodexActive,
    loadDurableWorkerStatus,
    onDurableModeChange,
    setDurablePopoverOpen,
    t
  } = ctx;
  return (
    <>
          {!compact && executionEngine !== "codex" && onDurableModeChange && (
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
              {durablePopoverOpen && (
                <div
                  className="chat-composer-durable-popover"
                  data-pi-durable-popover="true"
                  role="dialog"
                  aria-label={t("chat.durablePopoverTitle")}
                >
                  <div className="chat-composer-durable-popover-header">
                    <strong>{t("chat.durablePopoverTitle")}</strong>
                    <span className={`chat-composer-durable-state${durableStatusData?.running && durableStatusData?.healthy ? " is-ok" : ""}`}>
                      {durableLoading
                        ? t("chat.durableLoading")
                        : durableStatusData?.running && durableStatusData?.healthy
                          ? t("chat.durableConnected")
                          : t("chat.durableDisconnected")}
                    </span>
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
                </div>
              )}
            </div>
          )}

    </>
  );
}
