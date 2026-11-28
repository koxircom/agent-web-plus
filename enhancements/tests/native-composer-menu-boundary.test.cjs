const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const ts = require('typescript');

const source = fs.readFileSync(require.resolve('../modules/05-composer-and-input-workflow.js'), 'utf8');
const ast = ts.createSourceFile('legacy.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
let expression;
function visit(node) {
  if (ts.isBinaryExpression(node) && node.left.getText(ast) === 'window.__PI_ENH_OPEN_COMPOSER_ADD_MENU__') expression = node.right.getText(ast);
  ts.forEachChild(node, visit);
}
visit(ast);
assert.ok(expression);

test('legacy menu bridge declines the native host but keeps legacy menus available', () => {
  const open = Function(`
    let composerAddMenuEl=null,composerAddMenuContext=null,opened=0;
    const isPluginEnabled=()=>true,closeComposerAddMenu=()=>{},openComposerAddMenu=()=>{opened++;composerAddMenuEl={}};
    const bridge=${expression};return {bridge,count:()=>opened};
  `)();
  const native = { closest: selector => selector.includes('data-pi-native-composer-host') ? {} : null };
  assert.equal(open.bridge(native), false);
  assert.equal(open.count(), 0);
  const card = {};
  const legacy = { closest: selector => selector.includes('data-pi-native-composer-host="true"') ? null : selector.includes('pi-enh-cursor-composer') ? card : null };
  assert.equal(open.bridge(legacy), true);
  assert.equal(open.count(), 1);
});
