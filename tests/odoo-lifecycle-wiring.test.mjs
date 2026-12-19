import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

const source = ts.createSourceFile('instrumentation-node.ts', fs.readFileSync(new URL('../instrumentation-node.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true);
function calls(node) {
  const names = [];
  const visit = child => {
    if (ts.isCallExpression(child) && ts.isIdentifier(child.expression)) names.push(child.expression.text);
    ts.forEachChild(child, visit);
  };
  visit(node);
  return names;
}

test('service entrypoint imports and starts Odoo lifecycle without a browser/session route', () => {
  const imported = source.statements.filter(ts.isImportDeclaration)
    .filter(row => row.moduleSpecifier.text === '@/lib/odoo-lan-runtime')
    .flatMap(row => row.importClause.namedBindings.elements.map(item => item.name.text));
  assert.ok(imported.includes('startOdooLanLifecycle'));
  assert.ok(imported.includes('stopOdooLanLifecycle'));
  const register = source.statements.find(row => ts.isFunctionDeclaration(row) && row.name.text === 'registerNodeInstrumentation');
  const directStatements = register.body.statements.filter(ts.isExpressionStatement);
  const startup = directStatements.flatMap(calls);
  assert.ok(startup.includes('startOdooLanLifecycle'));
  assert.ok(startup.indexOf('configureOdooLanHealthPersistence') < startup.indexOf('startOdooLanLifecycle'));
  assert.ok(startup.includes('startLockHandoffDispatcher'), 'do not replace other lock protocols');
  assert.ok(startup.includes('startCodexAttentionMonitor'), 'preserve existing startup owners');
});

test('shutdown stops dispatching but contains no business release action', () => {
  const register = source.statements.find(row => ts.isFunctionDeclaration(row) && row.name.text === 'registerNodeInstrumentation');
  const shutdown = register.body.statements.filter(ts.isVariableStatement)
    .flatMap(row => [...row.declarationList.declarations]).find(row => row.name.text === 'shutdownStreams');
  assert.ok(calls(shutdown.initializer).includes('stopOdooLanLifecycle'));
  assert.ok(calls(shutdown.initializer).includes('stopLockHandoffDispatcher'));
  assert.ok(!/action\s*:\s*['"]release['"]/.test(shutdown.getText(source)));
});
