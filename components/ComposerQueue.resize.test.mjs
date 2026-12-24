import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { readFileSync } from "node:fs";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { ComposerQueue } = await jiti.import("./ComposerQueue.tsx");

test("queue renders resizer handle with accessible separator attributes when messages exist", () => {
  const html = renderToStaticMarkup(
    React.createElement(ComposerQueue, {
      sessionId: "fixture-resize",
      queuedMessages: { steering: ["优先任务"], followUp: ["后续任务 1", "后续任务 2"] },
    }),
  );

  assert.match(html, /class="[^"]*pi-enh-queue-resizer[^"]*"/);
  assert.match(html, /role="separator"/);
  assert.match(html, /aria-orientation="horizontal"/);
  assert.match(html, /aria-label="调整排队消息高度"/);
  assert.match(html, /pi-enh-queue-resizer-line/);
  assert.match(html, /--queue-max-height:\s*180px/);
});

test("queue hides resizer handle when there are no messages", () => {
  const html = renderToStaticMarkup(
    React.createElement(ComposerQueue, {
      sessionId: "fixture-empty",
      queuedMessages: { steering: [], followUp: [] },
    }),
  );

  assert.doesNotMatch(html, /pi-enh-queue-resizer/);
});

test("queue css supports custom css variable max-height and resizer handle line styling", () => {
  const css = readFileSync(new URL("./ComposerQueue.css", import.meta.url), "utf8");

  assert.match(css, /max-height:\s*var\(--queue-max-height,\s*180px\)/);
  assert.match(css, /\.pi-enh-queue-resizer\s*\{/);
  assert.match(css, /\.pi-enh-queue-resizer-line\s*\{/);
  assert.match(css, /cursor:\s*ns-resize/);
  assert.match(css, /touch-action:\s*none/);
});

test("queue resizer handle line stays hidden on hover and only shows while resizing", () => {
  const css = readFileSync(new URL("./ComposerQueue.css", import.meta.url), "utf8");

  assert.match(css, /\.pi-enh-queue-resizer-line\s*\{[^}]*opacity:\s*0;/);
  assert.doesNotMatch(
    css,
    /\.pi-enh-queue-resizer:hover[^{]*\.pi-enh-queue-resizer-line/,
    "hovering the queue resizer must not reveal the handle line",
  );
  assert.doesNotMatch(
    css,
    /\.pi-enh-queue-resizer-line[^{]*:hover/,
    "hovering the handle line must not reveal it",
  );
  assert.match(
    css,
    /\.pi-enh-queue-resizer\.pi-enh-queue-resizing\s+\.pi-enh-queue-resizer-line\s*\{[^}]*opacity:\s*0\.95;/,
    "active drag must still reveal the handle line",
  );
});
