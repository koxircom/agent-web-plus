/**
 * 消息附件 Marker 序列化与解析器 (统一契约)
 *
 * 规范：
 * 1. 序列化格式：
 *    - 推荐标准格式: `[附件: @${serverRelativePath}]`
 *    - 或扩展格式: `[附件: ${name} (@${serverRelativePath}) - ${sizeStr}]`
 * 2. 提取原文件名：
 *    - 剥离 `.pi-upload-${timestamp}-${randomId}-` 前缀
 *    - 严格保留原始文件名中的全部连字符 (hyphen)，严禁误吞！
 * 3. 解析与无双份正文：
 *    - 从用户消息正文中解析出附件卡片模型
 *    - 从渲染正文 (cleanText) 中剥离附件 Marker，避免 Markdown 内出现重复正文
 * 4. 同名不同路径支持：
 *    - 同名但相对路径不同的文件独立保留
 */

export interface MessageFileAttachment {
  id: string;
  name: string;
  serverRelativePath: string;
  serverAbsPath?: string;
  size?: number;
  sizeStr?: string;
  type?: string;
  kind?: "upload" | "inline-text";
  textContent?: string;
  inlineLanguage?: string;
}

export interface ParsedUserMessageAttachments {
  cleanText: string;
  attachments: MessageFileAttachment[];
}

/**
 * 格式化文件大小展示字符串
 */
export function formatAttachmentSize(bytes?: number): string {
  if (typeof bytes !== "number" || isNaN(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * 根据文件名后缀获取常用 MIME 类型
 */
export function getMimeTypeFromFilename(filename: string): string {
  const clean = String(filename || "").split(/[?#]/)[0];
  const base = clean.split(/[\\/]/).pop() || clean;
  const dotIndex = base.lastIndexOf(".");
  const ext = dotIndex > 0 ? base.slice(dotIndex + 1).toLowerCase() : "";

  const map: Record<string, string> = {
    pdf: "application/pdf",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    xls: "application/vnd.ms-excel",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    doc: "application/msword",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
    gif: "image/gif",
    svg: "image/svg+xml",
    mp4: "video/mp4",
    m4v: "video/mp4",
    mov: "video/quicktime",
    webm: "video/webm",
    mkv: "video/x-matroska",
    avi: "video/x-msvideo",
    txt: "text/plain",
    json: "application/json",
    csv: "text/csv",
    zip: "application/zip",
    tar: "application/x-tar",
    gz: "application/gzip",
    py: "text/x-python",
    ts: "text/typescript",
    tsx: "text/typescript",
    js: "text/javascript",
    jsx: "text/javascript",
    sh: "text/x-shellscript",
    log: "text/plain",
  };
  return map[ext] || "application/octet-stream";
}

/**
 * 从上传存储名中还原原始文件名
 * 格式通常为: `.pi-upload-${uniqueId}-${originalName}`
 * 其中 uniqueId 可以由一个或两个以 '-' 分隔的字母数字标记组成 (例如 m2abc-x9z 或 12345678)
 * 关键铁律：原始文件名中的连字符 (如 my-report-2026.pdf)、空格、括号、方括号等必须原样完整保留！
 */
export function extractOriginalFilename(rawPathOrName: string): string {
  const base = String(rawPathOrName || "").split(/[\\/]/).pop() || "";
  if (!base.startsWith(".pi-upload-")) return base;

  const rest = base.slice(".pi-upload-".length);

  // 严格匹配两段时间戳/随机标记前缀：^([a-z0-9]+)-([a-z0-9]+)-(.+)$
  // 关键：命中后直接提取第三段 (.+) 作为完整原文件名，绝不继续在原文件名内部截断连字符
  const twoPartMatch = rest.match(/^([a-z0-9]{4,16})-([a-z0-9]{4,16})-(.+)$/);
  if (twoPartMatch) {
    return twoPartMatch[3];
  }

  // 匹配单段标记前缀：^([a-z0-9]+)-(.+)$
  const onePartMatch = rest.match(/^([a-z0-9]{6,20})-(.+)$/);
  if (onePartMatch) {
    return onePartMatch[2];
  }

  return rest;
}

/**
 * 单个附件序列化为标准 Marker (支持完整安全编码与原生格式)
 */
export function serializeFileAttachmentMarker(serverRelativePath: string, name?: string): string {
  const cleanPath = serverRelativePath.replace(/^@/, "").trim();
  const encodedPath = cleanPath.split("/").map(part => encodeURIComponent(part).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)).join("/");
  if (name) {
    // 使用完整 name/path 编码安全格式，确保文件名中的括号、方括号、空格、@ 等绝不破坏 Markdown 结构
    return `[附件: ${encodeURIComponent(name).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)} (@${encodedPath})]`;
  }
  return `[附件: @${encodedPath}]`;
}

/**
 * 完整序列化附件列表到消息末尾
 */
export function appendFileAttachmentsToText(
  body: string,
  attachments: Array<{
    kind?: "upload" | "inline-text";
    serverRelativePath?: string;
    name?: string;
    textContent?: string;
    inlineLanguage?: string;
  }>
): string {
  let extraText = "";
  for (const att of attachments) {
    if (att?.kind === "inline-text" && typeof att.textContent === "string") {
      const language = att.inlineLanguage || getLanguageForFilename(att.name || "");
      const safeText = att.textContent.endsWith("\n") ? att.textContent : `${att.textContent}\n`;
      extraText += `\n\n### \`${att.name || "未命名文件"}\`\n\`\`\`${language}\n${safeText}\`\`\`\n`;
    } else if (att && typeof att.serverRelativePath === "string" && att.serverRelativePath.trim()) {
      extraText += `\n\n${serializeFileAttachmentMarker(att.serverRelativePath, att.name)}`;
    }
  }
  const text = String(body || "");
  return text.trim() ? `${text}${extraText}` : extraText.trim();
}

export function getLanguageForFilename(filename: string): string {
  const clean = String(filename || "").trim().toLowerCase();
  const base = clean.split(/[\\/]/).pop() || clean;
  if (base === "dockerfile" || base.startsWith("dockerfile.")) return "dockerfile";
  if (base === "makefile" || base === "gnumakefile") return "makefile";
  if (base.startsWith(".env")) return "bash";
  const ext = base.includes(".") ? base.split(".").pop() || "" : "";
  const languageByExtension: Record<string, string> = {
    js: "javascript", jsx: "jsx", ts: "typescript", tsx: "tsx", mjs: "javascript", cjs: "javascript",
    py: "python", pyw: "python", rs: "rust", go: "go", java: "java", c: "c", cpp: "cpp", h: "c", hpp: "cpp",
    cs: "csharp", php: "php", rb: "ruby", swift: "swift", kt: "kotlin", scala: "scala", lua: "lua",
    sh: "bash", bash: "bash", zsh: "bash", ps1: "powershell", bat: "bat", cmd: "bat",
    html: "html", htm: "html", css: "css", scss: "scss", less: "less", vue: "vue", svelte: "svelte",
    json: "json", jsonl: "json", yaml: "yaml", yml: "yaml", toml: "toml", xml: "xml", svg: "xml",
    md: "markdown", markdown: "markdown", mdx: "markdown", txt: "text", log: "text",
    sql: "sql", graphql: "graphql", gql: "graphql", csv: "csv", tsv: "tsv", diff: "diff", patch: "diff",
  };
  return languageByExtension[ext] || ext || "text";
}

/**
 * 标记 Markdown 代码与引用中的字符，避免把示例文本误当成真实附件。
 * 对引用行按保守策略整体保留；缩进代码、围栏代码和行内代码也不参与附件解析。
 */
function getMarkdownProtectedMask(text: string): Uint8Array {
  const protectedMask = new Uint8Array(text.length);
  let activeFence: { marker: "`" | "~"; length: number; quoteDepth: number; minIndent: number } | null = null;

  const markLine = (start: number, end: number) => {
    protectedMask.fill(1, start, end);
  };

  const readLineContext = (line: string) => {
    let rest = line;
    let quoteDepth = 0;
    let listContentIndent = 0;
    let inList = false;

    // 逐层剥离引用与列表前缀，以识别引用/列表内部的 Markdown 代码围栏。
    while (true) {
      const quote = rest.match(/^( {0,3}>[\t ]?)/);
      if (quote) {
        rest = rest.slice(quote[0].length);
        quoteDepth += 1;
        continue;
      }

      const list = rest.match(/^( {0,3})(?:[*+-]|\d{1,9}[.)])([\t ]+)/);
      if (list) {
        const marker = list[0].slice(list[1].length, list[0].length - list[2].length);
        const whitespaceIndent = list[2].split("").reduce((width, char) => width + (char === "\t" ? 4 - (width % 4) : 1), 0);
        listContentIndent += list[1].length + marker.length + whitespaceIndent;
        inList = true;
        rest = rest.slice(list[0].length);
        continue;
      }
      break;
    }

    const leading = rest.match(/^[\t ]*/)?.[0] || "";
    const indent = leading.split("").reduce((width, char) => width + (char === "\t" ? 4 - (width % 4) : 1), 0);
    return { content: rest.slice(leading.length), indent, quoteDepth, minIndent: inList ? listContentIndent : 0 };
  };

  let lineStart = 0;
  while (lineStart < text.length) {
    let lineEnd = lineStart;
    while (lineEnd < text.length && text[lineEnd] !== "\n" && text[lineEnd] !== "\r") lineEnd += 1;
    let nextLineStart = lineEnd;
    if (text.startsWith("\r\n", nextLineStart)) nextLineStart += 2;
    else if (nextLineStart < text.length) nextLineStart += 1;
    const line = text.slice(lineStart, lineEnd);
    const context = readLineContext(line);

    if (activeFence) {
      // 引用或列表容器已经结束，后续正文不能继续被未闭合的嵌套围栏吞掉。
      if (context.quoteDepth < activeFence.quoteDepth || context.indent < activeFence.minIndent) {
        activeFence = null;
      } else {
        markLine(lineStart, lineEnd);
        const run = context.content.match(/^(`+|~+)(.*)$/);
        if (run && run[1][0] === activeFence.marker && run[1].length >= activeFence.length && /^[\t ]*$/.test(run[2])) {
          activeFence = null;
        }
        lineStart = nextLineStart;
        continue;
      }
    }

    const trimmedContent = context.content;
    const fence = trimmedContent.match(/^(`{3,}|~{3,})(.*)$/);
    if (fence && (fence[1][0] !== "`" || !fence[2].includes("`"))) {
      activeFence = {
        marker: fence[1][0] as "`" | "~",
        length: fence[1].length,
        quoteDepth: context.quoteDepth,
        minIndent: context.minIndent,
      };
      markLine(lineStart, lineEnd);
    } else if (context.quoteDepth > 0 || context.indent >= 4) {
      // 引用中的 marker 可能是被引用的说明；四格缩进是普通或嵌套缩进代码。
      markLine(lineStart, lineEnd);
    }

    lineStart = nextLineStart;
  }

  // 记录未屏蔽区域中的反引号串，再为每串查找同一区域内最近的等长串。
  // 跳过已标记的块级区域，避免在代码围栏或引用内配对。
  const tickRuns: Array<{ start: number; end: number; length: number; segment: number; escaped: boolean }> = [];
  let paragraphLineStart = 0;
  let segment = 0;
  while (paragraphLineStart < text.length) {
    let lineEnd = paragraphLineStart;
    while (lineEnd < text.length && text[lineEnd] !== "\n" && text[lineEnd] !== "\r") lineEnd += 1;
    let nextLineStart = lineEnd;
    if (text.startsWith("\r\n", nextLineStart)) nextLineStart += 2;
    else if (nextLineStart < text.length) nextLineStart += 1;

    const lineIsBlank = /^[\t ]*$/.test(text.slice(paragraphLineStart, lineEnd));
    let lineIsProtected = false;
    for (let cursor = paragraphLineStart; cursor < lineEnd; cursor += 1) {
      if (protectedMask[cursor]) {
        lineIsProtected = true;
        break;
      }
    }

    // 行级代码/引用与段落空行都是行内 code span 的边界。
    if (lineIsBlank || lineIsProtected) {
      segment += 1;
      paragraphLineStart = nextLineStart;
      continue;
    }

    let index = paragraphLineStart;
    while (index < lineEnd) {
      if (protectedMask[index] || text[index] !== "`") {
        index += 1;
        continue;
      }

      const runStart = index;
      while (index < lineEnd && text[index] === "`" && !protectedMask[index]) index += 1;
      let precedingBackslashes = 0;
      for (let cursor = runStart - 1; cursor >= paragraphLineStart && text[cursor] === "\\"; cursor -= 1) precedingBackslashes += 1;
      tickRuns.push({
        start: runStart,
        end: index,
        length: index - runStart,
        segment,
        escaped: precedingBackslashes % 2 === 1,
      });
    }
    paragraphLineStart = nextLineStart;
  }

  // 反向线性扫描建立每个 run 的最近等长后继；无匹配 run 不阻止后续长度配对。
  const nextSameRun = new Int32Array(tickRuns.length);
  nextSameRun.fill(-1);
  const nextByLength = new Map<number, number>();
  let currentSegment = -1;
  for (let runIndex = tickRuns.length - 1; runIndex >= 0; runIndex -= 1) {
    const run = tickRuns[runIndex];
    if (run.segment !== currentSegment) {
      nextByLength.clear();
      currentSegment = run.segment;
    }
    nextSameRun[runIndex] = nextByLength.get(run.length) ?? -1;
    nextByLength.set(run.length, runIndex);
  }

  // 按 Markdown 单层代码跨度顺序消费 runs；跨度内部的其他长度不会另开代码段。
  let runIndex = 0;
  while (runIndex < tickRuns.length) {
    const closerIndex = nextSameRun[runIndex];
    if (tickRuns[runIndex].escaped || closerIndex < 0) {
      runIndex += 1;
      continue;
    }
    protectedMask.fill(1, tickRuns[runIndex].start, tickRuns[closerIndex].end);
    runIndex = closerIndex + 1;
  }

  return protectedMask;
}

/**
 * 从用户消息中解析全部附件 Marker，并返回清洗后的消息正文 (无双份正文)
 */
/** 隐藏显示用的图片尺寸标记，代码及引用中的原文必须保留。 */
export function stripUserMessageDimensionNotes(text: string): string {
  if (typeof text !== "string" || !text.toLowerCase().includes("[image:")) return text || "";
  const mask = getMarkdownProtectedMask(text);
  const marker = /\[Image:\s*original\s+[^\]]+\]/gi;
  let result = "";
  let offset = 0;
  let lastMarkerStart = 0;
  let match: RegExpExecArray | null;
  while ((match = marker.exec(text)) !== null) {
    let protectedText = false;
    for (let index = match.index; index < match.index + match[0].length; index += 1) {
      if (mask[index]) { protectedText = true; break; }
    }
    if (protectedText) continue;
    result += text.slice(offset, match.index);
    lastMarkerStart = match.index;
    offset = match.index + match[0].length;
  }
  if (!offset) return text;
  const suffix = text.slice(offset);
  if (!suffix.trim()) {
    const trailingWhitespace = /\s+$/.exec(text.slice(0, lastMarkerStart));
    if (trailingWhitespace) {
      const start = trailingWhitespace.index;
      // Do not trim whitespace that belongs to a protected Markdown block.
      if (![...mask.slice(start, start + trailingWhitespace[0].length)].some(Boolean)) {
        result = result.replace(/\s+$/, "");
        return result;
      }
    }
  }
  return result + suffix;
}

export function parseUserMessageAttachments(rawText: string, options?: { displayLegacyFilenames?: boolean }): ParsedUserMessageAttachments {
  const text = String(rawText || "");
  const attachments: MessageFileAttachment[] = [];
  const seenPaths = new Set<string>();
  const recognizedSpans: Array<{ start: number; end: number }> = [];
  const protectedMask = getMarkdownProtectedMask(text);
  const overlapsProtectedText = (start: number, end: number) => {
    for (let index = start; index < end; index += 1) {
      if (protectedMask[index]) return true;
    }
    return false;
  };
  const hasLegacyPathShape = (value: string, allowBareFilename = false) => {
    const cleanPath = value.trim().replace(/^@/, "");
    const base = cleanPath.split(/[\\/]/).pop() || cleanPath;
    return value.trim().startsWith("@")
      || cleanPath.includes(".pi-upload")
      || /[\\/]/.test(cleanPath)
      || (allowBareFilename && /\.[a-z0-9]{1,16}$/i.test(base));
  };

  // 正则 1: 历史完整格式 [附件: name (path)]，path 可选 @，name 也允许为空。
  // 支持路径中包含空格与特殊字符，同时 name 支持 URI 安全解码
  const fullFormatRegex = /\[附件:\s*([^\]\(\n]*?)\s*\((@?[^\]\n]+)\)(?:\s*-\s*([^\]\n]+))?\]/g;

  // 正则 2: 简洁标准格式 [附件: @path]，兼容旧版无 @ 的明确路径标记。
  const simpleFormatRegex = /\[附件:\s*(@?[^\]\n]+)\]/g;

  let match: RegExpExecArray | null;

  // 1. 扫描完整格式
  while ((match = fullFormatRegex.exec(text)) !== null) {
    if (overlapsProtectedText(match.index, match.index + match[0].length)) continue;
    const rawNamePart = (match[1] || "").trim();
    const rawPathPart = (match[2] || "").trim();
    // 若括号前字段本身像路径，把整段交给简洁路径解析，避免截断合法路径中的括号文件名。
    if (hasLegacyPathShape(rawNamePart)) continue;
    if (!hasLegacyPathShape(rawPathPart, true) && !hasLegacyPathShape(rawNamePart, true) && !options?.displayLegacyFilenames) continue;
    let relPath = rawPathPart.replace(/^@/, "").trim();
    try { relPath = decodeURIComponent(relPath); } catch { /* Preserve legacy literal paths. */ }
    const sizeStr = (match[3] || "").trim();
    const key = relPath || rawNamePart;

    if (relPath && !seenPaths.has(key)) {
      seenPaths.add(key);
      let name = rawNamePart;
      if (!name || name.startsWith("att-") || name.includes(".pi-upload")) {
        name = extractOriginalFilename(relPath);
      } else {
        try {
          name = decodeURIComponent(rawNamePart);
        } catch {}
      }

      recognizedSpans.push({ start: match.index, end: match.index + match[0].length });
      attachments.push({
        id: `att-${attachments.length}-${relPath}`,
        name,
        serverRelativePath: relPath,
        sizeStr,
        type: getMimeTypeFromFilename(name),
      });
    }
  }

  // 2. 扫描简洁格式与历史旧 marker
  while ((match = simpleFormatRegex.exec(text)) !== null) {
    if (overlapsProtectedText(match.index, match.index + match[0].length)) continue;
    let rawContent = (match[1] || "").trim();
    const sizeMatch = rawContent.match(/^(.*?)\s+-\s+(\d+(?:\.\d+)?\s*(?:B|KB|MB|GB|TB|Bytes|b|kb|mb|gb))\s*$/i);
    const sizeStr = (sizeMatch?.[2] || "").trim();
    if (sizeMatch) rawContent = (sizeMatch[1] || "").trim();

    // 有括号的无 @ 历史格式交由完整解析器判别，避免把普通说明改当成路径。
    const leadingField = rawContent.split("(", 1)[0].trim();
    if (rawContent.includes("(") && !hasLegacyPathShape(leadingField)) continue;
    if (!hasLegacyPathShape(rawContent, options?.displayLegacyFilenames === true) && !options?.displayLegacyFilenames) continue;

    let relPath = rawContent.replace(/^@/, "").trim();
    try { relPath = decodeURIComponent(relPath); } catch { /* Preserve legacy literal paths. */ }
    // 检查此匹配是否已经被完整格式所覆盖
    const isOverlapped = recognizedSpans.some((span) => match!.index >= span.start && match!.index < span.end);
    if (isOverlapped) continue;

    if (relPath && !seenPaths.has(relPath)) {
      seenPaths.add(relPath);
      const name = extractOriginalFilename(relPath);
      recognizedSpans.push({ start: match.index, end: match.index + match[0].length });
      attachments.push({
        id: `att-${attachments.length}-${relPath}`,
        name,
        serverRelativePath: relPath,
        sizeStr,
        type: getMimeTypeFromFilename(name),
      });
    }
  }

  // 3. 严格仅移除确认识别成功的匹配跨度，保留其余所有正文 (绝不使用粗暴 regex 盲删所有 marker)
  if (recognizedSpans.length === 0) {
    return { cleanText: text, attachments };
  }

  // 按起始位置排序
  recognizedSpans.sort((a, b) => a.start - b.start);

  const edgeSpanIndexes = new Set<number>();
  let leadingGroupEnd = -1;
  if (text.slice(0, recognizedSpans[0].start).trim() === "") {
    leadingGroupEnd = 0;
    while (leadingGroupEnd + 1 < recognizedSpans.length
      && text.slice(recognizedSpans[leadingGroupEnd].end, recognizedSpans[leadingGroupEnd + 1].start).trim() === "") {
      leadingGroupEnd += 1;
    }
    for (let spanIndex = 0; spanIndex <= leadingGroupEnd; spanIndex += 1) edgeSpanIndexes.add(spanIndex);
  }

  let trailingGroupStart = -1;
  if (text.slice(recognizedSpans[recognizedSpans.length - 1].end).trim() === "") {
    trailingGroupStart = recognizedSpans.length - 1;
    while (trailingGroupStart > 0
      && text.slice(recognizedSpans[trailingGroupStart - 1].end, recognizedSpans[trailingGroupStart].start).trim() === "") {
      trailingGroupStart -= 1;
    }
    for (let spanIndex = trailingGroupStart; spanIndex < recognizedSpans.length; spanIndex += 1) edgeSpanIndexes.add(spanIndex);
  }

  const removals: Array<{ start: number; end: number; markerBoundary?: boolean }> = [];
  if (leadingGroupEnd >= 0) {
    let start = recognizedSpans[0].start;
    const previousLineFeed = text.lastIndexOf("\n", start - 1);
    const previousCarriageReturn = text.lastIndexOf("\r", start - 1);
    const lineStart = Math.max(previousLineFeed, previousCarriageReturn) + 1;
    if (/^[\t ]*$/.test(text.slice(lineStart, start))) start = lineStart;
    let end = recognizedSpans[leadingGroupEnd].end;
    let horizontalEnd = end;
    while (text[horizontalEnd] === " " || text[horizontalEnd] === "\t") horizontalEnd += 1;
    if (horizontalEnd === text.length || text[horizontalEnd] === "\n" || text[horizontalEnd] === "\r") end = horizontalEnd;
    for (let count = 0; count < 2; count += 1) {
      if (text.startsWith("\r\n", end)) end += 2;
      else if (text[end] === "\n" || text[end] === "\r") end += 1;
      else break;
    }
    removals.push({ start, end });
  }
  if (trailingGroupStart >= 0) {
    let start = recognizedSpans[trailingGroupStart].start;
    const previousLineFeed = text.lastIndexOf("\n", start - 1);
    const previousCarriageReturn = text.lastIndexOf("\r", start - 1);
    const lineStart = Math.max(previousLineFeed, previousCarriageReturn) + 1;
    if (/^[\t ]*$/.test(text.slice(lineStart, start))) start = lineStart;
    for (let count = 0; count < 2; count += 1) {
      if (start >= 2 && text.slice(start - 2, start) === "\r\n") start -= 2;
      else if (start > 0 && (text[start - 1] === "\n" || text[start - 1] === "\r")) start -= 1;
      else break;
    }
    removals.push({ start, end: text.length });
  }
  recognizedSpans.forEach((span, spanIndex) => {
    if (!edgeSpanIndexes.has(spanIndex)) removals.push({ ...span, markerBoundary: true });
  });

  removals.sort((a, b) => a.start - b.start);
  let cleanText = "";
  let lastIndex = 0;
  const markerBoundaries: number[] = [];
  for (const removal of removals) {
    if (removal.start < lastIndex) {
      lastIndex = Math.max(lastIndex, removal.end);
      continue;
    }
    cleanText += text.slice(lastIndex, removal.start);
    if (removal.markerBoundary) markerBoundaries.push(cleanText.length);
    lastIndex = removal.end;
  }
  cleanText += text.slice(lastIndex);
  const uniqueMarkerBoundaries = Array.from(new Set(markerBoundaries));

  const trailingLineBreaks = (value: string, end: number) => {
    const breaks: Array<{ start: number; end: number }> = [];
    let cursor = end;
    while (cursor > 0) {
      const breakEnd = cursor;
      if (value[cursor - 1] === "\n") {
        cursor -= 1;
        if (cursor > 0 && value[cursor - 1] === "\r") cursor -= 1;
      } else if (value[cursor - 1] === "\r") {
        cursor -= 1;
      } else break;
      breaks.unshift({ start: cursor, end: breakEnd });
    }
    return breaks;
  };
  const leadingLineBreaks = (value: string, start: number) => {
    const breaks: Array<{ start: number; end: number }> = [];
    let cursor = start;
    while (cursor < value.length) {
      const breakStart = cursor;
      if (value.startsWith("\r\n", cursor)) cursor += 2;
      else if (value[cursor] === "\n" || value[cursor] === "\r") cursor += 1;
      else break;
      breaks.push({ start: breakStart, end: cursor });
    }
    return breaks;
  };

  // 只压缩 marker 剥离后在同一边界合并出来的换行，不碰正文或代码中的其他空行。
  for (let boundaryIndex = uniqueMarkerBoundaries.length - 1; boundaryIndex >= 0; boundaryIndex -= 1) {
    const boundary = uniqueMarkerBoundaries[boundaryIndex];
    const left = trailingLineBreaks(cleanText, boundary);
    const right = leadingLineBreaks(cleanText, boundary);
    if (left.length + right.length <= 2 || left.length === 0 || right.length === 0) continue;
    const keepLeft = left[left.length - 1];
    const keepRight = right[0];
    cleanText = cleanText.slice(0, left[0].start)
      + cleanText.slice(keepLeft.start, keepLeft.end)
      + cleanText.slice(keepRight.start, keepRight.end)
      + cleanText.slice(right[right.length - 1].end);
  }

  return { cleanText, attachments };
}
