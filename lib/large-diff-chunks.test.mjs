import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const {
  DEFAULT_CHUNK_STEP_LINES,
  DEFAULT_DIFF_CHUNK_STEP_ROWS,
  DEFAULT_INITIAL_DIFF_ROWS,
  DEFAULT_INITIAL_VISIBLE_LINES,
  LARGE_DIFF_ROW_THRESHOLD,
  LARGE_OUTPUT_BYTE_THRESHOLD,
  LARGE_OUTPUT_LINE_THRESHOLD,
  estimateUtf8Bytes,
  formatCompactBytes,
  isLargeTextPayload,
  sliceSplitDiffFiles,
  sliceTextChunks,
  summarizeSplitDiffFiles,
  summarizeTextPayload,
} = await createJiti(import.meta.url).import("./large-diff-chunks.ts");

function makeDiffRows(count, offset = 0) {
  return Array.from({ length: count }, (_, idx) => {
    const n = offset + idx + 1;
    if (idx % 3 === 0) {
      return {
        type: "pair",
        left: { type: "removed", lineNo: n, text: `const oldVal${n} = ${n};` },
        right: { type: "added", lineNo: n, text: `const newVal${n} = ${n * 2};` },
      };
    }
    return {
      type: "pair",
      left: { type: "context", lineNo: n, text: `// context line ${n}` },
      right: { type: "context", lineNo: n, text: `// context line ${n}` },
    };
  });
}

test("estimateUtf8Bytes and formatCompactBytes handle ASCII, CJK, and astral emojis", () => {
  assert.equal(estimateUtf8Bytes(""), 0);
  assert.equal(estimateUtf8Bytes("hello"), 5);
  assert.equal(estimateUtf8Bytes("中文"), 6);
  assert.equal(estimateUtf8Bytes("🚀"), 4);
  assert.equal(formatCompactBytes(0), "0 B");
  assert.equal(formatCompactBytes(512), "512 B");
  assert.equal(formatCompactBytes(2048), "2.0 KB");
  assert.equal(formatCompactBytes(40 * 1024), "40 KB");
  assert.equal(formatCompactBytes(1.5 * 1024 * 1024), "1.5 MB");
});

test("isLargeTextPayload detects line-count and byte-size thresholds accurately", () => {
  const shortText = Array.from({ length: LARGE_OUTPUT_LINE_THRESHOLD }, (_, i) => `line ${i}`).join("\n");
  assert.equal(isLargeTextPayload(shortText), false);

  const overLines = Array.from({ length: LARGE_OUTPUT_LINE_THRESHOLD + 1 }, (_, i) => `line ${i}`).join("\n");
  assert.equal(isLargeTextPayload(overLines), true);

  const overBytes = "x".repeat(LARGE_OUTPUT_BYTE_THRESHOLD + 1);
  assert.equal(isLargeTextPayload(overBytes), true);

  // CJK bytes trigger byte threshold even when UTF-16 length is below 32KB
  const cjkOverBytes = "中".repeat(Math.ceil(LARGE_OUTPUT_BYTE_THRESHOLD / 3) + 10);
  assert.ok(cjkOverBytes.length < LARGE_OUTPUT_BYTE_THRESHOLD);
  assert.equal(isLargeTextPayload(cjkOverBytes), true);
});

test("summarizeTextPayload and sliceTextChunks incrementally expand large unified patches", () => {
  const lines = [
    "--- a/src/app.ts",
    "+++ b/src/app.ts",
    "@@ -1,250 +1,250 @@",
    ...Array.from({ length: 160 }, (_, i) => `-old line ${i}`),
    ...Array.from({ length: 160 }, (_, i) => `+new line ${i}`),
  ];
  const patch = lines.join("\n");
  const summary = summarizeTextPayload(patch, { isDiff: true });

  assert.equal(summary.isLarge, true);
  assert.equal(summary.totalLines, 323);
  assert.equal(summary.addedLines, 160);
  assert.equal(summary.removedLines, 160);
  assert.equal(summary.initialVisibleLines, DEFAULT_INITIAL_VISIBLE_LINES);

  const first = sliceTextChunks(summary.lines, summary.initialVisibleLines);
  assert.equal(first.truncated, true);
  assert.equal(first.shownCount, DEFAULT_INITIAL_VISIBLE_LINES);
  assert.equal(first.remainingCount, 323 - DEFAULT_INITIAL_VISIBLE_LINES);
  assert.equal(first.nextStepCount, DEFAULT_CHUNK_STEP_LINES);
  assert.equal(first.visibleLines.length, DEFAULT_INITIAL_VISIBLE_LINES);

  const second = sliceTextChunks(summary.lines, first.nextVisibleCount);
  assert.equal(second.truncated, true);
  assert.equal(second.shownCount, 320);
  assert.equal(second.remainingCount, 3);
  assert.equal(second.nextStepCount, 3);

  const full = sliceTextChunks(summary.lines, second.nextVisibleCount);
  assert.equal(full.truncated, false);
  assert.equal(full.shownCount, 323);
  assert.equal(full.remainingCount, 0);
});

test("summarizeTextPayload caps initial lines when few very long lines exceed byte budget", () => {
  const longLines = Array.from({ length: 10 }, (_, i) => `row-${i}:${"a".repeat(8 * 1024)}`).join("\n");
  const summary = summarizeTextPayload(longLines);
  assert.equal(summary.isLarge, true);
  assert.equal(summary.totalLines, 10);
  assert.ok(summary.initialVisibleLines < 10 && summary.initialVisibleLines >= 1);
});

test("summarizeSplitDiffFiles and sliceSplitDiffFiles chunk multi-file refactoring diffs safely", () => {
  const files = [
    { oldPath: "a/alpha.ts", newPath: "b/alpha.ts", rows: [{ type: "hunk", header: "@@ -1,80 +1,80 @@" }, ...makeDiffRows(80, 0)] },
    { oldPath: "a/beta.ts", newPath: "b/beta.ts", rows: makeDiffRows(100, 80) },
    { oldPath: "a/gamma.ts", newPath: "b/gamma.ts", rows: makeDiffRows(140, 180) },
  ];

  const summary = summarizeSplitDiffFiles(files);
  assert.equal(summary.isLarge, true);
  assert.equal(summary.totalFiles, 3);
  assert.equal(summary.totalRows, 320);
  assert.ok(summary.totalRows > LARGE_DIFF_ROW_THRESHOLD);
  assert.equal(summary.initialVisibleRows, DEFAULT_INITIAL_DIFF_ROWS);
  assert.equal(summary.files.length, 3);
  assert.equal(summary.files[0].rowCount, 80);

  // First slice (120 rows): all 80 rows of alpha + 40 rows of beta; gamma is hidden
  const first = sliceSplitDiffFiles(files, summary.initialVisibleRows);
  assert.equal(first.truncated, true);
  assert.equal(first.shownRows, 120);
  assert.equal(first.remainingRows, 200);
  assert.equal(first.hiddenFileCount, 1);
  assert.equal(first.visibleFiles.length, 2);
  assert.equal(first.visibleFiles[0].shownRows, 80);
  assert.equal(first.visibleFiles[0].hiddenRows, 0);
  assert.equal(first.visibleFiles[1].shownRows, 40);
  assert.equal(first.visibleFiles[1].hiddenRows, 60);
  assert.equal(first.nextStepRows, DEFAULT_DIFF_CHUNK_STEP_ROWS);

  // Second slice (120 + 200 = 320 rows): everything visible
  const full = sliceSplitDiffFiles(files, first.nextVisibleBudget);
  assert.equal(full.truncated, false);
  assert.equal(full.shownRows, 320);
  assert.equal(full.remainingRows, 0);
  assert.equal(full.hiddenFileCount, 0);
  assert.equal(full.visibleFiles.length, 3);
});

test("small split diffs bypass chunking completely", () => {
  const files = [{ oldPath: "a/small.ts", newPath: "b/small.ts", rows: makeDiffRows(24, 0) }];
  const summary = summarizeSplitDiffFiles(files);
  assert.equal(summary.isLarge, false);
  assert.equal(summary.initialVisibleRows, 24);
  const sliced = sliceSplitDiffFiles(files, summary.initialVisibleRows);
  assert.equal(sliced.truncated, false);
  assert.equal(sliced.shownRows, 24);
  assert.equal(sliced.hiddenFileCount, 0);
});

test("MessageView integrates large-diff/output chunking and React.memo boundaries for streaming stability", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = (await Promise.all(["../components/MessageView.tsx", "../components/message/DiffRenderers.tsx", "../components/message/UserMessageView.tsx", "../components/message/ToolAndExecutionBlocks.tsx", "../components/message/message-view-helpers.tsx"].map((rel) => readFile(new URL(rel, import.meta.url), "utf8")))).join("\n");
  assert.match(source, /from "@\/lib\/large-diff-chunks"/);
  assert.match(source, /summarizeSplitDiffFiles\(/);
  assert.match(source, /sliceSplitDiffFiles\(/);
  assert.match(source, /summarizeTextPayload\(/);
  assert.match(source, /sliceTextChunks\(/);
  assert.match(source, /data-large-diff-summary="true"/);
  assert.match(source, /data-large-output-summary="true"/);
  assert.match(source, /haveSameMessagePresentation\(/);
  assert.match(source, /haveSameWrittenFiles\(/);
  for (const name of ["UserMessageView", "AssistantMessageView", "BlockView", "ToolCallBlock", "SplitFilesView", "PatchTextView", "PairedResult"]) {
    assert.match(source, new RegExp(`const ${name} = memo\\(`), `${name} must be wrapped in React.memo`);
  }
});
