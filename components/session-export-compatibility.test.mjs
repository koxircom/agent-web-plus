import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
test("history export serves the SDK output without obsolete template rewrites", () => {
  const route = read("../app/api/sessions/[id]/export/route.ts");
  assert.doesNotMatch(route, /patchExportHtml|function sortChildren|function markActive/);
  assert.match(route, /return new Response\(html,/);
  assert.match(route, /rmSync\(outputPath, \{ force: true \}\)/);
});
test("pinned SDK traverses deep export trees iteratively", () => {
  const template = read("../node_modules/@earendil-works/pi-coding-agent/dist/core/export-html/template.js");
  assert.match(template, /for \(const node of nodeMap\.values\(\)\)/);
  assert.match(template, /const stack = \[\.\.\.buildTree\(\)\];[\s\S]*?while \(stack\.length > 0\)/);
  assert.match(template, /const postOrder = \[\];[\s\S]*?while \(pending\.length > 0\)[\s\S]*?postOrder\.length - 1/);
  assert.doesNotMatch(template, /function (?:sortChildren|mapNodes|markActive)\(/);
});
