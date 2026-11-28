import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { SessionSidebar } from "@/components/SessionSidebar";
import { I18nProvider } from "@/hooks/useI18n";
import { settingsExtensionRegistry } from "@/lib/settings-extensions";

declare global {
  interface Window {
    __WORKSPACE_PICKER_BOOTSTRAP__?: any;
    __WORKSPACE_PICKER_ENGINE__?: "pi" | "codex";
    __WORKSPACE_PICKER_FIXTURE__?: { getSelectedCwd: () => string | null; setHover: (enabled: boolean) => void };
  }
}

function WorkspacePickerFixture() {
  const bootstrap = window.__WORKSPACE_PICKER_BOOTSTRAP__;
  const executionEngine = window.__WORKSPACE_PICKER_ENGINE__ ?? "pi";
  const initialSessionId = executionEngine === "codex" ? "codex:session-a" : "session-a";
  const initialCwd = "/fixture/project-a";
  const [selectedCwd, setSelectedCwd] = useState<string | null>(initialCwd);
  const selectedCwdRef = useRef(selectedCwd);
  selectedCwdRef.current = selectedCwd;

  useEffect(() => {
    window.__WORKSPACE_PICKER_FIXTURE__ = {
      getSelectedCwd: () => selectedCwdRef.current,
      setHover: enabled => { localStorage.setItem("pi-enh-plugin-workspace-picker-hover", String(enabled)); settingsExtensionRegistry.notifyPreferencesChanged(); },
    };
    return () => { delete window.__WORKSPACE_PICKER_FIXTURE__; };
  }, []);

  return (
    <div data-qa-workspace-picker-fixture="true" style={{ width: "100vw", height: "100vh", minWidth: 0, display: "flex", overflow: "hidden" }}>
      <div style={{ width: "100%", height: "100%", minWidth: 0, display: "flex", flexDirection: "column" }}>
        <SessionSidebar
          bootstrap={bootstrap}
          executionEngine={executionEngine}
          codexEnabled
          initialCwd={initialCwd}
          initialSessionId={initialSessionId}
          selectedSessionId={initialSessionId}
          selectedCwd={selectedCwd}
          onCwdChange={(cwd) => { if (cwd) setSelectedCwd(cwd); }}
          onSelectSession={() => {}}
          onNewSession={() => {}}
          skipInitialProjectSelection
        />
      </div>
    </div>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <I18nProvider initialLocale="zh-CN">
      <WorkspacePickerFixture />
    </I18nProvider>,
  );
}
