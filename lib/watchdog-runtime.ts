/**
 * Side-channel Watchdog runtime for AWP:
 * Supports both Pi heterogeneous model review (`ModelRegistry.complete`)
 * and cross-engine Codex bridge read-only review, gated by OMP's zero-dependency `AdvisorEmissionGuard`.
 */
import type { Api, Model } from "@earendil-works/pi-ai";
import type { ModelRegistry } from "@earendil-works/pi-coding-agent";
import { readOmpFeaturesConfig, type WatchdogEngine } from "./omp-features-config";
import { AdvisorEmissionGuard } from "./watchdog-emission-guard";

export type WatchdogSeverity = "none" | "aside" | "concern" | "blocker";

export interface WatchdogAdvice {
  severity: Exclude<WatchdogSeverity, "none">;
  note: string;
  reviewerLabel: string;
  engine: WatchdogEngine;
}

export interface WatchdogReviewInput {
  sessionId: string;
  cwd: string;
  userObjective: string;
  turnDeltaSummary: string;
  primaryModel?: Model<Api>;
  modelRegistry: ModelRegistry;
  agentDir?: string;
  signal?: AbortSignal;
}

const SEVERITY_RANK: Record<Exclude<WatchdogSeverity, "none">, number> = {
  aside: 1,
  concern: 2,
  blocker: 3,
};

const WATCHDOG_SYSTEM_PROMPT = `You are a concise, read-only peer reviewer ("Watchdog") monitoring a primary coding agent turn.
Inspect ONLY the user's objective and the latest incremental agent output/tool summary.
Rules:
- Stay silent unless there is a concrete technical bug, drift from user ask, unsafe mutation, stub/TODO passed off as done, or unverified claim.
- Never repeat prior advice, never nitpick style, never restate errors the agent already sees.
- Output strictly a single JSON object matching:
  {"severity":"none"|"aside"|"concern"|"blocker","note":"concise actionable note"}
- When the agent is on track, return {"severity":"none","note":""}.`;

export function parseWatchdogModelResponse(rawText: string): { severity: WatchdogSeverity; note: string } {
  const trimmed = rawText.trim();
  if (!trimmed) return { severity: "none", note: "" };

  const fence = /```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```/i.exec(trimmed);
  const candidate = fence?.[1]?.trim() ?? trimmed;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  const slice = start >= 0 && end > start ? candidate.slice(start, end + 1) : candidate;

  try {
    const parsed = JSON.parse(slice) as { severity?: unknown; note?: unknown };
    const sev = typeof parsed.severity === "string" ? parsed.severity.trim().toLowerCase() : "none";
    const note = typeof parsed.note === "string" ? parsed.note.trim() : "";
    if (sev === "aside" || sev === "concern" || sev === "blocker") {
      return note ? { severity: sev, note } : { severity: "none", note: "" };
    }
    return { severity: "none", note: "" };
  } catch {
    return { severity: "none", note: "" };
  }
}

export function selectWatchdogModel(
  modelRegistry: ModelRegistry,
  configuredSelector: string | null,
  primaryModel?: Model<Api>,
): Model<Api> | null {
  if (configuredSelector) {
    const slash = configuredSelector.indexOf("/");
    if (slash > 0 && slash < configuredSelector.length - 1) {
      const provider = configuredSelector.slice(0, slash).trim();
      const modelId = configuredSelector.slice(slash + 1).trim();
      const exact = modelRegistry.find(provider, modelId);
      if (exact && modelRegistry.hasConfiguredAuth(exact)) return exact;
    }
  }
  const available = modelRegistry.getAvailable();
  if (available.length === 0) return primaryModel ?? null;
  if (primaryModel) {
    const heterogeneous = available.find(
      (m) => m.provider !== primaryModel.provider || m.id !== primaryModel.id,
    );
    if (heterogeneous) return heterogeneous;
  }
  return primaryModel ?? available[0] ?? null;
}

async function runPiWatchdogReview(
  input: WatchdogReviewInput,
  configuredModel: string | null,
): Promise<{ rawText: string; reviewerLabel: string }> {
  const model = selectWatchdogModel(input.modelRegistry, configuredModel, input.primaryModel);
  if (!model) {
    throw new Error("未找到可用的 Watchdog 审视模型");
  }
  const userMessageText = [
    `[User Objective]\n${input.userObjective.slice(0, 2000)}`,
    `[Latest Turn Delta]\n${input.turnDeltaSummary.slice(0, 6000)}`,
  ].join("\n\n");

  const assistantMsg = await input.modelRegistry.complete(
    model,
    {
      systemPrompt: WATCHDOG_SYSTEM_PROMPT,
      messages: [
        {
          role: "user",
          content: [{ type: "text", text: userMessageText }],
          timestamp: Date.now(),
        },
      ],
    },
    { signal: input.signal },
  );

  const rawText = Array.isArray(assistantMsg.content)
    ? assistantMsg.content
        .filter((b): b is { type: "text"; text: string } => b.type === "text" && typeof b.text === "string")
        .map((b) => b.text)
        .join("\n")
    : "";

  return {
    rawText,
    reviewerLabel: `pi:${model.provider}/${model.id}`,
  };
}

async function tryCodexWatchdogReview(
  input: WatchdogReviewInput,
): Promise<{ rawText: string; reviewerLabel: string } | null> {
  try {
    const settingsMod = await import("./execution-engine-settings");
    const engineSettings = await settingsMod.readExecutionEngineSettings();
    if (!engineSettings.codex?.enabled) return null;

    const codexMod = await import("./execution-engines/codex-engine");
    const prompt = `${WATCHDOG_SYSTEM_PROMPT}\n\n[User Objective]\n${input.userObjective.slice(0, 2000)}\n\n[Latest Turn Delta]\n${input.turnDeltaSummary.slice(0, 6000)}`;
    const modelId = readOmpFeaturesConfig(input.agentDir).watchdog.model ?? undefined;
    const created = await codexMod.createCodexSession(input.cwd, {
      type: "ensure_session",
      ...(modelId ? { modelId } : {}),
    });
    const sessionId =
      (created as { sessionId?: string; session?: { id?: string } })?.sessionId
      ?? (created as { session?: { id?: string } })?.session?.id;
    if (!sessionId) return null;

    try {
      const rt = await codexMod.getCodexRuntime(sessionId);
      await rt.send({ type: "prompt", message: prompt });
      // Poll briefly (up to 15s) for completion of this single read-only review turn
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline && !input.signal?.aborted) {
        const page = await codexMod.codexSessionPage(sessionId, { limit: 10, signal: input.signal });
        const lastAssistant = [...(page.rows ?? [])].reverse().find((r) => r.role === "assistant");
        const st = page.meta.status;
        if (lastAssistant?.text && st !== "running" && st !== "active" && st !== "inProgress") {
          return { rawText: lastAssistant.text, reviewerLabel: "codex:readonly-watchdog" };
        }
        await new Promise((r) => setTimeout(r, 600));
      }
      return null;
    } finally {
      await codexMod.deleteCodexSession(sessionId).catch(() => {});
    }
  } catch {
    return null;
  }
}

export class SessionWatchdogController {
  private readonly guard: AdvisorEmissionGuard;
  private sessionOverrideEnabled: boolean | null = null;
  private turnsSinceReview = 0;

  constructor(private readonly options: { agentDir?: string; maxNotesPerUpdate?: number }) {
    this.guard = new AdvisorEmissionGuard({
      budgetPerUpdate: options.maxNotesPerUpdate ?? 3,
    });
    this.guard.beginUpdate();
  }

  setSessionEnabled(enabled: boolean | null): void {
    this.sessionOverrideEnabled = enabled;
    if (enabled === false) {
      this.guard.reset();
      this.guard.beginUpdate();
      this.turnsSinceReview = 0;
    }
  }

  isEnabled(): boolean {
    if (this.sessionOverrideEnabled !== null) return this.sessionOverrideEnabled;
    return readOmpFeaturesConfig(this.options.agentDir).watchdog.enabled;
  }

  reset(): void {
    this.guard.reset();
    this.guard.beginUpdate();
    this.turnsSinceReview = 0;
  }

  async reviewTurn(input: WatchdogReviewInput, boundary: "turn" | "agent-end"): Promise<WatchdogAdvice | null> {
    if (!this.isEnabled()) return null;
    const cfg = readOmpFeaturesConfig(input.agentDir ?? this.options.agentDir).watchdog;
    if (cfg.reviewMode === "agent-end" && boundary !== "agent-end") {
      return null;
    }
    this.turnsSinceReview += 1;
    if (boundary === "turn" && this.turnsSinceReview < cfg.reviewInterval) {
      return null;
    }
    this.turnsSinceReview = 0;

    if (boundary === "agent-end") {
      this.guard.beginUpdate();
    }

    let engineUsed: WatchdogEngine = cfg.engine;
    let rawResult: { rawText: string; reviewerLabel: string } | null = null;

    if (cfg.engine === "codex") {
      rawResult = await tryCodexWatchdogReview(input);
      if (!rawResult) {
        engineUsed = "pi";
      }
    }
    if (!rawResult) {
      rawResult = await runPiWatchdogReview(input, cfg.model);
    }

    const parsed = parseWatchdogModelResponse(rawResult.rawText);
    if (parsed.severity === "none" || !parsed.note) return null;

    const admission = this.guard.admit(parsed.note, {
      rank: SEVERITY_RANK[parsed.severity],
      pending: false,
    });
    if (!admission.accepted) return null;

    this.guard.markRouted(parsed.note);
    return {
      severity: parsed.severity,
      note: parsed.note,
      reviewerLabel: rawResult.reviewerLabel,
      engine: engineUsed,
    };
  }
}

export function formatWatchdogAdviceBlock(advice: WatchdogAdvice): string {
  return `<watchdog-advice severity="${advice.severity}" reviewer="${advice.reviewerLabel}">
${advice.note}
</watchdog-advice>`;
}
