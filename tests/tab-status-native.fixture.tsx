import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { useTabFavicon } from "../hooks/useTabFavicon";
import type { NativeTabStatusEnvelope } from "../lib/tab-status";

type PublishedEnvelope = NativeTabStatusEnvelope & { observedAt: number };

declare global {
  interface Window {
    renderTabStatusFixture: (engine: "pi" | "codex", cwd: string | null, selectedSessionId: string | null) => void;
    publishTabStatusFixture: (envelope: NativeTabStatusEnvelope) => void;
  }
}

function HookHost({ engine, cwd, selectedSessionId }: {
  engine: "pi" | "codex";
  cwd: string | null;
  selectedSessionId: string | null;
}) {
  useTabFavicon(engine, cwd, selectedSessionId);
  return null;
}

// Keep the real hook's title-settings request inside this isolated page.
window.fetch = async () => ({
  ok: true,
  status: 200,
  json: async () => ({ version: 1, revision: 0, title: "Synthetic tab" }),
}) as Response;

const root = createRoot(document.getElementById("root")!);
window.renderTabStatusFixture = (engine, cwd, selectedSessionId) => {
  flushSync(() => root.render(<HookHost engine={engine} cwd={cwd} selectedSessionId={selectedSessionId} />));
};
window.publishTabStatusFixture = (envelope) => {
  const detail: PublishedEnvelope = { ...envelope, observedAt: performance.now() };
  (window as Window & { __PI_WEB_TAB_STATUS_CONTEXT__?: PublishedEnvelope }).__PI_WEB_TAB_STATUS_CONTEXT__ = detail;
  window.dispatchEvent(new CustomEvent("pi-web-project-status", { detail }));
};
