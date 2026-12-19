"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createJiti } = require("jiti");

const jiti = createJiti(__filename, { tsconfigPaths: true });
const { renderArchivedPanel } = jiti(
  path.join(__dirname, "../../lib/native-settings-ui-engine.ts")
);

const op = (id, n) => ({
  sessionId: id,
  operationId: "archive-intent-" + n,
  action: "archive",
  outcome: "unknown",
  entry: { id, name: id, archivedAt: n },
});

function run(operations, capability) {
  let current = { available: true, blocked: false, generation: 7, operations };
  let children = [];
  const calls = [];
  const fenceHost = { appendChild: (b) => children.push(b) };
  const panel = {
    isConnected: true,
    style: { display: "block" },
    classList: { contains: () => true, add() {} },
    innerHTML: "",
    querySelector: (s) => (s === "[data-archive-fence-controls]" ? fenceHost : null),
  };
  const archiveFenceCapabilities = new WeakMap();
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  globalThis.window = {
    addEventListener() {},
    __PI_ENH_ARCHIVE_FENCE_CAPABILITY__: capability,
    __PI_ENH_GET_ARCHIVE_STATE_STATUS__: () => current,
    __PI_ENH_FENCE_PENDING_ARCHIVE_INTENT__: async (...args) => {
      calls.push(args);
      return { ok: true, current: null };
    },
  };
  globalThis.document = {
    createElement: () => ({ dataset: {}, addEventListener(_name, fn) { this.click = fn; } }),
  };

  function render() {
    children = [];
    renderArchivedPanel(panel, {}, {
      knownSessionTitles: new Map(),
      readStoredArchivedEntries: () => [],
      escapeHtml: (s) => String(s ?? ""),
      addManagedTimeout: () => {},
      syncArchivedTitles: () => {},
      getSettingsPanelsEngine: () => ({ renderArchivedPanelBody() {} }),
      getArchivedPanelDeps: () => ({}),
      getArchiveFenceCapabilities: () => archiveFenceCapabilities,
      showToast: () => {},
      sessionArchiveIcon: "",
    });
  }
  render();
  return {
    get children() { return children; },
    calls,
    render,
    setCurrent: (s) => { current = s; },
    unmount: () => { archiveFenceCapabilities.delete(panel); panel.isConnected = false; },
    mount: () => { panel.isConnected = true; render(); },
    restore() {
      globalThis.window = prevWindow;
      globalThis.document = prevDocument;
    },
  };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("panel exposes only the confirmed target, and defaults to no controls", async () => {
  const ops = [op("target", 123), op("other", 124)];
  const denied = run(ops, async () => false);
  await settle();
  assert.equal(denied.children.length, 0);
  denied.restore();

  const shown = run(ops, async (id, at) => id === "target" && at === 123);
  await settle();
  assert.equal(shown.children.length, 1);
  assert.match(shown.children[0].textContent, /target/);
  await shown.children[0].click();
  assert.deepEqual(shown.calls, [["target", "archive-intent-123"]]);
  shown.restore();
});

test("late capability response cannot create a button for a changed local generation", async () => {
  let resolve;
  const original = [op("target", 123)];
  const result = run(original, () => new Promise((r) => { resolve = r; }));
  result.setCurrent({ available: true, blocked: false, generation: 8, operations: original });
  resolve(true);
  await settle();
  assert.equal(result.children.length, 0);
  result.restore();
});

test("continuous redraw shares one request and restores the target button", async () => {
  let resolve;
  let requests = 0;
  const response = new Promise((r) => { resolve = r; });
  const result = run([op("target", 123)], () => { requests++; return response; });
  for (let i = 0; i < 20; i++) result.render();
  assert.equal(requests, 1);
  resolve(true);
  await settle();
  assert.equal(result.children.length, 1);
  for (let i = 0; i < 20; i++) {
    result.render();
    assert.equal(result.children.length, 1);
  }
  assert.equal(requests, 1);
  result.restore();
});

test("unmounted panel discards a late capability response", async () => {
  let resolve;
  const result = run([op("target", 123)], () => new Promise((r) => { resolve = r; }));
  result.unmount();
  resolve(true);
  await settle();
  assert.equal(result.children.length, 0);
  result.restore();
});

test("remount rechecks a denied capability and ignores responses from the previous mount", async () => {
  const resolvers = [];
  const result = run([op("target", 123)], () => new Promise((r) => resolvers.push(r)));
  result.unmount();
  result.mount();
  assert.equal(resolvers.length, 2);
  resolvers[0](true);
  await settle();
  assert.equal(result.children.length, 0);
  resolvers[1](true);
  await settle();
  assert.equal(result.children.length, 1);
  result.restore();
});

test("generation change discards stale capability and requests the new identity once", async () => {
  const resolvers = [];
  const result = run([op("target", 123)], () => new Promise((r) => resolvers.push(r)));
  result.setCurrent({ available: true, blocked: false, generation: 8, operations: [op("other", 124)] });
  result.render();
  assert.equal(resolvers.length, 2);
  resolvers[0](true);
  await settle();
  assert.equal(result.children.length, 0);
  resolvers[1](true);
  await settle();
  assert.equal(result.children.length, 1);
  assert.match(result.children[0].textContent, /other/);
  result.restore();
});
