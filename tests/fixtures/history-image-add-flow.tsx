import React, { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ChatInput, type ChatInputHandle } from "@/components/ChatInput";
import { ImagePreview } from "@/components/ImagePreview";
import { NativeHistoryImageContext } from "@/components/NativeHistoryImageContext";
import { useHistoryImageAdder } from "@/hooks/useHistoryImageAdder";
import { I18nProvider } from "@/hooks/useI18n";

declare global { interface Window { __HISTORY_ADD_FIXTURE__: any; __PI_NATIVE_COMPOSER_CONTEXT__?: any; __PI_ENH_IS_PLUGIN_ENABLED__?: (id: string) => boolean } }
function Fixture() {
  const [owner, setOwner] = useState("owner-a");
  const [visible, setVisible] = useState(true);
  const [revision, setRevision] = useState(0);
  const ref = useRef<ChatInputHandle>(null);
  const releaseCompression = useRef<(() => void) | null>(null);
  const addImage = useHistoryImageAdder(owner, ref);
  const engine = new URLSearchParams(window.location.search).get("engine") === "codex" ? "codex" : "pi";
  window.__PI_ENH_IS_PLUGIN_ENABLED__ = (id: string) => id === "image-dblclick-preview";
  window.__HISTORY_ADD_FIXTURE__ = {
    setOwner,
    setVisible,
    rerender() { setRevision(value => value + 1); },
    holdCompression() {
      window.createImageBitmap = (() => new Promise(resolve => { releaseCompression.current = () => resolve(null as unknown as ImageBitmap); })) as typeof createImageBitmap;
    },
    compressionPending() { return Boolean(releaseCompression.current); },
    releaseCompression() { releaseCompression.current?.(); releaseCompression.current = null; },
    snapshot() { const s = window.__PI_NATIVE_COMPOSER_CONTEXT__?.getSnapshot(); return { owner: s?.key, images: s?.imagesRef.current.length, pending: s?.pendingRef.current }; },
  };
  return <I18nProvider initialLocale="zh-CN"><div data-revision={revision}>
    <NativeHistoryImageContext.Provider value={{ addImage }}>
      <div data-message-role="user"><ImagePreview src="/fixture-image.png" className="source"><img src="/fixture-image.png" alt="合成图.png" /></ImagePreview></div>
    </NativeHistoryImageContext.Provider>
    {visible && <ChatInput ref={ref} draftKey={owner} cwd="/home/koxir/Work" executionEngine={engine} isStreaming={false} onSend={() => true} onAbort={() => {}} />}
  </div></I18nProvider>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
