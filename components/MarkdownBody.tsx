"use client";

import { createContext, lazy, Suspense, useContext, useMemo, useState, type ComponentProps, type MouseEvent, type ReactNode } from "react";
import ReactMarkdown, { type Components, type ExtraProps } from "react-markdown";
import { useI18n } from "@/hooks/useI18n";
import { copyText } from "@/lib/clipboard";
import { resolveLocalFileHref, resolveLocalFileLink, shouldOpenLocalFileInApp, type FileLinkTarget } from "@/lib/file-links";
import { getFileApiUrl } from "@/lib/file-paths";
import { isMarkdownMathCode, markdownUrlTransform, normalizeDisplayMath } from "@/lib/markdown-math";
import { isCompleteSvgCode } from "@/lib/svg-code-preview";
import { ImagePreview } from "./ImagePreview";
import { MermaidBlock, CodeBlock } from "./MermaidBlock";
import { SvgCodeBlock } from "./SvgCodeBlock";
import { useMarkdownMathPlugins } from "./useMarkdownMathPlugins";
import { NativeCodeScanGuardContext, useNativeCodeScanGuard } from "@/hooks/useNativeCodeScanGuard";

const LocalPathActions = lazy(() => import("./LocalPathActions").catch(() => ({ default: () => null })));
function PathControls(props: { raw?: string; linkedNode?: unknown }) {
  return <Suspense fallback={null}><LocalPathActions {...props} /></Suspense>;
}
const MarkdownLinkContext = createContext(false);
const MarkdownPathActionsContext = createContext(false);

interface MarkdownBodyProps {
  children: string;
  className?: string;
  isStreaming?: boolean;
  cwd?: string;
  onOpenFile?: (filePath: string, target?: number | FileLinkTarget) => void;
  localPathActions?: boolean;
  sessionId?: string | null;
}

function MarkdownImage({
  src,
  alt,
  cwd,
  sessionId,
  ...props
}: ComponentProps<"img"> & ExtraProps & { cwd?: string; sessionId?: string | null }) {
  const insideLink = useContext(MarkdownLinkContext);
  delete props.node;
  const href = typeof src === "string" ? src : undefined;
  // Undefined preserves the existing non-message renderer fallback; null is an
  // explicitly sessionless message and must not borrow the browser tab owner.
  const owner = sessionId === undefined && typeof window !== "undefined"
    ? new URLSearchParams(window.location.search).get("session") : sessionId;
  const filePath = href ? resolveLocalFileHref(href, cwd) : null;
  let imageSrc = filePath ? getFileApiUrl(filePath, "read", owner) : href;
  if (imageSrc?.startsWith("/api/files/") && owner) {
    const hashAt = imageSrc.indexOf("#");
    const body = hashAt < 0 ? imageSrc : imageSrc.slice(0, hashAt);
    const fragment = hashAt < 0 ? "" : imageSrc.slice(hashAt);
    const queryAt = body.indexOf("?");
    if (!new URLSearchParams(queryAt < 0 ? "" : body.slice(queryAt + 1)).has("sessionId")) {
      imageSrc = `${body}${queryAt < 0 ? "?" : "&"}sessionId=${encodeURIComponent(owner)}${fragment}`;
    }
  }
  // React owns the exact source; the legacy scanner must not replace it by alt text.
  // eslint-disable-next-line @next/next/no-img-element
  const image = <img src={imageSrc} alt={alt ?? ""} loading="lazy" {...props} data-pi-native-markdown-image="true" />;
  if (!imageSrc || insideLink) return image;
  return (
    <ImagePreview src={imageSrc} alt={alt ?? ""} className="markdown-image">
      {image}
    </ImagePreview>
  );
}

function MathDisplay({ source, children }: { source: string; children: ReactNode }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void copyText(source).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }, () => {});
  };
  return (
    <div className="markdown-math-display">
      {children}
      <button type="button" onClick={copy} className="markdown-code-action markdown-math-copy">
        {copied ? t("i18n.copied") : t("i18n.copy")}
      </button>
    </div>
  );
}

function MarkdownInlineCode({ children, ...props }: ComponentProps<"code"> & ExtraProps) {
  const insideLink = useContext(MarkdownLinkContext);
  const pathActions = useContext(MarkdownPathActionsContext);
  const scanGuard = useContext(NativeCodeScanGuardContext);
  delete props.node;
  const code = <code className="markdown-inline-code" {...props} {...scanGuard}>{children}</code>;
  const href = String(children).trim();
  const possiblePath = href.replace(/^[`"']+/, "").trimStart();
  if (pathActions && !insideLink && /^(?:file:|\/|\\|[a-z]:)/i.test(possiblePath)) {
    return <>{code}<PathControls raw={href} /></>;
  }
  if (insideLink || !/^https?:\/\/[^\s<>]+$/i.test(href)) return code;
  try {
    if (!new URL(href).hostname) return code;
  } catch {
    return code;
  }
  return <a href={href} target="_blank" rel="noopener noreferrer">{code}</a>;
}

export function MarkdownBody({ children, className, isStreaming, cwd, onOpenFile, localPathActions = false, sessionId }: MarkdownBodyProps) {
  const normalizedMarkdown = useMemo(() => normalizeDisplayMath(children), [children]);
  const { remarkPlugins, rehypePlugins } = useMarkdownMathPlugins();
  const scanGuard = useNativeCodeScanGuard();
  // Stable renderer identities keep stateful blocks mounted across message hover updates.
  const components = useMemo<Components>(() => ({
    code({ className, children, ...props }) {
      if (isMarkdownMathCode(className)) {
        delete props.node;
        return <code className={className} {...props} {...scanGuard}>{children}</code>;
      }
      const lang = className?.replace("language-", "").toLowerCase() ?? "";
      const raw = String(children);
      const isBlock = className?.includes("language-") || raw.includes("\n");
      if (isBlock) {
        if (lang === "mermaid") {
          return (
            <MermaidBlock
              code={raw.replace(/\n$/, "")}
              isStreaming={isStreaming}
              defaultPreview
            />
          );
        }
        const code = raw.replace(/\n$/, "");
        return isCompleteSvgCode(code)
          ? <SvgCodeBlock code={code} lang={lang} cwd={cwd} isStreaming={isStreaming} />
          : <CodeBlock code={code} lang={lang} isStreaming={isStreaming} />;
      }
      return <MarkdownInlineCode {...props}>{children}</MarkdownInlineCode>;
    },
    pre({ children }) {
      return <>{children}</>;
    },
    a({ href, children, ...props }) {
      // `node` is react-markdown metadata, not a DOM attribute.
      const linkNode = localPathActions && props.node?.children?.some((child) => child.type === "element") ? props.node : null;
      delete props.node;
      const fileLink = onOpenFile ? resolveLocalFileLink(href, cwd) : null;
      const openFile = onOpenFile;
      const inApp = Boolean(fileLink && openFile);
      const safeHref = !openFile && href && /^file:/i.test(href) ? "" : href;
      const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
        if (!fileLink || !openFile || !shouldOpenLocalFileInApp(event)) return;
        const target = event.currentTarget.getAttribute("target");
        if (target && target !== "_self") return;
        event.preventDefault();
        openFile(fileLink.path, fileLink.target);
      };

      return (
        <MarkdownLinkContext.Provider value={true}>
          <a href={safeHref} {...props} {...(inApp ? { onClick: handleClick } : { target: "_blank", rel: "noopener noreferrer" })}>{children}</a>
          {linkNode && <PathControls linkedNode={linkNode} />}
        </MarkdownLinkContext.Provider>
      );
    },
    img(props) {
      return <MarkdownImage cwd={cwd} sessionId={sessionId} {...props} />;
    },
    div({ node, children, ...props }) {
      const source = node?.properties?.dataMathSource;
      if (typeof source === "string") return <MathDisplay source={source}>{children}</MathDisplay>;
      return <div {...props}>{children}</div>;
    },
    table({ children }) {
      return (
        <div className="markdown-table-wrap">
          <table>{children}</table>
        </div>
      );
    },
  }), [cwd, isStreaming, onOpenFile, localPathActions, sessionId, scanGuard]);

  return (
    <div className={["markdown-body", className].filter(Boolean).join(" ")} data-pi-native-local-path-owner={localPathActions ? "true" : undefined}>
      <MarkdownPathActionsContext.Provider value={localPathActions}>
      <NativeCodeScanGuardContext.Provider value={scanGuard}>
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        rehypePlugins={rehypePlugins}
        urlTransform={markdownUrlTransform}
        components={components}
      >
        {normalizedMarkdown}
      </ReactMarkdown>
      </NativeCodeScanGuardContext.Provider>
      </MarkdownPathActionsContext.Provider>
    </div>
  );
}
