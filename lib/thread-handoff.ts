import { normalizeToolCalls } from "./normalize";
import { sanitizeShareText } from "./session-share-store";
import { resolveBranchSettingsFromChain, sessionEntryToMetadata, sliceActiveBranch } from "./session-context";
import type { AgentMessage, AssistantMessage, SessionEntry, ToolCallContent } from "./types";

export const HANDOFF_CUSTOM_TYPE = "pi-web-thread-handoff";

export interface ThreadHandoffMetadata {
  version: 1;
  handoffFromSessionId: string;
  handoffFromTitle: string;
  focus?: string;
  createdAt: string;
}

export interface ThreadHandoffSummary {
  sourceSessionId: string;
  sourceTitle: string;
  cwd: string;
  originalGoal: string;
  completedItems: string[];
  keyFilePaths: string[];
  pendingTodos: string[];
  latestConclusion: string;
  focus?: string;
  messageCount: number;
  model: { provider?: string; modelId?: string } | null;
}

export interface ThreadHandoffPackage {
  summary: ThreadHandoffSummary;
  handoffPrompt: string;
  suggestedTitle: string;
  metadata: ThreadHandoffMetadata;
}

const MAX_GOAL_CHARS = 480;
const MAX_CONCLUSION_CHARS = 900;
const MAX_COMPLETED_ITEMS = 8;
const MAX_KEY_FILE_PATHS = 12;
const MAX_PENDING_TODOS = 6;

function truncateClean(text: string, maxChars: number): string {
  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, maxChars).trimEnd()}…`;
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block): block is { type: "text"; text: string } => (
      Boolean(block) && typeof block === "object" && (block as { type?: unknown }).type === "text" && typeof (block as { text?: unknown }).text === "string"
    ))
    .map((block) => block.text)
    .join("\n");
}

function pushUnique(target: string[], item: string, limit: number): void {
  const clean = item.replace(/\s+/g, " ").trim();
  if (!clean || target.length >= limit) return;
  if (!target.includes(clean)) target.push(clean);
}

function looksLikeFilePath(candidate: string): boolean {
  const s = candidate.trim().replace(/^['"`]|['"`]$/g, "");
  if (!s || s.length < 2 || s.length > 260) return false;
  if (/^(?:https?|mailto|data|javascript|file):\/\//i.test(s) || /^https?:/i.test(s)) return false;
  if (/\s/.test(s)) return false;
  if (s.startsWith("-")) return false;
  if (s.includes("/") || s.includes("\\")) {
    return /[A-Za-z0-9_.\-\u4e00-\u9fff]/.test(s);
  }
  return /\.(?:ts|tsx|js|jsx|mjs|cjs|json|css|scss|md|py|go|rs|java|yml|yaml|toml|sh|sql)$/i.test(s);
}

function extractFilePathsFromToolCall(tc: ToolCallContent): string[] {
  const paths: string[] = [];
  const input = tc.input ?? {};
  const keys = ["path", "filePath", "file_path", "targetFile", "TargetFile", "file", "filename", "directory", "target"];
  for (const key of keys) {
    const val = input[key];
    if (typeof val === "string" && looksLikeFilePath(val)) {
      paths.push(val.trim());
    }
  }
  if (Array.isArray(input.paths)) {
    for (const p of input.paths) {
      if (typeof p === "string" && looksLikeFilePath(p)) paths.push(p.trim());
    }
  }
  return paths;
}

function extractBacktickPaths(text: string): string[] {
  const paths: string[] = [];
  const re = /`([^`\r\n]{2,220})`/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const token = match[1].split("#")[0].split(":")[0].trim();
    if (looksLikeFilePath(token)) {
      paths.push(token);
    }
  }
  return paths;
}

function summarizeToolAction(tc: ToolCallContent): string | null {
  const name = (tc.toolName || "").toLowerCase();
  const input = tc.input ?? {};
  const pathArg = typeof input.path === "string"
    ? input.path
    : typeof input.filePath === "string"
      ? input.filePath
      : typeof input.TargetFile === "string"
        ? input.TargetFile
        : typeof input.file === "string"
          ? input.file
          : "";
  if (name.includes("write") || name.includes("create")) {
    return pathArg ? `写入文件 ${pathArg}` : "写入文件";
  }
  if (name.includes("edit") || name.includes("replace") || name.includes("patch")) {
    return pathArg ? `修改文件 ${pathArg}` : "编辑文件";
  }
  if (name === "bash" || name.includes("command") || name.includes("exec")) {
    const cmd = typeof input.command === "string" ? input.command : typeof input.CommandLine === "string" ? input.CommandLine : "";
    if (cmd.trim()) {
      return `执行命令：${truncateClean(cmd.trim(), 72)}`;
    }
  }
  return null;
}

function extractMarkdownTasks(text: string, checked: boolean): string[] {
  const items: string[] = [];
  const pattern = checked ? /^\s*[-*]\s+\[[xX]\]\s+(.+)$/gm : /^\s*[-*]\s+\[\s\]\s+(.+)$/gm;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const line = match[1].trim();
    if (line) items.push(truncateClean(line, 140));
  }
  return items;
}

function extractSectionBullets(text: string, headingKeywords: RegExp): string[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let inSection = false;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (/^#{1,6}\s+/.test(line) || /^\*\*[^*]+\*\*\s*[:：]?$/.test(line)) {
      inSection = headingKeywords.test(line);
      continue;
    }
    if (inSection) {
      if (!line) {
        if (out.length > 0) inSection = false;
        continue;
      }
      const bulletMatch = /^(?:[-*•]|\d+[.)])\s+(.+)$/.exec(line);
      if (bulletMatch?.[1]) {
        out.push(truncateClean(bulletMatch[1], 140));
      } else if (out.length === 0) {
        out.push(truncateClean(line, 140));
      }
    } else {
      const inlineMatch = /^(?:TODO|待办|未完成|下一步|Next)\s*[:：]\s*(.+)$/i.exec(line);
      if (inlineMatch?.[1] && headingKeywords.test("TODO 待办 未完成 下一步 Next")) {
        out.push(truncateClean(inlineMatch[1], 140));
      }
    }
  }
  return out;
}

export function suggestHandoffTitle(sourceTitle: string, focus?: string): string {
  const rawFocus = focus?.trim();
  const base = sourceTitle.replace(/^(?:交接|Handoff)\s*[:：]\s*/i, "").trim();
  const candidate = rawFocus || base || "延续任务";
  return `交接：${truncateClean(candidate, 40)}`;
}

export function extractHandoffMetadata(entries: readonly SessionEntry[]): ThreadHandoffMetadata | null {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i] as { type?: unknown; customType?: unknown; data?: unknown };
    if (entry.type !== "custom" || entry.customType !== HANDOFF_CUSTOM_TYPE) continue;
    const data = entry.data;
    if (!data || typeof data !== "object" || Array.isArray(data)) continue;
    const rec = data as Record<string, unknown>;
    if (typeof rec.handoffFromSessionId !== "string" || !rec.handoffFromSessionId.trim()) continue;
    return {
      version: 1,
      handoffFromSessionId: rec.handoffFromSessionId,
      handoffFromTitle: typeof rec.handoffFromTitle === "string" && rec.handoffFromTitle.trim()
        ? rec.handoffFromTitle
        : rec.handoffFromSessionId,
      ...(typeof rec.focus === "string" && rec.focus.trim() ? { focus: rec.focus.trim() } : {}),
      createdAt: typeof rec.createdAt === "string" ? rec.createdAt : new Date().toISOString(),
    };
  }
  return null;
}

export function extractThreadHandoffSummary(options: {
  sourceSessionId: string;
  sourceTitle?: string;
  cwd: string;
  entries: readonly SessionEntry[];
  leafId?: string | null;
  focus?: string;
  model?: { provider?: string; modelId?: string } | null;
}): ThreadHandoffSummary {
  const { sourceSessionId, cwd, entries, leafId, focus } = options;
  const effectiveLeafId = leafId ?? entries[entries.length - 1]?.id ?? null;
  const branchEntries = effectiveLeafId && entries.length > 0
    ? sliceActiveBranch([...entries], effectiveLeafId, entries.length)
    : [...entries];

  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const leafEntry = effectiveLeafId ? byId.get(effectiveLeafId) : entries[entries.length - 1];
  const branchSettings = resolveBranchSettingsFromChain(
    leafEntry ? sessionEntryToMetadata(leafEntry) : undefined,
    (node) => (node.parentId ? (() => {
      const parent = byId.get(node.parentId);
      return parent ? sessionEntryToMetadata(parent) : undefined;
    })() : undefined),
  );

  const errorCallIds = new Set<string>();
  for (const entry of branchEntries) {
    if (entry.type !== "message") continue;
    const msg = entry.message as AgentMessage;
    if (msg.role === "toolResult" && msg.isError && msg.toolCallId) {
      errorCallIds.add(msg.toolCallId);
    }
  }

  let originalGoal = "";
  let latestConclusion = "";
  let messageCount = 0;
  const completedItems: string[] = [];
  const keyFilePaths: string[] = [];
  const pendingTodos: string[] = [];
  const assistantTexts: string[] = [];

  for (const entry of branchEntries) {
    if (entry.type !== "message") continue;
    const rawMsg = entry.message as AgentMessage;
    if (rawMsg.role === "user") {
      messageCount += 1;
      const text = sanitizeShareText(extractTextFromContent(rawMsg.content)).text.trim();
      if (!originalGoal && text) {
        originalGoal = truncateClean(text, MAX_GOAL_CHARS);
      }
      for (const p of extractBacktickPaths(text)) {
        pushUnique(keyFilePaths, p, MAX_KEY_FILE_PATHS);
      }
      continue;
    }

    if (rawMsg.role === "bashExecution") {
      messageCount += 1;
      if (rawMsg.command && rawMsg.exitCode === 0) {
        const cmd = sanitizeShareText(rawMsg.command).text.trim();
        pushUnique(completedItems, `执行命令：${truncateClean(cmd, 72)}`, MAX_COMPLETED_ITEMS);
      }
      continue;
    }

    if (rawMsg.role === "assistant") {
      const assistant = normalizeToolCalls(rawMsg) as AssistantMessage;
      if (assistant.retryAttempt) continue;
      messageCount += 1;
      const text = sanitizeShareText(extractTextFromContent(assistant.content)).text.trim();
      if (text) {
        assistantTexts.push(text);
        for (const p of extractBacktickPaths(text)) {
          pushUnique(keyFilePaths, p, MAX_KEY_FILE_PATHS);
        }
        for (const done of extractMarkdownTasks(text, true)) {
          pushUnique(completedItems, done, MAX_COMPLETED_ITEMS);
        }
      }
      for (const block of Array.isArray(assistant.content) ? assistant.content : []) {
        if (!block || block.type !== "toolCall") continue;
        const tc = block as ToolCallContent;
        for (const p of extractFilePathsFromToolCall(tc)) {
          pushUnique(keyFilePaths, sanitizeShareText(p).text, MAX_KEY_FILE_PATHS);
        }
        if (!tc.toolCallId || !errorCallIds.has(tc.toolCallId)) {
          const actionSummary = summarizeToolAction(tc);
          if (actionSummary) {
            pushUnique(completedItems, sanitizeShareText(actionSummary).text, MAX_COMPLETED_ITEMS);
          }
        }
      }
    }
  }

  for (let i = assistantTexts.length - 1; i >= 0; i -= 1) {
    const text = assistantTexts[i];
    if (!latestConclusion && text) {
      latestConclusion = truncateClean(text, MAX_CONCLUSION_CHARS);
    }
    for (const todo of extractMarkdownTasks(text, false)) {
      pushUnique(pendingTodos, todo, MAX_PENDING_TODOS);
    }
    for (const todo of extractSectionBullets(text, /(?:待办|未完成|下一步|遗留|todo|pending|next|remaining)/i)) {
      pushUnique(pendingTodos, todo, MAX_PENDING_TODOS);
    }
    if (i >= assistantTexts.length - 2) {
      for (const done of extractSectionBullets(text, /(?:已完成|完成事项|改动|总结|completed|done|implemented)/i)) {
        pushUnique(completedItems, done, MAX_COMPLETED_ITEMS);
      }
    }
  }

  const resolvedTitle = options.sourceTitle?.trim()
    || (originalGoal ? truncateClean(originalGoal.split("\n")[0], 60) : sourceSessionId);

  return {
    sourceSessionId,
    sourceTitle: sanitizeShareText(resolvedTitle).text,
    cwd,
    originalGoal: originalGoal || "（原会话暂无明确用户目标记录）",
    completedItems,
    keyFilePaths,
    pendingTodos,
    latestConclusion: latestConclusion || "（原会话暂无助手最终结论）",
    ...(focus?.trim() ? { focus: focus.trim() } : {}),
    messageCount,
    model: options.model ?? branchSettings.model ?? null,
  };
}

export function formatThreadHandoffPrompt(summary: ThreadHandoffSummary, focusOverride?: string): string {
  const effectiveFocus = (focusOverride !== undefined ? focusOverride : summary.focus)?.trim();
  const lines: string[] = [
    `# 会话交接上下文（来源：${summary.sourceTitle}）`,
    `- 来源会话 ID：\`${summary.sourceSessionId}\``,
  ];
  if (summary.cwd) {
    lines.push(`- 工作目录：\`${summary.cwd}\``);
  }
  if (effectiveFocus) {
    lines.push("", "## 新聚焦方向", effectiveFocus);
  }
  lines.push("", "## 原始目标", summary.originalGoal);
  if (summary.completedItems.length > 0) {
    lines.push("", "## 已完成事项", ...summary.completedItems.map((item) => `- ${item}`));
  }
  if (summary.keyFilePaths.length > 0) {
    lines.push("", "## 关键文件路径", ...summary.keyFilePaths.map((p) => `- \`${p}\``));
  }
  if (summary.pendingTodos.length > 0) {
    lines.push("", "## 未完成待办", ...summary.pendingTodos.map((item) => `- [ ] ${item}`));
  }
  lines.push("", "## 最近结论", summary.latestConclusion);
  if (effectiveFocus) {
    lines.push("", "请基于以上交接上下文，围绕「新聚焦方向」继续推进。");
  } else {
    lines.push("", "请基于以上交接上下文继续推进未完成事项。");
  }
  return lines.join("\n");
}

export function buildThreadHandoffPackage(options: {
  sourceSessionId: string;
  sourceTitle?: string;
  cwd: string;
  entries: readonly SessionEntry[];
  leafId?: string | null;
  focus?: string;
  model?: { provider?: string; modelId?: string } | null;
  nowMs?: number;
}): ThreadHandoffPackage {
  const summary = extractThreadHandoffSummary(options);
  const handoffPrompt = formatThreadHandoffPrompt(summary, options.focus);
  const suggestedTitle = suggestHandoffTitle(summary.sourceTitle, options.focus);
  const metadata: ThreadHandoffMetadata = {
    version: 1,
    handoffFromSessionId: summary.sourceSessionId,
    handoffFromTitle: summary.sourceTitle,
    ...(summary.focus ? { focus: summary.focus } : {}),
    createdAt: new Date(options.nowMs ?? Date.now()).toISOString(),
  };
  return {
    summary,
    handoffPrompt,
    suggestedTitle,
    metadata,
  };
}
