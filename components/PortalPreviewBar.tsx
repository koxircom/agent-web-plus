"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { dispatchOpenArtifactCanvas, type ArtifactCanvasPayload } from "@/lib/artifact-preview";
import {
  detectPortalsFromMessages,
  type DetectedPortal,
  type PortalProbeResult,
} from "@/lib/portal-detector";
import { getSessionViewSnapshot } from "@/lib/session-view-cache";
import { listenForPanelEscape } from "@/lib/stacked-dialog";
import type { AgentMessage } from "@/lib/types";
import styles from "./PortalPreviewBar.module.css";

export const PORTAL_ARTIFACT_LANG = "portal";

export function isPortalArtifactCanvas(artifact: ArtifactCanvasPayload | null | undefined): boolean {
  return Boolean(artifact && artifact.lang === PORTAL_ARTIFACT_LANG && /^https?:\/\//i.test(artifact.code));
}

export interface PortalItemState {
  detected: DetectedPortal;
  probe: PortalProbeResult;
}

export interface PortalPreviewBarProps {
  sessionId: string | null;
  activeCwd?: string | null;
  isRunning?: boolean;
  refreshTick?: number;
  initialPortals?: PortalItemState[];
}

function readResidentMessages(sessionId: string): AgentMessage[] | null {
  if (typeof window !== "undefined") {
    const win = window as Window & {
      __PI_WEB_GET_RESIDENT_SESSION_DATA__?: (id: string) => { context?: { messages?: AgentMessage[] } } | null;
    };
    const data = win.__PI_WEB_GET_RESIDENT_SESSION_DATA__?.(sessionId);
    if (data?.context && Array.isArray(data.context.messages)) {
      return data.context.messages;
    }
  }
  const snap = getSessionViewSnapshot(sessionId, false);
  if (snap && Array.isArray(snap.messages)) {
    return snap.messages;
  }
  return null;
}

function getBrowserLocationInfo(): { hostname: string; selfPort: number | null } {
  if (typeof window === "undefined") {
    return { hostname: "localhost", selfPort: 30140 };
  }
  const hostname = window.location.hostname || "localhost";
  const portText = window.location.port;
  const selfPort = portText
    ? Number.parseInt(portText, 10)
    : window.location.protocol === "https:"
      ? 443
      : 80;
  return {
    hostname,
    selfPort: Number.isFinite(selfPort) ? selfPort : null,
  };
}

async function probePortalViaApi(
  portal: DetectedPortal,
  signal?: AbortSignal,
): Promise<PortalProbeResult> {
  try {
    const res = await fetch("/api/portals/probe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: portal.url, probeUrl: portal.probeUrl }),
      signal,
      cache: "no-store",
    });
    if (!res.ok) {
      return { port: portal.port, url: portal.url, reachable: false };
    }
    const payload = (await res.json()) as PortalProbeResult;
    return {
      port: portal.port,
      url: payload.url || portal.url,
      reachable: Boolean(payload.reachable),
      ...(typeof payload.statusCode === "number" ? { statusCode: payload.statusCode } : {}),
      ...(typeof payload.title === "string" && payload.title ? { title: payload.title } : {}),
    };
  } catch {
    return { port: portal.port, url: portal.url, reachable: false };
  }
}

export function PortalPreviewBar({
  sessionId,
  activeCwd = null,
  isRunning = false,
  refreshTick = 0,
  initialPortals,
}: PortalPreviewBarProps) {
  const [items, setItems] = useState<PortalItemState[]>(initialPortals ?? []);
  const [probing, setProbing] = useState(false);
  const [dismissedSig, setDismissedSig] = useState<string | null>(null);
  const [hadReachableInSession, setHadReachableInSession] = useState(Boolean(initialPortals?.some((p) => p.probe.reachable)));
  const lastProbedSigRef = useRef<string>("");
  const probeAbortRef = useRef<AbortController | null>(null);
  const fetchAbortRef = useRef<AbortController | null>(null);
  const detectedRef = useRef<DetectedPortal[]>([]);

  // Reset per-session state when switching sessions
  useEffect(() => {
    if (initialPortals) return;
    setItems([]);
    setDismissedSig(null);
    setHadReachableInSession(false);
    lastProbedSigRef.current = "";
    detectedRef.current = [];
    probeAbortRef.current?.abort();
    fetchAbortRef.current?.abort();
  }, [sessionId, initialPortals]);

  const runProbeBatch = useCallback(async (candidates: DetectedPortal[], force = false) => {
    const sig = candidates.map((c) => `${c.port}:${c.url}`).join("|");
    if (!candidates.length) {
      lastProbedSigRef.current = "";
      detectedRef.current = [];
      setItems([]);
      return;
    }
    if (!force && sig === lastProbedSigRef.current) return;

    lastProbedSigRef.current = sig;
    detectedRef.current = candidates;
    probeAbortRef.current?.abort();
    const controller = new AbortController();
    probeAbortRef.current = controller;
    setProbing(true);

    try {
      const results = await Promise.all(
        candidates.map(async (detected) => ({
          detected,
          probe: await probePortalViaApi(detected, controller.signal),
        })),
      );
      if (controller.signal.aborted) return;
      const anyReachable = results.some((r) => r.probe.reachable);
      if (anyReachable) {
        setHadReachableInSession(true);
      }
      setItems(results);
    } finally {
      if (!controller.signal.aborted) {
        setProbing(false);
      }
    }
  }, []);

  const scanMessages = useCallback(async (forceProbe = false, allowNetworkFallback = false) => {
    if (!sessionId) {
      setItems([]);
      return;
    }
    const { hostname, selfPort } = getBrowserLocationInfo();
    let messages = readResidentMessages(sessionId);

    if (!messages && allowNetworkFallback) {
      fetchAbortRef.current?.abort();
      const controller = new AbortController();
      fetchAbortRef.current = controller;
      try {
        const res = await fetch(
          `/api/sessions/${encodeURIComponent(sessionId)}?tail=20&tree=summary&deferThinking=1`,
          { cache: "no-store", signal: controller.signal },
        );
        if (res.ok) {
          const payload = (await res.json()) as { context?: { messages?: AgentMessage[] } };
          if (Array.isArray(payload?.context?.messages)) {
            messages = payload.context.messages;
          }
        }
      } catch {
        // Ignore transient session load errors
      }
    }

    if (!messages) return;
    const detected = detectPortalsFromMessages(messages, {
      browserHostname: hostname,
      selfPort,
    });
    await runProbeBatch(detected, forceProbe);
  }, [sessionId, runProbeBatch]);

  useEffect(() => {
    if (initialPortals || !sessionId) return;
    const resident = readResidentMessages(sessionId);
    if (resident) {
      void scanMessages(false, false);
      return;
    }
    // Resident data may register right after mount; wait briefly before fallback fetch
    const timer = setTimeout(() => {
      void scanMessages(false, true);
    }, 350);
    return () => clearTimeout(timer);
  }, [sessionId, refreshTick, isRunning, scanMessages, initialPortals]);

  useEffect(() => {
    if (initialPortals || !sessionId || !isRunning) return;
    const interval = setInterval(() => {
      void scanMessages(false, false);
    }, 1200);
    return () => clearInterval(interval);
  }, [sessionId, isRunning, scanMessages, initialPortals]);

  useEffect(() => {
    return () => {
      probeAbortRef.current?.abort();
      fetchAbortRef.current?.abort();
    };
  }, []);

  const visibleItems = useMemo(() => {
    const reachable = items.filter((item) => item.probe.reachable);
    if (reachable.length > 0) return reachable;
    // Only show offline items if this session previously confirmed a live portal and user refreshed
    if (hadReachableInSession && items.length > 0) return items;
    return [];
  }, [items, hadReachableInSession]);

  const currentSig = useMemo(
    () => visibleItems.map((item) => `${item.detected.port}:${item.detected.url}`).join("|"),
    [visibleItems],
  );

  if (!sessionId || visibleItems.length === 0 || (dismissedSig !== null && dismissedSig === currentSig)) {
    return null;
  }

  return (
    <div
      className={styles.barContainer}
      data-portal-preview-bar="true"
      aria-label="运行中的本地端口预览"
    >
      {visibleItems.map((item, idx) => {
        const { detected, probe } = item;
        const label = probe.title || detected.serviceName || "";
        const drawerTitle = label ? `${label} (:${detected.port})` : `Live Portal :${detected.port}`;
        const isLast = idx === visibleItems.length - 1;
        return (
          <div
            key={detected.port}
            className={styles.pillGroup}
            data-portal-pill={detected.port}
            data-portal-reachable={probe.reachable ? "true" : "false"}
          >
            <button
              type="button"
              className={styles.portalBtn}
              data-portal-preview-btn={detected.port}
              title={`在右侧画布预览 ${detected.url}`}
              onClick={() => {
                dispatchOpenArtifactCanvas({
                  kind: "html",
                  lang: PORTAL_ARTIFACT_LANG,
                  title: drawerTitle,
                  code: detected.url,
                  cwd: activeCwd ?? undefined,
                });
              }}
            >
              <span
                className={`${styles.statusDot} ${probe.reachable ? "" : styles.statusDotOffline}`}
                aria-hidden="true"
              />
              <span className={styles.portText}>:{detected.port}</span>
              {label && <span className={styles.serviceLabel}>{label}</span>}
            </button>

            <span className={styles.divider} aria-hidden="true" />

            <a
              href={detected.url}
              target="_blank"
              rel="noopener noreferrer"
              className={styles.iconAction}
              data-portal-open-tab={detected.port}
              aria-label={`在新标签页打开 ${detected.url}`}
              title={`新标签页打开 ${detected.url}`}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                <polyline points="15 3 21 3 21 9" />
                <line x1="10" y1="14" x2="21" y2="3" />
              </svg>
            </a>

            {isLast && (
              <>
                <button
                  type="button"
                  className={styles.iconAction}
                  data-portal-refresh="true"
                  aria-label="刷新端口探活"
                  title="刷新端口探活"
                  disabled={probing}
                  onClick={() => {
                    if (detectedRef.current.length > 0) {
                      void runProbeBatch(detectedRef.current, true);
                    } else {
                      void scanMessages(true, true);
                    }
                  }}
                >
                  <svg
                    width="12"
                    height="12"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className={probing ? styles.spinning : undefined}
                  >
                    <polyline points="23 4 23 10 17 10" />
                    <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
                  </svg>
                </button>

                <button
                  type="button"
                  className={styles.iconAction}
                  data-portal-dismiss="true"
                  aria-label="关闭端口预览提示"
                  title="隐藏端口预览条"
                  onClick={() => setDismissedSig(currentSig)}
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function PortalCanvasDrawer({
  url,
  title,
  onClose,
}: {
  url: string;
  title: string;
  onClose: () => void;
}) {
  const [viewportMode, setViewportMode] = useState<"desktop" | "mobile">("desktop");
  const [fullscreen, setFullscreen] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => listenForPanelEscape(document, onClose), [onClose]);

  const safeUrl = /^https?:\/\//i.test(url) ? url : "about:blank";

  return (
    <div
      data-artifact-canvas-drawer="true"
      data-portal-canvas-drawer="true"
      role="dialog"
      aria-modal="true"
      aria-label={`Portal 预览：${title}`}
      className={styles.drawerBackdrop}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className={`${styles.drawerPanel} ${fullscreen ? styles.drawerPanelFullscreen : ""}`}>
        <div className={styles.drawerHeader}>
          <div className={styles.drawerTitleGroup}>
            <span className={styles.drawerBadge}>PORTAL</span>
            <strong className={styles.drawerTitle}>{title}</strong>
            <span className={styles.drawerUrl} title={safeUrl}>{safeUrl}</span>
          </div>

          <div className={styles.drawerActions}>
            <div role="group" aria-label="画布视口宽度" style={{ display: "flex", gap: 4 }}>
              <button
                type="button"
                className={`${styles.drawerPillBtn} ${viewportMode === "desktop" ? styles.drawerPillBtnActive : ""}`}
                onClick={() => setViewportMode("desktop")}
              >
                桌面
              </button>
              <button
                type="button"
                className={`${styles.drawerPillBtn} ${viewportMode === "mobile" ? styles.drawerPillBtnActive : ""}`}
                onClick={() => setViewportMode("mobile")}
              >
                手机
              </button>
            </div>
            <button
              type="button"
              className={styles.drawerActionBtn}
              onClick={() => setReloadTick((n) => n + 1)}
            >
              刷新
            </button>
            <a
              href={safeUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={styles.drawerActionBtn}
            >
              新标签打开
            </a>
            <button
              type="button"
              className={styles.drawerActionBtn}
              onClick={() => setFullscreen((v) => !v)}
            >
              {fullscreen ? "还原" : "全屏"}
            </button>
            <button
              type="button"
              className={styles.drawerActionBtn}
              aria-label="关闭 Portal 画布"
              onClick={onClose}
            >
              ×
            </button>
          </div>
        </div>

        <div className={styles.drawerCanvasArea}>
          <iframe
            key={reloadTick}
            title={title}
            src={safeUrl}
            referrerPolicy="no-referrer"
            className={`${styles.drawerIframe} ${viewportMode === "mobile" ? styles.drawerIframeMobile : ""}`}
          />
        </div>
      </div>
    </div>
  );
}
