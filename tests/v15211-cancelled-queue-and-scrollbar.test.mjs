import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createJiti } from "jiti";

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

test("v1.52.11 hides explicitly cancelled observations from queue tray via hiddenKeys", async () => {
  const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
  const { selectQueueRetainedSubmissions } = await jiti.import(path.join(ROOT, "lib/prompt-observation.ts"));
  const keyFn = (s, r) => JSON.stringify([s, r]);
  const rows = [
    { sessionId: "s1", requestId: "cancelled-1", message: "m", status: "uncertain", createdAt: 10, terminalObserved: true },
    { sessionId: "s1", requestId: "uncertain-2", message: "m", status: "uncertain", createdAt: 20, terminalObserved: true },
  ];
  const settled = new Set([keyFn("s1", "cancelled-1"), keyFn("s1", "uncertain-2")]);
  const hidden = new Set([keyFn("s1", "cancelled-1")]);
  const visible = selectQueueRetainedSubmissions(rows, 100, settled, keyFn, hidden);
  assert.deepEqual(visible.map((r) => r.requestId), ["uncertain-2"]);

  const rec = read("hooks/use-agent-session/usePendingSubmissionRecovery.ts");
  assert.match(rec, /const \[cancelledKeys, setCancelledKeys\] = useState/);
  assert.match(rec, /receipt\.status === "cancelled" && !row\.sessionId\.startsWith\("codex:"\)/);
  assert.match(rec, /onCancelledObserved\?\.\(row\)/);
});

test("v1.52.11 unifies sidebar and chat scrollbar pill width to 6px integer and scroll-only visibility", () => {
  const hook = read("hooks/useScrollbarVisibility.ts");
  assert.doesNotMatch(hook, /addEventListener\("pointerenter"/);
  assert.doesNotMatch(hook, /addEventListener\("pointerleave"/);
  assert.match(hook, /addEventListener\("scroll", onScroll, \{ passive: true \}\)/);

  const globals = read("app/globals.css");
  assert.match(globals, /border:\s*1px solid transparent;/);
  assert.match(globals, /\[data-pi-native-scroll-owner\]::-webkit-scrollbar-thumb,[\s\S]*?border-width:\s*1px;/);

  const sidebar = read("app/sidebar-tag-overrides.css");
  assert.match(sidebar, /\[data-pi-native-session-scroll\]::-webkit-scrollbar-thumb\s*\{[^}]*background-color:\s*transparent;/);
  assert.match(sidebar, /\[data-pi-native-session-scroll\]\.scrollbar-visible::-webkit-scrollbar-thumb\s*\{/);
  assert.doesNotMatch(sidebar, /border-width:\s*3\.5px;/);
  assert.doesNotMatch(sidebar, /border-width:\s*3px;/);
});
