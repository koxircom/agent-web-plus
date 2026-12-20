import assert from "node:assert/strict";
import test from "node:test";
import {
  BASE_AT_MENTION_ITEMS,
  buildAtMentionSkillItems,
  extractAtMentionMatch,
  filterAtMentionItems,
  replaceAtMentionText,
} from "./at-mention-plugins.ts";

test("static @ completions retain the existing text insertion catalog", () => {
  assert.deepEqual(BASE_AT_MENTION_ITEMS.map((item) => item.insertText), [
    "@chrome-use ", "@subagent ", "@web_search ", "@playwright ", "@systematic-debugging ",
    "@synology-docker-ops ", "@local-clash-proxy ", "@haier-codex-remote ",
    "@android-automate ", "@llm-wiki ", "@目标: ", "@计划: ", "@待办: ", "@约束: ", "@思路: ", "@验收: ",
  ]);
  assert.equal(filterAtMentionItems("sub")[0].id, "subagent");
  assert.equal(filterAtMentionItems("target")[0].id, "target-goal");
});

test("only Pi skill commands become plain text suggestions", () => {
  const items = buildAtMentionSkillItems([
    { name: "skill:pi-skill", source: "skill", description: "A skill" },
    { name: "chrome-use", source: "skill", description: "Duplicate static id" },
    { name: "extension-command", source: "extension" },
    { name: "prompt-command", source: "prompt" },
    { name: "", source: "skill" },
    null,
  ]);
  assert.deepEqual(items.map((item) => ({ id: item.id, insertText: item.insertText, subtitle: item.subtitle })), [
    { id: "pi-skill", insertText: "@pi-skill ", subtitle: "A skill" },
  ]);
  assert.deepEqual(buildAtMentionSkillItems([]), []);
});

test("@ matching is whitespace scoped and insertion replaces the native selection", () => {
  const text = "before @webTAIL\nselected suffix\nafter";
  const cursor = "before @web".length;
  const selectionEnd = "before @webTAIL\nselected".length;
  const match = extractAtMentionMatch(text, cursor, selectionEnd);
  assert.deepEqual(match, { start: 7, query: "web", cursor, selectionEnd });
  assert.deepEqual(replaceAtMentionText(text, match, "@web_search "), {
    value: "before @web_search  suffix\nafter",
    cursor: "before @web_search ".length,
  });
  assert.equal(extractAtMentionMatch("email@web", 9), null);
  assert.equal(extractAtMentionMatch("prior\n@", 7)?.query, "");
});
