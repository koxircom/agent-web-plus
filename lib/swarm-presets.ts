import type { CreateSwarmWorkerInput, SwarmIsolationMode } from "./swarm-types.ts";

/**
 * Built-in Swarm role presets & reusable Chain pipeline templates.
 * Pure isomorphic module (zero Node.js / FS imports) so both client UI and
 * server orchestration can share exact definitions.
 */

export interface SwarmRolePreset {
  id: string;
  name: string;
  label: string;
  role: string;
  description: string;
  isolation: SwarmIsolationMode;
  readOnly: boolean;
  systemPrompt: string;
  tools?: string[];
  model?: string;
  source: "builtin" | "subagent";
  profile?: string;
}

export interface SwarmChainStep {
  id: string;
  name: string;
  rolePreset: string;
  role: string;
  taskTemplate: string;
  needs?: string[];
  isolation?: SwarmIsolationMode;
  onUpstreamFailure?: "skip" | "continue";
  gateCommand?: string;
  gateExpect?: string;
  profile?: string;
}

export interface SwarmChainTemplate {
  id: string;
  name: string;
  label: string;
  description: string;
  source: "builtin" | "disk";
  steps: SwarmChainStep[];
}

export const SWARM_BUILTIN_ROLE_PRESETS: readonly SwarmRolePreset[] = [
  {
    id: "scout",
    name: "scout",
    label: "侦察员 (scout · 只读)",
    role: "只读代码侦察",
    description: "只读探索目录结构、关键文件与符号依赖，快速输出事实摘要",
    isolation: "shared",
    readOnly: true,
    tools: ["read", "grep", "find", "ls"],
    systemPrompt:
      "你是 Swarm 只读侦察角色（scout）。仅执行只读文件、符号与配置侦察，不得改动工作区文件；输出必须包含核实过的文件路径、行号/符号与客观事实摘要。",
    source: "builtin",
  },
  {
    id: "researcher",
    name: "researcher",
    label: "调研员 (researcher · 只读)",
    role: "方案与文档调研",
    description: "分析架构方案、接口契约、文档与风险边界，给出可执行建议",
    isolation: "shared",
    readOnly: true,
    tools: ["read", "grep", "find", "ls"],
    systemPrompt:
      "你是 Swarm 方案调研角色（researcher）。负责梳理架构文档、类型契约与依赖边界并评估可行性，不得直接改代码；输出须包含明确结论、依据与待拍板选项。",
    source: "builtin",
  },
  {
    id: "worker",
    name: "worker",
    label: "实现者 (worker · 隔离写)",
    role: "独立编码实现",
    description: "在隔离工作区独立编写代码与单元测试并完成自检",
    isolation: "worktree",
    readOnly: false,
    systemPrompt:
      "你是 Swarm 独立实现角色（worker）。请在指定隔离工作区内完成编码实现与单元测试，严禁越界修改无关模块，结束前给出变更清单与自检结果。",
    source: "builtin",
  },
  {
    id: "verifier",
    name: "verifier",
    label: "验收者 (verifier · 对抗核查)",
    role: "独立对抗验收",
    description: "独立复核上游改动、执行校验命令并输出带证据的验收结论",
    isolation: "shared",
    readOnly: true,
    tools: ["read", "grep", "find", "ls", "bash"],
    systemPrompt:
      "你是 Swarm 独立对抗验收角色（verifier）。请从严核查上游改动、边界条件与真实测试命令输出，禁止未核实即放行；须列出实测命令、结果与遗留风险。",
    source: "builtin",
  },
];

export const SWARM_BUILTIN_CHAINS: readonly SwarmChainTemplate[] = [
  {
    id: "feature",
    name: "feature",
    label: "功能开发流水线 (feature)",
    description: "scout 侦察上下文 → worker 隔离实现 → verifier 独立验收",
    source: "builtin",
    steps: [
      {
        id: "scout",
        name: "scout",
        rolePreset: "scout",
        role: "只读代码侦察",
        taskTemplate: "围绕目标「{goal}」只读侦察相关文件、类型契约与调用链，输出精确上下文摘要。",
        isolation: "shared",
      },
      {
        id: "worker",
        name: "worker",
        rolePreset: "worker",
        role: "独立编码实现",
        taskTemplate: "基于侦察摘要完成目标「{goal}」的代码实现与对应单元测试，确保类型与单测通过。",
        needs: ["scout"],
        isolation: "worktree",
        onUpstreamFailure: "skip",
      },
      {
        id: "verifier",
        name: "verifier",
        rolePreset: "verifier",
        role: "独立对抗验收",
        taskTemplate: "独立核查目标「{goal}」的改动与测试覆盖，执行关键验证并输出带证据的验收报告。",
        needs: ["worker"],
        isolation: "shared",
        onUpstreamFailure: "skip",
      },
    ],
  },
  {
    id: "audit",
    name: "audit",
    label: "多维并行审计 (audit)",
    description: "correctness / tests / security 三路只读并行侦察 → summarizer 汇总",
    source: "builtin",
    steps: [
      {
        id: "correctness",
        name: "correctness",
        rolePreset: "scout",
        role: "正确性侦察",
        taskTemplate: "围绕「{goal}」只读审查核心逻辑正确性、状态迁移与边界错误处理。",
        isolation: "shared",
      },
      {
        id: "tests",
        name: "tests",
        rolePreset: "verifier",
        role: "测试覆盖核查",
        taskTemplate: "围绕「{goal}」核查现有测试覆盖缺口、断言真实性与回归风险。",
        isolation: "shared",
      },
      {
        id: "security",
        name: "security",
        rolePreset: "scout",
        role: "安全边界审查",
        taskTemplate: "围绕「{goal}」审查权限校验、输入边界、路径安全与敏感信息脱敏。",
        isolation: "shared",
      },
      {
        id: "summarizer",
        name: "summarizer",
        rolePreset: "researcher",
        role: "审计汇总者",
        taskTemplate: "综合 correctness、tests、security 三路审计结果，汇总「{goal}」的风险分级与修复优先级。",
        needs: ["correctness", "tests", "security"],
        isolation: "shared",
        onUpstreamFailure: "continue",
      },
    ],
  },
  {
    id: "parallel-fix",
    name: "parallel-fix",
    label: "双路并行修复与验收 (parallel-fix)",
    description: "worker-1 与 worker-2 并行隔离修复 → verifier 汇总验收",
    source: "builtin",
    steps: [
      {
        id: "worker-1",
        name: "worker-1",
        rolePreset: "worker",
        role: "并行修复者 1",
        taskTemplate: "并行处理目标「{goal}」的主路径修复与测试补齐（分片 1）。",
        isolation: "worktree",
      },
      {
        id: "worker-2",
        name: "worker-2",
        rolePreset: "worker",
        role: "并行修复者 2",
        taskTemplate: "并行处理目标「{goal}」的边界保护与辅助模块修复（分片 2）。",
        isolation: "worktree",
      },
      {
        id: "verifier",
        name: "verifier",
        rolePreset: "verifier",
        role: "汇总验收者",
        taskTemplate: "汇总验收 worker-1 与 worker-2 对「{goal}」的修改与测试证据，确认可合并性。",
        needs: ["worker-1", "worker-2"],
        isolation: "shared",
        onUpstreamFailure: "continue",
      },
    ],
  },
];

export function getBuiltinRolePreset(idOrName?: string): SwarmRolePreset | undefined {
  if (!idOrName || typeof idOrName !== "string") return undefined;
  const key = idOrName.trim().toLowerCase();
  return SWARM_BUILTIN_ROLE_PRESETS.find(
    (p) => p.id.toLowerCase() === key || p.name.toLowerCase() === key,
  );
}

export function getBuiltinChainTemplate(idOrName?: string): SwarmChainTemplate | undefined {
  if (!idOrName || typeof idOrName !== "string") return undefined;
  const key = idOrName.trim().toLowerCase();
  return SWARM_BUILTIN_CHAINS.find(
    (c) => c.id.toLowerCase() === key || c.name.toLowerCase() === key,
  );
}

export function renderChainTaskTemplate(template: string, goal: string): string {
  const cleanGoal = goal.trim() || "多代理协作任务";
  if (template.includes("{goal}")) {
    return template.replaceAll("{goal}", cleanGoal);
  }
  return `${cleanGoal}\n（职责说明：${template}）`;
}

export function buildChainWorkersForGoal(
  chain: SwarmChainTemplate | string,
  goal: string,
  options: {
    isolation?: SwarmIsolationMode;
    gateCommand?: string;
    gateExpect?: string;
  } = {},
): CreateSwarmWorkerInput[] {
  const resolved = typeof chain === "string" ? getBuiltinChainTemplate(chain) : chain;
  if (!resolved) {
    throw new Error(`未找到指定的 Swarm 流水线模板：${String(chain)}`);
  }

  return resolved.steps.map((step) => {
    const preset = getBuiltinRolePreset(step.rolePreset);
    const isolation: SwarmIsolationMode =
      step.isolation
      ?? preset?.isolation
      ?? (options.isolation === "shared" ? "shared" : "worktree");
    const applyGate = !preset?.readOnly && Boolean(options.gateCommand);

    return {
      id: step.id,
      name: step.name,
      role: step.role || preset?.role || step.name,
      rolePreset: step.rolePreset,
      ...(step.profile ? { profile: step.profile } : preset?.profile ? { profile: preset.profile } : {}),
      task: renderChainTaskTemplate(step.taskTemplate, goal),
      ...(step.needs && step.needs.length > 0 ? { needs: [...step.needs] } : {}),
      ...(step.onUpstreamFailure ? { onUpstreamFailure: step.onUpstreamFailure } : {}),
      isolation,
      ...(step.gateCommand
        ? { gateCommand: step.gateCommand }
        : applyGate && options.gateCommand
          ? { gateCommand: options.gateCommand }
          : {}),
      ...(step.gateExpect
        ? { gateExpect: step.gateExpect }
        : applyGate && options.gateExpect
          ? { gateExpect: options.gateExpect }
          : {}),
    };
  });
}

function stripWrappingQuotes(value: string): string {
  const t = value.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1);
  }
  return t;
}

function normalizeChainSteps(rawSteps: unknown): SwarmChainStep[] {
  if (!Array.isArray(rawSteps)) return [];
  const steps: SwarmChainStep[] = [];
  for (let i = 0; i < rawSteps.length; i += 1) {
    const item = rawSteps[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const rawName = typeof obj.name === "string" && obj.name.trim()
      ? obj.name.trim()
      : typeof obj.id === "string" && obj.id.trim()
        ? obj.id.trim()
        : `step-${i + 1}`;
    const id = (typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : rawName)
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || `step-${i + 1}`;
    const rolePreset = typeof obj.rolePreset === "string" && obj.rolePreset.trim()
      ? obj.rolePreset.trim()
      : typeof obj.preset === "string" && obj.preset.trim()
        ? obj.preset.trim()
        : typeof obj.profile === "string" && obj.profile.trim()
          ? obj.profile.trim()
          : "worker";
    const presetMeta = getBuiltinRolePreset(rolePreset);
    const role = typeof obj.role === "string" && obj.role.trim()
      ? obj.role.trim()
      : presetMeta?.role ?? rolePreset;
    const taskTemplate = typeof obj.taskTemplate === "string" && obj.taskTemplate.trim()
      ? obj.taskTemplate.trim()
      : typeof obj.task === "string" && obj.task.trim()
        ? obj.task.trim()
        : "{goal}";
    const needs = Array.isArray(obj.needs)
      ? obj.needs.map((n) => String(n).trim()).filter(Boolean)
      : undefined;
    const isolation = obj.isolation === "shared" || obj.isolation === "worktree"
      ? obj.isolation
      : presetMeta?.isolation;
    const onUpstreamFailure = obj.onUpstreamFailure === "continue" || obj.onUpstreamFailure === "skip"
      ? obj.onUpstreamFailure
      : undefined;

    steps.push({
      id,
      name: rawName,
      rolePreset,
      role,
      taskTemplate,
      ...(needs && needs.length > 0 ? { needs } : {}),
      ...(isolation ? { isolation } : {}),
      ...(onUpstreamFailure ? { onUpstreamFailure } : {}),
      ...(typeof obj.gateCommand === "string" && obj.gateCommand.trim()
        ? { gateCommand: obj.gateCommand.trim() }
        : {}),
      ...(typeof obj.gateExpect === "string" && obj.gateExpect.trim()
        ? { gateExpect: obj.gateExpect.trim() }
        : {}),
      ...(typeof obj.profile === "string" && obj.profile.trim()
        ? { profile: obj.profile.trim() }
        : {}),
    });
  }
  return steps;
}

export function parseChainJsonTemplate(fallbackId: string, rawContent: string): SwarmChainTemplate | null {
  try {
    const parsed = JSON.parse(rawContent) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const steps = normalizeChainSteps(parsed.steps ?? parsed.workers);
    if (steps.length === 0) return null;
    const id = (typeof parsed.id === "string" && parsed.id.trim() ? parsed.id.trim() : fallbackId)
      .toLowerCase()
      .replace(/\.chain\.json$/i, "");
    const name = typeof parsed.name === "string" && parsed.name.trim() ? parsed.name.trim() : id;
    const label = typeof parsed.label === "string" && parsed.label.trim() ? parsed.label.trim() : name;
    const description = typeof parsed.description === "string" && parsed.description.trim()
      ? parsed.description.trim()
      : `自定义流水线（${steps.length} 步）`;
    return { id, name, label, description, source: "disk", steps };
  } catch {
    return null;
  }
}

export function parseChainMarkdownTemplate(fallbackId: string, rawContent: string): SwarmChainTemplate | null {
  if (typeof rawContent !== "string" || !rawContent.trim()) return null;
  const cleanId = fallbackId.trim().toLowerCase().replace(/\.chain\.md$/i, "");
  let name = cleanId;
  let label = "";
  let description = "";
  let body = rawContent;

  const fmMatch = /^(?:\uFEFF)?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(rawContent);
  if (fmMatch) {
    const fm = fmMatch[1];
    body = rawContent.slice(fmMatch[0].length);
    for (const line of fm.split(/\r?\n/)) {
      const m = /^([A-Za-z0-9_-]+)\s*:\s*(.+)$/.exec(line.trim());
      if (!m) continue;
      const k = m[1].toLowerCase();
      const v = stripWrappingQuotes(m[2]);
      if (k === "id" || k === "name") name = v || name;
      else if (k === "label") label = v;
      else if (k === "description") description = v;
    }
  }

  const jsonBlock = /```json\s*\r?\n([\s\S]*?)\r?\n```/i.exec(body);
  if (jsonBlock) {
    const parsedFromJson = parseChainJsonTemplate(cleanId, jsonBlock[1]);
    if (parsedFromJson) {
      return {
        ...parsedFromJson,
        id: cleanId,
        name: name || parsedFromJson.name,
        label: label || parsedFromJson.label,
        description: description || parsedFromJson.description,
      };
    }
  }

  const steps: SwarmChainStep[] = [];
  for (const line of body.split(/\r?\n/)) {
    const m = /^\s*(?:[-*]|\d+\.)\s+([A-Za-z0-9_.-]+)(?:\s*\(([^)]*)\))?(?:\s*\[([^\]]*)\])?\s*:\s*(.+)$/.exec(line);
    if (!m) continue;
    const stepName = m[1].trim();
    const parenParts = (m[2] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    let rolePreset = "worker";
    let isolation: SwarmIsolationMode | undefined;
    for (const part of parenParts) {
      if (part === "shared" || part === "worktree") {
        isolation = part;
      } else {
        rolePreset = part;
      }
    }
    const needs: string[] = [];
    for (const tag of (m[3] ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
      const needsMatch = /^needs\s*:\s*(.+)$/i.exec(tag);
      if (needsMatch) {
        for (const dep of needsMatch[1].split(/[|+\s]+/).map((s) => s.trim()).filter(Boolean)) {
          needs.push(dep);
        }
      }
    }
    const presetMeta = getBuiltinRolePreset(rolePreset);
    steps.push({
      id: stepName.toLowerCase().replace(/[^a-z0-9_-]+/g, "-"),
      name: stepName,
      rolePreset,
      role: presetMeta?.role ?? rolePreset,
      taskTemplate: m[4].trim(),
      ...(needs.length > 0 ? { needs } : {}),
      isolation: isolation ?? presetMeta?.isolation ?? "worktree",
    });
  }

  if (steps.length === 0) return null;
  return {
    id: cleanId,
    name,
    label: label || name,
    description: description || `自定义 Markdown 流水线（${steps.length} 步）`,
    source: "disk",
    steps,
  };
}
