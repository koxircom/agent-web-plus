"use client";

import { createContext } from "react";
import type { ReadonlyGalleryItem } from "./NativeReadonlyImageGallery";

export type AddHistoryImage = (item: ReadonlyGalleryItem, signal: AbortSignal) => Promise<boolean>;

// The provider belongs to the rendered message, while attachment state stays
// exclusively in its ChatInput. Undefined identifies a non-message surface.
export const NativeHistoryImageContext = createContext<{ addImage?: AddHistoryImage } | undefined>(undefined);

export function isEligibleNativeHistoryImage(image: HTMLImageElement | null): image is HTMLImageElement {
  if (!image || image.closest("dialog, pre, code, .pi-enh-plugins-panel, .pi-enh-notifications-panel, .pi-enh-queue-panel, .pi-enh-queue-image-badge")) return false;
  for (let parent = image.parentElement; parent; parent = parent.parentElement) {
    if (parent.tagName !== "BUTTON") continue;
    if (parent !== image.parentElement || parent.getAttribute("aria-haspopup") !== "dialog"
      || parent.hasAttribute("data-no-zoom") || parent.hasAttribute("data-pi-enh-no-zoom")
      || parent.textContent?.trim() || parent.children.length !== 1) return false;
  }
  const nw = image.naturalWidth || image.width || 0;
  const nh = image.naturalHeight || image.height || 0;
  if ((nw > 0 && nw <= 24 && nh > 0 && nh <= 24)
      || (image.clientWidth > 0 && image.clientWidth <= 24 && image.clientHeight > 0 && image.clientHeight <= 24)) return false;
  const src = image.currentSrc || image.src || image.getAttribute("src") || "";
  return Boolean(src && !(src.startsWith("data:image/svg+xml") && src.length < 100)
    && !image.hasAttribute("data-no-zoom") && !image.hasAttribute("data-pi-enh-no-zoom"));
}

/** Capture only the clicked message's existing rendered images, in DOM order.
 * This is a bounded read at activation, not a competing DOM writer or scanner. */
export function collectNativeHistoryImages(target: HTMLImageElement): { items: ReadonlyGalleryItem[]; initialIndex: number } | null {
  const message = target.closest("[data-message-role], .chat-message, [data-message-id]");
  if (!message || !isEligibleNativeHistoryImage(target)) return null;
  const images = Array.from(message.querySelectorAll("img")).filter(isEligibleNativeHistoryImage);
  const initialIndex = images.indexOf(target);
  if (initialIndex < 0) return null;
  return {
    items: images.map((image, index) => ({
      src: image.currentSrc || image.src || image.getAttribute("src") || "",
      alt: image.alt || image.getAttribute("alt") || `第 ${index + 1} 张图片`,
    })),
    initialIndex,
  };
}
