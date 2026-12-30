/**
 * Which stored drafts may be removed once a queued submission owns the text.
 *
 * A queued submission clears the composer only while it still owns the draft it
 * was taken from. Everything else — a session switch or promotion that moved the
 * composer, a draft hydration that replaced the text, a registration callback
 * that never arrived — used to leave the sent text in storage, and the next
 * session switch hydrated it back into the input box as if it had never been
 * sent.
 *
 * Pure on purpose: the draft store is injected so this stays testable without a
 * browser.
 */

export interface StoredDraftLike {
  value: string;
  images?: unknown[];
  files?: unknown[];
  references?: unknown[];
}

export interface SubmittedDraftCleanupInput {
  /** Draft key the submission was taken from. */
  submittedDraftKey: string | undefined;
  /** Exact composer text that was submitted. */
  submittedValue: string;
  /** Draft key the composer owns right now. */
  currentDraftKey: string | undefined;
  /** Live composer text right now. */
  currentComposerValue: string;
}

/**
 * True when a stored draft is nothing but the text that was just submitted and
 * is not what the composer is showing right now.
 */
export function isRemovableSubmittedDraft(
  stored: StoredDraftLike | null | undefined,
  input: SubmittedDraftCleanupInput,
  key: string,
): boolean {
  if (!stored) return false;
  if (stored.value !== input.submittedValue) return false;
  // Anything besides the text belongs to the user, not to this submission.
  if ((stored.images?.length ?? 0) > 0) return false;
  if ((stored.files?.length ?? 0) > 0) return false;
  if ((stored.references?.length ?? 0) > 0) return false;
  // Never delete a draft the composer is showing: it may be a re-typed message.
  if (key === input.currentDraftKey && input.currentComposerValue === stored.value) return false;
  return true;
}

/**
 * Keys whose stored draft holds exactly the submitted text.
 *
 * Both the draft the submission came from and the one the composer owns now are
 * considered, because a promotion can move an uncleared draft to the new
 * session key.
 */
export function selectRemovableSubmittedDraftKeys(
  input: SubmittedDraftCleanupInput,
  readDraft: (key: string) => StoredDraftLike | null | undefined,
): string[] {
  const keys: string[] = [];
  for (const key of new Set([input.submittedDraftKey, input.currentDraftKey])) {
    if (!key) continue;
    if (!isRemovableSubmittedDraft(readDraft(key), input, key)) continue;
    keys.push(key);
  }
  return keys;
}
