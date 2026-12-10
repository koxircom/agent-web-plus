/**
 * Adapted from oh-my-pi (OMP) `packages/coding-agent/src/advisor/emission-guard.ts` (MIT License).
 * Zero external dependencies. Filters empty notes, filler self-talk, duplicates, and over-budget noise.
 */

export function normalizeAdvisorNote(note: string): string {
  return note
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const SUPPRESSED_NORMALIZED_PHRASES: Record<string, true> = {
  stop: true,
  "stop here": true,
  "stop now": true,
  halt: true,
  abort: true,
  done: true,
  "task done": true,
  "task complete": true,
  complete: true,
  finished: true,
  ok: true,
  okay: true,
  "ok done": true,
  "no issue": true,
  "no issues": true,
  "no issue continue": true,
  "no concerns": true,
  "no concern": true,
  "nothing to add": true,
  "nothing to flag": true,
  "nothing to report": true,
  "no notes": true,
  "no further input": true,
  "no further input needed": true,
  "no further input required": true,
  "no further watcher input": true,
  "no further watcher input needed": true,
  "no further advice": true,
  "no further advice needed": true,
  lgtm: true,
  "looks good": true,
  "all good": true,
  "agent is on track": true,
  "agent on track": true,
  "on track": true,
  continue: true,
  "carry on": true,
};

const DEFAULT_HISTORY_CAPACITY = 4096;
export const ADVISOR_MAX_BUDGET_PER_UPDATE = 32;
export const ADVISOR_DEFAULT_BUDGET_PER_UPDATE = 4;

export type AdvisorSuppressionReason = "empty" | "noise" | "duplicate" | "rate-limit";

export interface AdvisorAdmission {
  accepted: boolean;
  reason?: AdvisorSuppressionReason;
  displacedKey?: string;
}

export class AdvisorEmissionGuard {
  #seen = new Map<string, number>();
  #seenOrder: string[] = [];
  #slots: { key: string; rank: number; pending: boolean }[] = [];
  readonly #capacity: number;
  readonly #budgetPerUpdate: number;

  constructor(opts: { capacity?: number; budgetPerUpdate?: number } = {}) {
    this.#capacity = opts.capacity ?? DEFAULT_HISTORY_CAPACITY;
    const budget = opts.budgetPerUpdate;
    this.#budgetPerUpdate =
      typeof budget === "number" && Number.isFinite(budget)
        ? Math.min(ADVISOR_MAX_BUDGET_PER_UPDATE, Math.max(1, Math.trunc(budget)))
        : ADVISOR_DEFAULT_BUDGET_PER_UPDATE;
  }

  reset(): void {
    this.#seen.clear();
    this.#seenOrder.length = 0;
    this.#slots = [];
  }

  beginUpdate(): void {
    this.#slots = [];
  }

  escalatePending(note: string, rank: number): void {
    const key = normalizeAdvisorNote(note);
    if (!key) return;
    const seenRank = this.#seen.get(key) ?? 0;
    if (rank <= seenRank) return;
    this.#recordRank(key, rank);
    const slot = this.#slots.find((s) => s.key === key);
    if (slot && slot.rank < rank) slot.rank = rank;
  }

  #recordRank(key: string, rank: number): void {
    const isNew = !this.#seen.has(key);
    this.#seen.set(key, rank);
    if (!isNew) return;
    this.#seenOrder.push(key);
    if (this.#seenOrder.length > this.#capacity) {
      const stale = this.#seenOrder.shift();
      if (stale !== undefined) this.#seen.delete(stale);
    }
  }

  markRouted(note: string): void {
    const key = normalizeAdvisorNote(note);
    const slot = this.#slots.find((s) => s.key === key);
    if (slot) slot.pending = false;
  }

  admit(note: string, opts: { rank: number; pending: boolean }): AdvisorAdmission {
    const key = normalizeAdvisorNote(note);
    if (!key) return { accepted: false, reason: "empty" };
    if (SUPPRESSED_NORMALIZED_PHRASES[key]) return { accepted: false, reason: "noise" };
    const rank = opts.rank;
    const seenRank = this.#seen.get(key) ?? 0;
    if (rank <= seenRank) return { accepted: false, reason: "duplicate" };

    let displacedKey: string | undefined;
    const ownSlot = this.#slots.find((s) => s.key === key);
    if (rank >= 3) {
      if (ownSlot?.pending) this.#slots.splice(this.#slots.indexOf(ownSlot), 1);
    } else if (ownSlot) {
      ownSlot.rank = rank;
    } else if (this.#slots.length < this.#budgetPerUpdate) {
      this.#slots.push({ key, rank, pending: opts.pending });
    } else {
      let minIndex = -1;
      for (let i = 0; i < this.#slots.length; i++) {
        const slot = this.#slots[i]!;
        if (!slot.pending) continue;
        if (minIndex === -1 || slot.rank < this.#slots[minIndex]!.rank) minIndex = i;
      }
      if (minIndex !== -1 && rank > this.#slots[minIndex]!.rank) {
        displacedKey = this.#slots[minIndex]!.key;
        this.#slots[minIndex] = { key, rank, pending: opts.pending };
      } else {
        return { accepted: false, reason: "rate-limit" };
      }
    }
    this.#recordRank(key, rank);
    return displacedKey === undefined ? { accepted: true } : { accepted: true, displacedKey };
  }
}
