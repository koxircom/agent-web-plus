import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { fsCache: false });
const { buildSessionContext } = await jiti.import("./session-context.ts");
const { buildSessionDetailSnapshot } = await jiti.import("./session-detail-snapshot.ts");
const question = { type: "message", message: { role: "user", content: "fixture question" } };
const model = { type: "model_change", provider: "fixture", modelId: "fixture-model" };
const result = { type: "message", message: { role: "toolResult", toolName: "read", toolCallId: "fixture", content: [] } };

function chain(...bodies) {
  return bodies.map((body, i) => ({
    ...body, id: String(i + 1), parentId: i ? String(i) : null, timestamp: "2026-01-01T00:00:00Z",
  }));
}

function detail(entries, leaf = entries.at(-1)?.id ?? null) {
  const manager = {
    getEntries: () => entries, getLeafId: () => leaf, getTree: () => [],
    getHeader: () => null, getSessionName: () => "fixture",
  };
  return buildSessionDetailSnapshot(manager, {
    filePath: "synthetic", sessionId: "fixture", sourceId: "fixture", fingerprint: "in-memory",
    summaryTree: true, deferThinking: true, deferToolResults: true, deferToolResultImages: true, tail: 50,
  }).context;
}

for (const [kind, body] of [["model changes", model], ["orphaned tool results", result]]) {
  test("initial detail includes the question before 300 " + kind, () => {
    const entries = chain(question, ...Array(300).fill(body));
    const view = detail(entries);
    assert.equal(view.messages[0]?.role, "user");
    assert.equal(view.messages[0]?.content, "fixture question");
    assert.equal(view.oldestEntryId, "1");
    assert.equal(view.hasMore, false);
    assert.deepEqual(view.entryIds, body === result ? entries.map(entry => entry.id) : ["1"]);
  });
}

test("earlier page joins at the recovered prompt, and explicit context reads keep the old raw cap", () => {
  const entries = chain(question, question, ...Array(300).fill(model));
  const view = detail(entries);
  assert.deepEqual(view.entryIds, ["2"]);
  assert.equal(view.hasMore, true);
  const previous = buildSessionContext(entries, entries.at(-1).id, { tail: 50, before: view.oldestEntryId, excludeLeaf: true });
  assert.deepEqual(previous.entryIds, ["1"]);
  assert.equal(previous.hasMore, false);

  const page = buildSessionContext(entries, entries.at(-1).id, { tail: 50, before: null, excludeLeaf: false });
  assert.deepEqual(page.entryIds, []);
  assert.equal(page.oldestEntryId, "3");
  assert.equal(page.hasMore, true);
  // A before-page consisting entirely of orphan results retains its exact old boundary as well.
  const tools = chain(question, ...Array(300).fill(result), question);
  const olderTools = buildSessionContext(tools, "302", { tail: 50, before: "302", excludeLeaf: true });
  assert.deepEqual(olderTools.entryIds, tools.slice(1, -1).map(e => e.id));
  assert.equal(olderTools.oldestEntryId, "2");
  assert.equal(olderTools.hasMore, true);
});

test("lookback reaches at most 50 extra parents and leaves the original cursor on a miss", () => {
  const atLimit = chain(question, ...Array(349).fill(model));
  assert.deepEqual(detail(atLimit).entryIds, ["1"]);
  const beyondLimit = chain(question, ...Array(350).fill(model));
  const view = detail(beyondLimit);
  assert.deepEqual(view.entryIds, []);
  assert.equal(view.oldestEntryId, "52");
  assert.equal(view.hasMore, true);
});

test("nonstandard detail sizes retain their existing raw limit", () => {
  for (const [tail, cap] of [[1, 200], [250, 1500]]) {
    const entries = chain(question, ...Array(cap).fill(model));
    const view = buildSessionContext(entries, entries.at(-1).id, { tail });
    assert.deepEqual(view.entryIds, []);
    assert.equal(view.oldestEntryId, "2");
    assert.equal(view.hasMore, true);
  }
});

test("null leaves, other branches, missing parents and cyclic ancestry cannot supply a prompt", () => {
  assert.deepEqual(detail([]).entryIds, []);
  assert.deepEqual(detail(chain(question), null).entryIds, []);
  const entries = chain(...Array(301).fill(model), question);
  assert.deepEqual(detail(entries, "301").entryIds, []);
  entries[0].parentId = "missing";
  assert.deepEqual(detail(entries, "301").entryIds, []);
  entries[0].parentId = "301";
  const cyclic = detail(entries, "301");
  assert.deepEqual(cyclic.entryIds, []);
  assert.equal(cyclic.oldestEntryId, "2");
});

test("ordinary long detail retains the newest 50 messages in order", () => {
  const entries = chain(...Array(2000).fill(question));
  const view = detail(entries);
  assert.deepEqual(view.entryIds, entries.slice(-50).map(e => e.id));
  assert.equal(view.oldestEntryId, "1951");
  assert.equal(view.hasMore, true);
});
