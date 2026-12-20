"use client";

import { Component, useEffect, useRef, useState, type ReactNode } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { useI18n } from "@/hooks/useI18n";
import { setTerminalTheme, useTerminalTheme } from "@/hooks/useTerminalTheme";
import { createTerminalWriter, terminalRequest } from "@/lib/terminal-client";
import { TERMINAL_XTERM_THEMES } from "@/lib/terminal-theme";
import {
  subscribeTerminalViaMux,
  type ClientTerminalOutputEvent,
  type ClientTerminalSubscriptionHandle,
} from "@/lib/client-event-mux";
import { createTerminalPollOwner } from "@/lib/terminal-poll-owner";
import { applyTerminalModifiers, terminalExtraKeySequence, type TerminalExtraKey } from "@/lib/terminal-extra-keys";
import type { TerminalEvent } from "@/lib/terminal-manager";
import { TerminalExtraKeys, useTerminalExtraKeysVisible, useTerminalModifiers } from "./TerminalExtraKeys";
import type { TerminalTab } from "./terminal-tab-state";

interface Props {
  tab: TerminalTab;
  active: boolean;
  onRestart: () => void;
  onClosed: () => void;
  onCloseError: () => void;
}

class TerminalPanelErrorBoundary extends Component<
  { onRestart: () => void; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error("TerminalPanel render error:", error);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <section className="terminal-panel" aria-label="终端异常">
        <div className="terminal-panel-error" role="alert" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <span>终端面板渲染失败，请尝试重启终端标签。</span>
          <button
            type="button"
            onClick={() => {
              this.setState({ failed: false });
              this.props.onRestart();
            }}
            style={{
              height: 24,
              padding: "0 10px",
              borderRadius: 5,
              border: "1px solid var(--border)",
              background: "var(--bg-hover)",
              color: "var(--text)",
              fontSize: 12,
              cursor: "pointer",
            }}
          >
            重启终端
          </button>
        </div>
      </section>
    );
  }
}

export function TerminalPanel(props: Props) {
  return (
    <TerminalPanelErrorBoundary onRestart={props.onRestart}>
      <TerminalPanelInner {...props} />
    </TerminalPanelErrorBoundary>
  );
}

function TerminalPanelInner({ tab, active, onRestart, onClosed, onCloseError }: Props) {
  const { t } = useI18n();
  const { id, cwd, restored } = tab;
  const containerRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const startRef = useRef<Promise<void>>(Promise.resolve());
  const writerRef = useRef<ReturnType<typeof createTerminalWriter> | null>(null);
  const callbacksRef = useRef({ onClosed, onCloseError });
  callbacksRef.current = { onClosed, onCloseError };
  const [status, setStatus] = useState<"connecting" | "ready" | "exited" | "error">("connecting");
  const statusRef = useRef(status);
  statusRef.current = status;
  const [error, setError] = useState<string | null>(null);
  const [exitCode, setExitCode] = useState<number | null>(null);
  const theme = useTerminalTheme();
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const [reconnectKey, setReconnectKey] = useState(0);
  const { modifiers, consumeModifiers, toggleModifier } = useTerminalModifiers();
  const showExtraKeys = useTerminalExtraKeysVisible();

  const sendExtraKey = (key: TerminalExtraKey) => {
    const terminal = terminalRef.current;
    if (!terminal) return;
    const sequence = terminalExtraKeySequence(key, consumeModifiers(), terminal.modes.applicationCursorKeysMode);
    terminal.input(sequence, true);
  };

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let disposed = false;
    let offset: number | undefined;
    let connected = false;
    let exited = false;
    let inputFailed = false;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    let muxSub: ClientTerminalSubscriptionHandle | null = null;
    let useBatchFallback = false;
    const pollOwner = createTerminalPollOwner();

    setStatus("connecting");
    setError(null);
    setExitCode(null);

    const terminal = new Terminal({
      cursorBlink: true,
      fontFamily: getComputedStyle(container).getPropertyValue("--font-mono").trim() || "monospace",
      fontSize: 13,
      lineHeight: 1.25,
      scrollback: 8000,
      screenReaderMode: true,
      disableStdin: true,
      theme: TERMINAL_XTERM_THEMES[themeRef.current],
    });
    terminalRef.current = terminal;
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(container);
    terminal.attachCustomKeyEventHandler((event) => {
      if (event.type !== "keydown") return true;
      const key = event.key.toLowerCase();
      if ((event.ctrlKey || event.metaKey) && key === "v") return false;
      if ((event.ctrlKey || event.metaKey) && key === "c" && terminal.hasSelection()) return false;
      return true;
    });

    const writer = createTerminalWriter(id, (reason) => {
      if (disposed) return;
      inputFailed = true;
      terminal.options.disableStdin = true;
      setError(reason.message);
      setStatus("error");
    });
    writerRef.current = writer;
    const onData = terminal.onData((data) => {
      if (connected && !exited && !inputFailed) writer.write(applyTerminalModifiers(data, consumeModifiers()));
    });
    const fitAndResize = () => {
      if (!container.offsetWidth || !container.offsetHeight) return;
      fit.fit();
    };
    const onResize = terminal.onResize(({ cols, rows }) => {
      if (connected && !exited && !inputFailed) writer.resize(cols, rows);
    });
    const resizeObserver = new ResizeObserver(fitAndResize);
    resizeObserver.observe(container);

    const stopPolling = () => {
      pollOwner.stop();
      if (pollTimer) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
    };

    const stopTransport = () => {
      if (muxSub) {
        muxSub.unsubscribe();
        muxSub = null;
      }
      stopPolling();
    };

    const markReady = () => {
      if (connected || disposed || exited) return;
      connected = true;
      if (!inputFailed) {
        terminal.options.disableStdin = false;
        setStatus("ready");
        fitAndResize();
        writer.resize(terminal.cols, terminal.rows);
        if (container.offsetWidth && container.offsetHeight) terminal.focus();
      }
    };

    const applyOutput = (output: ClientTerminalOutputEvent | Extract<TerminalEvent, { type: "output" }>) => {
      if (output.reset) {
        if (offset === undefined || output.offset > offset) {
          terminal.reset();
          terminal.write(output.data);
          offset = output.offset;
        }
      } else if (offset === undefined || output.offset > offset) {
        if (output.data) terminal.write(output.data);
        offset = output.offset;
      }
    };

    const markExited = (code: number | null) => {
      if (exited || disposed) return;
      exited = true;
      connected = false;
      terminal.options.disableStdin = true;
      stopTransport();
      setExitCode(code);
      setStatus("exited");
    };

    const schedulePoll = (delayMs: number) => {
      if (disposed || exited) return;
      if (pollTimer) clearTimeout(pollTimer);
      pollTimer = setTimeout(() => {
        pollTimer = null;
        void poll();
      }, delayMs);
    };

    const poll = async () => {
      if (disposed || exited || !navigator.onLine) return;
      const poll = pollOwner.begin();
      if (!poll) return;
      const controller = poll.controller;
      const isCurrentPoll = () => pollOwner.isCurrent(poll);

      const afterParam = offset === undefined ? "" : `&after=${offset}`;
      const url = `/api/terminal/${encodeURIComponent(id)}/events?format=batch${afterParam}`;

      try {
        const res = await fetch(url, {
          method: "GET",
          signal: controller.signal,
          headers: { Accept: "application/json" },
        });

        if (!isCurrentPoll() || disposed || exited) return;

        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }

        const data = (await res.json()) as {
          output: Extract<TerminalEvent, { type: "output" }>;
          exited: boolean;
          exitCode: number | null;
        };

        if (!isCurrentPoll() || disposed || exited) return;

        markReady();

        const output = data.output;
        if (output && output.type === "output") {
          applyOutput(output);
        }

        if (data.exited) {
          markExited(data.exitCode);
          return;
        }

        const delay = output && output.data.length > 0 ? 150 : 500;
        schedulePoll(delay);
      } catch {
        if (!isCurrentPoll() || disposed || exited || controller.signal.aborted) return;
        connected = false;
        terminal.options.disableStdin = true;
        setStatus("connecting");
        schedulePoll(1000);
      } finally {
        pollOwner.finish(poll);
      }
    };

    const connect = () => {
      if (disposed || exited || !navigator.onLine) return;
      stopTransport();
      if (useBatchFallback) {
        void poll();
        return;
      }
      muxSub = subscribeTerminalViaMux(
        id,
        {
          onReady() {
            markReady();
          },
          onOutput(output) {
            if (disposed || exited) return;
            markReady();
            applyOutput(output);
          },
          onExit(code) {
            markExited(code);
          },
          onClosed() {
            markExited(null);
          },
          onGap() {
            if (disposed || exited) return;
            useBatchFallback = true;
            if (muxSub) {
              muxSub.unsubscribe();
              muxSub = null;
            }
            void poll();
          },
          onError() {
            if (disposed || exited) return;
            useBatchFallback = true;
            if (muxSub) {
              muxSub.unsubscribe();
              muxSub = null;
            }
            connected = false;
            terminal.options.disableStdin = true;
            setStatus("connecting");
            void poll();
          },
        },
        {
          initialOffset: offset,
          fallbackToBatchPoll: false,
        },
      );
    };

    startRef.current = (async () => {
      fitAndResize();
      if (restored || reconnectKey > 0) {
        // Restoring a tab must never silently launch a replacement shell.
        await terminalRequest(`/api/terminal/${encodeURIComponent(id)}`);
      } else {
        await terminalRequest("/api/terminal", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id, cwd, cols: terminal.cols, rows: terminal.rows }),
        });
      }
      connect();
    })().catch((reason: Error) => {
      if (disposed) return;
      setError(reason.message);
      setStatus("error");
    });

    const pageHide = () => {
      connected = false;
      terminal.options.disableStdin = true;
      stopTransport();
      if (!exited && !inputFailed) setStatus("connecting");
    };
    const pageShow = (event: PageTransitionEvent) => {
      if (event.persisted) connect();
    };
    window.addEventListener("pagehide", pageHide);
    window.addEventListener("pageshow", pageShow);
    window.addEventListener("offline", pageHide);
    window.addEventListener("online", connect);

    return () => {
      disposed = true;
      stopTransport();
      void writer.stop();
      resizeObserver.disconnect();
      onData.dispose();
      onResize.dispose();
      window.removeEventListener("pagehide", pageHide);
      window.removeEventListener("pageshow", pageShow);
      window.removeEventListener("offline", pageHide);
      window.removeEventListener("online", connect);
      terminal.dispose();
      terminalRef.current = null;
    };
  }, [id, cwd, restored, reconnectKey]);

  useEffect(() => {
    if (terminalRef.current) terminalRef.current.options.theme = TERMINAL_XTERM_THEMES[theme];
  }, [theme]);

  useEffect(() => {
    if (active) terminalRef.current?.focus();
  }, [active]);

  useEffect(() => {
    if (!tab.closing) return;
    let cancelled = false;
    if (terminalRef.current) terminalRef.current.options.disableStdin = true;
    void (async () => {
      await startRef.current;
      await writerRef.current?.stop();
      await terminalRequest(`/api/terminal/${encodeURIComponent(id)}`, { method: "DELETE", keepalive: true });
      if (!cancelled) callbacksRef.current.onClosed();
    })().catch((reason: Error) => {
      if (cancelled) return;
      if (tab.closing === "restart" && statusRef.current === "error") {
        callbacksRef.current.onClosed();
        return;
      }
      setError(reason.message);
      setStatus("error");
      callbacksRef.current.onCloseError();
    });
    return () => { cancelled = true; };
  }, [id, tab.closing]);

  const nextTheme = theme === "dark" ? "light" : "dark";
  const themeLabel = nextTheme === "light" ? "terminal.lightTheme" : "terminal.darkTheme";

  return (
    <section className="terminal-panel" data-terminal-theme={theme} aria-label={t("terminal.title")}>
      <header className="terminal-panel-header">
        <div className="terminal-panel-path">
          <span className={`terminal-status-dot is-${status}`} title={t(`terminal.${status}`)} />
          <span title={cwd}>{cwd}</span>
        </div>
        <div className="terminal-panel-actions">
          <button type="button" onClick={() => setTerminalTheme(nextTheme)} title={t(themeLabel)} aria-label={t(themeLabel)}>
            {nextTheme === "light" ? (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
              </svg>
            ) : (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
              </svg>
            )}
          </button>
          {status === "error" && (
            <button type="button" onClick={() => setReconnectKey((key) => key + 1)} disabled={Boolean(tab.closing)} title={t("terminal.reconnect")} aria-label={t("terminal.reconnect")}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2" />
              </svg>
            </button>
          )}
          <button type="button" onClick={onRestart} disabled={Boolean(tab.closing)} title={t("terminal.restart")} aria-label={t("terminal.restart")}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M20 11a8 8 0 1 0-2.34 5.66" /><polyline points="20 4 20 11 13 11" />
            </svg>
          </button>
        </div>
      </header>
      <div>
        {error && <div className="terminal-panel-error" role="alert">{error}</div>}
        {status === "exited" && <div className="terminal-panel-exit" role="status">{exitCode === null ? t("terminal.exited") : t("terminal.exitCode", { code: exitCode })}</div>}
      </div>
      <div className="terminal-xterm"><div ref={containerRef} className="terminal-xterm-host" /></div>
      {showExtraKeys && <TerminalExtraKeys modifiers={modifiers} onKey={sendExtraKey} onToggleModifier={toggleModifier} />}
    </section>
  );
}
