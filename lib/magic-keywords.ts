/**
 * Adapted from oh-my-pi (OMP) `packages/coding-agent/src/session/magic-keywords.ts`
 * and `packages/coding-agent/src/modes/magic-keywords.ts` (MIT License).
 */
import type { InlineExtension } from "@earendil-works/pi-coding-agent";
import { keywordInProse, maskNonProse } from "./markdown-prose";
import type { OmpFeaturesConfig } from "./omp-features-config";

const MAGIC_KEYWORD_NOTICES_KEY = Symbol.for("pi-web.pendingMagicKeywordNotices.v1");

function getPendingNoticesMap(): Map<string, string> {
  const g = globalThis as Record<symbol, Map<string, string> | undefined>;
  if (!g[MAGIC_KEYWORD_NOTICES_KEY]) {
    g[MAGIC_KEYWORD_NOTICES_KEY] = new Map();
  }
  return g[MAGIC_KEYWORD_NOTICES_KEY]!;
}

export function setPendingMagicKeywordNotice(sessionId: string, noticeBlock: string): void {
  if (!sessionId || !noticeBlock) return;
  getPendingNoticesMap().set(sessionId, noticeBlock);
}

export function consumePendingMagicKeywordNotice(sessionId: string): string | null {
  if (!sessionId) return null;
  const map = getPendingNoticesMap();
  const block = map.get(sessionId) ?? null;
  if (block !== null) map.delete(sessionId);
  return block;
}

export function createMagicKeywordExtension(sessionId: string | (() => string)): InlineExtension {
  const resolveId = typeof sessionId === "function" ? sessionId : () => sessionId;
  return {
    name: "pi-web-omp-magic-keywords",
    hidden: true,
    factory: (pi) => {
      pi.on("before_agent_start", () => {
        const block = consumePendingMagicKeywordNotice(resolveId());
        if (!block) return;
        return {
          message: {
            customType: "magic-keyword-notice",
            content: block,
            display: false,
            details: { source: "magic-keywords" },
          },
        };
      });
    },
  };
}

export type MagicKeywordId = "ultrathink" | "chillax" | "orchestrate";

export interface MagicKeywordRange {
  from: number;
  to: number;
  word: MagicKeywordId;
}

export interface MagicKeywordTurnPlan {
  matched: MagicKeywordId[];
  targetThinkingLevel: string | null;
  notices: string[];
  promptBlock: string | null;
}

export const ULTRATHINK_NOTICE = `<system-notice>
Multi-step reasoning: think carefully through the problem, edge cases, and verification criteria before responding.
</system-notice>`;

export const CHILLAX_NOTICE = `<system-notice>
Light touch: keep reasoning brief and take the most direct path; skip exhaustive exploration.
</system-notice>`;

export function renderOrchestrateNotice(hasSubagents = true): string {
  const agentToolHint = hasSubagents
    ? "Use `Agent` calls for parallelizable or independent exploration/execution units, and verify outputs before concluding."
    : "Decompose the task into clear phases and verify each phase thoroughly before concluding.";
  return `<system-notice>
User message: orchestration request. Scope the complete task, work systematically through every required piece, ${agentToolHint}
</system-notice>`;
}

const MAGIC_WORD_LIST: readonly MagicKeywordId[] = ["ultrathink", "chillax", "orchestrate"];

// Standalone lowercase prose matcher (exempts identifiers, paths, dot-extensions, foo::word, word()).
const LEFT_BOUNDARY = String.raw`(?<![\p{L}\p{N}_./\\-])(?<!::)`;
const RIGHT_BOUNDARY = String.raw`(?![\p{L}\p{N}_/\\-])(?!\.[\p{L}\p{N}_-])(?!\()`;

function buildKeywordRegex(word: string, flags = ""): RegExp {
  const escaped = word.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  return new RegExp(`${LEFT_BOUNDARY}${escaped}${RIGHT_BOUNDARY}`, `${flags}u`);
}

const matchers = new Map<string, RegExp>();
const globalMatchers = new Map<string, RegExp>();

function matcherFor(word: string): RegExp {
  let matcher = matchers.get(word);
  if (!matcher) {
    matcher = buildKeywordRegex(word);
    matchers.set(word, matcher);
  }
  return matcher;
}

export function containsMagicKeyword(text: string, word: string): boolean {
  return keywordInProse(text, matcherFor(word));
}

export function magicKeywordRanges(
  text: string,
  words: readonly MagicKeywordId[] = MAGIC_WORD_LIST,
): MagicKeywordRange[] {
  const ranges: MagicKeywordRange[] = [];
  let masked: string | undefined;
  for (const word of words) {
    if (!text.includes(word)) continue;
    masked ??= maskNonProse(text);
    let pattern = globalMatchers.get(word);
    if (!pattern) {
      pattern = buildKeywordRegex(word, "g");
      globalMatchers.set(word, pattern);
    }
    for (const match of masked.matchAll(pattern)) {
      ranges.push({ from: match.index, to: match.index + match[0].length, word });
    }
  }
  return ranges.sort((a, b) => a.from - b.from);
}

const THINKING_ORDER = ["off", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"];

function rankThinking(level: string): number {
  const idx = THINKING_ORDER.indexOf(level);
  return idx === -1 ? -1 : idx;
}

export function pickHighestSupportedThinking(supportedLevels: readonly string[]): string | null {
  const sorted = [...supportedLevels].filter((lvl) => lvl !== "off");
  if (sorted.length === 0) return supportedLevels[0] ?? null;
  sorted.sort((a, b) => rankThinking(b) - rankThinking(a));
  return sorted[0] ?? null;
}

export function pickLowestSupportedThinking(supportedLevels: readonly string[], currentLevel?: string): string | null {
  const nonOff = supportedLevels.filter((lvl) => lvl !== "off");
  const candidates = nonOff.length > 0 ? nonOff : [...supportedLevels];
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => rankThinking(a) - rankThinking(b));
  const lowest = candidates[0]!;
  if (currentLevel && rankThinking(currentLevel) >= 0 && rankThinking(lowest) > rankThinking(currentLevel)) {
    return currentLevel;
  }
  return lowest;
}

export function resolveMagicKeywordTurnPlan(options: {
  text: string;
  config?: OmpFeaturesConfig["magicKeywords"];
  supportedThinkingLevels?: readonly string[];
  currentThinkingLevel?: string;
  hasSubagents?: boolean;
}): MagicKeywordTurnPlan {
  const { text, config, supportedThinkingLevels = [], currentThinkingLevel, hasSubagents = true } = options;
  if (!text || config?.enabled === false) {
    return { matched: [], targetThinkingLevel: null, notices: [], promptBlock: null };
  }

  const matched: MagicKeywordId[] = [];
  const notices: string[] = [];

  if (config?.ultrathink !== false && containsMagicKeyword(text, "ultrathink")) {
    matched.push("ultrathink");
    notices.push(ULTRATHINK_NOTICE);
  }
  if (config?.chillax !== false && containsMagicKeyword(text, "chillax")) {
    matched.push("chillax");
    notices.push(CHILLAX_NOTICE);
  }
  if (config?.orchestrate !== false && containsMagicKeyword(text, "orchestrate")) {
    matched.push("orchestrate");
    notices.push(renderOrchestrateNotice(hasSubagents));
  }

  let targetThinkingLevel: string | null = null;
  // chillax explicitly takes precedence over ultrathink when both appear
  if (matched.includes("chillax") && supportedThinkingLevels.length > 0) {
    targetThinkingLevel = pickLowestSupportedThinking(supportedThinkingLevels, currentThinkingLevel);
  } else if (matched.includes("ultrathink") && supportedThinkingLevels.length > 0) {
    targetThinkingLevel = pickHighestSupportedThinking(supportedThinkingLevels);
  }

  if (targetThinkingLevel && targetThinkingLevel === currentThinkingLevel) {
    targetThinkingLevel = null;
  }

  return {
    matched,
    targetThinkingLevel,
    notices,
    promptBlock: notices.length > 0 ? notices.join("\n") : null,
  };
}
