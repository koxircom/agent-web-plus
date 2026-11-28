import React from "react";
import { createRoot } from "react-dom/client";
import { ChatInput, type ChatInputHandle } from "@/components/ChatInput";
import { I18nProvider } from "@/hooks/useI18n";

const engine = new URLSearchParams(window.location.search).get("engine") === "codex" ? "codex" : "pi";
const ref = new URLSearchParams(window.location.search).has("withRef") ? React.createRef<ChatInputHandle>() : undefined;
(window as any).__PI_ENH_IS_PLUGIN_ENABLED__ = (id: string) => id === "composer-image-zoom";
createRoot(document.getElementById("root")!).render(
  <I18nProvider initialLocale="zh-CN">
    <ChatInput ref={ref} draftKey={`synthetic-${engine}`} cwd="/home/koxir/Work" executionEngine={engine}
      isStreaming={false} onSend={() => true} onAbort={() => {}} />
  </I18nProvider>,
);
