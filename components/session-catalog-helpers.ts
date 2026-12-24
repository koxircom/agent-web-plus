import type { SessionInfo } from "@/lib/types";

export function isUsableSessionPreview(value: string | null | undefined): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return Boolean(trimmed && trimmed !== "(no messages)");
}

/**
 * Overlay a catalogue row onto the session already on screen.
 *
 * Catalogue rows omit optional keys instead of setting them to undefined, so a
 * plain spread can never clear one that stopped being true: a hydrated row drops
 * `detailsPending`, a session that left a worktree drops `branch`/`isWorktree`,
 * and a fork whose parent went away drops `relation`. Reset those from the
 * refreshed row explicitly. Locally applied fields such as an auto-generated
 * title or an optimistic first-message preview survive until the next listing
 * carries a real non-placeholder value.
 */
export function mergeCatalogRow(current: SessionInfo, refreshed: SessionInfo): SessionInfo {
  const preserveFirstMessage =
    !isUsableSessionPreview(refreshed.firstMessage)
    && isUsableSessionPreview(current.firstMessage);
  return {
    ...current,
    ...refreshed,
    firstMessage: preserveFirstMessage ? current.firstMessage : refreshed.firstMessage,
    nativeUpdatedAt: refreshed.nativeUpdatedAt,
    detailsPending: refreshed.detailsPending,
    transient: refreshed.transient,
    submissionPending: refreshed.submissionPending,
    relation: refreshed.relation,
    branch: refreshed.branch,
    isWorktree: refreshed.isWorktree,
  };
}
