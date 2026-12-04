"use client";

import React, { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { useIsMobile } from "@/hooks/useIsMobile";
import dynamic from "next/dynamic";
import { useI18n } from "@/hooks/useI18n";
import { composerModelLabel } from "@/lib/composer-model-label";
import type { ModelSelectorOption } from "../ModelSelector";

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
  const hostRef = useRef<HTMLDivElement>(null);
  const pendingOpenRef = useRef(false);

  useEffect(() => {
    if (!activated || !pendingOpenRef.current) return;
    let rafId = 0;
    let attempts = 0;
    const tryOpen = () => {
      const btn = hostRef.current?.querySelector<HTMLButtonElement>("button[data-pi-native-image-owner='true']");
      if (btn) {
        pendingOpenRef.current = false;
        btn.click();
        return;
      }
      if (++attempts < 20) rafId = requestAnimationFrame(tryOpen);
    };
    rafId = requestAnimationFrame(tryOpen);
    return () => cancelAnimationFrame(rafId);
  }, [activated]);

  const prefetch = () => {
    void import("../ImagePreview");
  };

  if (activated) {
    return (
      <div ref={hostRef} style={{ display: "contents" }}>
        <LazyImagePreview src={src} nativeOwner={nativeOwner} editContext={editContext} galleryContext={galleryContext}>
          {children}
        </LazyImagePreview>
      </div>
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
        pendingOpenRef.current = true;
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
  loading?: boolean;
  busy?: boolean;
  isAutoSelection?: boolean;
  title?: string;
}


export function LazyToolbarModelSelector({
  options,
  value,
  onChange,
  loading = false,
  busy = false,
  isAutoSelection = false,
  title,
}: ToolbarModelSelectorProps) {
  const { t } = useI18n();
  const isMobile = useIsMobile();
  const [activated, setActivated] = useState(false);
  const hostRef = useRef<HTMLDivElement>(null);
  const pendingOpenRef = useRef(false);
  const locked = busy;

  const currentName = useMemo(() => {
    if (value) {
      const found = options.find((opt) => opt.modelId === value.modelId && opt.provider === value.provider);
      return composerModelLabel(found?.name ?? value.modelId);
    }
    if (loading) return "加载模型…";
    if (options.length > 0) return t("chat.selectModel");
    return t("chat.noAvailableModels");
  }, [value, options, loading, t]);

  useEffect(() => {
    if (!activated || !pendingOpenRef.current) return;
    let rafId = 0;
    let attempts = 0;
    const tryOpen = () => {
      const btn = hostRef.current?.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]');
      if (btn) {
        pendingOpenRef.current = false;
        if (btn.getAttribute("aria-expanded") !== "true" && !btn.disabled) {
          btn.click();
        }
        return;
      }
      if (++attempts < 20) {
        rafId = requestAnimationFrame(tryOpen);
      }
    };
    rafId = requestAnimationFrame(tryOpen);
    return () => cancelAnimationFrame(rafId);
  }, [activated]);

  const prefetch = () => {
    void import("../ModelSelector");
  };

  if (activated) {
    return (
      <div ref={hostRef} style={{ display: "contents" }}>
        <LazyModelSelector
          options={options}
          loading={loading}
          value={value}
          onChange={onChange}
          busy={busy}
          title={title}
          isAutoSelection={isAutoSelection}
        />
      </div>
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
        aria-haspopup="listbox"
        aria-expanded={false}
        aria-busy={busy || undefined}
        disabled={locked}
        title={busy ? t("chat.switchingModel") : title ?? (locked ? currentName : options.length > 0 ? t("chat.changeModel") : t("chat.noAvailableModels"))}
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
        onClick={() => {
          if (locked) return;
          pendingOpenRef.current = true;
          setActivated(true);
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
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}>
            <rect x="4" y="4" width="16" height="16" rx="2" />
            <rect x="9" y="9" width="6" height="6" />
            <line x1="9" y1="1" x2="9" y2="4" /><line x1="15" y1="1" x2="15" y2="4" />
            <line x1="9" y1="20" x2="9" y2="23" /><line x1="15" y1="20" x2="15" y2="23" />
            <line x1="20" y1="9" x2="23" y2="9" /><line x1="20" y1="14" x2="23" y2="14" />
            <line x1="1" y1="9" x2="4" y2="9" /><line x1="1" y1="14" x2="4" y2="14" />
          </svg>
        )}
        <span style={{ flex: "var(--model-selector-label-flex, 1)", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", lineHeight: 1.45 }}>{currentName}</span>
      </button>
    </div>
  );
}

