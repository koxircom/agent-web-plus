"use strict";
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");
const { createJiti } = require("jiti");

const jiti = createJiti(__filename, { tsconfigPaths: true });
const { renderUsagePanel } = jiti(
  path.join(__dirname, "../../lib/native-settings-ui-engine.ts")
);

function makeEl() {
  return {
    style: {},
    className: "",
    textContent: "",
    children: [],
    setAttribute() {},
    addEventListener() {},
    appendChild(child) { this.children.push(child); },
    replaceChildren() { this.children = []; },
    closest() { return null; },
  };
}

test("deferred usage render completes for visible and hidden hosts, skips disposed hosts, and forwards enabled state", async () => {
  let resolveLoader;
  const rendered = [];
  const disposed = [];
  let pluginEnabled = true;

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  globalThis.window = {
    __PI_ENH_LOAD_OPTIONAL__: () => new Promise((resolve) => { resolveLoader = resolve; }),
  };
  globalThis.document = { createElement: makeEl, querySelector: () => null };

  const deps = {
    knownSessionsMap: new Map(),
    isPluginEnabled: () => pluginEnabled,
    showToast() {},
  };

  try {
    const hiddenPanel = Object.assign(makeEl(), { isConnected: true, hidden: true });
    const cleanupHidden = renderUsagePanel(hiddenPanel, {}, deps);
    await Promise.resolve();
    resolveLoader({
      render(panel, _nav, opts) { rendered.push({ panel, enabled: opts.enabled() }); },
      dispose(panel) { disposed.push(panel); },
    });
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.equal(rendered.length, 1);
    assert.equal(rendered[0].panel, hiddenPanel);
    assert.equal(rendered[0].enabled, true);
    cleanupHidden();
    assert.deepEqual(disposed, [hiddenPanel]);

    const stalePanel = Object.assign(makeEl(), { isConnected: true });
    const cleanupStale = renderUsagePanel(stalePanel, {}, deps);
    await Promise.resolve();
    cleanupStale();
    resolveLoader({
      render(panel) { rendered.push({ panel }); },
      dispose() {},
    });
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.equal(rendered.length, 1, "disposed host must not render after cleanup");

    pluginEnabled = false;
    const disabledPanel = Object.assign(makeEl(), { isConnected: true });
    renderUsagePanel(disabledPanel, {}, deps);
    await Promise.resolve();
    resolveLoader({
      render(panel, _nav, opts) { rendered.push({ panel, enabled: opts.enabled() }); },
      dispose() {},
    });
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.equal(rendered.at(-1).enabled, false);
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
  }
});
