import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const mod = await jiti.import("./NativeQuoteAnnotations.tsx");
const annotationStore = await jiti.import("../lib/native-quote-annotations-store.ts");
const source = fs.readFileSync(new URL("./NativeQuoteAnnotations.tsx", import.meta.url), "utf8");

const {
  ANNOTATION_STORAGE_PREFIX,
  normalizeAnnotationText,
  readAnnotationsFromStorage,
  writeAnnotationsToStorage,
  commitAnnotationSnapshotToStorage,
  serializeAnnotations,
  consumeMatchingAnnotationSnapshot,
  prepareAnnotationSubmission,
  computeAnnotationPopoverPosition,
  computeAnnotationListPosition,
} = mod;

function createStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem(k) {
      return store.has(k) ? store.get(k) : null;
    },
    setItem(k, v) {
      store.set(k, String(v));
    },
  };
}

test("normalizeAnnotationText strips pi_annotations tags and normalizes newlines", () => {
  assert.equal(normalizeAnnotationText("  <pi_annotations>hello\r\nworld</pi_annotations>  "), "hello\nworld");
  assert.equal(normalizeAnnotationText(null), "");
});

test("storage helpers persist and validate per-session annotations", () => {
  const storage = createStorage({
    [`${ANNOTATION_STORAGE_PREFIX}s1`]: JSON.stringify([
      { id: "1", quote: "  line1\r\nline2  ", comment: " note ", createdAt: 123 },
      { id: "2", quote: "   ", comment: "empty quote skipped" },
      null,
    ]),
  });
  const items = readAnnotationsFromStorage("s1", storage);
  assert.equal(items.length, 1);
  assert.equal(items[0].quote, "line1\nline2");
  assert.equal(items[0].comment, "note");

  writeAnnotationsToStorage("s2", [{ id: "a", quote: "q", comment: "c", createdAt: 1 }], storage);
  assert.equal(readAnnotationsFromStorage("s2", storage).length, 1);
});

test("serializeAnnotations formats multi-line quotes, comments, and body", () => {
  const items = [
    { id: "1", quote: "first line\nsecond line", comment: "comment 1\ncomment 2", createdAt: 1 },
    { id: "2", quote: "another quote", comment: "", createdAt: 2 },
  ];
  const output = serializeAnnotations(items, "  user question  ");
  assert.equal(
    output,
    [
      "> **引用 [1]**：first line",
      "> second line",
      "> **注释**：comment 1",
      "> comment 2",
      "",
      "> **引用 [2]**：another quote",
      "",
      "user question",
    ].join("\n"),
  );
  assert.equal(serializeAnnotations([], "  only body "), "only body");
});

test("prepareAnnotationSubmission respects plugin state, snapshot matching, and commit idempotency", () => {
  const items = [
    { id: "1", quote: "q1", comment: "c1", createdAt: 1 },
    { id: "2", quote: "q2", comment: "c2", createdAt: 2 },
  ];
  assert.equal(prepareAnnotationSubmission(items, "send", "hi", false, "s1", () => {}), null);
  assert.equal(prepareAnnotationSubmission([], "send", "hi", true, "s1", () => {}), null);

  let commits = 0;
  let captured = null;
  const prep = prepareAnnotationSubmission(items, "followup", "body", true, "s1", (snapshot, sid) => {
    commits += 1;
    captured = { snapshot, sid };
  });
  assert.ok(prep);
  assert.equal(prep.kind, "followup");
  assert.match(prep.text, /> \*\*引用 \[1\]\*\*：q1/);
  prep.commit();
  prep.commit();
  assert.equal(commits, 1);
  assert.equal(captured.sid, "s1");
  assert.equal(captured.snapshot.length, 2);

  // Only exact unchanged snapshot entries are consumed; newly edited/added entries stay.
  const current = [
    { id: "1", quote: "q1", comment: "c1", createdAt: 1 },
    { id: "2", quote: "q2", comment: "edited", createdAt: 2 },
    { id: "3", quote: "q3", comment: "", createdAt: 3 },
  ];
  const consumed = consumeMatchingAnnotationSnapshot(current, captured.snapshot);
  assert.deepEqual(consumed.consumedIds, ["1"]);
  assert.deepEqual(consumed.remaining.map((x) => x.id), ["2", "3"]);
});

test("computeAnnotationPopoverPosition avoids covering selected text and composer", () => {
  const chat = { left: 260, right: 1200, top: 48, bottom: 700, width: 940, height: 652 };
  const under = computeAnnotationPopoverPosition(
    { left: 300, right: 500, top: 150, bottom: 180 },
    chat,
    140,
    680,
    48,
  );
  assert.equal(under.top, 188);
  assert.equal(under.left, 300);

  // Near composer bottom -> flips above selection.
  const above = computeAnnotationPopoverPosition(
    { left: 300, right: 500, top: 600, bottom: 630 },
    chat,
    140,
    680,
    48,
  );
  assert.equal(above.top, 452);

  // Narrow mobile viewport centers popover horizontally.
  const narrow = computeAnnotationPopoverPosition(
    { left: 10, right: 320, top: 200, bottom: 240 },
    { left: 0, right: 375, top: 48, bottom: 600, width: 375, height: 552 },
    140,
    580,
    48,
  );
  assert.equal(narrow.width, 351);
  assert.equal(narrow.left, 12);

  const listPos = computeAnnotationListPosition(
    { left: 280, top: 640, bottom: 672 },
    chat,
    200,
    768,
  );
  assert.equal(listPos.top, 432);
  assert.equal(listPos.left, 280);
});

test("an empty host list never erases annotations passively, while explicit allowClear clears storage", () => {
  const store = new Map();
  const storage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  const key = "pi-enh-annotations-v1:s1";
  // The sidebar host persisted a real annotation for this session.
  store.set(key, JSON.stringify([{ id: "a1", quote: "已完成检查", comment: "保留", createdAt: 1 }]));
  // A second host (chat window) hydrates empty and must not wipe it passively.
  mod.writeAnnotationsToStorage("s1", [], storage);
  assert.equal(JSON.parse(store.get(key)).length, 1, "passive empty write must not erase persisted annotations");
  // An explicit removal/commit clears persisted storage cleanly.
  mod.writeAnnotationsToStorage("s1", [], storage, { allowClear: true });
  assert.equal(store.has(key), false, "explicit allowClear must remove the persisted key");
  assert.equal(readAnnotationsFromStorage("s1", storage).length, 0);
  // Storage mocks without removeItem fall back to persisting an empty array.
  const noRemoveStore = new Map([[key, JSON.stringify([{ id: "a1", quote: "q", comment: "", createdAt: 1 }])]]);
  const noRemoveStorage = {
    getItem: (k) => (noRemoveStore.has(k) ? noRemoveStore.get(k) : null),
    setItem: (k, v) => noRemoveStore.set(k, String(v)),
  };
  mod.writeAnnotationsToStorage("s1", [], noRemoveStorage, { allowClear: true });
  assert.deepEqual(JSON.parse(noRemoveStore.get(key)), []);
  // Non-empty writes still persist normally.
  mod.writeAnnotationsToStorage("s1", [{ id: "a2", quote: "新增", comment: "", createdAt: 2 }], storage);
  assert.equal(JSON.parse(store.get(key)).length, 1);
  assert.equal(JSON.parse(store.get(key))[0].id, "a2");
});

test("commitAnnotationSnapshotToStorage clears sent annotations even after session switch and keeps newer ones", () => {
  const store = new Map();
  const storage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  const sid = "acp:f57a1392-fad0-419d-8951-d5c1fd4c9446";
  const key = ANNOTATION_STORAGE_PREFIX + sid;
  const item1 = { id: "a1", quote: "主要架构问题与重构建议", comment: "按建议优化。", createdAt: 1 };
  const item2 = { id: "a2", quote: "新增引用", comment: "待下轮发送", createdAt: 2 };
  store.set(key, JSON.stringify([item1]));

  const cleared = commitAnnotationSnapshotToStorage(sid, [item1], storage);
  assert.deepEqual(cleared.consumedIds, ["a1"]);
  assert.deepEqual(cleared.remaining, []);
  assert.equal(store.has(key), false, "sent annotation must be cleared from storage so resync cannot resurrect it");
  assert.equal(readAnnotationsFromStorage(sid, storage).length, 0);

  // If a newer annotation was added before async commit finished, only the sent snapshot is removed.
  store.set(key, JSON.stringify([item1, item2]));
  const partial = commitAnnotationSnapshotToStorage(sid, [item1], storage);
  assert.deepEqual(partial.consumedIds, ["a1"]);
  assert.deepEqual(partial.remaining.map((x) => x.id), ["a2"]);
  assert.deepEqual(readAnnotationsFromStorage(sid, storage).map((x) => x.id), ["a2"]);
});

test("session annotation store broadcasts explicit updates and scopes bridge fallback by session", () => {
  const received = [];
  const unsub = annotationStore.subscribeSessionAnnotations((sid, items) => {
    received.push({ sid, count: items.length });
  });
  const unregBridge = annotationStore.registerNativeAnnotationBridge({
    list: () => [{ id: "b1" }],
    sessionId: () => "other-session",
    prepareSubmission: () => null,
  });
  try {
    annotationStore.publishSessionAnnotations("s-sync", []);
    assert.deepEqual(received, [{ sid: "s-sync", count: 0 }]);
    assert.equal(annotationStore.getNativeAnnotationCount("s-sync"), 0, "bridge from another session must not leak count");
    assert.equal(annotationStore.getNativeAnnotationCount("other-session"), 1, "matching session bridge still reports live count");
  } finally {
    unsub();
    unregBridge();
  }
});

test("annotation count prefers the authoritative live host and falls back to persisted state", () => {
  const store = new Map();
  globalThis.window = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    addEventListener() {},
    removeEventListener() {},
  };
  try {
    const sid = "sess-count";
    // No host registered yet, but a refresh restored one persisted annotation.
    store.set("pi-enh-annotations-v1:" + sid, JSON.stringify([{ id: "r1", quote: "恢复", comment: "", createdAt: 1 }]));
    assert.equal(annotationStore.getAnnotationCountFor(sid), 1, "persisted annotations keep Send enabled");
    // A live host outranks the persisted copy.
    const owner = { list: () => [{ id: "l1" }, { id: "l2" }] };
    const unregister = annotationStore.registerAnnotationOwner(sid, owner);
    assert.equal(annotationStore.getAnnotationCountFor(sid), 2, "live host wins");
    unregister();
    // The persisted list is still the user's annotation, so it keeps counting.
    assert.equal(annotationStore.getAnnotationCountFor(sid), 1, "persisted annotation survives host unmount");
    store.delete("pi-enh-annotations-v1:" + sid);
    assert.equal(annotationStore.getAnnotationCountFor(sid), 0, "no host and no persisted list yields zero");
  } finally {
    delete globalThis.window;
  }
});

test("NativeQuoteAnnotations marks native ownership and exports expected window bridges", () => {
  assert.match(source, /data-native-owner="true"/);
  assert.match(source, /__PI_ENH_PREPARE_ANNOTATION_SUBMISSION__/);
  assert.match(source, /__PI_ENH_ANNOTATIONS__/);
  assert.match(source, /__PI_ENH_OPEN_ANNOTATION_EDITOR__/);
  assert.match(source, /pi-web:native-selection-action/);
  assert.match(source, /pi-enh-composer-submission-state-change/);
  assert.match(source, /registerNativeAnnotationBridge/);
});