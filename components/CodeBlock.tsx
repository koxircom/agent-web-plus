"use client";

import { lazy, memo, Suspense, useContext, useState, type CSSProperties, type ReactNode } from "react";
import { useTheme } from "@/hooks/useTheme";
import { useI18n } from "@/hooks/useI18n";
import { copyText } from "@/lib/clipboard";
import { NativeCodeScanGuardContext, useNativeCodeScanGuard } from "@/hooks/useNativeCodeScanGuard";

const LazyCodeHighlighter = lazy(() => import("./LazyCodeHighlighter"));
const PLAIN_TEXT_LANGUAGES = new Set(["", "text", "plaintext", "plain", "txt", "none"]);
const NATIVE_CODE_PRE_STYLE: CSSProperties = {
  margin: 0,
  padding: "11px 13px",
  fontSize: "calc(12.5px + var(--chat-font-size-offset, 0px))",
  lineHeight: 1.62,
  overflowX: "auto",
  borderRadius: 0,
  background: "color-mix(in srgb, var(--bg) 92%, var(--bg-panel))",
};

export interface CodeBlockProps {
  code: string;
  lang: string;
  headerAction?: ReactNode;
  isStreaming?: boolean;
}

/**
 * Syntax-highlighted code block with copy button.
 * Used as the "source" view for mermaid blocks and for all non-mermaid code fences.
 *
 * Memoized: parent markdown re-renders (e.g. streaming updates elsewhere in
 * the message list) must not re-run Prism tokenization on unchanged code.
 * While the owning message is still streaming, the block renders as plain
 * monospace text — highlighting a growing block re-tokenizes all of it on
 * every chunk, which is the single most expensive part of streamed rendering.
 */
export const CodeBlock = memo(function CodeBlock({ code, lang, headerAction, isStreaming }: CodeBlockProps) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);

  const copy = () => {
    copyText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div className="markdown-code-block">
      <div className="markdown-code-header">
        <span className="markdown-code-lang">{lang || "text"}</span>
        <div className="markdown-code-actions">
          {headerAction}
          <button
            onClick={copy}
            className="markdown-code-action"
          >
            {copied ? t("i18n.copied") : t("i18n.copy")}
          </button>
        </div>
      </div>
      <CodeBody code={code} lang={lang} isStreaming={isStreaming} />
    </div>
  );
});

export function NativeCodePre(props: React.ComponentProps<"pre">) {
  const scanGuard = useContext(NativeCodeScanGuardContext);
  return <pre {...props} {...scanGuard} />;
}

/** The native code body is also reused by SVG's React-owned source tab. */
export const CodeBody = memo(function CodeBody({ code, lang, isStreaming }: Pick<CodeBlockProps, "code" | "lang" | "isStreaming">) {
  const { isDark } = useTheme();
  const scanGuard = useNativeCodeScanGuard();
  const normalizedLang = (lang ?? "").trim().toLowerCase();
  const plainPre = (
    <NativeCodePre style={NATIVE_CODE_PRE_STYLE}>
      <code {...scanGuard} style={{ fontFamily: "var(--font-mono)" }}>{code}</code>
    </NativeCodePre>
  );
  const renderPlain = Boolean(isStreaming) || PLAIN_TEXT_LANGUAGES.has(normalizedLang);

  return (
    <NativeCodeScanGuardContext.Provider value={scanGuard}>
      {renderPlain ? (
        plainPre
      ) : (
        <Suspense fallback={plainPre}>
          <LazyCodeHighlighter
            code={code}
            lang={lang}
            isDark={isDark}
            preTag={NativeCodePre}
            scanGuard={scanGuard}
          />
        </Suspense>
      )}
    </NativeCodeScanGuardContext.Provider>
  );
});
