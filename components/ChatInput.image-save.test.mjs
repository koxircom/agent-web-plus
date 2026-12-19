import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const source = readFileSync(new URL("./ChatInput.tsx", import.meta.url), "utf8");
const ast = ts.createSourceFile("ChatInput.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let replacementMethod, saveCallback;
function visit(node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(ast) === "replaceAttachedImage" && ts.isCallExpression(node.initializer)) {
    replacementMethod = node.initializer.arguments[0].getText(ast);
  }
  if (ts.isVariableDeclaration(node) && node.name.getText(ast) === "handleImageEditSave" && ts.isCallExpression(node.initializer)) {
    saveCallback = node.initializer.arguments[0].getText(ast);
  }
  ts.forEachChild(node, visit);
}
visit(ast);
assert.ok(replacementMethod && saveCallback, "actual composer mutation functions must be present");

function evaluate(expression, bindings) {
  const script = ts.transpileModule(`(${expression})`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function(...Object.keys(bindings), `return ${script}`)(...Object.values(bindings));
}

function fixture() {
  const original = { data: "same-image", mimeType: "image/png", previewUrl: "same-preview" };
  let state = [original];
  const ref = { current: state }, key = { current: "session-a" }, writes = [], revoked = [];
  const method = evaluate(replacementMethod, {
    attachedImagesRef: ref, draftKeyRef: key, valueRef: { current: "draft" }, attachedFilesRef: { current: [] },
    isBase64ImageWithinLimits: () => true, setAttachedImages: next => { state = typeof next === "function" ? next(state) : next; },
    revokeImagePreview: image => revoked.push(image), setDraft: (...args) => writes.push(args), imageToDraftImage: image => image,
  });
  const save = evaluate(saveCallback, { draftKeyRef: key, replaceAttachedImage: method });
  return { original, ref, key, writes, revoked, save, state: () => state, replaceCurrent: image => { state = [image]; ref.current = state; } };
}

const png = { data: "new-png", mimeType: "image/png", previewUrl: "new-preview" };

test("stale editor cannot overwrite another attachment even with identical content at the same index", async () => {
  const f = fixture();
  const other = { ...f.original };
  f.replaceCurrent(other);
  assert.equal(await f.save(0, f.original, "session-a", png), false);
  assert.equal(f.state()[0], other);
  assert.equal(f.ref.current[0], other);
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.revoked, []);
});

test("editor cannot save into a different draft; matching attachment commits once", async () => {
  const f = fixture();
  assert.equal(await f.save(0, f.original, "session-b", png), false);
  assert.equal(f.writes.length, 0);
  assert.equal(await f.save(0, f.original, "session-a", png), true);
  assert.equal(f.state()[0].data, "new-png");
  assert.equal(f.ref.current[0].data, "new-png");
  assert.equal(f.writes.length, 1);
  assert.deepEqual(f.revoked, [f.original]);
});
