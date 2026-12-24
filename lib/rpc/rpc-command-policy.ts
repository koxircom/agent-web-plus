import {
  isModelAllowedByPermissions,
  WRITE_AGENT_TOOLS,
  type EffectiveUserPermissions,
  type WebUserPermissionKey,
} from "../web-permissions.ts";

export interface RpcCommandPolicy {
  /** Only callable by server-side coordinators, never directly over HTTP. */
  internalOnly?: boolean;
  /** Only valid on /api/agent/new bootstrap requests. */
  newSessionOnly?: boolean;
  /** Member feature permissions required to invoke this command. */
  requiredMemberPermissions?: readonly WebUserPermissionKey[];
  /** Reject explicit write tool names when member lacks allowWriteTools. */
  rejectWriteToolsWhenReadOnly?: boolean;
  /** Custom denial message when a member lacks required permissions. */
  memberDeniedError?: string;
}

/**
 * Single authoritative registry of all RPC command types accepted across
 * route-level handlers, Pi (`rpc-command-handler.ts`), Codex (`codex-engine.ts`),
 * and ACP (`acp-engine.ts`).
 *
 * Unknown command types are denied by default (fail-closed).
 */
export const RPC_COMMAND_POLICIES: Readonly<Record<string, RpcCommandPolicy>> = Object.freeze({
  // Route-level / delivery-protocol commands
  ensure_session: { newSessionOnly: true },
  acknowledge_recalled_prompts: {},
  verify_delivered_original: {},
  recall_staged_prompt: {},
  stage_prompt: { rejectWriteToolsWhenReadOnly: true },

  // Internal-only coordinator primitives (never allowed over raw HTTP)
  get_queue_handoff_candidates: { internalOnly: true },
  recall_queued_for_handoff: { internalOnly: true },

  // Core chat, state, and composer commands
  prompt: {},
  steer: {},
  follow_up: {},
  abort: {},
  retain_stopped_prompt: {},
  get_state: {},
  get_messages: {},
  get_last_assistant_text: {},
  get_session_stats: {},
  get_commands: {},
  get_argument_completions: {},
  get_tools: {},
  set_tools: { rejectWriteToolsWhenReadOnly: true },
  set_model: {},
  set_thinking_level: {},
  set_mode: {},
  set_service_tier: {},
  revert: {},
  review: {},
  set_session_name: {},
  set_composer_mode: {},
  composer_goal_action: {},
  set_auto_compaction: {},
  set_auto_retry: {},
  compact: {},
  abort_compaction: {},
  reload: {},

  // Tree / session branching commands
  fork: {},
  fork_branch: {},
  clone: {},
  navigate_tree: {},

  // Queue inspection and management commands
  get_queue_actions: {},
  get_queued_message: {},
  promote_queued_message: {},
  recall_queued_message: {},
  recall_pending_prompt: {},
  delete_queued_message: {},
  recall_all_queued_messages: {},
  reorder_queued_message: {},
  clear_queue: {},

  // Extension UI / custom UI interactions
  extension_ui_response: {},
  extension_ui_input: {},
  extension_ui_dismiss: {},
  custom_ui_result: {},

  // Direct shell execution commands (require both terminal + write-tool permissions for members)
  bash: {
    requiredMemberPermissions: ["allowTerminal", "allowWriteTools"],
    memberDeniedError: "当前账号无权直接执行终端命令",
  },
  abort_bash: {
    requiredMemberPermissions: ["allowTerminal", "allowWriteTools"],
    memberDeniedError: "当前账号无权直接执行终端命令",
  },
});

export function isKnownRpcCommandType(type: unknown): type is string {
  return typeof type === "string" && Object.prototype.hasOwnProperty.call(RPC_COMMAND_POLICIES, type);
}

export function isInternalOnlyRpcCommand(type: unknown): boolean {
  return isKnownRpcCommandType(type) && RPC_COMMAND_POLICIES[type].internalOnly === true;
}

export interface AuthorizeRpcCommandOptions {
  role?: "admin" | "member" | null;
  effectivePermissions?: EffectiveUserPermissions | null;
  allowInternal?: boolean;
  isNewSession?: boolean;
}

export type RpcCommandAuthorizationResult =
  | {
      allowed: true;
      commandType: string;
      policy: RpcCommandPolicy;
      forceReadOnlyTools: boolean;
    }
  | {
      allowed: false;
      commandType: string | undefined;
      status: 400 | 403;
      error: string;
    };

function extractModelCandidate(payload: Record<string, unknown>): { provider: string; modelId: string } | null {
  const provider = typeof payload.provider === "string" ? payload.provider.trim() : "";
  const modelId = typeof payload.modelId === "string" ? payload.modelId.trim() : "";
  if (provider || modelId) return { provider, modelId };
  return null;
}

function hasWriteToolRequest(toolNames: unknown): boolean {
  return Array.isArray(toolNames)
    && toolNames.some((name) => typeof name === "string" && WRITE_AGENT_TOOLS.has(name));
}

export function authorizeRpcCommand(
  body: Record<string, unknown>,
  options: AuthorizeRpcCommandOptions = {},
): RpcCommandAuthorizationResult {
  const rawType = typeof body.type === "string" ? body.type.trim() : "";
  if (!rawType) {
    return {
      allowed: false,
      commandType: undefined,
      status: 400,
      error: "Invalid command type",
    };
  }

  const policy = isKnownRpcCommandType(rawType) ? RPC_COMMAND_POLICIES[rawType] : undefined;
  if (policy?.internalOnly && !options.allowInternal) {
    return {
      allowed: false,
      commandType: rawType,
      status: 403,
      error: "Internal handoff command requires a coordinator",
    };
  }

  if (!policy) {
    if (options.role === "member") {
      return {
        allowed: false,
        commandType: rawType,
        status: 403,
        error: `当前账号无权执行未注册命令: ${rawType}`,
      };
    }
    return {
      allowed: false,
      commandType: rawType,
      status: 400,
      error: `Unsupported command: ${rawType}`,
    };
  }

  if (policy.newSessionOnly && !options.isNewSession) {
    return {
      allowed: false,
      commandType: rawType,
      status: 400,
      error: `Unsupported command: ${rawType}`,
    };
  }

  let forceReadOnlyTools = false;
  if (options.role === "member" && options.effectivePermissions) {
    const effective = options.effectivePermissions;

    // Check top-level model selection and nested stage_prompt payload
    const modelCandidates: Array<{ provider: string; modelId: string }> = [];
    const topModel = extractModelCandidate(body);
    if (topModel) modelCandidates.push(topModel);
    if (rawType === "stage_prompt" && body.command && typeof body.command === "object" && !Array.isArray(body.command)) {
      const nestedModel = extractModelCandidate(body.command as Record<string, unknown>);
      if (nestedModel) modelCandidates.push(nestedModel);
    }

    if (!effective.allModels) {
      for (const candidate of modelCandidates) {
        if (!isModelAllowedByPermissions({ id: candidate.modelId, provider: candidate.provider }, effective)) {
          return {
            allowed: false,
            commandType: rawType,
            status: 403,
            error: "当前账号无权使用所选模型",
          };
        }
      }
    }

    if (policy.requiredMemberPermissions?.length) {
      const missing = policy.requiredMemberPermissions.some((key) => !effective.permissions[key]);
      if (missing) {
        return {
          allowed: false,
          commandType: rawType,
          status: 403,
          error: policy.memberDeniedError ?? "当前账号无权执行该操作",
        };
      }
    }

    if (!effective.permissions.allowWriteTools) {
      forceReadOnlyTools = true;
      if (policy.rejectWriteToolsWhenReadOnly) {
        const nestedTools = rawType === "stage_prompt"
          && body.command
          && typeof body.command === "object"
          && !Array.isArray(body.command)
          ? (body.command as Record<string, unknown>).toolNames
          : undefined;
        if (hasWriteToolRequest(body.toolNames) || hasWriteToolRequest(nestedTools)) {
          return {
            allowed: false,
            commandType: rawType,
            status: 403,
            error: "当前账号仅允许只读查询工具",
          };
        }
      }
    }
  }

  return {
    allowed: true,
    commandType: rawType,
    policy,
    forceReadOnlyTools,
  };
}
