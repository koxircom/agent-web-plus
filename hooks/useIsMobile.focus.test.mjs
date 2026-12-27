import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createJiti } from "jiti";

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });

class FakeElement {
  constructor(tagName = "DIV", opts = {}) {
    this.tagName = tagName.toUpperCase();
    this.isConnected = opts.isConnected ?? true;
    this._matches = new Set(opts.matches ?? []);
    this._closest = new Map(Object.entries(opts.closest ?? {}));
    this._contains = new Set(opts.contains ?? []);
    this.value = opts.value ?? "";
    this.selectionStart = opts.selectionStart ?? 0;
    this.selectionEnd = opts.selectionEnd ?? 0;
    this.doc = opts.doc ?? null;
  }
  matches(selector) {
    for (const token of this._matches) {
      if (selector.includes(token)) return true;
    }
    return false;
  }
  closest(selector) {
    for (const [k, v] of this._closest.entries()) {
      if (selector.includes(k)) return v;
    }
    return null;
  }
  contains(other) {
    return other === this || this._contains.has(other);
  }
  focus() {
    if (this.doc) this.doc.activeElement = this;
  }
  setSelectionRange(start, end) {
    this.selectionStart = start;
    this.selectionEnd = end;
  }
}

test("canStealFocusForComposer & focusComposerWithCaret enforce modal, input, menu-filter, and coarse-pointer guards", async () => {
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevHTMLElement = globalThis.HTMLElement;

  let isCoarseMobile = false;
  let openModalNode = null;
  const fakeDoc = {
    body: null,
    documentElement: null,
    activeElement: null,
    querySelector(sel) {
      if (sel.includes('[role="dialog"]') && openModalNode) return openModalNode;
      return null;
    },
  };
  fakeDoc.body = new FakeElement("BODY", { doc: fakeDoc });
  fakeDoc.documentElement = new FakeElement("HTML", { doc: fakeDoc });
  fakeDoc.activeElement = fakeDoc.body;

  globalThis.HTMLElement = FakeElement;
  globalThis.document = fakeDoc;
  globalThis.window = {
    matchMedia(q) {
      if (q.includes("max-width: 640px") || q.includes("pointer: coarse")) {
        return { matches: isCoarseMobile, addEventListener() {}, removeEventListener() {} };
      }
      return { matches: false, addEventListener() {}, removeEventListener() {} };
    },
  };

  try {
    const { canStealFocusForComposer, focusComposerWithCaret } = await jiti.import("./useIsMobile.ts");
    const composerCard = new FakeElement("DIV", { doc: fakeDoc });
    const composer = new FakeElement("TEXTAREA", {
      doc: fakeDoc,
      value: "已有草稿",
      closest: { ".chat-composer-card": composerCard },
    });
    composerCard._contains.add(composer);

    fakeDoc.activeElement = fakeDoc.body;
    assert.equal(canStealFocusForComposer(composer), true);
    assert.equal(focusComposerWithCaret(composer, { caret: "end" }), true);
    assert.equal(fakeDoc.activeElement, composer);
    assert.equal(composer.selectionStart, 4);

    fakeDoc.activeElement = fakeDoc.body;
    openModalNode = new FakeElement("DIV", { doc: fakeDoc });
    assert.equal(canStealFocusForComposer(composer), false);
    assert.equal(focusComposerWithCaret(composer), false);
    openModalNode = null;

    const searchInput = new FakeElement("INPUT", { doc: fakeDoc, matches: ["input:not("] });
    fakeDoc.activeElement = searchInput;
    assert.equal(canStealFocusForComposer(composer), false);

    const modelMenu = new FakeElement("DIV", { doc: fakeDoc });
    const modelFilterInput = new FakeElement("INPUT", {
      doc: fakeDoc,
      matches: ["input:not("],
      closest: { '[data-pi-native-model-menu="true"]': modelMenu },
    });
    fakeDoc.activeElement = modelFilterInput;
    assert.equal(canStealFocusForComposer(composer), false);

    const modelOptionBtn = new FakeElement("BUTTON", {
      doc: fakeDoc,
      matches: ["button"],
      closest: { '[data-pi-native-model-menu="true"]': modelMenu },
    });
    fakeDoc.activeElement = modelOptionBtn;
    assert.equal(canStealFocusForComposer(composer), true);
    assert.equal(focusComposerWithCaret(composer), true);
    assert.equal(fakeDoc.activeElement, composer);

    fakeDoc.activeElement = fakeDoc.body;
    isCoarseMobile = true;
    assert.equal(focusComposerWithCaret(composer), false);
    assert.equal(fakeDoc.activeElement, fakeDoc.body);
  } finally {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
    globalThis.HTMLElement = prevHTMLElement;
  }
});

test("v1.53.25 native controls and session routes preserve focus and idle RpcSession 409 immunity", async () => {
  const modelSelector = read("components/ModelSelector.tsx");
  const thinkingSelector = read("components/ThinkingSelector.tsx");
  const engineModeSelector = read("components/EngineModeSelector.tsx");
  const chatInput = read("components/ChatInput.tsx");
  const sessionMenu = read("components/SessionRowMenu.tsx");
  const quoteAnnotations = read("components/NativeQuoteAnnotations.tsx");
  const appShell = read("components/AppShell.tsx");
  const routeSrc = read("app/api/sessions/[id]/route.ts");

  assert.equal(modelSelector.includes("autoFocus"), false);
  assert.equal(modelSelector.includes("modelsByProvider.flatMap((group) => group.options).find((opt) => !opt.disabled)"), true);
  assert.equal(thinkingSelector.includes("close(true); onSelect?.(level); if (!active) onChange(level); onAfterSelect?.();"), true);
  assert.equal(engineModeSelector.includes("onAfterSelect?.();"), true);
  assert.equal(chatInput.includes("if (compact || extensionUiOpen || !draftKey) return;"), true);
  assert.equal(sessionMenu.includes("suppressFocusRestore.current = true; onInsertIntoChat(); onClose();"), true);
  assert.equal(quoteAnnotations.includes("focusComposerWithCaret(textarea);"), true);
  assert.equal(appShell.includes("focusComposerNextFrame();"), true);
  assert.equal(routeSrc.includes("if (!liveRpc && !selectSessionReadRuntime(currentAlive))"), true);

  const { handleSessionContextRequest } = await jiti.import("../lib/session-context-service.ts");
  const idle = { isAlive: () => true, isRunning: () => false };
  let rpcCalls = 0;
  const res = await handleSessionContextRequest(
    new Request("http://localhost/api/sessions/s-idle/context?tail=5"),
    { id: "s-idle" },
    {
      getRpc: () => (++rpcCalls === 1 ? undefined : idle),
      resolvePath: async () => "/virtual/s-idle.jsonl",
      pool: {
        queryContext: async () => JSON.stringify({ context: { messages: [], entryIds: ["e1"] }, tail: 5, before: null }),
      },
    }
  );
  assert.equal(res.status, 200);
});
