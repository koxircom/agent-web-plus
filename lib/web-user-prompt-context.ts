import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { EffectiveUserPermissions } from "./web-permissions";
import type { ResolvedWebUser } from "./web-users";

const DEFAULT_MAX_KNOWLEDGE_CHARS = 4800;
const MAX_SINGLE_FILE_CHARS = 1800;

export function resolveKnowledgeScopesDir(agentDir?: string): string {
  const configured = process.env.PI_WEB_KNOWLEDGE_DIR?.trim();
  if (configured) return path.resolve(configured);
  const baseAgentDir = agentDir?.trim() || process.env.PI_CODING_AGENT_DIR?.trim() || path.join(homedir(), ".pi", "agent");
  return path.join(baseAgentDir, "knowledge-scopes");
}

export function sanitizePersonalScopeKey(username: string): string {
  const cleaned = username.trim().toLowerCase().replace(/[^a-z0-9._@-]/g, "_");
  if (!cleaned || cleaned === "." || cleaned === ".." || cleaned.includes("..")) {
    return "_invalid";
  }
  return cleaned;
}

function readMarkdownFilesSorted(dirPath: string): Array<{ name: string; content: string }> {
  if (!existsSync(dirPath)) return [];
  let entries: string[];
  try {
    entries = readdirSync(dirPath)
      .filter((name) => name.endsWith(".md") && !name.startsWith("."))
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
  const out: Array<{ name: string; content: string }> = [];
  for (const name of entries) {
    const fullPath = path.join(dirPath, name);
    try {
      const st = statSync(fullPath);
      if (!st.isFile() || st.size > 256 * 1024) continue;
      const text = readFileSync(fullPath, "utf8").trim();
      if (text) out.push({ name, content: text });
    } catch {
      // Skip unreadable file rather than breaking session startup.
    }
  }
  return out;
}

function resolveScopeDirectory(rootDir: string, scopeId: string, username: string): string | null {
  switch (scopeId) {
    case "public":
      return path.join(rootDir, "public");
    case "dept:sales":
      return path.join(rootDir, "dept", "sales");
    case "dept:purchase":
      return path.join(rootDir, "dept", "purchase");
    case "dept:production":
      return path.join(rootDir, "dept", "production");
    case "dept:finance":
      return path.join(rootDir, "dept", "finance");
    case "personal": {
      const personalRoot = path.resolve(rootDir, "personal");
      const userDir = path.resolve(personalRoot, sanitizePersonalScopeKey(username));
      if (!userDir.startsWith(`${personalRoot}${path.sep}`)) return null;
      return userDir;
    }
    case "admin":
      return path.join(rootDir, "admin");
    default:
      return null;
  }
}

function stripFrontmatterHeader(content: string): string {
  if (!content.startsWith("---")) return content;
  const end = content.indexOf("\n---", 3);
  if (end === -1) return content;
  return content.slice(end + 4).trim();
}

export function buildUserSessionPromptAppendix(
  user: ResolvedWebUser,
  effective: EffectiveUserPermissions,
  options?: { agentDir?: string; maxKnowledgeChars?: number },
): string {
  const maxKnowledgeChars = options?.maxKnowledgeChars ?? DEFAULT_MAX_KNOWLEDGE_CHARS;
  const sections: string[] = [];

  const identityLines: string[] = [
    `- 登录账号：${user.username}（显示名：${user.displayName}，系统角色：${user.role === "admin" ? "管理员" : "普通成员"}）`,
  ];
  if (user.department) {
    identityLines.push(`- 所属部门/岗位：${user.department}`);
  }
  if (effective.groupNames.length > 0) {
    identityLines.push(`- 授权权限组：${effective.groupNames.join("、")}`);
  }
  if (user.odooBinding) {
    const deptPart = user.odooBinding.department ? `，部门 ${user.odooBinding.department}` : "";
    const dbPart = user.odooBinding.db ? `，账套 ${user.odooBinding.db}` : "";
    identityLines.push(
      `- 绑定 Odoo 账号：${user.odooBinding.login}（UID #${user.odooBinding.uid}，${user.odooBinding.partnerName}${deptPart}${dbPart}）`,
    );
  } else if (user.externalAccount) {
    identityLines.push(`- 关联外部账号：${user.externalAccount}`);
  }

  if (user.role === "member") {
    identityLines.push(
      "- 权限红线：仅按当前登录用户本人及已授权范围工作；禁止使用或冒用管理员/他人身份、跨权限组目录或未授权技能。",
    );
    if (!effective.permissions.allowWriteTools) {
      identityLines.push("- 工具模式：当前账号为只读工具模式，仅限只读查询与业务分析，不执行终端或代码文件写入。");
    }
  }

  sections.push(`## 当前登录账号与业务边界\n${identityLines.join("\n")}`);

  if (user.personalPromptRules?.trim()) {
    sections.push(`## 个人固定规则与工作偏好\n${user.personalPromptRules.trim()}`);
  }

  const kbRoot = resolveKnowledgeScopesDir(options?.agentDir);
  if (existsSync(kbRoot) && effective.knowledgeScopes.length > 0) {
    const scopeChunks: string[] = [];
    let remaining = maxKnowledgeChars;

    for (const scopeId of effective.knowledgeScopes) {
      if (remaining <= 0) break;
      if (scopeId === "admin" && user.role !== "admin") continue;
      const scopeDir = resolveScopeDirectory(kbRoot, scopeId, user.username);
      if (!scopeDir) continue;
      const files = readMarkdownFilesSorted(scopeDir);
      if (files.length === 0) continue;

      if (scopeId === "admin") {
        const indexList = files.slice(0, 25).map((f) => `- admin/${f.name}`).join("\n");
        const block = `### [admin] 历史资料索引（仅管理员，按需查阅，不代表实时系统权限）\n${indexList}`;
        if (block.length <= remaining) {
          scopeChunks.push(block);
          remaining -= block.length;
        }
        continue;
      }

      for (const file of files) {
        if (remaining < 120) break;
        const body = stripFrontmatterHeader(file.content);
        const cap = Math.min(MAX_SINGLE_FILE_CHARS, remaining - 64);
        const snippet = body.length > cap ? `${body.slice(0, cap)}\n...(已截断)` : body;
        const block = `### [${scopeId}] ${file.name}\n${snippet}`;
        scopeChunks.push(block);
        remaining -= block.length;
      }
    }

    if (scopeChunks.length > 0) {
      sections.push(`## 已授权知识范围（${effective.knowledgeScopes.join(", ")}）\n${scopeChunks.join("\n\n")}`);
    }
  }

  return sections.join("\n\n");
}
