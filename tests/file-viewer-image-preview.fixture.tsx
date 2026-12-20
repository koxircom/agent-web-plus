import { useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nProvider } from "@/hooks/useI18n";
import { FileViewer } from "@/components/FileViewer";

interface PreviewCall {
  src: string;
  alt: string;
  editContext: unknown;
  galleryContext: {
    items: Array<{ src: string; alt: string; domElement: HTMLImageElement }>;
    initialIndex: number;
  };
  options: { autoEdit: false; dblClickPreview: true };
}

interface FixtureWindow {
  __FILE_VIEWER_IMAGE_PREVIEW_ENABLED__: boolean;
  __FILE_VIEWER_IMAGE_PREVIEW_CALLS__: PreviewCall[];
  __FILE_VIEWER_IMAGE_PREVIEW_READS__: number;
  __PI_ENH_IS_PLUGIN_ENABLED__: (id: string) => boolean;
  __PI_ENH_OPEN_IMAGE_ZOOM__: (src: string, alt: string, editContext: null, galleryContext: PreviewCall["galleryContext"], options: PreviewCall["options"]) => void;
  __FILE_VIEWER_IMAGE_PREVIEW_FIXTURE__: {
    setEnabled: (enabled: boolean, notify?: boolean) => void;
    setFile: (filePath: string, sourceSessionId: string) => void;
    setEngine: (engine: "pi" | "codex") => void;
    calls: () => PreviewCall[];
    reads: () => number;
  };
}

const fixtureWindow = window as unknown as FixtureWindow;
fixtureWindow.__FILE_VIEWER_IMAGE_PREVIEW_ENABLED__ = true;
fixtureWindow.__FILE_VIEWER_IMAGE_PREVIEW_CALLS__ = [];
fixtureWindow.__FILE_VIEWER_IMAGE_PREVIEW_READS__ = 0;
fixtureWindow.__PI_ENH_IS_PLUGIN_ENABLED__ = (id: string) => {
  fixtureWindow.__FILE_VIEWER_IMAGE_PREVIEW_READS__ += 1;
  return id === "image-dblclick-preview" && fixtureWindow.__FILE_VIEWER_IMAGE_PREVIEW_ENABLED__;
};
fixtureWindow.__PI_ENH_OPEN_IMAGE_ZOOM__ = (src, alt, editContext, galleryContext, options) => {
  fixtureWindow.__FILE_VIEWER_IMAGE_PREVIEW_CALLS__.push({ src, alt, editContext, galleryContext, options });
};

function Fixture() {
  const [file, setFile] = useState({ filePath: "/workspace/first.png", sourceSessionId: "session-one" });
  const [engine, setEngine] = useState<"pi" | "codex">("pi");

  fixtureWindow.__FILE_VIEWER_IMAGE_PREVIEW_FIXTURE__ = {
    setEnabled(enabled, notify = true) {
      fixtureWindow.__FILE_VIEWER_IMAGE_PREVIEW_ENABLED__ = enabled;
      if (notify) {
        window.dispatchEvent(new CustomEvent("pi:image-dblclick-preview-preferences-change", { detail: { enabled } }));
      }
    },
    setFile(filePath, sourceSessionId) {
      setFile({ filePath, sourceSessionId });
    },
    setEngine,
    calls: () => [...fixtureWindow.__FILE_VIEWER_IMAGE_PREVIEW_CALLS__],
    reads: () => fixtureWindow.__FILE_VIEWER_IMAGE_PREVIEW_READS__,
  };

  return (
    <I18nProvider initialLocale="zh-CN">
      <main id="file-panel" style={{ width: "min(640px, 100vw)", height: 480 }}>
        <FileViewer
          filePath={file.filePath}
          sourceSessionId={file.sourceSessionId}
          executionEngine={engine}
          connectionId={engine === "codex" ? "cc-fixture" : undefined}
          watchEnabled={false}
        />
      </main>
    </I18nProvider>
  );
}

const root: Root = createRoot(document.getElementById("root")!);
root.render(<Fixture />);
