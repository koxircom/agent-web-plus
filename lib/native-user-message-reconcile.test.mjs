import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { reconcileUserMessage, stripDimensionNotes } = await jiti.import(
  "./native-user-message-reconcile.ts",
);

test("reconcileUserMessage replaces optimistic text/image message and skips duplicate authoritative SSE", () => {
  assert.equal(
    stripDimensionNotes("hello\n[Image: original 2000x1000]"),
    "hello",
  );

  const optimistic = {
    role: "user",
    __piEnhOptimistic: true,
    content: [
      { type: "text", text: "check this" },
      { type: "image", data: "x" },
    ],
  };
  const systemTail = { role: "system", content: "meta" };
  const serverMsg = {
    id: "srv-1",
    role: "user",
    content: [
      { type: "text", text: "check this\n[Image: original 2048x1024]" },
      { type: "image", data: "resized" },
    ],
  };

  const replaced = reconcileUserMessage([optimistic, systemTail], serverMsg);
  assert.equal(replaced.length, 2);
  assert.equal(replaced[0], serverMsg);
  assert.equal(replaced[1], systemTail);

  const duplicate = reconcileUserMessage([serverMsg], { ...serverMsg });
  assert.equal(duplicate.length, 1);

  const historicSameText = { role: "user", content: "same" };
  const appended = reconcileUserMessage([historicSameText], {
    role: "user",
    content: "same",
  });
  assert.equal(appended.length, 2);
});
