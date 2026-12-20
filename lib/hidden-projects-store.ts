import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { writePrivateFileAtomicSync } from "./atomic-file";
import { sameProject, type HiddenProject } from "./hidden-projects";
import mutex from "./agent-state-mutex.cjs";

const { withAgentStateLock } = mutex as { withAgentStateLock<T>(dir: string, fn: () => T, options?: { timeoutMs?: number }): Promise<T> };
const fileName = "hidden-projects-v1.json";

function valid(item: unknown): item is HiddenProject {
  if (!item || typeof item !== "object" || Array.isArray(item)) return false;
  const value = item as Record<string, unknown>;
  return Object.keys(value).every(key => ["engine", "connectionId", "key", "root"].includes(key))
    && (value.engine === "pi" || value.engine === "codex")
    && (value.engine === "pi" ? value.connectionId === null : typeof value.connectionId === "string" && value.connectionId.length > 0 && value.connectionId.length <= 256)
    && typeof value.key === "string" && value.key.length > 0 && value.key.length <= 4096
    && typeof value.root === "string" && value.root.length > 0 && value.root.length <= 4096
    && !/[\u0000-\u001f]/.test(value.key + value.root);
}

export function readHiddenProjects(agentDir = getAgentDir()): HiddenProject[] {
  const file = join(agentDir, fileName);
  if (!existsSync(file)) return [];
  const value: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value) || (value as {version?: unknown}).version !== 1 || !Array.isArray((value as {projects?: unknown}).projects)) throw new Error("隐藏项目配置无效");
  const projects = (value as {projects: unknown[]}).projects;
  if (projects.length > 10000 || !projects.every(valid)) throw new Error("隐藏项目配置无效");
  if (projects.some((entry, index) => projects.findIndex(other => sameProject(entry as HiddenProject, other as HiddenProject)) !== index)) throw new Error("隐藏项目配置重复");
  return projects as HiddenProject[];
}

export async function setHiddenProject(item: unknown, hidden: unknown, agentDir = getAgentDir()): Promise<HiddenProject[]> {
  if (!valid(item) || typeof hidden !== "boolean") throw new TypeError("隐藏项目参数无效");
  return withAgentStateLock(agentDir, () => {
    const current = readHiddenProjects(agentDir);
    const next = current.filter(entry => !sameProject(entry, item));
    if (hidden) next.push(item);
    if (next.length > 10000) throw new TypeError("隐藏项目数量超限");
    if (JSON.stringify(current) !== JSON.stringify(next)) {
      mkdirSync(agentDir, { recursive: true });
      writePrivateFileAtomicSync(join(agentDir, fileName), JSON.stringify({version: 1, projects: next}, null, 2));
    }
    return next;
  }, {timeoutMs: 5000});
}
