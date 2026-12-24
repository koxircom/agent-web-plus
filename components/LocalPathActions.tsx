"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  copyLocalFileContent,
  extractLocalLauncherPath,
  LOCAL_PATH_SVG_INNER,
  localPathExplorerTarget,
  localPathLauncherEnabled,
  localPathPreviewTarget,
  subscribeLocalPathLauncher,
} from "@/lib/local-path-launcher";

type Action = "view" | "open" | "copy";
type IconKind = keyof typeof LOCAL_PATH_SVG_INNER;

interface PathPanelBridge {
  __PI_WEB_NATIVE_PANELS__?: {
    authorizeFileAction: () => boolean;
    openFile: (filePath: string, fileName: string, options?: { cwd?: string }) => boolean;
  };
}

function WireframeIcon({ kind, size = 13 }: { kind: IconKind; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: LOCAL_PATH_SVG_INNER[kind] }}
    />
  );
}

function PathActions({ path }: { path: string }) {
  const [feedback, setFeedback] = useState<{ action: Action; kind: IconKind; title?: string } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; if (timer.current) clearTimeout(timer.current); }; }, []);
  const flash = (action: Action, kind: IconKind, title?: string, duration = 1200) => {
    if (!alive.current) return;
    if (timer.current) clearTimeout(timer.current);
    setFeedback({ action, kind, title });
    timer.current = setTimeout(() => setFeedback(null), duration);
  };
  const activate = (action: Action) => {
    if (!localPathLauncherEnabled()) return;
    const panel = (window as unknown as PathPanelBridge).__PI_WEB_NATIVE_PANELS__;
    if (action === "view") {
      const target = localPathPreviewTarget(path);
      if (panel?.openFile(target.filePath, target.fileName, { cwd: target.cwd })) flash(action, "ok");
      return;
    }
    if (!panel?.authorizeFileAction()) return;
    if (action === "copy") {
      flash(action, "loading", "正在复制文件内容…", 5000);
      void copyLocalFileContent(path)
        .then((res) => flash(action, res.ok ? "ok" : "err", res.message, res.ok ? 1200 : 2200))
        .catch(() => flash(action, "err", "复制文件失败", 2200));
      return;
    }
    const explorerPath = localPathExplorerTarget(path);
    void fetch("http://127.0.0.1:30149/open?path=" + encodeURIComponent(explorerPath), { method: "GET", mode: "cors" })
      .then((response) => { if (!response.ok) throw new Error("bridge unavailable"); flash(action, "ok", `已定位: ${explorerPath}`); })
      .catch(() => {
        if (!alive.current) return;
        try {
          let frame = document.getElementById("pi-enh-protocol-frame") as HTMLIFrameElement | null;
          if (!frame) { frame = document.createElement("iframe"); frame.id = "pi-enh-protocol-frame"; frame.style.display = "none"; document.body.appendChild(frame); }
          frame.src = "pi-open://" + encodeURIComponent(explorerPath);
          flash(action, "ok", `已调起: ${explorerPath}`);
        } catch { flash(action, "err", "无法调起资源管理器"); }
      });
  };
  const explorerTarget = localPathExplorerTarget(path);
  const buttons: { action: Action; title: string; icon: IconKind }[] = [
    { action: "view", title: "在右侧文件窗口中打开浏览 (View in Right Panel)", icon: "view" },
    { action: "open", title: `在资源管理器中打开并定位: ${explorerTarget}`, icon: "open" },
    { action: "copy", title: "复制文件内容 / 图片 (Copy File)", icon: "copy" },
  ];
  return (
    <span className="pi-enh-path-actions" data-pi-native-local-path="true" title={`本地路径: ${path}`}>
      {buttons.map(({ action, title, icon }) => {
        const isFlashed = feedback?.action === action;
        const activeIcon = isFlashed ? feedback.kind : icon;
        const btnTitle = isFlashed && feedback.title ? feedback.title : title;
        return (
          <button
            key={action}
            type="button"
            className={`pi-enh-path-btn pi-enh-path-${action}${isFlashed && feedback.kind === "ok" ? " flashed" : ""}${isFlashed && feedback.kind === "err" ? " errored" : ""}`}
            title={btnTitle}
            aria-label={title}
            onClick={(event) => { event.preventDefault(); event.stopPropagation(); activate(action); }}
          >
            <WireframeIcon kind={activeIcon} />
          </button>
        );
      })}
    </span>
  );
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
