import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("./ComposerQueue.tsx", import.meta.url), "utf8");
const css = readFileSync(new URL("./ComposerQueue.css", import.meta.url), "utf8");

test("queue delete armed state is visually distinct from hover with R1 coral-red fill and border", () => {
  assert.doesNotMatch(
    css,
    /\.pi-enh-queue-delete:hover:not\(:disabled\),\s*\.pi-enh-queue-panel\s+\.pi-enh-queue-delete-confirming/,
    "hover and confirming states must not share the exact same CSS rule",
  );
  assert.match(
    css,
    /\.pi-enh-queue-panel\s+\.pi-enh-queue-delete:hover:not\(:disabled\):not\(\.pi-enh-queue-delete-confirming\)/,
    "hover rule must exclude the armed confirming state",
  );
  assert.match(
    css,
    /\.pi-enh-queue-panel\s+\.pi-enh-queue-delete-confirming[\s\S]*?color:\s*#ff6961/,
  );
  assert.match(
    css,
    /\.pi-enh-queue-panel\s+\.pi-enh-queue-delete-confirming[\s\S]*?background:\s*rgba\(255,\s*69,\s*58,\s*0\.26\)/,
  );
  assert.match(
    css,
    /\.pi-enh-queue-panel\s+\.pi-enh-queue-delete-confirming[\s\S]*?border:\s*1px\s+solid\s+rgba\(255,\s*69,\s*58,\s*0\.65\)/,
  );
  assert.match(
    css,
    /\.pi-enh-queue-menu\s+button\.pi-enh-queue-delete-confirming[\s\S]*?background:\s*rgba\(255,\s*69,\s*58,\s*0\.26\)/,
  );
  assert.doesNotMatch(
    source,
    /style=\{menuConfirmDelete\s*\?\s*\{\s*color:\s*"#ef4444"/,
    "menu confirm delete button should rely on the R1 CSS class instead of the old inline 12% override",
  );
});

test("queue menu and hover preview ignore unrelated container scrolls from chat streaming", () => {
  assert.doesNotMatch(
    source,
    /window\.addEventListener\("scroll",\s*close,\s*\{\s*capture:\s*true/,
    "capture-phase scroll listener must not blindly close queue menu or hover preview on unrelated scrolls",
  );
  assert.match(
    source,
    /target\s+instanceof\s+Node\s*&&\s*!listRef\.current\?\.contains\(target\)\s*&&\s*!target\.contains\(trigger\)/,
    "menu scroll handler must ignore scrolls outside the queue list and trigger ancestors",
  );
  assert.match(
    source,
    /window\.addEventListener\("resize",\s*positionMenu\)/,
    "menu should re-anchor cleanly on resize instead of closing blindly",
  );
});
