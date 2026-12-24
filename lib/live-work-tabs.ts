export const SWARM_WORK_TAB_ID = "panel:swarm";
export const SUBAGENTS_WORK_TAB_ID = "panel:subagents";
export const PHONE_SCREEN_WORK_TAB_ID = "panel:phone-screen";

export type WorkPanelKind = "swarm" | "subagents" | "phone";

export function workPanelTabId(kind: WorkPanelKind): string {
  if (kind === "swarm") return SWARM_WORK_TAB_ID;
  if (kind === "phone") return PHONE_SCREEN_WORK_TAB_ID;
  return SUBAGENTS_WORK_TAB_ID;
}

export function isWorkPanelTabId(
  id: string | null | undefined,
): id is typeof SWARM_WORK_TAB_ID | typeof SUBAGENTS_WORK_TAB_ID | typeof PHONE_SCREEN_WORK_TAB_ID {
  return id === SWARM_WORK_TAB_ID || id === SUBAGENTS_WORK_TAB_ID || id === PHONE_SCREEN_WORK_TAB_ID;
}

export function workPanelKindOfTab(id: string | null | undefined): WorkPanelKind | null {
  if (id === SWARM_WORK_TAB_ID) return "swarm";
  if (id === SUBAGENTS_WORK_TAB_ID) return "subagents";
  if (id === PHONE_SCREEN_WORK_TAB_ID) return "phone";
  return null;
}

export function nextActiveTabAfterClose(params: {
  closingId: string;
  fileTabIds: readonly string[];
  terminalTabIds: readonly string[];
  workTabIds: readonly string[];
}): string | null {
  const { closingId, fileTabIds, terminalTabIds, workTabIds } = params;
  const remainingFiles = fileTabIds.filter((id) => id !== closingId);
  const remainingTerminals = terminalTabIds.filter((id) => id !== closingId);
  const remainingWork = workTabIds.filter((id) => id !== closingId);
  return remainingWork.at(-1) ?? remainingTerminals.at(-1) ?? remainingFiles.at(-1) ?? null;
}

export function hasAnyOpenPanelTab(params: {
  fileTabIds: readonly string[];
  terminalTabIds: readonly string[];
  workTabIds: readonly string[];
}): boolean {
  return params.fileTabIds.length > 0 || params.terminalTabIds.length > 0 || params.workTabIds.length > 0;
}
