import { test } from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
const mod = jiti("./output-schema-validator.ts");

test("buildOutputValidator validates JSON Schema and JTD schemas", () => {
  const jtdBuilt = mod.buildOutputValidator({
    properties: {
      summary: { type: "string" },
      findings: { elements: { type: "string" } },
    },
    optionalProperties: {
      severity: { enum: ["low", "high"] },
    },
  });
  assert.ok(jtdBuilt.validator);
  assert.equal(jtdBuilt.validator.validate({ summary: "ok", findings: ["a"] }).success, true);
  const bad = jtdBuilt.validator.validate({ summary: "ok", findings: [123], extra: 1 });
  assert.equal(bad.success, false);
  assert.ok(bad.issues.length >= 1);
});

test("extractJsonCandidateFromText extracts JSON from fenced markdown blocks or mixed prose", () => {
  const fenced = "结果如下：\n```json\n{\"status\":\"pass\",\"score\":95}\n```\n完成。";
  const ex1 = mod.extractJsonCandidateFromText(fenced);
  assert.equal(ex1.found, true);
  assert.deepEqual(ex1.parsed, { status: "pass", score: 95 });

  const inline = "结论是 {\"ok\": true, \"items\": [1, 2]} 请查收。";
  const ex2 = mod.extractJsonCandidateFromText(inline);
  assert.equal(ex2.found, true);
  assert.deepEqual(ex2.parsed, { ok: true, items: [1, 2] });
});
