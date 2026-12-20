"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { copyText } from "@/lib/clipboard";
import { extractLocalLauncherPath, localPathLauncherEnabled, localPathPreviewTarget, subscribeLocalPathLauncher } from "@/lib/local-path-launcher";

type Action = "view" | "open" | "copy";
interface PathPanelBridge {
  __PI_WEB_NATIVE_PANELS__?: {
    authorizeFileAction: () => boolean;
    openFile: (filePath: string, fileName: string, options?: { cwd?: string }) => boolean;
  };
}

function PathActions({ path }: { path: string }) {
  const [feedback, setFeedback] = useState<{ action: Action; icon: string } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; if (timer.current) clearTimeout(timer.current); }; }, []);
  const flash = (action: Action, icon: string) => {
    if (!alive.current) return;
    if (timer.current) clearTimeout(timer.current);
    setFeedback({ action, icon });
    timer.current = setTimeout(() => setFeedback(null), 1200);
  };
  const activate = (action: Action) => {
    if (!localPathLauncherEnabled()) return;
    const panel = (window as unknown as PathPanelBridge).__PI_WEB_NATIVE_PANELS__;
    if (action === "view") {
      const target = localPathPreviewTarget(path);
      if (panel?.openFile(target.filePath, target.fileName, { cwd: target.cwd })) flash(action, "✓");
      return;
    }
    if (!panel?.authorizeFileAction()) return;
    if (action === "copy") {
      void copyText(path).then(() => flash(action, "✓"), () => flash(action, "!"));
      return;
    }
    void fetch("http://127.0.0.1:30149/open?path=" + encodeURIComponent(path), { method: "GET", mode: "cors" })
      .then((response) => { if (!response.ok) throw new Error("bridge unavailable"); flash(action, "✓"); })
      .catch(() => {
        if (!alive.current) return;
        try {
          let frame = document.getElementById("pi-enh-protocol-frame") as HTMLIFrameElement | null;
          if (!frame) { frame = document.createElement("iframe"); frame.id = "pi-enh-protocol-frame"; frame.style.display = "none"; document.body.appendChild(frame); }
          frame.src = "pi-open://" + encodeURIComponent(path);
          flash(action, "✓");
        } catch { flash(action, "!"); }
      });
  };
  const buttons: { action: Action; title: string; icon: string }[] = [
    { action: "view", title: "在右侧文件窗口中打开浏览 (View in Right Panel)", icon: "👁️" },
    { action: "open", title: "在 Windows 资源管理器中打开并定位 (Open in Explorer)", icon: "📂" },
    { action: "copy", title: "复制 Windows 本地绝对路径 (Copy Path)", icon: "📋" },
  ];
  return <span className="pi-enh-path-actions" data-pi-native-local-path="true" title={`本地路径: ${path}`}>
    {buttons.map(({ action, title, icon }) => <button key={action} type="button" className={`pi-enh-path-btn pi-enh-path-${action}${feedback?.action === action && feedback.icon === "✓" ? " flashed" : ""}`} title={title} aria-label={title} onClick={(event) => { event.preventDefault(); event.stopPropagation(); activate(action); }}>{feedback?.action === action ? feedback.icon : icon}</button>)}
  </span>;
}

function linkedCodePaths(node: unknown): string[] {
  if (!node || typeof node !== "object") return [];
  const value = node as { tagName?: string; children?: unknown[] };
  if (value.tagName === "code") {
    const text = (value.children ?? []).map((child) => child && typeof child === "object" ? String((child as { value?: unknown }).value ?? "") : "").join("");
    const path = extractLocalLauncherPath(text);
    return path ? [path] : [];
  }
  return (value.children ?? []).flatMap(linkedCodePaths);
}

/** Load and subscribe only when a message actually contains a possible path. */
export default function LocalPathActions({ raw, linkedNode }: { raw?: string; linkedNode?: unknown }) {
  const enabled = useSyncExternalStore(subscribeLocalPathLauncher, localPathLauncherEnabled, () => false);
  if (!enabled) return null;
  const direct = extractLocalLauncherPath(raw);
  const paths = direct ? [direct] : linkedCodePaths(linkedNode);
  return <>{paths.map((path, index) => <PathActions key={`${path}-${index}`} path={path} />)}</>;
}
