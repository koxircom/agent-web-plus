"use client";

import { lazy, memo, Suspense, useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { FileLinkTarget } from "@/lib/file-links";
import { takeHighlightBudget, waitForHighlight } from "@/lib/highlight-queue";
import { isPlantUmlLang } from "@/lib/plantuml";
import { isHtmlArtifactLang } from "@/lib/artifact-preview";
import { isCompleteSvgCode } from "@/lib/svg-code-preview";
import { CodeBlock } from "./CodeBlock";
import { PlantUmlBlock } from "./PlantUmlBlock";

const MermaidBlock = lazy(() =>
  import("./MermaidBlock").then((module) => ({ default: module.MermaidBlock })),
);
const SvgCodeBlock = lazy(() =>
  import("./SvgCodeBlock").then((module) => ({ default: module.SvgCodeBlock })),
);
const HtmlArtifactBlock = lazy(() =>
  import("./HtmlArtifactBlock").then((module) => ({ default: module.HtmlArtifactBlock })),
);
const MarkdownRenderer = lazy(() =>
  import("./MarkdownRenderer").then((module) => ({ default: module.MarkdownRenderer })),
);

let markdownRendererPreload: Promise<unknown> | null = null;

/**
 * Trigger an early fetch of the lazy MarkdownRenderer chunk on client chat mount
 * so initial conversation load does not stall behind concurrent API requests.
 */
export function preloadMarkdownRenderer(): void {
  if (typeof window === "undefined") return;
  if (!markdownRendererPreload) {
    markdownRendererPreload = import("./MarkdownRenderer").catch(() => {
      markdownRendererPreload = null;
    });
  }
}

interface MarkdownBodyProps {
  children: string;
  className?: string;
  isStreaming?: boolean;
  cwd?: string;
  onOpenFile?: (filePath: string, target?: number | FileLinkTarget) => void;
  localPathActions?: boolean;
  sessionId?: string | null;
}

/**
 * Defers syntax highlighting for finished code fences beyond the per-task
 * character budget (lib/highlight-queue.ts). While queued, CodeBlock keeps its
 * language header, copy button and monospace geometry with plain text, then
 * upgrades one block per idle slice (newest first).
 */
const DeferredCodeBlock = memo(function DeferredCodeBlock({
  code,
  lang,
  isStreaming,
}: {
  code: string;
  lang: string;
  isStreaming?: boolean;
}) {
  const [highlighted, setHighlighted] = useState(
    () => !isStreaming && takeHighlightBudget(code.length),
  );

  useEffect(() => {
    if (isStreaming || highlighted) return;
    return waitForHighlight(() => setHighlighted(true));
  }, [isStreaming, highlighted]);

  return <CodeBlock code={code} lang={lang} isStreaming={Boolean(isStreaming) || !highlighted} />;
});

function MermaidBlockFallback({ code, isStreaming }: { code: string; isStreaming?: boolean }) {
  const { t } = useI18n();
  if (isStreaming) {
    return (
      <CodeBlock
        code={code}
        lang="mermaid"
        isStreaming
        headerAction={(
          <button type="button" disabled className="markdown-code-action">
            {t("i18n.preview")}
          </button>
        )}
      />
    );
  }
  return (
    <div className="markdown-code-block">
      <div className="markdown-code-header">
        <span className="markdown-code-lang">mermaid</span>
        <div className="markdown-code-actions">
          <button type="button" disabled className="markdown-code-action is-active">
            {t("i18n.source")}
          </button>
        </div>
      </div>
      <div className="mermaid-block mermaid-block-loading" aria-label={t("i18n.renderingMermaid")} />
    </div>
  );
}

function renderFence(lang: string, code: string, isStreaming: boolean | undefined, cwd?: string) {
  if (lang === "mermaid") {
    return (
      <Suspense fallback={<MermaidBlockFallback code={code} isStreaming={isStreaming} />}>
        <MermaidBlock
          code={code}
          isStreaming={isStreaming}
          defaultPreview
        />
      </Suspense>
    );
  }
  if (isPlantUmlLang(lang)) {
    return <PlantUmlBlock code={code} lang={lang} isStreaming={isStreaming} />;
  }
  if (isCompleteSvgCode(code)) {
    return (
      <Suspense fallback={<CodeBlock code={code} lang={lang} isStreaming={isStreaming} />}>
        <SvgCodeBlock code={code} lang={lang} cwd={cwd} isStreaming={isStreaming} />
      </Suspense>
    );
  }
  if (isHtmlArtifactLang(lang)) {
    return (
      <Suspense fallback={<DeferredCodeBlock code={code} lang={lang} isStreaming={isStreaming} />}>
        <HtmlArtifactBlock code={code} lang={lang} cwd={cwd} isStreaming={isStreaming} />
      </Suspense>
    );
  }
  return <DeferredCodeBlock code={code} lang={lang} isStreaming={isStreaming} />;
}

export const MarkdownBody = memo(function MarkdownBody({
  children,
  className,
  isStreaming,
  cwd,
  onOpenFile,
  localPathActions = false,
  sessionId,
}: MarkdownBodyProps) {
  return (
    <div
      className={["markdown-body", className].filter(Boolean).join(" ")}
      data-pi-native-local-path-owner={localPathActions ? "true" : undefined}
    >
      <Suspense fallback={<div className="whitespace-pre-wrap">{children}</div>}>
        <MarkdownRenderer
          isStreaming={isStreaming}
          cwd={cwd}
          onOpenFile={onOpenFile}
          localPathActions={localPathActions}
          sessionId={sessionId}
          renderFence={renderFence}
        >
          {children}
        </MarkdownRenderer>
      </Suspense>
    </div>
  );
});
