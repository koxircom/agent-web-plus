import { getAgentDir, type InlineExtension } from "@earendil-works/pi-coding-agent";
import {
  clearToolSafetyPolicyCacheForTests,
  DEFAULT_TOOL_SAFETY_MODE,
  evaluateToolCallSafety as evaluateToolCallSafetyCore,
  getToolSafetyModeSync,
  getToolSafetyPolicyPath as getToolSafetyPolicyPathCore,
  invalidateToolSafetyPolicyCache as invalidateToolSafetyPolicyCacheCore,
  isReadOnlyShellCommand as isReadOnlyShellCommandCore,
  isToolSafetyMode as isToolSafetyModeCore,
  NO_UI_CONFIRM_BLOCK_REASON,
  READ_ONLY_BLOCK_REASON,
  READ_ONLY_TOOLS,
  readToolSafetyPolicySync as readToolSafetyPolicySyncCore,
  setToolSafetyModeSync,
  TOOL_SAFETY_APPROVAL_OPTIONS,
  TOOL_SAFETY_BACKEND_CAPABILITIES,
  TOOL_SAFETY_POLICY_EXTENSION_NAME,
  WRITE_TOOLS,
} from "./tool-safety-policy-core.mjs";

export type ToolSafetyMode = "auto" | "confirm_destructive" | "read_only";

export type DestructiveToolCategory =
  | "destructive_rm"
  | "git_destructive"
  | "db_destructive"
  | "container_destructive"
  | "system_destructive";

export type ToolSafetyDecision =
  | { decision: "allow" }
  | { decision: "block"; reason: string }
  | {
      decision: "confirm";
      category: DestructiveToolCategory;
      label: string;
      reason: string;
    };

export interface ToolSafetyPolicyState {
  mode: ToolSafetyMode;
  updatedAt: string | null;
  corrupted?: boolean;
}

export interface EvaluateToolCallSafetyOptions {
  modeOverride?: ToolSafetyMode;
  trustedReadOnlyTools?: Iterable<string>;
}

export interface CreateToolSafetyPolicyExtensionOptions {
  agentDir?: string;
  modeOverride?: ToolSafetyMode;
  trustedReadOnlyTools?: Iterable<string>;
}

export {
  clearToolSafetyPolicyCacheForTests,
  DEFAULT_TOOL_SAFETY_MODE,
  NO_UI_CONFIRM_BLOCK_REASON,
  READ_ONLY_BLOCK_REASON,
  READ_ONLY_TOOLS,
  TOOL_SAFETY_APPROVAL_OPTIONS,
  TOOL_SAFETY_BACKEND_CAPABILITIES,
  TOOL_SAFETY_POLICY_EXTENSION_NAME,
  WRITE_TOOLS,
};

export function isToolSafetyMode(value: unknown): value is ToolSafetyMode {
  return isToolSafetyModeCore(value);
}

export function getToolSafetyPolicyPath(agentDir = getAgentDir()): string {
  return getToolSafetyPolicyPathCore(agentDir);
}

export function invalidateToolSafetyPolicyCache(agentDir?: string): void {
  invalidateToolSafetyPolicyCacheCore(agentDir);
}

export function readToolSafetyPolicySync(agentDir = getAgentDir()): ToolSafetyPolicyState {
  return readToolSafetyPolicySyncCore(agentDir) as ToolSafetyPolicyState;
}

export function readToolSafetyPolicy(agentDir = getAgentDir()): ToolSafetyPolicyState {
  return readToolSafetyPolicySync(agentDir);
}

export function getToolSafetyMode(agentDir = getAgentDir()): ToolSafetyMode {
  return getToolSafetyModeSync(agentDir) as ToolSafetyMode;
}

export function setToolSafetyMode(
  mode: ToolSafetyMode,
  agentDir = getAgentDir(),
): ToolSafetyPolicyState {
  return setToolSafetyModeSync(mode, agentDir) as ToolSafetyPolicyState;
}

export function isReadOnlyShellCommand(command: string): boolean {
  return isReadOnlyShellCommandCore(command);
}

export function evaluateToolCallSafety(
  mode: ToolSafetyMode,
  toolName: string,
  input?: Record<string, unknown> | null,
  sessionAllowlist?: ReadonlySet<string>,
  options?: EvaluateToolCallSafetyOptions,
): ToolSafetyDecision {
  return evaluateToolCallSafetyCore(
    mode,
    toolName,
    input,
    sessionAllowlist,
    options,
  ) as ToolSafetyDecision;
}

export function createToolSafetyPolicyExtension(
  options?: CreateToolSafetyPolicyExtensionOptions,
): InlineExtension {
  return {
    name: TOOL_SAFETY_POLICY_EXTENSION_NAME,
    hidden: true,
    factory: (pi) => {
      const sessionAllowlist = new Set<DestructiveToolCategory>();

      pi.on("tool_call", async (event, ctx) => {
        const mode = getToolSafetyMode(options?.agentDir);
        const evaluation = evaluateToolCallSafety(
          mode,
          event.toolName,
          event.input as Record<string, unknown> | undefined,
          sessionAllowlist,
          {
            ...(options?.modeOverride !== undefined ? { modeOverride: options.modeOverride } : {}),
            ...(options?.trustedReadOnlyTools !== undefined
              ? { trustedReadOnlyTools: options.trustedReadOnlyTools }
              : {}),
          },
        );

        if (evaluation.decision === "allow") {
          return undefined;
        }

        if (evaluation.decision === "block") {
          return { block: true, reason: evaluation.reason };
        }

        if (!ctx?.hasUI) {
          return { block: true, reason: NO_UI_CONFIRM_BLOCK_REASON };
        }

        const choice = await ctx.ui.select(
          `高危操作审批：${evaluation.label}\n${evaluation.reason}`,
          [...TOOL_SAFETY_APPROVAL_OPTIONS],
        );

        if (choice === TOOL_SAFETY_APPROVAL_OPTIONS[0]) {
          return undefined;
        }
        if (choice === TOOL_SAFETY_APPROVAL_OPTIONS[1]) {
          sessionAllowlist.add(evaluation.category);
          return undefined;
        }
        return {
          block: true,
          reason: `已拒绝高危操作（${evaluation.label}）`,
        };
      });
    },
  };
}
