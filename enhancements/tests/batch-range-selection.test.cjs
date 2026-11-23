const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const sourcePath = path.join(__dirname, "..", "modules", "05-composer-and-input-workflow.js");
const source = fs.readFileSync(sourcePath, "utf8");

function extractFunction(name, nextName) {
  const start = source.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `必须在 05 模块中找到 ${name}`);
  const end = source.indexOf(`\n  function ${nextName}(`, start);
  assert.notEqual(end, -1, `必须找到 ${name} 的边界`);
  return source.slice(start, end);
}

const computeRangeCode = extractFunction("computeBatchRangeSelection", "updateBatchSelectionState");
const updateSelectionCode = extractFunction("updateBatchSelectionState", "resetBatchRangeState");
const sandbox = {};
vm.runInNewContext(
  `${computeRangeCode}\n${updateSelectionCode}\nglobalThis.computeBatchRangeSelection = computeBatchRangeSelection; globalThis.updateBatchSelectionState = updateBatchSelectionState;`,
  sandbox,
);

function createSelection(initial = []) {
  const selected = new Set(initial);
  const range = { anchorId: null, snapshot: new Set(), targetChecked: null };
  return {
    selected,
    range,
    update(orderedIds, id, checked, shift = false) {
      sandbox.updateBatchSelectionState(selected, range, orderedIds, id, checked, shift);
      return Array.from(selected).sort();
    },
  };
}

test("Shift 反向收缩沿用原锚点，选区从 1..5 收回到 1..3", () => {
  const selection = createSelection();
  const orderedIds = ["s1", "s2", "s3", "s4", "s5"];

  selection.update(orderedIds, "s1", true);
  assert.deepEqual(selection.update(orderedIds, "s5", true, true), ["s1", "s2", "s3", "s4", "s5"]);
  // React 将已勾选端点 s3 的事件状态传为 false；连续 Shift 应仍按本次范围意图回算。
  assert.deepEqual(selection.update(orderedIds, "s3", false, true), ["s1", "s2", "s3"]);
  assert.equal(selection.range.anchorId, "s1");
});

test("反向收缩恢复快照中的范围外选择，并支持反选范围回滑", () => {
  const selection = createSelection(["s1", "s2", "s3", "s4", "s5"]);
  const orderedIds = ["s1", "s2", "s3", "s4", "s5"];

  selection.update(orderedIds, "s2", false);
  assert.deepEqual(selection.update(orderedIds, "s4", false, true), ["s1", "s5"]);
  // s3 当前未选，React 会传 true；本次 Shift 范围仍保持最初的反选意图。
  assert.deepEqual(selection.update(orderedIds, "s3", true, true), ["s1", "s4", "s5"]);
  assert.equal(selection.range.anchorId, "s2");
});

test("范围外原选项在连续扩展与收缩时保留", () => {
  const selection = createSelection(["s0", "s6"]);
  const orderedIds = ["s0", "s1", "s2", "s3", "s4", "s5", "s6"];

  selection.update(orderedIds, "s2", true);
  selection.update(orderedIds, "s5", true, true);
  assert.deepEqual(selection.update(orderedIds, "s3", false, true), ["s0", "s2", "s3", "s6"]);
});

test("锚点不在当前顺序中时回退到当前行并重新建立锚点", () => {
  const selection = createSelection(["hidden-before-filter"]);
  const oldOrder = ["s1", "s2", "s3", "s4"];
  selection.update(oldOrder, "s2", true);

  const filteredOrder = ["s3", "s4"];
  assert.deepEqual(selection.update(filteredOrder, "s4", true, true), ["hidden-before-filter", "s2", "s4"]);
  assert.equal(selection.range.anchorId, "s4");
  assert.deepEqual(selection.update(filteredOrder, "s3", true, true), ["hidden-before-filter", "s2", "s3", "s4"]);
});

test("纯范围计算从快照重算，不依赖上一次端点的增量结果", () => {
  const snapshot = new Set(["s0", "s1", "s5"]);
  const orderedIds = ["s0", "s1", "s2", "s3", "s4", "s5"];
  const result = sandbox.computeBatchRangeSelection(snapshot, orderedIds, "s2", "s4", true);
  assert.deepEqual(Array.from(result).sort(), ["s0", "s1", "s2", "s3", "s4", "s5"]);
  assert.deepEqual(Array.from(sandbox.computeBatchRangeSelection(snapshot, orderedIds, "missing", "s4", true)).sort(), ["s0", "s1", "s5"]);
});
