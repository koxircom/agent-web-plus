export type NoticeTier = "internal-debug" | "internal-quiet" | "actionable-error" | "standard";

export interface NoticeClassification {
  tier: NoticeTier;
  suppressShelf: boolean;
  suppressRecoveryWall: boolean;
  effectiveType: "info" | "success" | "warning" | "error";
  reason: string;
}

const INTERNAL_DEBUG_PATTERNS: RegExp[] = [
  /this extension ctx is stale after session replacement or reload/i,
  /extension ctx is stale/i,
  /extension\s+"[^"]+"\s+failed to load and its api is no longer active/i,
  /已拦截可能导致卡死或损害\s*NAS\s*的高危操作/i,
  /物理安全守卫拦截/,
  /NAS & Long-Command Guard Active/i,
  /Extension requested shutdown,\s*but shutdown is not supported/i,
  /Subagent dispatch is disabled by server policy/i,
];

const INTERNAL_QUIET_PATTERNS: RegExp[] = [
  /TTSR\s*规则已拦截/,
  /\[MCP\]\s*Could not connect/i,
  /Failed to parse\s+.*mcp\.json/i,
  /模式状态恢复失败/,
  /内网更新调度/,
  /^扩展操作未完成/,
  /\[(?:pi-web-enhancement-lock|subagent-dispatch-guard|session-auto-title|odoo-addon-session-recorder)\]/i,
];

const ACTIONABLE_FAULT_PATTERNS: RegExp[] = [
  /\b(401|403|404|408|429|500|502|503|504)\b/,
  /(api[\s_-]?key|unauthorized|forbidden|authentication|auth|bearer|token|quota|rate[\s_-]?limit|insufficient|balance)/i,
  /(econnrefused|econnreset|etimedout|enotfound|fetch failed|network|socket|timeout|timed out)/i,
  /(连接失败|连接超时|鉴权|密钥|余额|限流|网络|超时|会话加载|无法连接|端口|模型)/,
];

function normalizeNoticeType(value: unknown): "info" | "success" | "warning" | "error" {
  return value === "error" || value === "warning" || value === "success" ? value : "info";
}

export function classifyNotice(notice: {
  message: string;
  type?: string;
  recovery?: string;
}): NoticeClassification {
  const message = typeof notice.message === "string" ? notice.message.trim() : "";
  const rawType = normalizeNoticeType(notice.type);

  for (const pattern of INTERNAL_DEBUG_PATTERNS) {
    if (pattern.test(message)) {
      return {
        tier: "internal-debug",
        suppressShelf: true,
        suppressRecoveryWall: true,
        effectiveType: "info",
        reason: "internal-extension-runtime",
      };
    }
  }

  for (const pattern of INTERNAL_QUIET_PATTERNS) {
    if (pattern.test(message)) {
      const hasActionableFault = Boolean(notice.recovery) || ACTIONABLE_FAULT_PATTERNS.some((re) => re.test(message));
      if (!hasActionableFault || /^\[MCP\]|^模式状态恢复失败|^TTSR\s*规则|^内网更新调度|^扩展操作未完成/.test(message)) {
        return {
          tier: "internal-quiet",
          suppressShelf: false,
          suppressRecoveryWall: true,
          effectiveType: rawType === "error" ? "warning" : rawType,
          reason: "internal-extension-notice",
        };
      }
    }
  }

  if (rawType === "error" || Boolean(notice.recovery)) {
    return {
      tier: "actionable-error",
      suppressShelf: false,
      suppressRecoveryWall: false,
      effectiveType: rawType,
      reason: "actionable-fault",
    };
  }

  return {
    tier: "standard",
    suppressShelf: false,
    suppressRecoveryWall: true,
    effectiveType: rawType,
    reason: "standard-notice",
  };
}
