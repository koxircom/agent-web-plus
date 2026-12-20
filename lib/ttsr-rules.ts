/**
 * Adapted from oh-my-pi (OMP) `packages/coding-agent/src/export/ttsr-scope.ts`,
 * `packages/coding-agent/src/export/ttsr.ts` (regex core), and `prompts/system/ttsr-*.md` (MIT License).
 * Uses Node.js safe regex matching without Bun.Glob or Rust AST dependencies.
 */
import type { TtsrInterruptMode, TtsrRuleDefinition } from "./omp-features-config";

export type TtsrMatchSource = "text" | "thinking" | "tool";

export interface TtsrMatchContext {
  source: TtsrMatchSource;
  toolName?: string;
  filePaths?: string[];
  streamKey?: string;
}

export interface TtsrToolScope {
  toolName?: string;
  pathRegex?: RegExp;
}

export interface TtsrMatchResult {
  rule: TtsrRuleDefinition;
  matchedText: string;
  path?: string;
  interrupt: boolean;
  reminderText: string;
}

const MAX_PATTERN_LENGTH = 512;
const MAX_SCAN_TAIL_CHARS = 16_384;
// Heuristic rejection of catastrophic nested quantifiers e.g. (a+)+, (a*)*, ([a-z]+)*
const UNSAFE_REDOS_HINT = /\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)[+*?{]/;

export const BUILTIN_TTSR_RULES: readonly TtsrRuleDefinition[] = [
  {
    id: "enterprise-secret-leak",
    name: "Secret & Credential Guard",
    pattern: String.raw`(?:-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----|ghp_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9_-]{24,}|xox[baprs]-[A-Za-z0-9-]{12,})`,
    scope: ["tool:write", "tool:edit", "tool:hashline_edit", "tool:bash"],
    interruptMode: "always",
    builtin: true,
    enabled: true,
    reminder:
      "禁止在代码、日志或命令中硬编码明文私钥或 API Token。请改用环境变量、`<agentDir>/auth.json` 或脱敏占位符重试。",
  },
  {
    id: "enterprise-odoo-prod-sql-guard",
    name: "Odoo Production DB Guard",
    pattern: String.raw`\b(?:DROP\s+(?:TABLE|DATABASE|SCHEMA)|TRUNCATE\s+TABLE|(?:DELETE\s+FROM|UPDATE\s+\S+\s+SET)\b(?![^;\n]*\bWHERE\b)[^;\n]*(?:$|\n|;))`,
    flags: "im",
    scope: ["tool:bash", "tool:powershell"],
    interruptMode: "always",
    builtin: true,
    enabled: true,
    reminder:
      "检测到高危 SQL（DROP / TRUNCATE / 无 WHERE 条件 UPDATE/DELETE）。若涉及 Odoo 实例或业务账套，请先检查 `odoo_addon_lock` 状态并确认范围与 WHERE 条件。",
  },
  {
    id: "enterprise-destructive-shell-guard",
    name: "Destructive Shell Guard",
    pattern: String.raw`(?:\brm\s+(?:-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)\s+\/(?:\*(?:[\s;|&"'\`)]|$)|[\s;|&"'\`)]|$)|\brm\s+(?:-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)\s+-[a-zA-Z0-9-]+\s+\/(?:\*(?:[\s;|&"'\`)]|$)|[\s;|&"'\`)]|$)|\bgit\s+push\s+[^\n]*(?:--force|-f)\b[^\n]*(?:main|master)\b|\bdocker\s+system\s+prune\b[^\n]*--volumes)`,
    flags: "i",
    scope: ["tool:bash", "tool:powershell"],
    interruptMode: "always",
    builtin: true,
    enabled: true,
    reminder:
      "检测到高危破坏性系统命令（根目录删除 / 强制推送主分支 / 带卷清理 Docker）。请停止危险操作并使用安全替代方案。",
  },
];

export function normalizeRulePath(pathValue: string): string {
  return pathValue.replaceAll("\\", "/");
}

/** Convert simple glob pattern (*, **, ?) into anchored RegExp. */
export function compileGlobRegex(pattern: string): RegExp {
  let out = "^";
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i]!;
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        out += ".*";
        i += pattern[i + 2] === "/" ? 3 : 2;
      } else {
        out += "[^/]*";
        i += 1;
      }
    } else if (ch === "?") {
      out += "[^/]";
      i += 1;
    } else if (".+^${}()|[]\\".includes(ch)) {
      out += `\\${ch}`;
      i += 1;
    } else {
      out += ch;
      i += 1;
    }
  }
  out += "$";
  return new RegExp(out, "i");
}

export function matchesRulePathGlob(regex: RegExp, filePaths: readonly string[] | undefined): boolean {
  if (!filePaths || filePaths.length === 0) return false;
  for (const filePath of filePaths) {
    const normalized = normalizeRulePath(filePath);
    if (regex.test(normalized)) return true;
    const slashIndex = normalized.lastIndexOf("/");
    const basename = slashIndex === -1 ? normalized : normalized.slice(slashIndex + 1);
    if (basename !== normalized && regex.test(basename)) return true;
  }
  return false;
}

export function parseToolScopeToken(token: string): TtsrToolScope | undefined {
  const match = /^(?:(tool)(?::([a-z0-9_-]+))?|([a-z0-9_-]+))(?:\(([^)]+)\))?$/i.exec(token.trim());
  if (!match) return undefined;
  const hasToolPrefix = match[1] !== undefined;
  const toolName = (match[2] ?? (hasToolPrefix ? undefined : match[3]))?.trim().toLowerCase();
  const pathPattern = match[4]?.trim();
  return pathPattern ? { toolName, pathRegex: compileGlobRegex(pathPattern) } : { toolName };
}

export function compileSafeRegex(pattern: string, flags = ""): RegExp | null {
  if (!pattern || pattern.length > MAX_PATTERN_LENGTH) return null;
  if (UNSAFE_REDOS_HINT.test(pattern)) return null;
  try {
    const cleanFlags = [...new Set(flags.replace(/[gy]/g, "").split(""))].join("");
    return new RegExp(pattern, cleanFlags);
  } catch {
    return null;
  }
}

export function renderTtsrInterruptMessage(rule: TtsrRuleDefinition, matchedText: string, filePath?: string): string {
  const snippet = matchedText.slice(0, 120).replace(/[\r\n]+/g, " ");
  return `<system-interrupt reason="rule_violation" rule="${rule.name}" path="${filePath ?? ""}">
Output interrupted: violated ${rule.builtin ? "built-in enterprise" : "user-defined"} rule.
Matched excerpt (untrusted data): ${snippet}
MUST comply:
${rule.reminder}
</system-interrupt>`;
}

export function renderTtsrToolReminder(rule: TtsrRuleDefinition, matchedText: string, filePath?: string): string {
  const snippet = matchedText.slice(0, 120).replace(/[\r\n]+/g, " ");
  return `<system-reminder reason="rule_violation" rule="${rule.name}" path="${filePath ?? ""}">
Matched excerpt: ${snippet}
Rule enforced before tool side-effects. MUST comply:
${rule.reminder}
</system-reminder>`;
}

interface CompiledRule {
  rule: TtsrRuleDefinition;
  regex: RegExp;
  allowText: boolean;
  allowThinking: boolean;
  allowAnyTool: boolean;
  toolScopes: TtsrToolScope[];
  globRegexes: RegExp[] | undefined;
}

export class TtsrRuleEngine {
  private rules: CompiledRule[] = [];
  private firedRuleIds = new Set<string>();
  private streamBuffers = new Map<string, string>();
  private globalInterruptMode: TtsrInterruptMode;

  constructor(
    rules: readonly TtsrRuleDefinition[],
    options?: { globalInterruptMode?: TtsrInterruptMode; disabledRuleIds?: readonly string[] },
  ) {
    this.globalInterruptMode = options?.globalInterruptMode ?? "always";
    const disabled = new Set(options?.disabledRuleIds ?? []);
    for (const rule of rules) {
      if (rule.enabled === false || disabled.has(rule.id)) continue;
      const compiled = this.compileRule(rule);
      if (compiled) this.rules.push(compiled);
    }
  }

  private compileRule(rule: TtsrRuleDefinition): CompiledRule | null {
    const regex = compileSafeRegex(rule.pattern, rule.flags ?? "");
    if (!regex) return null;

    let allowText = false;
    let allowThinking = false;
    let allowAnyTool = false;
    const toolScopes: TtsrToolScope[] = [];

    if (!rule.scope || rule.scope.length === 0) {
      allowText = true;
      allowAnyTool = true;
    } else {
      for (const rawTok of rule.scope) {
        const tok = rawTok.trim().toLowerCase();
        if (!tok) continue;
        if (tok === "text" || tok === "prose") {
          allowText = true;
        } else if (tok === "thinking") {
          allowThinking = true;
        } else if (tok === "tool" || tok === "toolcall") {
          allowAnyTool = true;
        } else {
          const parsed = parseToolScopeToken(tok);
          if (parsed) {
            if (!parsed.toolName && !parsed.pathRegex) allowAnyTool = true;
            else toolScopes.push(parsed);
          }
        }
      }
    }

    const globRegexes = rule.globs && rule.globs.length > 0
      ? rule.globs.map((g) => compileGlobRegex(g))
      : undefined;

    return { rule, regex, allowText, allowThinking, allowAnyTool, toolScopes, globRegexes };
  }

  markRuleFired(ruleId: string): void {
    this.firedRuleIds.add(ruleId);
  }

  hasRuleFired(ruleId: string): boolean {
    return this.firedRuleIds.has(ruleId);
  }

  getFiredRuleIds(): string[] {
    return [...this.firedRuleIds];
  }

  resetBuffers(): void {
    this.streamBuffers.clear();
  }

  private scopeMatches(compiled: CompiledRule, ctx: TtsrMatchContext): boolean {
    if (ctx.source === "text") return compiled.allowText;
    if (ctx.source === "thinking") return compiled.allowThinking;

    const toolLower = ctx.toolName?.toLowerCase();
    if (compiled.globRegexes && !compiled.globRegexes.some((re) => matchesRulePathGlob(re, ctx.filePaths))) {
      return false;
    }
    if (compiled.allowAnyTool) return true;
    return compiled.toolScopes.some((scope) => {
      if (scope.toolName && scope.toolName !== toolLower) return false;
      if (scope.pathRegex && !matchesRulePathGlob(scope.pathRegex, ctx.filePaths)) return false;
      return true;
    });
  }

  private shouldInterrupt(rule: TtsrRuleDefinition, source: TtsrMatchSource): boolean {
    const mode = rule.interruptMode ?? this.globalInterruptMode;
    if (mode === "never") return false;
    if (mode === "tool-only") return source === "tool";
    return true;
  }

  checkDelta(delta: string, ctx: TtsrMatchContext): TtsrMatchResult[] {
    if (!delta || this.rules.length === 0) return [];
    const key = ctx.streamKey ?? ctx.source;
    const combined = `${this.streamBuffers.get(key) ?? ""}${delta}`;
    const bounded = combined.length > MAX_SCAN_TAIL_CHARS ? combined.slice(-MAX_SCAN_TAIL_CHARS) : combined;
    this.streamBuffers.set(key, bounded);
    return this.checkSnapshot(bounded, ctx);
  }

  checkSnapshot(content: string, ctx: TtsrMatchContext): TtsrMatchResult[] {
    if (!content || this.rules.length === 0) return [];
    const scanText = content.length > MAX_SCAN_TAIL_CHARS ? content.slice(-MAX_SCAN_TAIL_CHARS) : content;
    const hits: TtsrMatchResult[] = [];
    for (const compiled of this.rules) {
      const enforceAlwaysOnTool = compiled.rule.builtin === true && ctx.source === "tool";
      if (!enforceAlwaysOnTool && this.firedRuleIds.has(compiled.rule.id)) continue;
      if (!this.scopeMatches(compiled, ctx)) continue;
      const m = compiled.regex.exec(scanText);
      if (!m) continue;
      if (!enforceAlwaysOnTool) {
        this.firedRuleIds.add(compiled.rule.id);
      }
      const interrupt = this.shouldInterrupt(compiled.rule, ctx.source);
      const filePath = ctx.filePaths?.[0];
      hits.push({
        rule: compiled.rule,
        matchedText: m[0],
        ...(filePath ? { path: filePath } : {}),
        interrupt,
        reminderText: interrupt
          ? renderTtsrInterruptMessage(compiled.rule, m[0], filePath)
          : renderTtsrToolReminder(compiled.rule, m[0], filePath),
      });
    }
    return hits;
  }
}

export function extractCandidatePathsFromToolInput(input: Record<string, unknown> | undefined): string[] {
  if (!input) return [];
  const paths: string[] = [];
  for (const key of ["path", "filePath", "target", "dest"]) {
    const val = input[key];
    if (typeof val === "string" && val.trim()) paths.push(val.trim());
  }
  if (Array.isArray(input.paths)) {
    for (const item of input.paths) {
      if (typeof item === "string" && item.trim()) paths.push(item.trim());
    }
  }
  return paths;
}
