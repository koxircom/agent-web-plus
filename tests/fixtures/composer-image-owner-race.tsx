import React, { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ChatInput, type ChatInputHandle } from "@/components/ChatInput";
import { I18nProvider } from "@/hooks/useI18n";

declare global { interface Window { __OWNER_RACE__: any; __PI_NATIVE_COMPOSER_CONTEXT__?: any } }
function Fixture() {
  const [owner, setOwner] = useState("owner-a");
  const [visible, setVisible] = useState(true);
  const params = new URLSearchParams(window.location.search);
  const engine = params.get("engine") === "codex" ? "codex" : "pi";
  const streaming = params.has("streaming");
  const ref = useRef<ChatInputHandle>(null);
  const submissions = useRef<Array<{ kind: string; images: number }>>([]);
  const release = useRef<(() => void) | null>(null);
  window.createImageBitmap = (() => new Promise(resolve => { release.current = () => resolve(null as unknown as ImageBitmap); })) as typeof createImageBitmap;
  window.__OWNER_RACE__ = {
    setOwner,
    setVisible,
    rekey(next: string) { ref.current?.rekeyDraft(owner, next); setOwner(next); },
    begin() {
      const file = new File([new Uint8Array(1024 * 1024 + 64)], "fixture.png", { type: "image/png" });
      ref.current?.addImages([file]);
      return Boolean(release.current);
    },
    release() { release.current?.(); release.current = null; },
    submissions() { return submissions.current; },
    snapshot() {
      const value = window.__PI_NATIVE_COMPOSER_CONTEXT__?.getSnapshot();
      return { owner: value?.key, images: value?.imagesRef.current.length, pending: value?.pendingRef.current };
    },
  };
  return <I18nProvider initialLocale="zh-CN">{visible && <ChatInput ref={ref} draftKey={owner} cwd="/home/koxir/Work" executionEngine={engine} isStreaming={streaming} onSend={(_text, images) => { submissions.current.push({ kind: "send", images: images?.length ?? 0 }); return true; }} onFollowUp={(_text, images) => { submissions.current.push({ kind: "followup", images: images?.length ?? 0 }); return Promise.resolve(true); }} onSteer={(_text, images) => { submissions.current.push({ kind: "steer", images: images?.length ?? 0 }); return Promise.resolve(true); }} onAbort={() => {}} />}</I18nProvider>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
