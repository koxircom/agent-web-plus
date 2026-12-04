import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = [
  await readFile(new URL("./SessionSidebar.tsx", import.meta.url), "utf8"),
  await readFile(new URL("./session-sidebar/SessionSidebarPrimitives.tsx", import.meta.url), "utf8"),
  await readFile(new URL("./session-sidebar/SessionSidebarWorktreeSwitcher.tsx", import.meta.url), "utf8"),
  await readFile(new URL("./session-sidebar/useSessionSidebarWorktreeActions.ts", import.meta.url), "utf8"),
].join("\n");

test("uses the server-resolved current worktree identity", () => {
  assert.match(source, /currentWorktreePath: string \| null/);
  assert.match(
    source,
    /const currentWorktree =[\s\S]*?worktreeState\.currentWorktreePath[\s\S]*?worktree\.path === worktreeState\.currentWorktreePath/,
  );
  assert.match(source, /if \(currentWorktreePath === path\) setSelectedCwd\(worktreeState\.projectRoot\)/);
  assert.doesNotMatch(source, /const isCurrent = wt\.path === selectedCwd/);
});
