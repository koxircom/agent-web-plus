import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const { isUsableSessionPreview, mergeCatalogRow } = await jiti.import("../components/session-catalog-helpers.ts");
const { resolveTopbarSessionTitle } = await jiti.import("../components/app-shell/AppShellToolbar.tsx");

function sessionRow(overrides = {}) {
  return {
    id: "sess-1",
    path: "/tmp/sess-1.jsonl",
    cwd: "/workspace",
    created: "2026-12-21T00:00:00Z",
    modified: "2026-12-21T00:00:00Z",
    messageCount: 0,
    firstMessage: "",
    ...overrides,
  };
}

test("isUsableSessionPreview rejects empty and (no messages) placeholders", () => {
  assert.equal(isUsableSessionPreview(""), false);
  assert.equal(isUsableSessionPreview("   "), false);
  assert.equal(isUsableSessionPreview(null), false);
  assert.equal(isUsableSessionPreview(undefined), false);
  assert.equal(isUsableSessionPreview("(no messages)"), false);
  assert.equal(isUsableSessionPreview("帮我规划周末去杭州西湖一日游"), true);
});

test("mergeCatalogRow preserves optimistic firstMessage against empty or placeholder refreshes", () => {
  const optimistic = sessionRow({ firstMessage: "帮我规划周末去杭州西湖一日游" });
  assert.equal(mergeCatalogRow(optimistic, sessionRow({ firstMessage: "" })).firstMessage, "帮我规划周末去杭州西湖一日游");
  assert.equal(mergeCatalogRow(optimistic, sessionRow({ firstMessage: "(no messages)" })).firstMessage, "帮我规划周末去杭州西湖一日游");
  assert.equal(mergeCatalogRow(optimistic, sessionRow({ firstMessage: undefined })).firstMessage, "帮我规划周末去杭州西湖一日游");
  assert.equal(
    mergeCatalogRow(optimistic, sessionRow({ messageCount: 1, firstMessage: "真实首条消息" })).firstMessage,
    "真实首条消息",
  );
  assert.equal(resolveTopbarSessionTitle({ id: "sess-1", name: undefined, firstMessage: "(no messages)" }), null);
  assert.equal(
    resolveTopbarSessionTitle(mergeCatalogRow(optimistic, sessionRow({ firstMessage: "(no messages)" }))),
    "帮我规划周末去杭州西湖一日游",
  );
});

test("retained pending submissions keep preview title instead of flashing 待核实的提交", async () => {
  const lists = await readFile(new URL("../components/app-shell/useAppShellSessionLists.ts", import.meta.url), "utf8");
  const appShell = await readFile(new URL("../components/AppShell.tsx", import.meta.url), "utf8");
  const sidebar = await readFile(new URL("../components/SessionSidebar.tsx", import.meta.url), "utf8");

  assert.doesNotMatch(lists, /name:\s*"待核实的提交"/);
  assert.ok(lists.includes(String.raw`const previewTitle = row.message.replace(/\s+/g, " ").trim().slice(0, 160);`));
  assert.match(lists, /name:\s*previewTitle \? undefined : "新会话"/);
  assert.match(lists, /isUsableSessionPreview\(serverMatch\.firstMessage\)/);

  assert.match(appShell, /!isUsableSessionPreview\(full\.firstMessage\)/);
  assert.match(appShell, /isUsableSessionPreview\(session\.firstMessage\) \? undefined : "新会话"/);
  assert.match(sidebar, /displayFirstMessage !== title/);
});
