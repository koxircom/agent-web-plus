function cleanMarkdownText(markdown: string): string {
  if (!markdown || typeof markdown !== "string") return "";
  return markdown
    .replace(/\u200B/g, "")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/(\n\s*(?:[-*+•◦▪▫–—]|\d+\.)\s+[^\n]+)\n+(?=\s*(?:[-*+•◦▪▫–—]|\d+\.)\s+)/g, "$1\n")
    .trim();
}

export function htmlToMarkdown(html: string): string {
  if (!html || typeof html !== "string") return "";
  try {
    const doc = new DOMParser().parseFromString(html, "text/html");
    if (!doc || !doc.body) return "";

    function cleanText(text: string): string {
      return text.replace(/\u00a0/g, " ");
    }

    function parseHtmlNode(node: Node, context: { inPre?: boolean; isOrdered?: boolean; index?: number; depth?: number } = {}): string {
      if (!node) return "";
      if (node.nodeType === Node.TEXT_NODE) {
        let text = cleanText(node.textContent || "");
        if (!context.inPre) text = text.replace(/[\t ]+/g, " ");
        return text;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return "";

      const element = node as HTMLElement;
      const tag = element.tagName.toLowerCase();
      const style = element.getAttribute("style") || "";
      const isBold = tag === "strong" || tag === "b" || /font-weight:\s*(bold|[6-9]00)/i.test(style);
      const isItalic = tag === "em" || tag === "i" || /font-style:\s*italic/i.test(style);
      const isStrike = tag === "s" || tag === "del" || tag === "strike" || /text-decoration:\s*line-through/i.test(style);
      const isCode = (tag === "code" || tag === "kbd") && !context.inPre;

      if (tag === "img") {
        const alt = element.getAttribute("alt") || "";
        return alt ? `[图片: ${alt}]` : "";
      }

      if (tag === "pre") {
        const codeChild = element.querySelector<HTMLElement>("code");
        const langClass = (codeChild?.className || element.className).match(/language-([a-zA-Z0-9_-]+)/);
        const lang = langClass ? langClass[1] : "";
        const rawCode = (codeChild || element).textContent || "";
        const cleanCode = rawCode.replace(/^\n+|\n+$/g, "");
        return `\n\`\`\`${lang}\n${cleanCode}\n\`\`\`\n`;
      }
      if (tag === "br") return "\n";
      if (tag === "hr") return "\n---\n";

      let inner = "";
      for (const child of Array.from(element.childNodes)) {
        inner += parseHtmlNode(child, {
          ...context,
          inPre: context.inPre || tag === "pre",
        });
      }

      if (isCode) {
        const trimmed = inner.trim();
        return trimmed ? `\`${trimmed}\`` : "";
      }
      if (isBold) {
        const trimmed = inner.trim();
        return trimmed ? `**${trimmed}**` : "";
      }
      if (isItalic) {
        const trimmed = inner.trim();
        return trimmed ? `*${trimmed}*` : "";
      }
      if (isStrike) {
        const trimmed = inner.trim();
        return trimmed ? `~~${trimmed}~~` : "";
      }

      if (/^h[1-6]$/.test(tag)) {
        const level = Number.parseInt(tag[1], 10);
        return `\n\n${"#".repeat(level)} ${inner.trim()}\n\n`;
      }
      if (tag === "blockquote") {
        const lines = inner.trim().split("\n").map((line) => `> ${line}`).join("\n");
        return `\n\n${lines}\n\n`;
      }
      if (tag === "a") {
        const href = element.getAttribute("href");
        const trimmed = inner.trim();
        if (!href || href === "#" || href === trimmed) return trimmed;
        return `[${trimmed}](${href})`;
      }
      if (tag === "li") {
        const isOrdered = context.isOrdered;
        const index = context.index || 1;
        const depth = context.depth || 0;
        const indent = "  ".repeat(depth);
        const bullet = isOrdered ? `${index}. ` : "- ";
        return `\n${indent}${bullet}${inner.trim()}`;
      }
      if (tag === "ul" || tag === "ol") {
        const isOrdered = tag === "ol";
        const depth = context.depth !== undefined ? context.depth + 1 : 0;
        let listItems = "";
        let index = 1;
        for (const child of Array.from(element.childNodes)) {
          if (child.nodeType === Node.ELEMENT_NODE && (child as Element).tagName.toLowerCase() === "li") {
            listItems += parseHtmlNode(child, { ...context, isOrdered, index: index++, depth });
          } else {
            listItems += parseHtmlNode(child, { ...context, depth });
          }
        }
        return `\n${listItems}\n`;
      }
      if (tag === "p" || tag === "div") {
        const trimmed = inner.trim();
        return trimmed ? `\n\n${trimmed}\n\n` : "";
      }
      return inner;
    }

    return cleanMarkdownText(parseHtmlNode(doc.body));
  } catch {
    return "";
  }
}

export function hasSubstantialRichFormatting(html: string): boolean {
  if (!html || typeof html !== "string") return false;
  return /<\s*(?:strong|b|em|i|code|kbd|pre|h[1-6]|ul|ol|li|blockquote|table|tr|th|td|hr)\b/i.test(html) ||
    /style\s*=\s*["'][^"']*(?:font-weight\s*:\s*(?:bold|[6-9]00)|font-style\s*:\s*italic|font-family\s*:\s*monospace)/i.test(html);
}
