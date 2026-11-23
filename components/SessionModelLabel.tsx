"use client";

import { useEffect, useState } from "react";
import { isSettingsPluginEnabled, settingsExtensionRegistry } from "@/lib/settings-extensions";

interface SessionModelMetadata {
  provider: string;
  modelId: string;
  thinkingLevel: string;
}
interface SessionModelStore {
  get(id: string): SessionModelMetadata | null;
  request(id: string): void;
}

type ModelWindow = Window & { __PI_ENH_SESSION_MODEL_STORE__?: SessionModelStore };

/** The enhancement cache is the sole data owner; React is the sole row renderer. */
export function SessionModelLabel({ sessionId }: { sessionId: string }) {
  const [enabled, setEnabled] = useState(() => isSettingsPluginEnabled("session-model-label"));
  const [entry, setEntry] = useState<{ id: string; metadata: SessionModelMetadata | null } | null>(null);

  useEffect(() => {
    const sync = () => setEnabled(isSettingsPluginEnabled("session-model-label"));
    const unsubscribe = settingsExtensionRegistry.subscribePreferences(sync);
    window.addEventListener("storage", sync);
    sync();
    return () => { unsubscribe(); window.removeEventListener("storage", sync); };
  }, []);

  useEffect(() => {
    if (!enabled || !sessionId) return;
    let active = true;
    const sync = (event?: Event) => {
      const changedId = (event as CustomEvent<{ sessionId?: string }> | undefined)?.detail?.sessionId;
      if (changedId && changedId !== sessionId) return;
      const store = (window as ModelWindow).__PI_ENH_SESSION_MODEL_STORE__;
      if (active) setEntry({ id: sessionId, metadata: store?.get(sessionId) ?? null });
      store?.request(sessionId);
    };
    window.addEventListener("pi:session-model-store-ready", sync);
    window.addEventListener("pi:session-model-metadata-change", sync);
    sync();
    return () => {
      active = false;
      window.removeEventListener("pi:session-model-store-ready", sync);
      window.removeEventListener("pi:session-model-metadata-change", sync);
    };
  }, [enabled, sessionId]);

  const metadata = enabled && entry?.id === sessionId ? entry.metadata : null;
  if (!metadata?.modelId) return null;
  const thinkingLevel = metadata.thinkingLevel || "off";
  return (
    <span className="pi-enh-session-model-badge" data-pi-native-session-model="true"
      title={`${metadata.provider || "未知 Provider"} / ${metadata.modelId} · 思考深度：${thinkingLevel}`}
      aria-label={`模型 ${metadata.modelId}，思考深度 ${thinkingLevel}`}>
      {metadata.modelId} · {thinkingLevel}
    </span>
  );
}
