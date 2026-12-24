import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const {
  SUBAGENT_ESCAPE_BLOCKING_SELECTOR,
  isSubagentReturnEscape,
  hasBlockingSubagentEscapeOverlay,
  handleSubagentViewEscape,
} = await jiti.import("./chat-window/subagent-escape.ts");

function escapeEvent(overrides = {}) {
  const calls = { preventDefault: 0, stopPropagation: 0, stopImmediatePropagation: 0 };
  const event = {
    key: "Escape",
    defaultPrevented: false,
    isComposing: false,
    keyCode: 27,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    preventDefault() { calls.preventDefault += 1; },
    stopPropagation() { calls.stopPropagation += 1; },
    stopImmediatePropagation() { calls.stopImmediatePropagation += 1; },
    ...overrides,
  };
  return { event, calls };
}

const docWith = (selectorResult) => ({
  queries: [],
  querySelector(selector) {
    this.queries.push(selector);
    return selectorResult;
  },
});

test("plain Escape in the subagent view returns to the parent and prevents the panel/global handlers", () => {
  const { event, calls } = escapeEvent();
  const doc = docWith(null);
  let returned = 0;
  const handled = handleSubagentViewEscape(event, doc, () => { returned += 1; });
  assert.equal(handled, true);
  assert.equal(returned, 1);
  assert.deepEqual(calls, { preventDefault: 1, stopPropagation: 1, stopImmediatePropagation: 1 });
  assert.deepEqual(doc.queries, [SUBAGENT_ESCAPE_BLOCKING_SELECTOR]);
});

test("non-Escape, composition, already-handled, and modified Escape keys are left alone", () => {
  const cases = [
    { key: "Enter" },
    { defaultPrevented: true },
    { isComposing: true },
    { keyCode: 229 },
    { altKey: true },
    { ctrlKey: true },
    { metaKey: true },
    { shiftKey: true },
  ];
  for (const overrides of cases) {
    const { event, calls } = escapeEvent(overrides);
    const doc = docWith(null);
    let returned = 0;
    const handled = handleSubagentViewEscape(event, doc, () => { returned += 1; });
    assert.equal(handled, false, JSON.stringify(overrides));
    assert.equal(returned, 0);
    assert.deepEqual(calls, { preventDefault: 0, stopPropagation: 0, stopImmediatePropagation: 0 });
    assert.equal(isSubagentReturnEscape(escapeEvent(overrides).event), false);
  }
});

test("modal, menu, popup, find bar, and quote toolbar overlays keep their own Escape", () => {
  for (const marker of [
    'dialog[open]',
    '[aria-modal="true"]',
    '[role="dialog"]',
    '[role="alertdialog"]',
    '[role="menu"]',
    '[role="listbox"]',
    '.settings-dialog-backdrop',
    '.pi-enh-modal-backdrop',
    '.pi-enh-menu',
    '.pi-enh-quote-bar',
    '.pi-enh-annotation-editor',
    '.pi-enh-annotation-list',
    '[data-pi-native-session-menu="true"]',
    '[data-pi-native-selection-toolbar="true"]',
    '[data-pi-session-find-bar="true"]',
    '[data-ag-topbar-popover="true"]',
    '[data-awp-inline-quote-chip="true"][aria-expanded="true"]',
  ]) {
    assert.ok(SUBAGENT_ESCAPE_BLOCKING_SELECTOR.includes(marker), `missing blocker selector ${marker}`);
  }
  const { event, calls } = escapeEvent();
  const doc = docWith({ nodeType: 1 });
  let returned = 0;
  assert.equal(hasBlockingSubagentEscapeOverlay(doc), true);
  const handled = handleSubagentViewEscape(event, doc, () => { returned += 1; });
  assert.equal(handled, false);
  assert.equal(returned, 0);
  assert.deepEqual(calls, { preventDefault: 0, stopPropagation: 0, stopImmediatePropagation: 0 });
  assert.equal(hasBlockingSubagentEscapeOverlay(null), false);
});

test("ChatWindow only mounts the Escape listener for the subagent view and cleans it up", async () => {
  const source = await readFile(new URL("./ChatWindow.tsx", import.meta.url), "utf8");
  const layoutSource = await readFile(new URL("./app-shell/useAppShellLayoutAndPanels.ts", import.meta.url), "utf8");
  assert.match(source, /import \{ handleSubagentViewEscape \} from "\.\/chat-window\/subagent-escape"/);
  assert.match(source, /const subagentReturnParentId = isPiSubagentView && subagentRelation\s*\n\s*\? \(parentSession\?\.id \|\| subagentRelation\.parentSessionId\)\s*\n\s*: null;/);
  assert.match(source, /if \(!subagentReturnParentId\) return;\s*\n\s*const onKeyDown = \(event: KeyboardEvent\) => \{[\s\S]*?handleSubagentViewEscape\(event, document, \(\) => returnToParent\(subagentReturnParentId\)\)/);
  assert.match(source, /document\.addEventListener\("keydown", onKeyDown, true\);\s*\n\s*return \(\) => document\.removeEventListener\("keydown", onKeyDown, true\);\s*\n\s*\}, \[subagentReturnParentId\]\);/);
  assert.match(source, /onReturnToParent\(subagentReturnParentId \|\| subagentRelation\.parentSessionId\)/);
  // Right-panel Escape is a window bubble handler that respects preventDefault from the subagent capture handler.
  assert.match(layoutSource, /if \(event\.key !== "Escape" \|\| event\.defaultPrevented \|\| document\.querySelector\("\[aria-modal='true'\], \[data-pi-native-session-menu='true'\]"\)\) return;/);
});
