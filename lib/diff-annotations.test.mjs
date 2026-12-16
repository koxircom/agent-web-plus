import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { "@": process.cwd() } });
const {
  createDiffAnnotationId,
  formatDiffAnnotationsPrompt,
  parseUnifiedDiffLines,
} = await jiti.import("./diff-annotations.ts");

test("parseUnifiedDiffLines computes accurate old/new line numbers across hunks", () => {
  const diff = [
    "diff --git a/src/app.ts b/src/app.ts",
    "index 1111111..2222222 100644",
    "--- a/src/app.ts",
    "+++ b/src/app.ts",
    "@@ -10,4 +10,5 @@ export function run() {",
    " const a = 1;",
    "-const b = 2;",
    "+const b = 3;",
    "+const c = 4;",
    " return a + b;",
  ].join("\n");

  const parsed = parseUnifiedDiffLines(diff);
  assert.equal(parsed[0].kind, "meta");
  assert.equal(parsed[4].kind, "hunk");

  const ctx1 = parsed[5];
  assert.deepEqual(
    { kind: ctx1.kind, oldLine: ctx1.oldLine, newLine: ctx1.newLine, side: ctx1.side, content: ctx1.content },
    { kind: "ctx", oldLine: 10, newLine: 10, side: "ctx", content: "const a = 1;" },
  );

  const del1 = parsed[6];
  assert.deepEqual(
    { kind: del1.kind, oldLine: del1.oldLine, newLine: del1.newLine, displayLineNumber: del1.displayLineNumber, side: del1.side },
    { kind: "del", oldLine: 11, newLine: null, displayLineNumber: 11, side: "del" },
  );

  const add1 = parsed[7];
  const add2 = parsed[8];
  assert.equal(add1.displayLineNumber, 11);
  assert.equal(add1.side, "add");
  assert.equal(add2.displayLineNumber, 12);
  assert.equal(add2.side, "add");

  const ctx2 = parsed[9];
  assert.equal(ctx2.oldLine, 12);
  assert.equal(ctx2.newLine, 13);
});

test("createDiffAnnotationId works safely without crypto.randomUUID (!isSecureContext fallback)", () => {
  const originalCrypto = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  try {
    Object.defineProperty(globalThis, "crypto", {
      value: {},
      configurable: true,
    });
    const id1 = createDiffAnnotationId();
    const id2 = createDiffAnnotationId();
    assert.match(id1, /^ann-/);
    assert.notEqual(id1, id2);
  } finally {
    if (originalCrypto) {
      Object.defineProperty(globalThis, "crypto", originalCrypto);
    }
  }
});

test("formatDiffAnnotationsPrompt groups by file, sorts by line, and builds structured prompt", () => {
  const prompt = formatDiffAnnotationsPrompt(
    [
      {
        id: "2",
        filePath: "lib/foo.ts",
        lineNumber: 42,
        side: "add",
        lineContent: "const token = `secret`;",
        comment: "不要硬编码 token",
      },
      {
        id: "1",
        filePath: "lib/foo.ts",
        lineNumber: 12,
        side: "del",
        lineContent: "return oldVal;",
        comment: "保留兼容兜底",
      },
      {
        id: "3",
        filePath: "components/Bar.tsx",
        lineNumber: 7,
        side: "ctx",
        lineContent: "export function Bar() {",
        comment: "补充 memo",
      },
      {
        id: "4",
        filePath: "components/Bar.tsx",
        lineNumber: 8,
        side: "add",
        lineContent: "return null;",
        comment: "   ",
      },
    ],
    { branch: "feat/demo", scope: "working" },
  );

  assert.match(prompt, /3 条代码行级审查批注/);
  assert.match(prompt, /分支 `feat\/demo`/);
  assert.match(prompt, /### `lib\/foo\.ts`/);
  assert.match(prompt, /### `components\/Bar\.tsx`/);
  const idx12 = prompt.indexOf("第 12 行（-删除行）");
  const idx42 = prompt.indexOf("第 42 行（+新增行）");
  assert.ok(idx12 > 0 && idx42 > idx12, "Lines within same file should be sorted ascending");
  assert.match(prompt, /`` const token = `secret`; ``/);
  assert.equal(formatDiffAnnotationsPrompt([]), "");
});
