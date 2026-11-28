import { MAX_ATTACHED_IMAGE_BYTES } from "./image-attachments";
import type { ReadonlyGalleryItem } from "@/components/NativeReadonlyImageGallery";

const MIME_BY_EXTENSION: Record<string, string> = {
  avif: "image/avif", bmp: "image/bmp", gif: "image/gif", jpeg: "image/jpeg", jpg: "image/jpeg",
  png: "image/png", svg: "image/svg+xml", webp: "image/webp",
};

/** Read a selected history image without modifying the active draft. */
export async function readHistoryImageFile(item: ReadonlyGalleryItem, signal: AbortSignal): Promise<File> {
  const url = new URL(item.src, window.location.href);
  if (!(["http:", "https:", "blob:"].includes(url.protocol) || (url.protocol === "data:" && /^data:image\//i.test(item.src)))) {
    throw new Error("图片来源不受支持");
  }
  if (signal.aborted) throw new DOMException("图片操作已取消", "AbortError");
  // The legacy session cache treats this binary endpoint as JSON. Explicitly
  // request a fresh response so the original stream reaches this reader.
  const nativeToolImage = url.origin === window.location.origin &&
    /^\/api\/sessions\/[^/]+\/entries\/[^/]+\/tool-result-image\/?$/.test(url.pathname);
  const response = await fetch(item.src, { credentials: "same-origin", signal, ...(nativeToolImage ? { cache: "no-store" } : {}) });
  if (!response.ok) throw new Error("图片读取失败");
  const hintedSize = Number(response.headers.get("content-length"));
  if (Number.isFinite(hintedSize) && hintedSize > MAX_ATTACHED_IMAGE_BYTES) throw new Error("图片超过 10 MB，无法添加");
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  if (response.body) {
    const reader = response.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_ATTACHED_IMAGE_BYTES) { await reader.cancel(); throw new Error("图片超过 10 MB，无法添加"); }
        chunks.push(new Uint8Array(value));
      }
    } finally { reader.releaseLock(); }
  } else {
    const bytes = new Uint8Array(await response.arrayBuffer());
    size = bytes.byteLength;
    if (size > MAX_ATTACHED_IMAGE_BYTES) throw new Error("图片超过 10 MB，无法添加");
    chunks.push(bytes);
  }
  if (signal.aborted) throw new DOMException("图片操作已取消", "AbortError");
  if (!size) throw new Error("图片内容为空");
  const hintedName = (item.alt || "历史图片").split(/[\\/]/).pop() || "历史图片";
  const extension = hintedName.match(/\.([a-z0-9]{1,8})$/i)?.[1]?.toLowerCase();
  const declaredType = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  const dataType = item.src.match(/^data:(image\/[^;,]+)/i)?.[1]?.toLowerCase();
  const mimeType = declaredType.startsWith("image/") ? declaredType : dataType || (extension && MIME_BY_EXTENSION[extension]);
  if (!mimeType) throw new Error("无法识别图片格式");
  const blob = new Blob(chunks, { type: mimeType });
  const prefix = (await blob.slice(0, 4096).text()).trimStart();
  if (signal.aborted) throw new DOMException("图片操作已取消", "AbortError");
  let svg = mimeType === "image/svg+xml";
  if (!svg && (!prefix || prefix.startsWith("<"))) {
    const text = (await blob.text()).trimStart();
    if (signal.aborted) throw new DOMException("图片操作已取消", "AbortError");
    svg = text.startsWith("<") && /<svg(?:\s|>|\/)/i.test(text);
  }
  if (svg) {
    throw new Error("不支持将 SVG 作为内联图片发送，请作为文件附件重新添加");
  }
  const name = hintedName.replace(/[<>:"|?*]/g, "_").replace(/\s+/g, "_").slice(0, 80) || "历史图片";
  return new File([blob], name, { type: mimeType });
}
