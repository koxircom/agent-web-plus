import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

function extract(path, predicate) {
  const source = fs.readFileSync(new URL(path, import.meta.url), 'utf8');
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.JS);
  let result; function walk(node) { if (predicate(node)) result = node.getText(file); ts.forEachChild(node, walk); } walk(file);
  assert.ok(result, `missing function in ${path}`); return result;
}
function compile(text, scope) {
  const js = ts.transpileModule(`(${text})`, {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  return new Function(...Object.keys(scope), `return ${js}`)(...Object.values(scope));
}
const clickCode = extract('./ImagePreview.tsx', n => ts.isVariableDeclaration(n) && n.name.getText()==='handleClick' && n.initializer)?.replace(/^handleClick\s*=\s*/, '');

test('non-provider activation falls back directly to native readonly preview without legacy bridge', () => {
  let enabled = true, fallback = 0;
  const modes = [];
  const image = { closest: (sel) => (sel.includes('data-message-role') ? {} : null) };
  const trigger = { closest: () => ({}), querySelector: () => image };
  const click = compile(clickCode, {
    setFailed: () => {},
    triggerRef: { current: trigger },
    isNativeOwner: false,
    historyContext: undefined,
    isEnhancementPluginEnabled: () => enabled,
    collectNativeHistoryImages: () => null,
    setHistoryGallery: () => {},
    setMode: (m) => modes.push(m),
    setOpen: () => fallback++,
    src: 'second',
    alt: 'two',
    editContext: null,
    onEditSave: null,
    galleryContext: null,
  });
  click();
  enabled = false;
  click();
  assert.equal(fallback, 2);
  assert.deepEqual(modes, ['readonly', 'readonly']);
});
