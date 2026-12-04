const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createJiti } = require("jiti");

const jiti = createJiti(__filename, { tsconfigPaths: true });
const {
  computeBatchRangeSelectionImpl,
  updateBatchSelectionStateImpl,
} = jiti(path.join(__dirname, "../../lib/native-batch-delete-engine.ts"));

const sourcePath = path.join(__dirname, "..", "..", "lib", "enhancements-runtime", "composer-and-chat.ts");
const source = fs.readFileSync(sourcePath, "utf8");
assert.match(source, /createSessionBatchStateController/, "05 模块应委托 batch-delete 引擎计算范围选区");

function createSelection(initial = []) {
  const selected = new Set(initial);
  const range = { anchorId: null, snapshot: new Set(), targetChecked: null };
  return {
    selected,
    range,
    update(orderedIds, id, checked, shift = false) {
      updateBatchSelectionStateImpl(selected, range, orderedIds, id, checked, shift);
      return Array.from(selected).sort();
    },
  };
}

test("Shift 反向收缩沿用原锚点，选区从 1..5 收回到 1..3", () => {
  const selection = createSelection();
  const orderedIds = ["s1", "s2", "s3", "s4", "s5"];

  selection.update(orderedIds, "s1", true);
  assert.deepEqual(selection.update(orderedIds, "s5", true, true), ["s1", "s2", "s3", "s4", "s5"]);
  assert.deepEqual(selection.update(orderedIds, "s3", false, true), ["s1", "s2", "s3"]);
  assert.equal(selection.range.anchorId, "s1");
});

test("反向收缩恢复快照中的范围外选择，并支持反选范围回滑", () => {
  const selection = createSelection(["s1", "s2", "s3", "s4", "s5"]);
  const orderedIds = ["s1", "s2", "s3", "s4", "s5"];

  selection.update(orderedIds, "s2", false);
  assert.deepEqual(selection.update(orderedIds, "s4", false, true), ["s1", "s5"]);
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
  const result = computeBatchRangeSelectionImpl(orderedIds, snapshot, "s2", "s4", true);
  assert.deepEqual(Array.from(result).sort(), ["s0", "s1", "s2", "s3", "s4", "s5"]);
  assert.deepEqual(Array.from(computeBatchRangeSelectionImpl(orderedIds, snapshot, "missing", "s4", true)).sort(), ["s0", "s1", "s5"]);
});
