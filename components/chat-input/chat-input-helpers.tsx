"use client";

import React, { useState, useEffect } from "react";
import type { SlashCommandInfo } from "@/hooks/useAgentSession";
import type { ChatDraftImage } from "@/lib/draft-store";
import { MAX_ATTACHED_IMAGES, isBase64ImageWithinLimits } from "@/lib/image-attachments";
import { isBareMcpCommand, isBuiltinMcpCommand } from "@/lib/mcp-command";
import { readComposerMaxRowsPreference } from "@/lib/native-composer-enhancements";
import type { TextContent, UserMessage } from "@/lib/types";
import { useI18n } from "@/hooks/useI18n";
import { stripDimensionNotes } from "../MessageView";
import type { AttachedImage } from "./chat-input-types";
import { ANCHORED_MENU_GAP } from "./NativeComposerModeControls";

export function resizeChatInputTextarea(textarea: HTMLTextAreaElement): void {
  // Only an explicit lock or an active drag suspends automatic sizing.
  if (textarea.closest(".chat-composer-custom-height")) return;
  const card = textarea.closest<HTMLElement>(".chat-composer-card");
  const minimum = Number(card?.dataset.composerMinHeight) || 0;
  const val = textarea.value;
  const host = textarea as HTMLTextAreaElement & {
    __piResizeCache?: {
      len: number;
      width: number;
      min: number;
      fontSig: string;
      maxRows: number;
      maxHeight: number;
      border: number;
      heightCss: string;
    };
  };
  if (!val && !textarea.dataset?.piInlineSuggestion) {
    const nextEmpty = minimum ? `${minimum}px` : "auto";
    if (textarea.style.height !== nextEmpty) textarea.style.height = nextEmpty;
    if (host.__piResizeCache) {
      host.__piResizeCache.len = 0;
      host.__piResizeCache.heightCss = nextEmpty;
    }
    return;
  }

  const configuredMaxRows = (() => {
    try {
      if (typeof readComposerMaxRowsPreference === "function") {
        return readComposerMaxRowsPreference();
      }
      const settingsRaw = typeof window !== "undefined" ? window.localStorage.getItem("pi-enh-settings-v1") : null;
      if (settingsRaw) {
        const fromSettings = JSON.parse(settingsRaw)?.settings?.["codex-composer-layout"]?.maxRows;
        if (typeof fromSettings === "number" && fromSettings >= 2 && fromSettings <= 30) return Math.round(fromSettings);
      }
      const raw = typeof window !== "undefined" ? window.localStorage.getItem("pi-enh-composer-max-rows") : null;
      if (raw) {
        const n = parseInt(raw, 10);
        if (n >= 2 && n <= 30) return n;
      }
    } catch {}
    return 4; // 默认 4 行，之前为 8 行
  })();

  const liveBox = typeof textarea.clientHeight === "number" && textarea.clientHeight > 0 && typeof textarea.clientWidth === "number";
  const fontSig = typeof document !== "undefined" ? document.documentElement?.style?.getPropertyValue("--chat-content-font-size") || "" : "";
  const cached = host.__piResizeCache;
  // Single-line growth that stays within the already-sized box needs no "auto" height reset or reflow.
  if (
    liveBox
    && cached
    && textarea.style.height
    && textarea.style.height === cached.heightCss
    && cached.width === textarea.clientWidth
    && cached.min === minimum
    && cached.fontSig === fontSig
    && cached.maxRows === configuredMaxRows
    && val.length >= cached.len
    && !val.includes("\n")
    && textarea.scrollHeight <= textarea.clientHeight
  ) {
    cached.len = val.length;
    return;
  }

  textarea.style.height = "auto";
  let border: number;
  let maxHeight: number;
  if (
    liveBox
    && cached
    && cached.fontSig === fontSig
    && cached.width === textarea.clientWidth
    && cached.min === minimum
    && cached.maxRows === configuredMaxRows
  ) {
    border = cached.border;
    maxHeight = cached.maxHeight;
  } else {
    const style = getComputedStyle(textarea);
    const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    border = parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth);
    const lineHeight = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.6;
    maxHeight = card ? Math.ceil(lineHeight * configuredMaxRows + padding + border) : 200;
  }
  const heightCss = `${Math.max(minimum, Math.min(textarea.scrollHeight + border, maxHeight))}px`;
  textarea.style.height = heightCss;
  if (liveBox) {
    host.__piResizeCache = {
      len: val.length,
      width: textarea.clientWidth,
      min: minimum,
      fontSig,
      maxRows: configuredMaxRows,
      maxHeight,
      border,
      heightCss,
    };
  }
}

export function getUpwardMenuMaxHeight(menuBottom: number, visibleTop: number, gap = ANCHORED_MENU_GAP): number {
  return Math.max(0, Math.floor(menuBottom - visibleTop - gap));
}

export function cycleListIndex(index: number, length: number, delta: number): number {
  if (length <= 0) return 0;
  return ((index + delta) % length + length) % length;
}

export interface ArgumentCompletionItem {
  value: string;
  label: string;
  description?: string;
}

export interface ArgumentCompletionTarget {
  commandName: string;
  prefix: string;
  start: number;
  end: number;
}

export function argumentCompletionSnapshotKey(value: string, start: number, end: number, draftKey: string | undefined): string {
  return JSON.stringify([value, start, end, draftKey]);
}

export function argumentCompletionSnapshotIsCurrent(storedSnapshot: string | null, currentSnapshot: string | null): boolean {
  return storedSnapshot !== null && storedSnapshot === currentSnapshot;
}

export function argumentCompletionIsSuppressed(snapshot: string, suppressedSnapshot: string | null): boolean {
  return snapshot === suppressedSnapshot;
}

export function ownsArgumentCompletionRequest(
  requestId: number,
  currentRequestId: number,
  controller: AbortController,
  currentController: AbortController | null,
): boolean {
  return requestId === currentRequestId && controller === currentController;
}

export function argumentCompletionOwnsEscape(input: {
  visibleResults: boolean;
  pendingRequest: boolean;
  snapshot: string | null;
  suppressedSnapshot: string | null;
}): boolean {
  return input.visibleResults || (input.pendingRequest && input.snapshot !== null && input.suppressedSnapshot !== input.snapshot);
}

export function getArgumentCompletionTarget(value: string, caret: number): ArgumentCompletionTarget | null {
  const beforeCaret = value.slice(0, caret);
  const leadingTrim = beforeCaret.length - beforeCaret.trimStart().length;
  const commandText = beforeCaret.trimStart();
  if (!commandText.startsWith("/")) return null;
  const separator = commandText.indexOf(" ");
  if (separator <= 0) return null;
  return {
    commandName: commandText.slice(1, separator),
    prefix: commandText.slice(separator + 1),
    start: leadingTrim + separator + 1,
    end: caret,
  };
}

function setTextareaRangeDirect(textarea: HTMLTextAreaElement, start: number, end: number, text: string): void {
  if (typeof textarea.setRangeText === "function") {
    textarea.setRangeText(text, start, end, "end");
  } else {
    const nextValue = textarea.value.slice(0, start) + text + textarea.value.slice(end);
    const nativeSetter = typeof HTMLTextAreaElement !== "undefined"
      ? Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set
      : undefined;
    if (nativeSetter) nativeSetter.call(textarea, nextValue);
    else textarea.value = nextValue;
    const caret = start + text.length;
    textarea.setSelectionRange?.(caret, caret);
  }
  const event = typeof Event === "function"
    ? new Event("input", { bubbles: true })
    : ({ type: "input", bubbles: true } as unknown as Event);
  textarea.dispatchEvent(event);
}

export function replaceTextareaRange(textarea: HTMLTextAreaElement, start: number, end: number, text: string): void {
  textarea.focus();
  textarea.setSelectionRange(start, end);
  if (typeof document !== "undefined" && typeof document.execCommand === "function" && document.execCommand("insertText", false, text)) {
    return;
  }
  setTextareaRangeDirect(textarea, start, end, text);
}

export function replaceArgumentCompletion(
  textarea: HTMLTextAreaElement,
  target: ArgumentCompletionTarget,
  value: string,
  draftKey: string | undefined,
  afterNativeInput: (snapshot: string) => void,
): string {
  replaceTextareaRange(textarea, target.start, target.end, value);
  const snapshot = argumentCompletionSnapshotKey(textarea.value, textarea.selectionStart, textarea.selectionEnd, draftKey);
  afterNativeInput(snapshot);
  return snapshot;
}

export function paletteShellStyle(maxHeight: string): React.CSSProperties {
  return {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: "calc(100% + 8px)",
    zIndex: 120,
    background: "var(--bg)",
    border: "1px solid var(--border)",
    borderRadius: 8,
    boxShadow: "0 -6px 20px rgba(0,0,0,0.12)",
    overflow: "hidden",
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    maxHeight,
  };
}

export function paletteHeaderStyle(): React.CSSProperties {
  return {
    padding: "8px 10px",
    borderBottom: "1px solid var(--border)",
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    fontSize: 11,
    color: "var(--text-dim)",
    flexShrink: 0,
  };
}

export function paletteCardStyle(active: boolean): React.CSSProperties {
  return {
    width: "100%",
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: 4,
    justifyContent: "center",
    padding: "8px 10px",
    border: `1px solid ${active ? "var(--accent)" : "var(--border)"}`,
    borderRadius: 7,
    background: active ? "var(--bg-selected)" : "var(--bg-panel)",
    color: "var(--text)",
    cursor: "pointer",
    textAlign: "left",
    boxShadow: active ? "0 0 0 1px color-mix(in srgb, var(--accent) 28%, transparent)" : "none",
  };
}

export function replaceLinksWithMarkdown(
  text: string,
  links: Iterable<{ label: string; href: string; occurrence: number }>,
): string | null {
  let result = "";
  let searchFrom = 0;
  let replaced = false;

  for (const { label, href, occurrence } of links) {
    if (!label || !href) continue;
    let index = 0;
    for (let match = 0; match <= occurrence; match++) {
      index = text.indexOf(label, match ? index + label.length : 0);
      if (index < 0) break;
    }
    if (index < searchFrom) continue;
    const escapedLabel = label.replace(/([\\[\]])/g, "\\$1");
    const escapedHref = href.replace(/([\\()])/g, "\\$1");
    result += `${text.slice(searchFrom, index)}[${escapedLabel}](${escapedHref})`;
    searchFrom = index + label.length;
    replaced = true;
  }

  return replaced ? result + text.slice(searchFrom) : null;
}

export function getVisibleTopBoundary(element: HTMLElement): number {
  let visibleTop = window.visualViewport?.offsetTop ?? 0;

  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const overflowY = window.getComputedStyle(parent).overflowY;
    if (overflowY === "auto" || overflowY === "scroll" || overflowY === "hidden" || overflowY === "clip") {
      visibleTop = Math.max(visibleTop, parent.getBoundingClientRect().top + parent.clientTop);
    }
  }

  return visibleTop;
}

export function subscribeUpwardMenuMaxHeight(
  menu: HTMLElement,
  onChange: (height: number) => void,
): () => void {
  let frameId: number | null = null;
  const update = () => {
    frameId = null;
    onChange(getUpwardMenuMaxHeight(
      menu.getBoundingClientRect().bottom,
      getVisibleTopBoundary(menu),
    ));
  };
  const scheduleUpdate = () => {
    if (frameId !== null) cancelAnimationFrame(frameId);
    frameId = requestAnimationFrame(update);
  };

  update();
  const parent = menu.parentElement;
  const layoutContainer = parent?.parentElement;
  const anchorObserver = typeof ResizeObserver === "undefined" || !parent
    ? null
    : new ResizeObserver(scheduleUpdate);
  if (parent) anchorObserver?.observe(parent);
  if (layoutContainer) anchorObserver?.observe(layoutContainer);
  const viewport = window.visualViewport;
  viewport?.addEventListener("resize", scheduleUpdate);
  viewport?.addEventListener("scroll", scheduleUpdate);
  window.addEventListener("resize", scheduleUpdate);
  window.addEventListener("scroll", scheduleUpdate, true);

  return () => {
    anchorObserver?.disconnect();
    viewport?.removeEventListener("resize", scheduleUpdate);
    viewport?.removeEventListener("scroll", scheduleUpdate);
    window.removeEventListener("resize", scheduleUpdate);
    window.removeEventListener("scroll", scheduleUpdate, true);
    if (frameId !== null) cancelAnimationFrame(frameId);
  };
}

export const THINKING_LEVELS = ["auto", "off", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"] as const;
export const THINKING_LEVEL_DESC_KEYS: Record<typeof THINKING_LEVELS[number], string> = {
  auto: "chat.thinkingUseDefault", off: "chat.thinkingOff", minimal: "chat.thinkingMinimal", low: "chat.thinkingLow",
  medium: "chat.thinkingMedium", high: "chat.thinkingHigh", xhigh: "chat.thinkingXhigh", max: "chat.thinkingMax", ultra: "chat.thinkingUltra",
};

import { formatCompactTokens } from "@/lib/format-tokens";

export function formatTokenCount(tokens: number): string {
  return formatCompactTokens(tokens);
}

export type BuiltinSlashCommand = {
  name: string;
  description: string;
  source: "builtin";
  availableWhileStreaming?: boolean;
};

export type SlashCommandPaletteItem = SlashCommandInfo | BuiltinSlashCommand;

export type SlashCommandSource = SlashCommandPaletteItem["source"];

export const BUILTIN_SLASH_COMMANDS: BuiltinSlashCommand[] = [
  { name: "compact", description: "chat.commandCompact", source: "builtin" },
  { name: "auto-compact", description: "chat.commandAutoCompact", source: "builtin" },
  { name: "reload", description: "chat.commandReload", source: "builtin" },
  { name: "name", description: "chat.commandName", source: "builtin" },
  { name: "session", description: "chat.commandSession", source: "builtin", availableWhileStreaming: true },
  { name: "copy", description: "chat.commandCopy", source: "builtin", availableWhileStreaming: true },
  { name: "clone", description: "chat.commandClone", source: "builtin" },
  { name: "durable", description: "chat.commandDurable", source: "builtin", availableWhileStreaming: true },
  { name: "swarm", description: "chat.commandSwarm", source: "builtin", availableWhileStreaming: true },
];

export interface SlashQueryMatch {
  start: number;
  query: string;
}

/**
 * Extracts a trailing `/query` or `／query` token for the slash command palette.
 * Supports leading slash commands as well as `/` after whitespace, punctuation, or
 * non-ASCII characters (so CJK text followed by `/` triggers reliably) without
 * false positives inside ASCII URLs or file paths.
 */
export function extractSlashQuery(value: string, compact = false): SlashQueryMatch | null {
  if (compact || !value) return null;
  if ((value.startsWith("/") || value.startsWith("／")) && !/\s/.test(value.slice(1))) {
    return { start: 0, query: value.slice(1).toLowerCase() };
  }
  const punctOrSpace = /(?:^|[\s\u3000，。！？、；：（）【】「」『』,.!?;:()\[\]{}])([/／][^\s/／]*)$/.exec(value);
  if (punctOrSpace) {
    const token = punctOrSpace[1];
    return { start: value.length - token.length, query: token.slice(1).toLowerCase() };
  }
  const nonAscii = /([^\x00-\x7F])([/／][^\s/／]*)$/.exec(value);
  if (nonAscii) {
    const token = nonAscii[2];
    return { start: value.length - token.length, query: token.slice(1).toLowerCase() };
  }
  return null;
}

export function applySlashCommandToValue(value: string, commandName: string): string {
  const match = extractSlashQuery(value, false);
  const prefix = match ? value.slice(0, match.start) : "";
  return `${prefix}/${commandName} `;
}

export function getBuiltinSlashCommand(message: string): BuiltinSlashCommand | undefined {
  const match = message.trim().match(/^\/([^\s]+)(?:\s|$)/);
  if (!match) return undefined;
  const token = match[1].toLowerCase();
  return BUILTIN_SLASH_COMMANDS.find((command) => command.name === token);
}

export function canRunBuiltinSlashCommandWhileStreaming(message: string): boolean {
  return getBuiltinSlashCommand(message)?.availableWhileStreaming === true;
}

export function isExactSlashCommand(message: string, command: SlashCommandPaletteItem): boolean {
  return command.source === "builtin" && message.trim().toLowerCase() === `/${command.name}`;
}

export function offersBuiltinSlashCommandWhileStreaming(message: string): boolean {
  return canRunBuiltinSlashCommandWhileStreaming(message) || isBareMcpCommand(message);
}

export function submitsSlashCommandOnEnter(message: string, command: SlashCommandPaletteItem, isStreaming: boolean): boolean {
  if (command.source === "builtin") {
    return isExactSlashCommand(message, command) && (!isStreaming || command.availableWhileStreaming === true);
  }
  return isBuiltinMcpCommand(command) && isBareMcpCommand(message);
}

export function canClearBuiltinCommandInput(message: string, imageCount: number, submittedMessage: string): boolean {
  return imageCount === 0 && message.trim() === submittedMessage;
}

export const SLASH_SOURCES: SlashCommandSource[] = ["builtin", "extension", "prompt", "skill"];

export const SLASH_SOURCE_GROUP_LABEL_KEYS: Record<SlashCommandSource, string> = {
  builtin: "chat.builtIn",
  extension: "chat.extensions",
  prompt: "chat.prompts",
  skill: "chat.skills",
};

export const SLASH_SOURCE_ORDER: Record<SlashCommandSource, number> = {
  builtin: 0,
  extension: 1,
  prompt: 2,
  skill: 3,
};

export function slashMatchRank(command: SlashCommandPaletteItem, query: string, t: (key: string) => string): number {
  const name = command.name.toLowerCase();
  const description = getSlashDescription(command, t).toLowerCase();
  if (name === query) return 0;
  if (name.startsWith(query)) return 1;
  if (name.includes(query)) return 2;
  if (description.includes(query)) return 3;
  return 4;
}

export function getSlashDescription(command: SlashCommandPaletteItem, t: (key: string) => string): string {
  return command.source === "builtin" ? t(command.description) : command.description ?? "";
}

// Skill slash commands are named "skill:<skillName>"; look the skill up in the
// dormancy map fetched from /api/skills. Unknown skills are treated as active.
export function isDormantSkillCommand(command: SlashCommandPaletteItem, dormancy: Record<string, boolean>): boolean {
  if (command.source !== "skill" || !command.name.startsWith("skill:")) return false;
  return dormancy[command.name.slice("skill:".length)] === true;
}

export function buildSlashCommandLayout(
  commands: SlashCommandPaletteItem[],
  dormancy: Record<string, boolean>,
) {
  let index = 0;
  const groups = SLASH_SOURCES
    .map((source) => {
      const sourceCommands = commands.filter((command) => command.source === source);
      const orderedCommands = source === "skill"
        ? [
            ...sourceCommands.filter((command) => !isDormantSkillCommand(command, dormancy)),
            ...sourceCommands.filter((command) => isDormantSkillCommand(command, dormancy)),
          ]
        : sourceCommands;
      return {
        source,
        items: orderedCommands.map((command) => ({ command, index: index++ })),
      };
    })
    .filter((group) => group.items.length > 0);

  return {
    commands: groups.flatMap((group) => group.items.map(({ command }) => command)),
    groups,
  };
}

const CLIENT_IMAGE_COMPRESSION_THRESHOLD_BYTES = 1024 * 1024;
const CLIENT_MAX_SCREENSHOT_SIDE = 2048;
const CLIENT_MAX_PHOTO_SIDE = 1024;
const CLIENT_JPEG_QUALITY = 0.85;

export function shouldCompressImageFile(file: Pick<File, "size" | "type">): boolean {
  return file.size > CLIENT_IMAGE_COMPRESSION_THRESHOLD_BYTES && file.type !== "image/gif";
}

export function readImageFile(file: Blob, mimeType: string): Promise<{ data: string; mimeType: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const data = typeof reader.result === "string" ? reader.result.split(",")[1] : undefined;
      if (!data) {
        reject(new Error("Failed to read image"));
        return;
      }
      resolve({ data, mimeType });
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

export async function compressImageFile(file: File): Promise<{ data: string; mimeType: string }> {
  const original = () => readImageFile(file, file.type);
  if (!shouldCompressImageFile(file) || typeof createImageBitmap !== "function") return original();

  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return original();

  try {
    const preservePng = file.type === "image/png";
    const outputMimeType = preservePng ? "image/png" : "image/jpeg";
    const maxSide = preservePng ? CLIENT_MAX_SCREENSHOT_SIDE : CLIENT_MAX_PHOTO_SIDE;
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return original();
    if (!preservePng) {
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const data = (preservePng
      ? canvas.toDataURL(outputMimeType)
      : canvas.toDataURL(outputMimeType, CLIENT_JPEG_QUALITY)
    ).split(",")[1];
    return data && data.length < Math.ceil(file.size / 3) * 4
      ? { data, mimeType: outputMimeType }
      : original();
  } catch {
    return original();
  } finally {
    bitmap.close();
  }
}

export function imageToDraftImage(image: AttachedImage): ChatDraftImage {
  return { data: image.data, mimeType: image.mimeType };
}

export function draftImageToAttachedImage(image: ChatDraftImage): AttachedImage {
  return {
    ...image,
    previewUrl: `data:${image.mimeType};base64,${image.data}`,
  };
}

export function draftImagesToAttachedImages(images: ChatDraftImage[] | undefined): AttachedImage[] {
  return (images ?? [])
    .filter(isBase64ImageWithinLimits)
    .map(draftImageToAttachedImage);
}

export function getTooManyImagesNotice(
  imageCount: number,
  maxImages = MAX_ATTACHED_IMAGES,
  locale = "en",
): { title: string; body: string } | null {
  if (imageCount <= maxImages) return null;
  const excess = imageCount - maxImages;
  if (locale === "zh-CN" || locale === "zh-TW") {
    return {
      title: `已附加 ${imageCount} 张图片（单次发送上限 ${maxImages} 张）`,
      body: `单条消息最多可发送 ${maxImages} 张图片（当前超出 ${excess} 张）。请先删减多余图片或分批发送。`,
    };
  }
  return {
    title: `Too many images attached (${imageCount}/${maxImages})`,
    body: `A message can include at most ${maxImages} images. Remove ${excess} image${excess === 1 ? "" : "s"} or send in batches before submitting.`,
  };
}

export function canRestoreUserMessage(
  value: string,
  attachedImageCount: number,
  pendingImageCount: number,
): boolean {
  return !value.trim() && attachedImageCount === 0 && pendingImageCount === 0;
}

export function getUserMessageText(message: UserMessage): string {
  if (typeof message.content === "string") return stripDimensionNotes(message.content);
  return stripDimensionNotes(
    message.content
      .filter((block): block is TextContent => block.type === "text")
      .map((block) => block.text)
      .join("\n")
  );
}

export function getUserMessageDraftImages(message: UserMessage): ChatDraftImage[] {
  if (typeof message.content === "string") return [];
  return message.content.flatMap((block) => {
    if (block.type !== "image") return [];

    // Support both the current nested image format and older flat pi-ai entries.
    const flat = block as unknown as { data?: unknown; mimeType?: unknown };
    const data = block.source?.type === "base64" ? block.source.data : flat.data;
    const mimeType = block.source?.type === "base64" ? block.source.media_type : flat.mimeType;
    if (typeof data !== "string" || typeof mimeType !== "string") return [];

    const image = { data, mimeType };
    return isBase64ImageWithinLimits(image) ? [image] : [];
  });
}

export function revokeImagePreview(image: AttachedImage): void {
  if (image.previewUrl.startsWith("blob:")) {
    URL.revokeObjectURL(image.previewUrl);
  }
}

export function ModelNoticeBanner({ tone, title, body, onClose }: { tone: "error" | "warning"; title: string; body: React.ReactNode; onClose?: () => void }) {
  const { t } = useI18n();
  const color = tone === "error" ? "239,68,68" : "234,179,8";
  return (
    <div
      role="alert"
      style={{
        display: "flex",
        alignItems: "flex-start",
        gap: 8,
        maxHeight: 120,
        marginBottom: 8,
        padding: "7px 10px",
        overflowY: "auto",
        border: `1px solid rgba(${color},0.3)`,
        borderRadius: 6,
        background: `rgba(${color},0.07)`,
        color: `rgb(${color})`,
        fontSize: 11,
        lineHeight: 1.45,
      }}
    >
      <svg
        width="13"
        height="13"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ flexShrink: 0, marginTop: 1 }}
        aria-hidden="true"
      >
        <path d="M10.3 2.9 1.8 17a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 2.9a2 2 0 0 0-3.4 0Z" />
        <line x1="12" y1="9" x2="12" y2="13" />
        <line x1="12" y1="17" x2="12.01" y2="17" />
      </svg>
      <div style={{ minWidth: 0, flex: 1 }}>
        <div style={{ fontWeight: 600 }}>{title}</div>
        <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{body}</div>
      </div>
      {onClose && (
        <button
          type="button"
          onClick={onClose}
          aria-label={t("chat.close")}
          style={{
            flexShrink: 0,
            background: "none",
            border: "none",
            padding: "0 2px",
            cursor: "pointer",
            color: "inherit",
            opacity: 0.7,
            fontSize: 13,
            lineHeight: 1,
          }}
        >
          ×
        </button>
      )}
    </div>
  );
}

export function ModelErrorBanner({ error, onClose }: { error?: string | null; onClose?: () => void }) {
  const { t } = useI18n();
  const [dismissedError, setDismissedError] = useState<string | null>(null);
  useEffect(() => {
    if (error !== dismissedError) {
      setDismissedError(null);
    }
  }, [error]);
  if (!error || error === dismissedError) return null;
  return (
    <ModelNoticeBanner
      tone="error"
      title={t("chat.modelError")}
      body={error}
      onClose={() => {
        setDismissedError(error);
        onClose?.();
      }}
    />
  );
}

/** True when the selected model is known to accept image input (#584). Unknown modality info never blocks the user. */
export function modelSupportsImageInput(
  model: { provider: string; modelId: string } | null | undefined,
  modelList: { id: string; name: string; provider: string; input?: string[] }[] | undefined
): boolean {
  if (!model) return true;
  const entry = modelList?.find((m) => m.provider === model.provider && m.id === model.modelId);
  if (!entry || !entry.input) return true;
  return entry.input.includes("image");
}

export function readOptionalComposerBridge<T>(read: (() => T) | undefined): T | null {
  try { return read?.() ?? null; } catch { return null; }
}

