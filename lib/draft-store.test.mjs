import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  clearDraft,
  flushDraftPersistence,
  persistDraftNow,
  getDraft,
  getLatestDraftForEngine,
  mergeRestoredSubmissionDraft,
  mergeRestoredSubmissionText,
  recordEngineComposerOwner,
  rekeyDraft,
  restoreDraftSubmission,
  setDraft,
  wasDraftRecentlyRekeyed,
} = await jiti.import("./draft-store.ts");

function withLocalStorage(run) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const entries = new Map();
  const storage = {
    get length() { return entries.size; },
    key(index) { return Array.from(entries.keys())[index] ?? null; },
    getItem(key) { return entries.get(String(key)) ?? null; },
    setItem(key, value) { entries.set(String(key), String(value)); },
    removeItem(key) { entries.delete(String(key)); },
  };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
  try {
    return run(storage);
  } finally {
    flushDraftPersistence();
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else delete globalThis.localStorage;
  }
}

function makeImage(index) {
  const raw = `img-${String(index).padStart(2, "0")}`;
  return {
    data: Buffer.from(raw, "utf8").toString("base64"),
    mimeType: "image/png",
  };
}

test("restoring a rejected background submission preserves existing draft attachments", () => {
  const key = "draft-background-restore-files";
  const files = [
    { id: "inline", name: "note.txt", type: "text/plain", size: 5, kind: "inline-text", textContent: "hello", status: "ready" },
    { id: "uploaded", name: "report.pdf", type: "application/pdf", size: 12, kind: "upload", serverRelativePath: ".pi-uploads/report.pdf", status: "uploaded" },
  ];
  clearDraft(key);
  setDraft(key, { value: "later draft", images: [makeImage(1)], files });
  const restored = restoreDraftSubmission(key, "rejected original", [makeImage(2)]);
  assert.equal(restored.value, "rejected original\n\nlater draft");
  assert.deepEqual(restored.images, [makeImage(2), makeImage(1)]);
  assert.deepEqual(restored.files, files);
  assert.deepEqual(getDraft(key)?.files, files);
  clearDraft(key);
});

test("rejected attachment snapshots restore cards without parsing ordinary Markdown", () => {
  const key = "draft-rejected-snapshot-fixture";
  const original = { id: "original", name: "note.txt", type: "text/plain", size: 5, kind: "inline-text", textContent: "hello", status: "ready" };
  const later = { id: "later", name: "note.txt", type: "text/plain", size: 5, kind: "inline-text", textContent: "other", status: "ready" };
  const current = { ...original, textContent: "current" };
  const text = "### note.txt\n```\nordinary code, not an attachment\n```";
  clearDraft(key);
  try {
    setDraft(key, { value: "later", images: [], files: [current, later] });
    const restored = restoreDraftSubmission(key, text, undefined, [original]);
    assert.equal(restored.value, `${text}\n\nlater`);
    assert.deepEqual(restored.files, [current, later], "existing IDs win, distinct same-name files remain");
    clearDraft(key);
    const fileOnly = restoreDraftSubmission(key, "", undefined, [original]);
    assert.equal(fileOnly.value, "");
    assert.deepEqual(fileOnly.files, [original]);
  } finally { clearDraft(key); }
});

test("mergeRestoredSubmissionDraft and restoreDraftSubmission preserve all valid images beyond 10 while filtering invalid ones", () => {
  const key = "draft-over-limit-test";
  clearDraft(key);

  const recalledImages = [makeImage(1), makeImage(2)];
  const existingImages = Array.from({ length: 9 }, (_, idx) => makeImage(idx + 3));
  const invalidImage = { data: "not-base64!", mimeType: "image/png" };

  setDraft(key, {
    value: "existing draft text",
    images: existingImages,
  });

  const merged = mergeRestoredSubmissionDraft(
    "recalled text",
    [...recalledImages, invalidImage],
    "existing draft text",
    existingImages,
  );

  assert.equal(merged.value, "recalled text\n\nexisting draft text");
  assert.equal(merged.images.length, 11);
  assert.deepEqual(merged.images, [...recalledImages, ...existingImages]);

  const restored = restoreDraftSubmission(key, "recalled text", [...recalledImages, invalidImage]);
  assert.equal(restored.value, "recalled text\n\nexisting draft text");
  assert.equal(restored.images.length, 11);
  assert.deepEqual(getDraft(key), {
    value: "recalled text\n\nexisting draft text",
    images: [...recalledImages, ...existingImages],
  });

  clearDraft(key);
});

test("rekeyDraft preserves all valid images across provisional and target keys without silent truncation", () => {
  const prevKey = "new:/tmp/draft-rekey-a";
  const nextKey = "session-draft-rekey-b";
  clearDraft(prevKey);
  clearDraft(nextKey);

  const nextImages = [makeImage(1), makeImage(2)];
  const prevImages = Array.from({ length: 9 }, (_, idx) => makeImage(idx + 3));

  setDraft(nextKey, { value: "queued on target", images: nextImages });
  setDraft(prevKey, { value: "typed in provisional", images: prevImages });

  const moved = rekeyDraft(prevKey, nextKey);
  assert.equal(getDraft(prevKey), null);
  assert.deepEqual(moved, {
    value: "queued on target\n\ntyped in provisional",
    images: [...nextImages, ...prevImages],
  });
  assert.equal(getDraft(nextKey)?.images.length, 11);
  assert.equal(
    mergeRestoredSubmissionText("first part", "second part"),
    "first part\n\nsecond part",
  );

  clearDraft(nextKey);
});

test("native clearDraft removes the durable v3 owner synchronously after an accepted send", () => {
  withLocalStorage((storage) => {
    const key = "session-native-clear-sync";
    clearDraft(key);

    assert.equal(setDraft(key, { value: "already sent", images: [makeImage(91)] }), true);
    const storageKey = `pi-enh-composer-draft-v3:${encodeURIComponent(key)}`;
    flushDraftPersistence();
    assert.equal(JSON.parse(storage.getItem(storageKey)).value, "already sent");

    assert.equal(clearDraft(key), true);
    assert.equal(storage.getItem(storageKey), null);
    assert.equal(getDraft(key), null);
  });
});

test("native draft hydration promotes a workspace-scoped provisional draft and clear removes its new owner", () => {
  withLocalStorage((storage) => {
    const cwd = "/tmp/native-draft-hydration";
    const key = `new:refresh-id:${cwd}`;
    const scopedKey = `pi-enh-composer-draft-v3:new-scoped:${encodeURIComponent(cwd)}`;
    const image = makeImage(92);
    storage.setItem(scopedKey, JSON.stringify({
      version: 3,
      ownerKey: `new:old-id:${cwd}`,
      value: "restore after refresh",
      images: [image],
      updatedAt: Date.now(),
    }));

    assert.deepEqual(getDraft(key), { value: "restore after refresh", images: [image] });
    const exactKey = `pi-enh-composer-draft-v3:${encodeURIComponent(key)}`;
    assert.equal(JSON.parse(storage.getItem(exactKey)).ownerKey, key);
    assert.equal(JSON.parse(storage.getItem(scopedKey)).ownerKey, key);

    clearDraft(key);
    assert.equal(storage.getItem(exactKey), null);
    assert.equal(storage.getItem(scopedKey), null);
  });
});

test("failed submission recovery keeps the submitted images ahead of new input and persists the merged draft", () => {
  withLocalStorage((storage) => {
    const key = "session-native-failure-recovery";
    const submittedImage = makeImage(93);
    const newImage = makeImage(94);
    clearDraft(key);
    setDraft(key, { value: "new text typed after send", images: [newImage] });

    const recovered = restoreDraftSubmission(key, "failed send", [submittedImage]);
    assert.deepEqual(recovered, {
      value: "failed send\n\nnew text typed after send",
      images: [submittedImage, newImage],
    });
    const storageKey = `pi-enh-composer-draft-v3:${encodeURIComponent(key)}`;
    flushDraftPersistence();
    const persisted = JSON.parse(storage.getItem(storageKey));
    assert.equal(persisted.version, 3);
    assert.equal(persisted.ownerKey, key);
    assert.equal(persisted.value, "failed send\n\nnew text typed after send");
    assert.deepEqual(persisted.images, [submittedImage, newImage]);
    assert.equal(typeof persisted.updatedAt, "number");
    clearDraft(key);
  });
});

test("native provisional rekey moves both text and image persistence without retaining its scoped owner", () => {
  withLocalStorage((storage) => {
    const cwd = "/tmp/native-draft-rekey";
    const previousKey = `new:rekey-id:${cwd}`;
    const nextKey = "session-native-rekey";
    const previousImage = makeImage(95);
    const nextImage = makeImage(96);
    clearDraft(previousKey);
    clearDraft(nextKey);
    setDraft(previousKey, { value: "provisional draft", images: [previousImage] });
    setDraft(nextKey, { value: "target draft", images: [nextImage] });

    assert.deepEqual(rekeyDraft(previousKey, nextKey), {
      value: "target draft\n\nprovisional draft",
      images: [nextImage, previousImage],
    });
    assert.equal(storage.getItem(`pi-enh-composer-draft-v3:${encodeURIComponent(previousKey)}`), null);
    assert.equal(storage.getItem(`pi-enh-composer-draft-v3:new-scoped:${encodeURIComponent(cwd)}`), null);
    flushDraftPersistence();
    assert.deepEqual(JSON.parse(storage.getItem(`pi-enh-composer-draft-v3:${encodeURIComponent(nextKey)}`)).images,
      [nextImage, previousImage]);
    clearDraft(nextKey);
  });
});

test("rekeying a provisional draft does not merge its own workspace-scoped alias twice", () => {
  withLocalStorage((storage) => {
    const cwd = "/tmp/native-scoped-alias-rekey";
    const previousKey = `parked-new:${cwd}`;
    const nextKey = `new:next-id:${cwd}`;
    const text = "9f09f850-80b4-4902-8c1f-9544890467a9";
    clearDraft(previousKey);
    clearDraft(nextKey);
    setDraft(previousKey, { value: text, images: [] });
    flushDraftPersistence();

    assert.deepEqual(rekeyDraft(previousKey, nextKey), { value: text, images: [] });
    assert.equal(storage.getItem(`pi-enh-composer-draft-v3:${encodeURIComponent(previousKey)}`), null);
    assert.deepEqual(getDraft(nextKey), { value: text, images: [] });
    flushDraftPersistence();
    const scopedKey = `pi-enh-composer-draft-v3:new-scoped:${encodeURIComponent(cwd)}`;
    assert.equal(JSON.parse(storage.getItem(scopedKey)).ownerKey, nextKey);
    assert.equal(JSON.parse(storage.getItem(scopedKey)).value, text);
    clearDraft(nextKey);
  });
});

test("new-session rekey preserves an initial draft whose refresh key repeats the cwd", () => {
  withLocalStorage((storage) => {
    const cwd = "C:\\Work\\initial-refresh";
    const initialKey = `new:initial:${cwd}:${cwd}`;
    const previousKey = `parked-new:${cwd}`;
    const nextKey = `new:new-click-id:${cwd}`;
    const text = "initial draft survives the refresh key handoff";
    clearDraft(initialKey);
    clearDraft(previousKey);
    clearDraft(nextKey);
    setDraft(initialKey, { value: text, images: [] });
    flushDraftPersistence();

    const scopedKey = `pi-enh-composer-draft-v3:new-scoped:${encodeURIComponent(cwd)}`;
    assert.equal(JSON.parse(storage.getItem(scopedKey)).ownerKey, initialKey);
    assert.deepEqual(rekeyDraft(previousKey, nextKey), { value: text, images: [] });
    assert.deepEqual(getDraft(nextKey), { value: text, images: [] });
    clearDraft(initialKey);
    clearDraft(nextKey);
  });
});

test("rekey keeps intentionally repeated text when source and exact target drafts are independent", () => {
  const cwd = "/tmp/native-independent-identical-drafts";
  const previousKey = `new:source-id:${cwd}`;
  const nextKey = "session-independent-identical-drafts";
  const text = "the same paragraph";
  clearDraft(previousKey);
  clearDraft(nextKey);
  setDraft(previousKey, { value: text, images: [] });
  setDraft(nextKey, { value: text, images: [] });

  assert.deepEqual(rekeyDraft(previousKey, nextKey), {
    value: `${text}\n\n${text}`,
    images: [],
  });
  clearDraft(nextKey);
});

test("disabled draft persistence keeps page memory and neither restores nor writes durable drafts", () => {
  withLocalStorage((storage) => {
    const key = "disabled-durable-owner";
    const storageKey = `pi-enh-composer-draft-v3:${key}`;
    storage.setItem(storageKey, JSON.stringify({ version:3, ownerKey:key, value:"old durable draft", images:[], updatedAt:Date.now() }));
    storage.setItem("pi-enh-plugin-composer-draft-cache", "false");
    assert.equal(getDraft(key), null);
    setDraft(key, { value:"current page draft", images:[] });
    flushDraftPersistence();
    assert.equal(getDraft(key).value, "current page draft");
    assert.equal(JSON.parse(storage.getItem(storageKey)).value, "old durable draft");
    clearDraft(key);
    assert.equal(storage.getItem(storageKey), null);
  });
});
test("coalesced persistence saves the latest value and cannot resurrect a cleared owner", () => {
  withLocalStorage((storage) => {
    const key = "coalesced-draft-owner", storageKey=`pi-enh-composer-draft-v3:${key}`;
    setDraft(key, { value:"first", images:[] });
    setDraft(key, { value:"latest", images:[] });
    assert.equal(storage.getItem(storageKey), null, "no serialization per key stroke");
    flushDraftPersistence();
    assert.equal(JSON.parse(storage.getItem(storageKey)).value, "latest");
    setDraft(key, { value:"sent", images:[] });clearDraft(key);flushDraftPersistence();
    assert.equal(storage.getItem(storageKey), null);
  });
});

 test("refresh keys restore the newest draft in the exact workspace, including Windows paths", () => {
  for (const cwd of ["/tmp/new-button-refresh", "C:\\Work\\refresh"]) {
    withLocalStorage((storage) => {
      const key = `new:initial:${cwd}:${cwd}`;
      const scopedKey = `pi-enh-composer-draft-v3:new-scoped:${encodeURIComponent(cwd)}`;
      storage.setItem(`pi-enh-composer-draft-v3:${encodeURIComponent(key)}`, JSON.stringify({version:3,ownerKey:key,value:"old text",images:[],updatedAt:Date.now()-10000}));
      storage.setItem(scopedKey, JSON.stringify({version:3,ownerKey:`new:uuid:${cwd}`,value:"latest text",images:[],updatedAt:Date.now()}));
      assert.deepEqual(getDraft(key), {value:"latest text",images:[]});
      assert.equal(JSON.parse(storage.getItem(scopedKey)).ownerKey,key);
      clearDraft(key);
      assert.equal(storage.getItem(scopedKey),null);
    });
  }
});

test("rekey after a hydrated alias autosave keeps one copy without losing later edits", () => {
  withLocalStorage(() => {
    const cwd = "/tmp/alias-autosave-test";
    const source = `parked-new:${cwd}`;
    const target = `new:autosave:${cwd}`;
    clearDraft(source); clearDraft(target);
    setDraft(source, { value: "原文", images: [] }); flushDraftPersistence();
    const hydrated = getDraft(target);
    assert.equal(hydrated.value, "原文");
    setDraft(target, hydrated); // Composer's hydration effect writes the same draft.
    assert.deepEqual(rekeyDraft(source, target), { value: "原文", images: [] });
    clearDraft(target);
    setDraft(source, { value: "原文", images: [] }); flushDraftPersistence();
    const edited = getDraft(target);
    setDraft(target, { ...edited, value: "原文\n\n后来输入" });
    assert.deepEqual(rekeyDraft(source, target), { value: "原文\n\n后来输入", images: [] });
    clearDraft(target);
  });
});

test("rekey preserves an explicitly cleared hydrated alias and independent concurrent edits", () => {
  withLocalStorage(() => {
    const cwd = "/tmp/alias-edits-test", source = `parked-new:${cwd}`, target = `new:edit:${cwd}`;
    clearDraft(source); clearDraft(target);
    setDraft(source, { value: "原文", images: [] }); flushDraftPersistence();
    getDraft(target); setDraft(target, { value: "", images: [] });
    assert.equal(rekeyDraft(source, target), null);
    assert.equal(getDraft(target), null);
    clearDraft(source); clearDraft(target);
    setDraft(source, { value: "共同起点", images: [] }); flushDraftPersistence();
    getDraft(target);
    setDraft(target, { value: "目标侧修改", images: [] });
    setDraft(source, { value: "来源侧修改", images: [] });
    assert.deepEqual(rekeyDraft(source, target), { value: "目标侧修改\n\n来源侧修改", images: [] });
    clearDraft(target);
  });
});

test("a hydrated alias keeps user-intended repeated text and new images", () => {
  withLocalStorage(() => {
    const cwd = "/tmp/alias-intentional-repeat", source = `parked-new:${cwd}`, target = `new:repeat:${cwd}`;
    const original = "我主动写两遍", image = makeImage(42);
    clearDraft(source); clearDraft(target);
    setDraft(source, { value: original, images: [] }); flushDraftPersistence();
    getDraft(target);
    setDraft(target, { value: `${original}\n\n${original}`, images: [image] });
    assert.deepEqual(rekeyDraft(source, target), { value: `${original}\n\n${original}`, images: [image] });
    clearDraft(target);
  });
});

test("rekeying across multi-hop scoped aliases does not duplicate images", () => {
  withLocalStorage(() => {
    const img = makeImage(77);
    const first = "new:engine:pi:first";
    const parked = "parked-new:engine:pi";
    const second = "new:engine:pi:second";
    const third = "new:engine:pi:third";
    clearDraft(first); clearDraft(parked); clearDraft(second); clearDraft(third);

    setDraft(first, { value: "看图排查", images: [img] });
    flushDraftPersistence();
    // Simulate hydration into second while parked/first also holds the same lineage
    const hydratedSecond = getDraft(second);
    assert.deepEqual(hydratedSecond, { value: "看图排查", images: [img] });
    setDraft(second, hydratedSecond);
    // Simulate parked holding the same origin snapshot after rekey chain
    rekeyDraft(first, parked);
    assert.equal(wasDraftRecentlyRekeyed(first), true);
    const moved = rekeyDraft(parked, third);
    assert.deepEqual(moved, { value: "看图排查", images: [img] });
    // Now rekey second -> third (both from the exact same scoped lineage)
    const combined = rekeyDraft(second, third);
    assert.deepEqual(combined, { value: "看图排查", images: [img] });
    clearDraft(third);
  });
});

test("engine-scoped drafts stay isolated across pi, codex, and acp and remain readable per engine", () => {
  withLocalStorage(() => {
    const piKey = "new:engine:pi:tab-1";
    const codexKey = "new:engine:codex:tab-2";
    const acpKey = "new:engine:acp:tab-3";
    const piImg = makeImage(12);
    const piRef = { id: "sess-ref-1", title: "历史会话" };
    clearDraft(piKey); clearDraft(codexKey); clearDraft(acpKey);
    clearDraft("parked-new:engine:pi"); clearDraft("parked-new:engine:codex"); clearDraft("parked-new:engine:acp");

    setDraft(piKey, { value: "Pi 任务描述", images: [piImg], references: [piRef] });
    flushDraftPersistence();

    assert.equal(getDraft(codexKey), null);
    assert.equal(getDraft(acpKey), null);
    assert.equal(getLatestDraftForEngine("codex"), null);
    assert.equal(getLatestDraftForEngine("acp"), null);

    const piLatest = getLatestDraftForEngine("pi");
    assert.equal(piLatest?.ownerKey, piKey);
    assert.deepEqual(piLatest?.draft, { value: "Pi 任务描述", images: [piImg], references: [piRef] });

    // Record fallback session draft for codex
    const codexSessionKey = "codex:native:abc";
    setDraft(codexSessionKey, { value: "Codex 会话草稿", images: [] });
    recordEngineComposerOwner("codex", codexSessionKey);
    assert.deepEqual(getLatestDraftForEngine("codex")?.draft, { value: "Codex 会话草稿", images: [] });

    clearDraft(piKey);
    clearDraft(codexSessionKey);
  });
});

test("explicitly deleting the last image permanently purges stale parked and engine-scoped zombie drafts", () => {
  withLocalStorage((storage) => {
    const oldKey = "new:engine:acp:old-zombie";
    const parkedKey = "parked-new:engine:acp";
    const activeKey = "new:engine:acp:active-1";
    const freshKey = "new:engine:acp:after-reload";
    const zombieImage = { data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB", mimeType: "image/png" };

    // Simulate an old parked + persisted draft under another ownerKey
    setDraft(oldKey, { value: "", images: [zombieImage] });
    flushDraftPersistence();
    setDraft(parkedKey, { value: "", images: [zombieImage] });
    flushDraftPersistence();

    // User opens activeKey (gets hydrated with zombieImage), then deletes it via empty setDraft
    const hydrated = getDraft(activeKey);
    assert.equal(hydrated?.images.length, 1);
    // Even if another tab/older key owns the scoped slot in localStorage, explicit clear must wipe it
    storage.setItem(
      "pi-enh-composer-draft-v3:new-scoped:" + encodeURIComponent("engine:acp"),
      JSON.stringify({
        version: 3,
        ownerKey: "new:engine:acp:stale-other-tab",
        value: "",
        images: [zombieImage],
        updatedAt: Date.now(),
      }),
    );

    setDraft(activeKey, { value: "", images: [] });
    assert.equal(getDraft(freshKey), null, "deleted image must never resurrect on a fresh new-session key");
    assert.equal(getLatestDraftForEngine("acp"), null, "deleted image must never remain copyable from another engine");
  });
});

test("unmount clearDraft(explicitClear:false) preserves parked engine draft even for stale initial owner", () => {
  withLocalStorage(() => {
    const activePi = "new:engine:pi:initial:/workspace/work";
    const stalePi = "new:engine:pi:initial";
    const parkedPi = "parked-new:engine:pi";
    setDraft(activePi, { value: "pi text", images: [{ data: "QUFB", mimeType: "image/png" }] });
    persistDraftNow(activePi);
    rekeyDraft(activePi, parkedPi);
    persistDraftNow(parkedPi);

    // Simulates useAgentSession unmount running with a stale initial closure key
    clearDraft(stalePi, { explicitClear: false });

    const latest = getLatestDraftForEngine("pi");
    assert.ok(latest, "parked Pi draft must survive stale unmount cleanup");
    assert.equal(latest.draft.value, "pi text");
    assert.equal(latest.draft.images.length, 1);

    // Explicit user clear on acp must purge acp without harming Pi
    const activeAcp = "new:engine:acp:session-1";
    setDraft(activeAcp, { value: "", images: [{ data: "QkJC", mimeType: "image/png" }] });
    persistDraftNow(activeAcp);
    setDraft(activeAcp, { value: "", images: [] }, { explicitClear: true });
    persistDraftNow(activeAcp);
    assert.equal(getLatestDraftForEngine("acp"), null);
    assert.equal(getLatestDraftForEngine("pi")?.draft.images.length, 1);
    clearDraft(parkedPi);
  });
});

test("rekeying parked engine draft to new draft id does not duplicate images via new-scoped fallback", () => {
  withLocalStorage(() => {
    const firstPi = "new:engine:pi:first";
    const parkedPi = "parked-new:engine:pi";
    const secondPi = "new:engine:pi:second";
    setDraft(firstPi, { value: "hello", images: [{ data: "QUFB", mimeType: "image/png" }] });
    persistDraftNow(firstPi);
    rekeyDraft(firstPi, parkedPi);
    persistDraftNow(parkedPi);
    const restored = rekeyDraft(parkedPi, secondPi);
    assert.ok(restored);
    assert.equal(restored.value, "hello");
    assert.equal(restored.images.length, 1);
    clearDraft(secondPi);
  });
});
