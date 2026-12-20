"use client";

import { createContext, Fragment, lazy, memo, Suspense, useContext, useMemo, useState, type ComponentProps, type MouseEvent, type ReactNode } from "react";
import ReactMarkdown, { type Components, type ExtraProps, type Options as ReactMarkdownOptions } from "react-markdown";
import { useI18n } from "@/hooks/useI18n";
import { copyText } from "@/lib/clipboard";
import { resolveLocalFileHref, resolveLocalFileLink, shouldOpenLocalFileInApp, type FileLinkTarget } from "@/lib/file-links";
import { getFileApiUrl } from "@/lib/file-paths";
import { parseFenceBlock, splitMarkdownBlocks } from "@/lib/markdown-blocks";
import { isMarkdownMathCode, markdownUrlTransform, normalizeDisplayMath } from "@/lib/markdown-math";
import { isExternalHttpHref, sanitizeMarkdownHref, sanitizeMarkdownImageSrc } from "@/lib/markdown-link-safety";
import { preloadFileViewer } from "@/lib/file-viewer-preload";
import { ImagePreview } from "./ImagePreview";
import { useMarkdownMathPlugins } from "./useMarkdownMathPlugins";
import { NativeCodeScanGuardContext, useNativeCodeScanGuard } from "@/hooks/useNativeCodeScanGuard";

const LocalPathActions = lazy(() => import("./LocalPathActions").catch(() => ({ default: () => null })));
function PathControls(props: { raw?: string; linkedNode?: unknown }) {
  return <Suspense fallback={null}><LocalPathActions {...props} /></Suspense>;
}
const MarkdownLinkContext = createContext(false);
const MarkdownPathActionsContext = createContext(false);

export interface MarkdownRendererProps {
  children: string;
  isStreaming?: boolean;
  cwd?: string;
  onOpenFile?: (filePath: string, target?: number | FileLinkTarget) => void;
  localPathActions?: boolean;
  sessionId?: string | null;
  renderFence: (lang: string, code: string, isStreaming: boolean | undefined, cwd?: string) => ReactNode;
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
  let imageSrc = filePath ? getFileApiUrl(filePath, "read", owner) : sanitizeMarkdownImageSrc(href);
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

interface MarkdownBlockProps {
  markdown: string;
  remarkPlugins: ReactMarkdownOptions["remarkPlugins"];
  rehypePlugins: ReactMarkdownOptions["rehypePlugins"];
  components: Components;
}

/** One parse; skipped while its text and renderers stay the same. */
const MarkdownBlock = memo(function MarkdownBlock({
  markdown,
  remarkPlugins,
  rehypePlugins,
  components,
}: MarkdownBlockProps) {
  return (
    <ReactMarkdown
      remarkPlugins={remarkPlugins}
      rehypePlugins={rehypePlugins}
      urlTransform={markdownUrlTransform}
      components={components}
    >
      {markdown}
    </ReactMarkdown>
  );
});

export const MarkdownRenderer = memo(function MarkdownRenderer({
  children,
  isStreaming,
  cwd,
  onOpenFile,
  localPathActions = false,
  sessionId,
  renderFence,
}: MarkdownRendererProps) {
  const normalizedMarkdown = useMemo(() => normalizeDisplayMath(children), [children]);
  // A streaming reply grows by a few characters per chunk; parsing all of it
  // each time made a long reply quadratic. Its finished blocks keep their
  // parse and only the last is parsed again. A finished message is one block.
  const blocks = useMemo(
    () => (isStreaming ? splitMarkdownBlocks(normalizedMarkdown) : [normalizedMarkdown]),
    [isStreaming, normalizedMarkdown],
  );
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
        return renderFence(lang, raw.replace(/\n$/, ""), isStreaming, cwd);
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
      const warmFileViewer = () => { void preloadFileViewer().catch(() => {}); };
      const safeHref = sanitizeMarkdownHref(href, { allowFileScheme: inApp });
      const isExternal = !inApp && isExternalHttpHref(safeHref);
      const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
        if (!fileLink || !openFile || !shouldOpenLocalFileInApp(event)) return;
        const target = event.currentTarget.getAttribute("target");
        if (target && target !== "_self") return;
        event.preventDefault();
        openFile(fileLink.path, fileLink.target);
      };

      return (
        <MarkdownLinkContext.Provider value={true}>
          <a
            href={safeHref}
            {...props}
            {...(inApp
              ? { onClick: handleClick, onPointerEnter: warmFileViewer, onFocus: warmFileViewer }
              : isExternal
                ? { target: "_blank", rel: "noopener noreferrer" }
                : safeHref
                  ? { target: "_blank", rel: "noopener noreferrer" }
                  : {})}
          >
            {children}
          </a>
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
  }), [cwd, isStreaming, onOpenFile, localPathActions, sessionId, scanGuard, renderFence]);

  return (
    <MarkdownPathActionsContext.Provider value={localPathActions}>
      <NativeCodeScanGuardContext.Provider value={scanGuard}>
        {blocks.map((block, index) => {
          // While streaming, a block that is only a code fence skips the markdown
          // parser: a long fence grows every chunk, and parsing all of it again
          // each time was most of a streamed reply's work.
          const fence = isStreaming ? parseFenceBlock(block) : null;
          if (fence) return <Fragment key={index}>{renderFence(fence.lang, fence.code, true, cwd)}</Fragment>;
          return (
            <MarkdownBlock
              key={index}
              markdown={block}
              remarkPlugins={remarkPlugins}
              rehypePlugins={rehypePlugins}
              components={components}
            />
          );
        })}
      </NativeCodeScanGuardContext.Provider>
    </MarkdownPathActionsContext.Provider>
  );
});

export default MarkdownRenderer;
