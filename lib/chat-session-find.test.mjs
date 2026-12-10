import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  extractSearchableMessageText,
  findInLoadedMessages,
  mergeRemoteSessionFindMatches,
} from "./chat-session-find.ts";
import { searchSingleSessionContents } from "./session-search.ts";

test("extractSearchableMessageText skips binary blocks and collects text/thinking/output", () => {
  const text = extractSearchableMessageText({
    role: "assistant",
    content: [
      { type: "thinking", thinking: "checking alpha token" },
      { type: "text", text: "Hello Alpha World" },
      { type: "image", data: "iVBORw0KGgoAAAANSUhEUg==", mimeType: "image/png" },
    ],
  });
  assert.match(text, /checking alpha token/);
  assert.match(text, /Hello Alpha World/);
  assert.doesNotMatch(text, /iVBOR/);
});

test("findInLoadedMessages scans multiple occurrences chronologically per entryId", () => {
  const messages = [
    { role: "user", content: [{ type: "text", text: "Deploy alpha to alpha cluster" }] },
    { role: "assistant", content: "No hit here" },
    { role: "assistant", content: "Confirmed Alpha rollout" },
  ];
  const matches = findInLoadedMessages(messages, ["e1", "e2", "e3"], "alpha");
  assert.equal(matches.length, 3);
  assert.deepEqual(
    matches.map((m) => ({ key: m.key, entryId: m.entryId, occ: m.occurrenceInEntry, loaded: m.loaded })),
    [
      { key: "e1#0", entryId: "e1", occ: 0, loaded: true },
      { key: "e1#1", entryId: "e1", occ: 1, loaded: true },
      { key: "e3#0", entryId: "e3", occ: 0, loaded: true },
    ],
  );
});

test("mergeRemoteSessionFindMatches prepends unloaded older hits and deduplicates loaded entries", () => {
  const local = findInLoadedMessages(
    [{ role: "assistant", content: "recent match alpha" }],
    ["loaded-1"],
    "alpha",
  );
  const merged = mergeRemoteSessionFindMatches(
    local,
    [
      { entryId: "old-1" },
      { entryId: "old-1" },
      { entryId: "loaded-1" },
      { entryId: "old-2" },
    ],
    new Set(["loaded-1"]),
  );
  assert.deepEqual(
    merged.map((m) => ({ key: m.key, entryId: m.entryId, loaded: m.loaded })),
    [
      { key: "remote:old-1", entryId: "old-1", loaded: false },
      { key: "remote:old-2", entryId: "old-2", loaded: false },
      { key: "loaded-1#0", entryId: "loaded-1", loaded: true },
    ],
  );
});

test("searchSingleSessionContents returns chronological entry matches for a single session file", async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "awp-single-search-"));
  try {
    const filePath = path.join(tmpDir, "session.jsonl");
    const lines = [
      JSON.stringify({ type: "session", version: 1, id: "sess-1" }),
      JSON.stringify({
        type: "message",
        id: "m1",
        message: { role: "user", content: [{ type: "text", text: "First needle occurrence" }] },
      }),
      JSON.stringify({
        type: "message",
        id: "m2",
        message: { role: "assistant", content: [{ type: "text", text: "Unrelated line" }] },
      }),
      JSON.stringify({
        type: "message",
        id: "m3",
        message: { role: "assistant", content: [{ type: "text", text: "Second NEEDLE occurrence" }] },
      }),
    ];
    writeFileSync(filePath, `${lines.join("\n")}\n`, "utf8");
    const session = {
      id: "sess-1",
      path: filePath,
      cwd: tmpDir,
      name: "Search test",
      created: "2026-12-10T00:00:00Z",
      modified: "2026-12-10T00:01:00Z",
      messageCount: 3,
    };
    const res = await searchSingleSessionContents(session, "needle");
    assert.equal(res.truncated, false);
    assert.deepEqual(
      res.results.map((r) => ({ entryId: r.entryId, match: r.match })),
      [
        { entryId: "m1", match: "needle" },
        { entryId: "m3", match: "NEEDLE" },
      ],
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
