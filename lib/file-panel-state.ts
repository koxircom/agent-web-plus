export const SESSION_FILE_PANEL_KEY = "pi-enh-session-panel-states-v1";
export function readSessionFilePanelState(storage: Pick<Storage, "getItem">, id: string): boolean {
  try { const value = JSON.parse(storage.getItem(SESSION_FILE_PANEL_KEY) || "{}"); return value?.[id] === true; }
  catch { return false; }
}
export function saveSessionFilePanelState(storage: Pick<Storage, "getItem" | "setItem">, id: string, open: boolean): void {
  try {
    const value = JSON.parse(storage.getItem(SESSION_FILE_PANEL_KEY) || "{}");
    const states = value && typeof value === "object" && !Array.isArray(value) ? value : {};
    if (states[id] === open) return;
    storage.setItem(SESSION_FILE_PANEL_KEY, JSON.stringify({ ...states, [id]: open }));
  } catch { /* Optional preference storage never changes panel behavior. */ }
}
