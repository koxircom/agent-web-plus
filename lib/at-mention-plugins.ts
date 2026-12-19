export interface AtMentionItem {
  id: string;
  category: "plugin" | "workflow";
  categoryLabel: string;
  title: string;
  badge: string;
  subtitle: string;
  insertText: string;
  icon: string;
  keywords: readonly string[];
  priority: number;
}

export interface AtMentionMatch {
  start: number;
  query: string;
  cursor: number;
  selectionEnd: number;
}

interface AtMentionSkillCommand {
  name?: unknown;
  description?: unknown;
  source?: unknown;
}

const PLUGIN_CATEGORY = "🧩 插件与技能";
const WORKFLOW_CATEGORY = "🎯 目标与计划";

export const BASE_AT_MENTION_ITEMS: readonly AtMentionItem[] = [
  {
    id: "chrome-use", category: "plugin", categoryLabel: PLUGIN_CATEGORY, title: "chrome-use", badge: "推荐",
    subtitle: "Chrome 自动化浏览器 · 真实网页操作/数据抓取/验证", insertText: "@chrome-use ", icon: "🌐",
    keywords: ["chrome-use", "chrome", "browser", "浏览器", "网页", "抓取", "爬虫", "自动化"], priority: 100,
  },
  {
    id: "subagent", category: "plugin", categoryLabel: PLUGIN_CATEGORY, title: "subagent", badge: "并行",
    subtitle: "子代理协作 · 派发独立工作代理执行任务", insertText: "@subagent ", icon: "🤖",
    keywords: ["subagent", "agent", "子代理", "派发", "并行", "worker", "scout"], priority: 95,
  },
  {
    id: "web_search", category: "plugin", categoryLabel: PLUGIN_CATEGORY, title: "web_search", badge: "联网",
    subtitle: "联网深度搜索 · 多源检索与事实查证", insertText: "@web_search ", icon: "🔎",
    keywords: ["web_search", "web", "search", "联网", "搜索", "查资料", "检索"], priority: 90,
  },
  {
    id: "playwright", category: "plugin", categoryLabel: PLUGIN_CATEGORY, title: "playwright", badge: "测试",
    subtitle: "端到端自动化测试 · 网页回归与控制台核验", insertText: "@playwright ", icon: "🧪",
    keywords: ["playwright", "e2e", "test", "测试", "截图", "无头浏览器"], priority: 85,
  },
  {
    id: "systematic-debugging", category: "plugin", categoryLabel: PLUGIN_CATEGORY, title: "systematic-debugging", badge: "排错",
    subtitle: "系统化调试 · 根因定位与防猜测试验", insertText: "@systematic-debugging ", icon: "🐞",
    keywords: ["systematic-debugging", "debug", "排错", "根因", "定位", "bug"], priority: 80,
  },
  {
    id: "synology-docker-ops", category: "plugin", categoryLabel: PLUGIN_CATEGORY, title: "synology-docker-ops", badge: "NAS",
    subtitle: "群晖 10.0.0.2 NAS 容器与存储安全运维", insertText: "@synology-docker-ops ", icon: "🗄️",
    keywords: ["synology-docker-ops", "synology", "nas", "群晖", "docker", "容器"], priority: 75,
  },
  {
    id: "local-clash-proxy", category: "plugin", categoryLabel: PLUGIN_CATEGORY, title: "local-clash-proxy", badge: "网络",
    subtitle: "局域网双轨代理 · 本地/群晖 Clash 路由分流", insertText: "@local-clash-proxy ", icon: "⚡",
    keywords: ["local-clash-proxy", "clash", "proxy", "代理", "局域网"], priority: 70,
  },
  {
    id: "haier-codex-remote", category: "plugin", categoryLabel: PLUGIN_CATEGORY, title: "haier-codex-remote", badge: "服务器",
    subtitle: "海尔服务器共享 Codex 容器与环境直连", insertText: "@haier-codex-remote ", icon: "🖥️",
    keywords: ["haier-codex-remote", "haier", "海尔", "服务器", "远程", "codex"], priority: 65,
  },
  {
    id: "android-automate", category: "plugin", categoryLabel: PLUGIN_CATEGORY, title: "android-automate", badge: "移动端",
    subtitle: "Android 自动化 · Redmi K80 等多设备控制", insertText: "@android-automate ", icon: "📱",
    keywords: ["android-automate", "android", "手机", "k80", "miro", "安卓"], priority: 60,
  },
  {
    id: "llm-wiki", category: "plugin", categoryLabel: PLUGIN_CATEGORY, title: "llm-wiki", badge: "知识库",
    subtitle: "持久化 LLM Wiki 知识沉淀与双向链接回溯", insertText: "@llm-wiki ", icon: "📚",
    keywords: ["llm-wiki", "wiki", "知识库", "笔记", "知识", "沉淀"], priority: 55,
  },
  {
    id: "target-goal", category: "workflow", categoryLabel: WORKFLOW_CATEGORY, title: "目标 (Goal)", badge: "指令",
    subtitle: "明确当前任务的核心目标与最终交付标准", insertText: "@目标: ", icon: "🎯",
    keywords: ["目标", "goal", "target", "核心目标", "目的", "交付", "mb"], priority: 50,
  },
  {
    id: "workflow-plan", category: "workflow", categoryLabel: WORKFLOW_CATEGORY, title: "计划 (Plan)", badge: "指令",
    subtitle: "制定分步推演计划、执行路径与依赖关系", insertText: "@计划: ", icon: "📋",
    keywords: ["计划", "plan", "steps", "步骤", "执行计划", "阶段", "jh"], priority: 45,
  },
  {
    id: "workflow-todo", category: "workflow", categoryLabel: WORKFLOW_CATEGORY, title: "待办清单 (Todo)", badge: "指令",
    subtitle: "列出当前任务必须逐项完成的 Checklist", insertText: "@待办: ", icon: "☑️",
    keywords: ["待办", "todo", "list", "清单", "任务", "checklist", "db"], priority: 40,
  },
  {
    id: "workflow-constraint", category: "workflow", categoryLabel: WORKFLOW_CATEGORY, title: "约束与红线 (Constraint)", badge: "指令",
    subtitle: "强调核心不变量、禁止事项与安全边界", insertText: "@约束: ", icon: "⚠️",
    keywords: ["约束", "constraint", "禁止", "铁律", "边界", "安全", "ys"], priority: 35,
  },
  {
    id: "workflow-idea", category: "workflow", categoryLabel: WORKFLOW_CATEGORY, title: "技术思路 (Idea)", badge: "指令",
    subtitle: "架构设想、技术选型与备选方案分析", insertText: "@思路: ", icon: "💡",
    keywords: ["思路", "idea", "方案", "架构", "设计", "推演", "sl"], priority: 30,
  },
  {
    id: "workflow-acceptance", category: "workflow", categoryLabel: WORKFLOW_CATEGORY, title: "验收标准 (Acceptance)", badge: "指令",
    subtitle: "设定自动化测试、视觉核验与零用户复测要求", insertText: "@验收: ", icon: "✅",
    keywords: ["验收", "acceptance", "验证", "测试", "证据", "标准", "ys"], priority: 25,
  },
];

const BASE_IDS = new Set(BASE_AT_MENTION_ITEMS.map((item) => item.id));

/** Dynamic Pi skills remain ordinary prompt text completions. */
export function buildAtMentionSkillItems(commands: readonly unknown[]): AtMentionItem[] {
  const items: AtMentionItem[] = [];
  const seen = new Set(BASE_IDS);
  for (const rawCommand of commands) {
    if (!rawCommand || typeof rawCommand !== "object" || Array.isArray(rawCommand)) continue;
    const command = rawCommand as AtMentionSkillCommand;
    if (command.source !== "skill" || typeof command.name !== "string" || !command.name) continue;
    const id = command.name.replace(/^skill:/, "");
    if (!id || seen.has(id)) continue;
    seen.add(id);
    items.push({
      id,
      category: "plugin",
      categoryLabel: PLUGIN_CATEGORY,
      title: id,
      badge: "技能",
      subtitle: typeof command.description === "string" && command.description
        ? command.description
        : `系统技能 ${id}`,
      insertText: `@${id} `,
      icon: "⚡",
      keywords: [id, "skill", "技能"],
      priority: 20,
    });
  }
  return items;
}

export function filterAtMentionItems(query: string, extraItems: readonly AtMentionItem[] = []): AtMentionItem[] {
  const normalized = (query || "").trim().toLowerCase();
  const all = [...BASE_AT_MENTION_ITEMS, ...extraItems];
  if (!normalized) return all.sort((a, b) => b.priority - a.priority);

  const scored: { item: AtMentionItem; score: number }[] = [];
  for (const item of all) {
    const id = item.id.toLowerCase();
    const title = item.title.toLowerCase();
    const subtitle = item.subtitle.toLowerCase();
    const keywords = item.keywords;
    let score = 0;
    if (id === normalized || title === normalized) score += 100;
    else if (id.startsWith(normalized) || title.startsWith(normalized)) score += 80;
    else if (keywords.some((keyword) => keyword.toLowerCase() === normalized)) score += 75;
    else if (keywords.some((keyword) => keyword.toLowerCase().startsWith(normalized))) score += 60;
    else if (id.includes(normalized) || title.includes(normalized)) score += 50;
    else if (subtitle.includes(normalized)) score += 30;
    else if (keywords.some((keyword) => keyword.toLowerCase().includes(normalized))) score += 20;
    if (score > 0) scored.push({ item, score: score + item.priority * 0.1 });
  }
  return scored.sort((a, b) => b.score - a.score).map(({ item }) => item);
}

export function extractAtMentionMatch(
  text: string,
  selectionStart: number | null | undefined,
  selectionEnd: number | null | undefined = selectionStart,
): AtMentionMatch | null {
  const cursor = Math.max(0, Math.min(text.length, selectionStart ?? text.length));
  if (!text.includes("@")) return null;
  const textBefore = text.slice(0, cursor);
  const match = /(?:^|\s)@([^\s]*)$/.exec(textBefore);
  if (!match) return null;
  const query = match[1] || "";
  const end = Math.max(cursor, Math.min(text.length, selectionEnd ?? cursor));
  return { start: textBefore.length - query.length - 1, query, cursor, selectionEnd: end };
}

export function replaceAtMentionText(
  text: string,
  match: AtMentionMatch,
  insertText: string,
): { value: string; cursor: number } {
  const end = Math.max(match.cursor, Math.min(text.length, match.selectionEnd));
  const value = text.slice(0, match.start) + insertText + text.slice(end);
  const cursor = match.start + insertText.length;
  return { value, cursor };
}
