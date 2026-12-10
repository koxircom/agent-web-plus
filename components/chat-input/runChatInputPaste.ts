import type React from "react";
import type { Dispatch, MutableRefObject, RefObject, SetStateAction } from "react";
import { routeDocumentPickerFiles } from "@/lib/composer-file-picker";
import { hasSubstantialRichFormatting, htmlToMarkdown } from "@/lib/composer-rich-markdown";
import { isEnhancementPluginEnabled } from "@/lib/enhancement-chat-bridge";
import { focusEditable } from "@/hooks/useIsMobile";
import { replaceLinksWithMarkdown } from "./chat-input-helpers";

export interface PendingSelectionRestore {
  owner: string | undefined;
  value: string;
  start: number;
  end: number;
  resize?: boolean;
}

export interface ChatInputPasteContext {
  compact?: boolean;
  processImageFiles: (files: File[], signal?: AbortSignal) => Promise<boolean>;
  processNativeFiles: (files: File[]) => Promise<void>;
  isComposingRef: MutableRefObject<boolean>;
  draftKeyRef: MutableRefObject<string | undefined>;
  recordUndoSnapshot: (nextValue: string, selectionStart?: number, selectionEnd?: number, immediate?: boolean) => void;
  valueRef: MutableRefObject<string>;
  setValue: Dispatch<SetStateAction<string>>;
  setHistoryMenuOpen: Dispatch<SetStateAction<boolean>>;
  updateAtQuery: (text: string, cursor: number | null, selectionEnd?: number | null) => void;
  updateHashQuery: (text: string, cursor: number | null) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  pendingSelectionRef?: MutableRefObject<PendingSelectionRestore | null>;
}

export function runChatInputPaste(
  e: React.ClipboardEvent<HTMLTextAreaElement>,
  ctx: ChatInputPasteContext,
): void {
    // files and items expose the same clipboard payload through different File
    // wrappers (which can have different lastModified values). Read one source,
    // rather than merging both and guessing identity from file metadata.
    const clipboardFiles = Array.from(e.clipboardData?.files ?? []);
    const files = clipboardFiles.length > 0
      ? clipboardFiles
      : Array.from(e.clipboardData?.items ?? [])
        .filter((item) => item.kind === "file")
        .map((item) => item.getAsFile())
        .filter((file): file is File => file !== null);

    if (!ctx.compact && files.length > 0) {
      const { imageFiles, attachmentFiles } = routeDocumentPickerFiles(files);
      const acceptedAttachments = attachmentFiles;
      if (imageFiles.length > 0 || acceptedAttachments.length > 0) {
        e.preventDefault();
        if (imageFiles.length > 0) ctx.processImageFiles(imageFiles);
        if (acceptedAttachments.length > 0) ctx.processNativeFiles(acceptedAttachments);
        return;
      }
    }

    // Do not rewrite an IME composition or a clipboard payload containing files.
    if (ctx.isComposingRef.current) return;
    const html = e.clipboardData.getData("text/html");
    const text = e.clipboardData.getData("text/plain");
    const ta = e.currentTarget;
    const insertText = (insertion: string) => {
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      const owner = ctx.draftKeyRef.current;
      const targetPos = start + insertion.length;
      const nextValue = ta.value.slice(0, start) + insertion + ta.value.slice(end);
      e.preventDefault();
      ctx.recordUndoSnapshot(ta.value, start, end, true);
      // The browser owns the undo transaction. Keep the controlled state in
      // sync even on browsers that cannot execute the native insert command.
      try { window.document.execCommand("insertText", false, insertion); } catch { /* controlled fallback below */ }
      const appliedNatively = ta.value === nextValue;
      ctx.valueRef.current = nextValue;
      ctx.setValue(nextValue);
      ctx.recordUndoSnapshot(nextValue, targetPos, targetPos, true);
      ctx.setHistoryMenuOpen(false);
      ctx.updateAtQuery(nextValue, targetPos);
      if (typeof ctx.updateHashQuery === "function") ctx.updateHashQuery(nextValue, targetPos);
      if (appliedNatively) {
        if (ctx.pendingSelectionRef) ctx.pendingSelectionRef.current = null;
        if (ta.selectionStart !== targetPos || ta.selectionEnd !== targetPos) {
          focusEditable(ta);
          try { ta.setSelectionRange(targetPos, targetPos); } catch {}
        }
      } else if (ctx.pendingSelectionRef) {
        ctx.pendingSelectionRef.current = {
          owner,
          value: nextValue,
          start: targetPos,
          end: targetPos,
        };
      } else {
        requestAnimationFrame(() => {
          if (!ta.isConnected || ctx.textareaRef.current !== ta || ctx.draftKeyRef.current !== owner || ctx.valueRef.current !== nextValue) return;
          focusEditable(ta);
          ta.setSelectionRange(targetPos, targetPos);
        });
      }
    };
    if (!ctx.compact && files.length === 0 && isEnhancementPluginEnabled("composer-markdown-format")) {
      const rich = html && hasSubstantialRichFormatting(html) ? htmlToMarkdown(html) : "";
      const isMarkdown = /(^|\n)\s*(?:#{1,6}\s|[-*+•◦▪▫–—]\s|\d+\.\s|>\s|```)|\*\*[^*]+\*\*|__[^_]+__|`[^`\n]+`|\[[^\]]+\]\([^)]+\)/.test(text);
      let insertion = rich || (isMarkdown ? text : "");
      if (insertion) {
        const before = ta.value.slice(0, ta.selectionStart);
        if (before && !before.endsWith("\n") && /^(\s*(?:#{1,6}\s|[-*+•◦▪▫–—]\s|\d+\.\s|>\s*|```|~~~))/.test(insertion)) insertion = "\n" + insertion;
        insertText(insertion);
        return;
      }
    }
    if (!html || !text) return;
    const parsedDocument = new DOMParser().parseFromString(html, "text/html");
    const links = Array.from(parsedDocument.querySelectorAll("a[href]"), (link) => {
      const label = link.textContent ?? "";
      const range = parsedDocument.createRange();
      range.setStart(parsedDocument.body, 0);
      range.setEndBefore(link);
      return {
        label,
        href: link.getAttribute("href")?.trim() ?? "",
        occurrence: label ? range.toString().split(label).length - 1 : 0,
      };
    });
    const markdown = replaceLinksWithMarkdown(text, links);
    if (markdown === null) return;

    insertText(markdown);
}
