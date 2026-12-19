const MODE_KEYS = new Set([
  "version", "mode", "goal", "toolsBeforePlan", "pausePending", "paused",
  "goalElapsedMs", "goalActiveSinceMs",
]);

/** Format only the known composer protocol. Other extension JSON is left intact. */
export function formatComposerStatusText(text: string, strip: boolean): string {
  const blocks: Array<{ start: number; end: number; raw: string }> = [];
  let quoted = false, escaped = false, depth = 0, start = -1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === "{") { if (depth++ === 0) start = i; }
    else if (ch === "}" && depth > 0 && --depth === 0 && start >= 0) {
      blocks.push({ start, end: i + 1, raw: text.slice(start, i + 1) });
      start = -1;
    }
  }

  let result = text, matched = false;
  for (const block of blocks.reverse()) {
    let value: unknown;
    try { value = JSON.parse(block.raw); } catch { continue; }
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const state = value as Record<string, unknown>;
    if (state.version !== 1 || !["normal", "plan", "goal"].includes(String(state.mode)) ||
        typeof state.mode !== "string" || Object.keys(state).some(key => !MODE_KEYS.has(key))) continue;
    matched = true;
    let replacement = "";
    if (!strip && state.mode === "plan") replacement = "计划模式";
    if (!strip && state.mode === "goal") {
      const goal = typeof state.goal === "string" ? state.goal.trim() : "";
      const clean = goal.replace(/\\n/g, "\n").replace(/^[ \t]*>[ \t]*/gm, "")
        .replace(/^[ \t]*&gt;[ \t]*/gm, "").replace(/\*\*([^*]+)\*\*/g, "$1")
        .replace(/\*([^*]+)\*/g, "$1").replace(/__([^_]+)__/g, "$1")
        .replace(/_([^_]+)_/g, "$1").replace(/~~([^~]+)~~/g, "$1")
        .replace(/`([^`]+)`/g, "$1").replace(/^[ \t]*#{1,6}[ \t]+/gm, "")
        .replace(/\r?\n+/g, " ").replace(/[ \t]+(?:>|&gt;)[ \t]*/g, " ")
        .replace(/\s{2,}/g, " ").trim();
      replacement = goal ? `目标: ${clean}` : "目标模式";
    }
    result = result.slice(0, block.start) + replacement + result.slice(block.end);
  }
  return matched ? result.trim().replace(/([|·•,])\s*(?:[|·•,]\s*)+/g, "$1 ")
    .replace(/^[\s|·•,]+/, "").replace(/[\s|·•,]+$/, "").replace(/\s{2,}/g, " ").trim() : text;
}
