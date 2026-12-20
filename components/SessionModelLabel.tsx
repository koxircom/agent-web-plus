"use client";

import { useSessionModelMetadata } from "@/hooks/useSidebarDecorations";

/** The native model metadata store is the sole data owner; React is the sole row renderer. */
export function SessionModelLabel({ sessionId }: { sessionId: string }) {
  const { enabled, metadata } = useSessionModelMetadata(sessionId);
  if (!enabled || !metadata?.modelId) return null;
  const thinkingLevel = metadata.thinkingLevel || "off";
  return (
    <span className="pi-enh-session-model-badge" data-pi-native-session-model="true"
      title={`${metadata.provider || "未知 Provider"} / ${metadata.modelId} · 思考深度：${thinkingLevel}`}
      aria-label={`模型 ${metadata.modelId}，思考深度 ${thinkingLevel}`}>
      {metadata.modelId} · {thinkingLevel}
    </span>
  );
}
