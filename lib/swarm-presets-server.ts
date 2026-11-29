import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { listSubagentProfiles, type SubagentProfile } from "./subagents.ts";
import {
  SWARM_BUILTIN_CHAINS,
  SWARM_BUILTIN_ROLE_PRESETS,
  parseChainJsonTemplate,
  parseChainMarkdownTemplate,
  type SwarmChainTemplate,
  type SwarmRolePreset,
} from "./swarm-presets.ts";
import type { SwarmIsolationMode } from "./swarm-types.ts";

const READ_ONLY_TOOL_NAMES = new Set(["read", "grep", "find", "ls"]);

function isProfileReadOnly(profile: SubagentProfile): boolean {
  const tools = profile.tools.map((t) => t.trim().toLowerCase()).filter(Boolean);
  if (tools.length === 0) return true;
  return tools.every((t) => READ_ONLY_TOOL_NAMES.has(t));
}

function subagentProfileToRolePreset(profile: SubagentProfile): SwarmRolePreset {
  const readOnly = isProfileReadOnly(profile);
  const isolation: SwarmIsolationMode =
    profile.isolation === "worktree" ? "worktree" : readOnly ? "shared" : "worktree";
  const scopeLabel = profile.scope === "builtin"
    ? "内置子代理"
    : profile.scope === "global"
      ? "全局角色"
      : "项目角色";
  const title = profile.displayName?.trim() || profile.name;
  return {
    id: profile.name,
    name: profile.name,
    label: `${title} (${scopeLabel})`,
    role: title,
    description: profile.description?.trim() || `${title} 自定义子代理角色`,
    isolation,
    readOnly,
    systemPrompt: profile.systemPrompt,
    tools: [...profile.tools],
    ...(profile.model ? { model: profile.model } : {}),
    source: "subagent",
    profile: profile.name,
  };
}

/**
 * Discovers all available Swarm role presets:
 * merges the 4 built-in Swarm presets with enabled Markdown roles from
 * `lib/subagents.ts` (`~/.pi/agent/agents` and `<cwd>/.pi/agents`).
 */
export function listSwarmRolePresets(cwd?: string | null): SwarmRolePreset[] {
  const baseCwd = cwd?.trim() || process.cwd();
  const byId = new Map<string, SwarmRolePreset>();

  for (const builtin of SWARM_BUILTIN_ROLE_PRESETS) {
    byId.set(builtin.id.toLowerCase(), { ...builtin, ...(builtin.tools ? { tools: [...builtin.tools] } : {}) });
  }

  try {
    const profiles = listSubagentProfiles(baseCwd).filter((p) => p.enabled);
    for (const profile of profiles) {
      const key = profile.name.toLowerCase();
      if (byId.has(key)) {
        const existing = byId.get(key)!;
        byId.set(key, {
          ...existing,
          systemPrompt: profile.systemPrompt || existing.systemPrompt,
          tools: profile.tools.length > 0 ? [...profile.tools] : existing.tools,
          ...(profile.model ? { model: profile.model } : {}),
          profile: profile.name,
        });
      } else {
        byId.set(key, subagentProfileToRolePreset(profile));
      }
    }
  } catch {
    // Subagent profile discovery failure must never break Swarm presets.
  }

  return [...byId.values()];
}

async function readChainDirectory(dir: string): Promise<SwarmChainTemplate[]> {
  if (!existsSync(dir)) return [];
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const loaded: SwarmChainTemplate[] = [];

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const fileName = entry.name;
    const fullPath = path.join(dir, fileName);
    if (fileName.endsWith(".chain.json")) {
      const raw = await readFile(fullPath, "utf8").catch(() => "");
      const tpl = parseChainJsonTemplate(fileName.slice(0, -".chain.json".length), raw);
      if (tpl) loaded.push(tpl);
    } else if (fileName.endsWith(".chain.md")) {
      const raw = await readFile(fullPath, "utf8").catch(() => "");
      const tpl = parseChainMarkdownTemplate(fileName.slice(0, -".chain.md".length), raw);
      if (tpl) loaded.push(tpl);
    }
  }

  return loaded;
}

/**
 * Lists built-in Swarm Chains plus optional disk templates from
 * `<agentDir>/chains/*.chain.{md,json}` and `<cwd>/.pi/chains/*.chain.{md,json}`.
 */
export async function listSwarmChainTemplates(cwd?: string | null): Promise<SwarmChainTemplate[]> {
  const byId = new Map<string, SwarmChainTemplate>();
  for (const builtin of SWARM_BUILTIN_CHAINS) {
    byId.set(builtin.id.toLowerCase(), {
      ...builtin,
      steps: builtin.steps.map((s) => ({ ...s, ...(s.needs ? { needs: [...s.needs] } : {}) })),
    });
  }

  const dirs: string[] = [];
  try {
    dirs.push(path.join(getAgentDir(), "chains"));
  } catch {}
  if (cwd?.trim()) {
    dirs.push(path.join(path.resolve(cwd.trim()), ".pi", "chains"));
  }

  for (const dir of dirs) {
    const templates = await readChainDirectory(dir);
    for (const tpl of templates) {
      byId.set(tpl.id.toLowerCase(), tpl);
    }
  }

  return [...byId.values()];
}
