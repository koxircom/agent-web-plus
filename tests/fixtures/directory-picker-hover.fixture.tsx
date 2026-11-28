import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { DirectoryPicker } from "@/components/DirectoryPicker";
import { I18nProvider } from "@/hooks/useI18n";
import { settingsExtensionRegistry } from "@/lib/settings-extensions";

declare global {
  interface Window {
    __DIRECTORY_PICKER_ENGINE__?: "pi" | "codex";
    __DIRECTORY_PICKER_FIXTURE__?: { getSelectedPath: () => string | null; setHover: (enabled: boolean) => void };
  }
}

function DirectoryPickerFixture() {
  const engine = window.__DIRECTORY_PICKER_ENGINE__ ?? "pi";
  const initialPath = engine === "codex" ? "/fixture/codex" : "/fixture/work";
  const [open, setOpen] = useState(true);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const selectedPathRef = useRef(selectedPath);
  selectedPathRef.current = selectedPath;

  useEffect(() => {
    window.__DIRECTORY_PICKER_FIXTURE__ = { getSelectedPath: () => selectedPathRef.current, setHover: enabled => { localStorage.setItem("pi-enh-plugin-workspace-picker-hover", String(enabled)); settingsExtensionRegistry.notifyPreferencesChanged(); } };
    return () => { delete window.__DIRECTORY_PICKER_FIXTURE__; };
  }, []);

  return (
    <div data-qa-directory-picker-fixture="true">
      {open && (
        <DirectoryPicker
          executionEngine={engine}
          connectionId={engine === "codex" ? "fixture-connection" : undefined}
          initialPath={initialPath}
          onCancel={() => setOpen(false)}
          onSelect={(path) => {
            setSelectedPath(path);
            setOpen(false);
          }}
        />
      )}
    </div>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <I18nProvider initialLocale="zh-CN">
      <DirectoryPickerFixture />
    </I18nProvider>,
  );
}
