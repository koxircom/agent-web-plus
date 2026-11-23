/** A fenced code block is previewable only when it contains a complete SVG.
 * Incomplete streamed fragments remain ordinary native code blocks. */
export function isCompleteSvgCode(code: string): boolean {
  const text = code.trim();
  return /^<svg(?:\s|>)/i.test(text) && /<\/svg>\s*$/i.test(text);
}

/** SVG is displayed as an image, never adopted into the application's DOM.
 * Strip executable nodes and inline event attributes before constructing a Blob. */
export function sanitizeSvgForImage(code: string): string | null {
  if (typeof DOMParser === "undefined" || !isCompleteSvgCode(code)) return null;
  const document = new DOMParser().parseFromString(code, "image/svg+xml");
  const root = document.documentElement;
  if (!root || root.localName.toLowerCase() !== "svg" || document.querySelector("parsererror")) return null;
  for (const unsafe of root.querySelectorAll("script, foreignObject")) unsafe.remove();
  for (const element of [root, ...Array.from(root.querySelectorAll("*"))]) {
    for (const attribute of Array.from(element.attributes)) {
      if (/^on/i.test(attribute.name)) element.removeAttribute(attribute.name);
    }
  }
  if (!root.hasAttribute("xmlns")) root.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  return new XMLSerializer().serializeToString(root);
}

export function svgDownloadName(code: string, timestamp = Date.now()): string {
  const title = code.match(/<title(?:\s[^>]*)?>([^<]*)<\/title>/i)?.[1] ?? "";
  const safe = title.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\\/:*?"<>|]/g, " ")
    .replace(/\.{2,}/g, " ").trim().replace(/\s+/g, "-").slice(0, 80).replace(/^[-.]+/, "");
  const base = safe.length >= 2 ? safe : `svg-diagram-${timestamp}`;
  return /\.svg$/i.test(base) ? base : `${base}.svg`;
}
