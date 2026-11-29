"use client";

import type { ComponentProps, ComponentType, CSSProperties } from "react";
import PrismAsyncLight from "react-syntax-highlighter/dist/esm/prism-async-light";
import vs from "react-syntax-highlighter/dist/esm/styles/prism/vs";
import vscDarkPlus from "react-syntax-highlighter/dist/esm/styles/prism/vsc-dark-plus";

export interface LazyCodeHighlighterProps {
  code: string;
  lang: string;
  isDark: boolean;
  preTag: ComponentType<ComponentProps<"pre">>;
  scanGuard: Record<string, string>;
  showLineNumbers?: boolean;
  wrapLines?: boolean;
  wrapLongLines?: boolean;
}

const HIGHLIGHTER_CUSTOM_STYLE: CSSProperties = {
  margin: 0,
  padding: "11px 13px",
  fontSize: "calc(12.5px + var(--chat-font-size-offset, 0px))",
  lineHeight: 1.62,
  borderRadius: 0,
  background: "color-mix(in srgb, var(--bg) 92%, var(--bg-panel))",
};

const LINE_NUMBER_STYLE: CSSProperties = {
  color: "var(--text-dim)",
  fontStyle: "normal",
};

/** Client-only syntax highlighter wrapper kept out of the initial page bundle. */
export function LazyCodeHighlighter({
  code,
  lang,
  isDark,
  preTag,
  scanGuard,
  showLineNumbers = true,
  wrapLines = false,
  wrapLongLines = false,
}: LazyCodeHighlighterProps) {
  return (
    <PrismAsyncLight
      PreTag={preTag}
      language={lang || "text"}
      style={isDark ? vscDarkPlus : vs}
      showLineNumbers={showLineNumbers}
      wrapLines={wrapLines}
      wrapLongLines={wrapLongLines}
      lineNumberStyle={LINE_NUMBER_STYLE}
      customStyle={HIGHLIGHTER_CUSTOM_STYLE}
      codeTagProps={{ ...scanGuard, style: { fontFamily: "var(--font-mono)" } }}
    >
      {code}
    </PrismAsyncLight>
  );
}

export default LazyCodeHighlighter;
