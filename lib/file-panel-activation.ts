/** File-panel opening authorization, independent of rendering and arbitrary timers. */
export function createFilePanelActivation<T extends object>({
  hasSelection,
}: { hasSelection: () => boolean }) {
  const contacts = new Set<number>();
  let pointer: { id: number; type: string; target: T | null; x: number; y: number; invalid: boolean; complete: boolean } | null = null;
  let keyboard: T | null = null;
  let scope: { allowed: boolean; event: { readonly eventPhase: number; readonly isTrusted: boolean } } | null = null;
  const invalidate = () => { if (pointer) pointer.invalid = true; if (scope) scope.allowed = false; keyboard = null; };
  return {
    pointerDown(id: number, type: string, target: T | null, x: number, y: number, primary: boolean, button: number) {
      const touch = type === "touch" || type === "pen";
      // A browser-declared new primary down starts a genuinely new sequence,
      // even when Android consumed the previous system gesture's releases.
      if (primary) contacts.clear();
      if (!contacts.size) pointer = { id, type, target, x, y, invalid: hasSelection() || !target || button !== 0, complete: false };
      if (touch) contacts.add(id);
      if (contacts.size > 1 || !primary) invalidate();
      keyboard = null; scope = null;
    },
    pointerMove(id: number, x: number, y: number) {
      if (pointer && (pointer.id !== id || Math.hypot(x - pointer.x, y - pointer.y) > 10)) invalidate();
    },
    pointerUp(id: number, target: T | null) {
      contacts.delete(id);
      if (!pointer || pointer.id !== id || contacts.size || pointer.target !== target || hasSelection()) { invalidate(); return; }
      pointer.complete = true;
    },
    pointerCancel(id: number) { contacts.delete(id); invalidate(); },
    contextMenu() { invalidate(); },
    selectionChanged() { if (hasSelection()) invalidate(); },
    keyboardDown(target: T | null, trusted: boolean, key: string) {
      if (trusted && (key === "Enter" || key === " ") && !hasSelection()) {
        contacts.clear(); keyboard = target; pointer = null; scope = null;
      }
    },
    click(target: T | null, trusted: boolean, detail: number, event: { readonly eventPhase: number; readonly isTrusted: boolean }) {
      const pointerClick = !!pointer && pointer.complete && !pointer.invalid && pointer.target === target;
      const keyboardClick = detail === 0 && keyboard === target && target !== null;
      scope = { event, allowed: trusted && !contacts.size && !hasSelection() && (pointerClick || keyboardClick) };
      pointer = null; keyboard = null;
      // Native eventPhase returns to NONE after dispatch. Authorization cannot
      // escape this one event, including through delayed legacy adapters.
      // No timer/microtask: native capture and bubble may have a checkpoint between them.
    },
    consume() {
      if (!scope?.allowed || !scope.event.isTrusted || scope.event.eventPhase === 0 || hasSelection()) return false;
      scope.allowed = false;
      return true;
    },
    reset() { contacts.clear(); pointer = null; keyboard = null; scope = null; },
  };
}
