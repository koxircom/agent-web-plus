import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { isRemovableSubmittedDraft, selectRemovableSubmittedDraftKeys } = await jiti.import("./submitted-draft-cleanup.ts");

const input = (overrides = {}) => ({
  submittedDraftKey: "session-a",
  submittedValue: "已发送的消息",
  currentDraftKey: "session-b",
  currentComposerValue: "",
  ...overrides,
});

test("a stored draft holding exactly the submitted text is removable", () => {
  assert.equal(isRemovableSubmittedDraft({ value: "已发送的消息" }, input(), "session-a"), true);
});

test("a draft with any attachment, file or reference is never touched", () => {
  assert.equal(isRemovableSubmittedDraft({ value: "已发送的消息", images: [{}] }, input(), "session-a"), false);
  assert.equal(isRemovableSubmittedDraft({ value: "已发送的消息", files: [{}] }, input(), "session-a"), false);
  assert.equal(isRemovableSubmittedDraft({ value: "已发送的消息", references: [{}] }, input(), "session-a"), false);
});

test("a draft the composer is showing right now is never removed", () => {
  // Same key, same text, and it is on screen: it may be a re-typed message.
  assert.equal(
    isRemovableSubmittedDraft({ value: "已发送的消息" }, input({ currentDraftKey: "session-a", currentComposerValue: "已发送的消息" }), "session-a"),
    false,
  );
});

test("a different text, or no draft at all, is left alone", () => {
  assert.equal(isRemovableSubmittedDraft({ value: "别的草稿" }, input(), "session-a"), false);
  assert.equal(isRemovableSubmittedDraft(null, input(), "session-a"), false);
  assert.equal(isRemovableSubmittedDraft(undefined, input(), "session-a"), false);
});

test("both the submitted key and the key the composer moved to are considered", () => {
  const drafts = new Map([
    ["session-a", { value: "已发送的消息" }],
    ["session-b", { value: "已发送的消息" }],
  ]);
  assert.deepEqual(
    selectRemovableSubmittedDraftKeys(input(), (key) => drafts.get(key)),
    ["session-a", "session-b"],
  );
});

test("a composer that already shows the submitted text keeps its own draft", () => {
  const drafts = new Map([
    ["session-a", { value: "已发送的消息" }],
    ["session-b", { value: "已发送的消息" }],
  ]);
  assert.deepEqual(
    selectRemovableSubmittedDraftKeys(input({ currentComposerValue: "已发送的消息" }), (key) => drafts.get(key)),
    ["session-a"],
  );
});

test("the queued send clears the composer and falls back to the stored draft", async () => {
  const source = await readFile(new URL("../ChatInput.tsx", import.meta.url), "utf8");
  // The clear no longer depends on the composer still owning the draft it sent from.
  assert.match(source, /const submittedDraftKey = draftKeyRef\.current;/);
  assert.match(source, /const submittedComposerValue = valueRef\.current;/);
  assert.match(source, /if \(identity\.durable !== false\) clearSubmittedComposer\(\);/);
  // An admitted submission that never got a durable registration still clears.
  assert.match(source, /clearSubmittedComposer\(\);\s*\n\s*\/\/ Return a re-edited queued message/);
  assert.match(source, /selectRemovableSubmittedDraftKeys\(/);
});
