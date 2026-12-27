"use client";

import React, { useState, useCallback, useMemo, useEffect, useRef, type ComponentType } from "react";
import { useIsMobile } from "@/hooks/useIsMobile";
import dynamic from "next/dynamic";
import { useI18n } from "@/hooks/useI18n";
import { composerModelLabel } from "@/lib/composer-model-label";
import type { ModelSelectorAnchorRect, ModelSelectorOption } from "../ModelSelector";
import { ModelLogo } from "../ModelLogo";
import { useModelQuotaLocks } from "@/hooks/useModelQuotaLocks";
import { findModelQuotaLock, formatQuotaLockHint, isModelQuotaExhausted } from "@/lib/model-quota-locks";

export const LazyImagePreview = dynamic(
  () => import("../ImagePreview").then((mod) => mod.ImagePreview),
  { ssr: false },
);

export const LazyDurableHistoryPopoverBody = dynamic(
  () => import("../DurableHistoryPopover").then((mod) => mod.DurableHistoryPopoverBody),
  { ssr: false },
);

export function LazyAttachmentImagePreview({
  src,
  nativeOwner,
  editContext,
  galleryContext,
  children,
}: {
  src: string;
  nativeOwner?: boolean;
  editContext?: unknown;
  galleryContext?: unknown;
  children: React.ReactNode;
}) {
  const { t } = useI18n();
  const [activated, setActivated] = useState(false);
  const [pendingOpen, setPendingOpen] = useState(false);
  const handleAutoOpenHandled = useCallback(() => {
    setPendingOpen(false);
  }, []);

  const prefetch = () => {
    void import("../ImagePreview");
  };

  if (activated) {
    return (
      <LazyImagePreview
        src={src}
        nativeOwner={nativeOwner}
        editContext={editContext}
        galleryContext={galleryContext}
        autoOpen={pendingOpen}
        onAutoOpenHandled={handleAutoOpenHandled}
      >
        {children}
      </LazyImagePreview>
    );
  }

  return (
    <button
      type="button"
      style={{ display: "block", padding: 0, border: "none", background: "none", color: "inherit", cursor: "zoom-in" }}
      data-pi-native-image-owner={nativeOwner ? "true" : undefined}
      aria-label={t("chat.previewImage")}
      onPointerEnter={prefetch}
      onFocus={prefetch}
      onClick={() => {
        setPendingOpen(true);
        setActivated(true);
      }}
    >
      {children}
    </button>
  );
}

export const LazyComposerQueue = dynamic(
  () => import("../ComposerQueue").then((mod) => mod.ComposerQueue),
  { ssr: false },
);

export function preloadComposerQueue(): void {
  void import("../ComposerQueue");
}

export const LazySavedPromptMenu = dynamic(
  () => import("../SavedPromptMenu").then((mod) => mod.SavedPromptMenu),
  { ssr: false },
);

export const LazyNativeComposerAddMenu = dynamic(
  () => import("../NativeComposerAddMenu").then((mod) => mod.NativeComposerAddMenu),
  { ssr: false },
);

export const LazyModelSelector = dynamic(
  () => import("../ModelSelector").then((mod) => mod.ModelSelector),
  { ssr: false },
);

export function ComposerQueueIcon({ kind }: { kind: "more" | "delete" | "promote" | "sort" | "edit" }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {kind === "more" ? (
        <>
          <circle cx="5" cy="12" r=".8" />
          <circle cx="12" cy="12" r=".8" />
          <circle cx="19" cy="12" r=".8" />
        </>
      ) : kind === "delete" ? (
        <path d="M4 6h16M18 6l-1 14H7L6 6M9 6V3h6v3M10 10v6M14 10v6" />
      ) : kind === "edit" ? (
        <path d="m15 4 5 5M4 20l5-1L20 8a3.5 3.5 0 0 0-5-5L4 15Z" />
      ) : kind === "sort" ? (
        <path d="M4 4v14h15m-4-4 4 4-4 4M9 6h10M9 11h6" />
      ) : (
        <path d="M4 5v4a5 5 0 0 0 5 5h11m-5-5 5 5-5 5" />
      )}
    </svg>
  );
}

interface ToolbarModelSelectorProps {
  options: ModelSelectorOption[];
  value?: { provider: string; modelId: string } | null;
  onChange: (provider: string, modelId: string) => void;
  onAfterSelect?: () => void;
  loading?: boolean;
  busy?: boolean;
  isAutoSelection?: boolean;
  title?: string;
}


type ModelSelectorComponent = ComponentType<{
  options: ModelSelectorOption[];
  value?: { provider: string; modelId: string } | null;
  onChange: (provider: string, modelId: string) => void;
  onAfterSelect?: () => void;
  loading?: boolean;
  busy?: boolean;
  isAutoSelection?: boolean;
  title?: string;
  defaultOpen?: boolean;
  initialAnchorRect?: ModelSelectorAnchorRect | null;
}>;

let cachedModelSelector: ModelSelectorComponent | null = null;
let modelSelectorPromise: Promise<ModelSelectorComponent> | null = null;

function loadModelSelectorComponent(): Promise<ModelSelectorComponent> {
  if (cachedModelSelector) return Promise.resolve(cachedModelSelector);
  if (!modelSelectorPromise) {
    modelSelectorPromise = import("../ModelSelector").then((mod) => {
      cachedModelSelector = mod.ModelSelector as ModelSelectorComponent;
      return cachedModelSelector;
    }).catch((err) => {
      modelSelectorPromise = null;
      throw err;
    });
  }
  return modelSelectorPromise;
}

export function LazyToolbarModelSelector({
  options,
  value,
  onChange,
  onAfterSelect,
  loading = false,
  busy = false,
  isAutoSelection = false,
  title,
}: ToolbarModelSelectorProps) {
  const { t } = useI18n();
  const { locks: quotaLocks } = useModelQuotaLocks();
  const selectedQuotaLock = findModelQuotaLock(quotaLocks, value?.provider, value?.modelId);
  const selectedQuotaExhausted = isModelQuotaExhausted(selectedQuotaLock);
  const selectedQuotaHint = selectedQuotaExhausted && selectedQuotaLock ? formatQuotaLockHint(selectedQuotaLock) : null;
  const isMobile = useIsMobile();
  const [resolvedSelector, setResolvedSelector] = useState<ModelSelectorComponent | null>(() => cachedModelSelector);
  const [pendingOpen, setPendingOpen] = useState(false);
  const [pendingAnchorRect, setPendingAnchorRect] = useState<ModelSelectorAnchorRect | null>(null);
  const mountedRef = useRef(true);
  const locked = busy;

  // Warm the ModelSelector chunk immediately after hydration so the very first click
  // opens directly on the live component without unmounting the trigger button.
  useEffect(() => {
    mountedRef.current = true;
    if (!cachedModelSelector) {
      void loadModelSelectorComponent()
        .then((Comp) => {
          if (mountedRef.current) setResolvedSelector(() => Comp);
        })
        .catch(() => {});
    }
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const selectedOption = useMemo(
    () => (value ? options.find((opt) => opt.modelId === value.modelId && opt.provider === value.provider) : undefined),
    [value, options],
  );

  const rawName = value ? (selectedOption?.name ?? value.modelId) : "";
  const currentName = useMemo(() => {
    if (value) {
      return composerModelLabel(rawName);
    }
    if (loading) return "加载模型…";
    if (options.length > 0) return t("chat.selectModel");
    return t("chat.noAvailableModels");
  }, [value, rawName, options.length, loading, t]);

  const prefetch = () => {
    void loadModelSelectorComponent()
      .then((Comp) => {
        if (mountedRef.current) setResolvedSelector(() => Comp);
      })
      .catch(() => {});
  };

  if (resolvedSelector) {
    const LoadedSelector = resolvedSelector;
    return (
      <LoadedSelector
        options={options}
        loading={loading}
        value={value}
        onChange={onChange}
        onAfterSelect={onAfterSelect}
        busy={busy}
        title={title}
        isAutoSelection={isAutoSelection}
        defaultOpen={pendingOpen}
        initialAnchorRect={pendingAnchorRect}
      />
    );
  }

  return (
    <div
      data-pi-native-model-selector="true"
      className={`model-selector is-toolbar${locked ? " is-disabled" : ""}`}
      style={{ position: "relative", width: isMobile ? "100%" : undefined, minWidth: 0, flex: isMobile ? "1 1 auto" : undefined }}
    >
      <button
        type="button"
        aria-label={value && rawName !== currentName ? rawName : undefined}
        aria-haspopup="listbox"
        aria-expanded={false}
        aria-busy={busy || undefined}
        disabled={locked}
        title={busy ? t("chat.switchingModel") : selectedQuotaHint ?? (title ?? (locked ? rawName : value && rawName !== currentName ? rawName : options.length > 0 ? t("chat.changeModel") : t("chat.noAvailableModels")))}
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: isMobile ? "flex-start" : undefined,
          gap: 6,
          width: isMobile ? "100%" : undefined,
          maxWidth: isMobile ? "100%" : 220,
          height: "var(--model-selector-height, 32px)",
          padding: isMobile ? "var(--model-selector-padding-block, 8px) 10px" : "var(--model-selector-padding-block, 8px) 12px",
          paddingInlineStart: `var(--model-selector-padding-start, ${isMobile ? "10px" : "12px"})`,
          overflow: "hidden",
          border: "none",
          borderRadius: 9,
          background: "none",
          color: "var(--text-muted)",
          cursor: locked ? "not-allowed" : "pointer",
          fontSize: 12,
          opacity: locked ? 0.5 : 1,
          transition: "background 0.12s, color 0.12s",
        }}
        onPointerEnter={prefetch}
        onFocus={prefetch}
        onClick={(event) => {
          if (locked) return;
          const rect = event.currentTarget.getBoundingClientRect();
          setPendingAnchorRect({ top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left, width: rect.width });
          setPendingOpen(true);
          // Keep the placeholder button mounted until the dynamic module resolves so
          // it never vanishes to null on the first click after a hard reload.
          void loadModelSelectorComponent()
            .then((Comp) => {
              if (mountedRef.current) setResolvedSelector(() => Comp);
            })
            .catch(() => {});
        }}
        onMouseEnter={(event) => {
          prefetch();
          if (locked) return;
          event.currentTarget.style.background = "var(--bg-hover)";
          event.currentTarget.style.color = "var(--text)";
        }}
        onMouseLeave={(event) => {
          event.currentTarget.style.background = "none";
          event.currentTarget.style.color = "var(--text-muted)";
        }}
      >
        {busy ? (
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" style={{ animation: "spin 0.8s linear infinite", flexShrink: 0 }} aria-hidden="true">
            <path d="M21 12a9 9 0 1 1-2.64-6.36" />
          </svg>
        ) : (
          <ModelLogo
            provider={value?.provider}
            modelId={value?.modelId}
            name={value ? selectedOption?.name ?? currentName : undefined}
            size={14}
            exhausted={selectedQuotaExhausted}
          />
        )}
        <span style={{ flex: "var(--model-selector-label-flex, 1)", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", lineHeight: 1.45 }}>{currentName}</span>
      </button>
    </div>
  );
}

