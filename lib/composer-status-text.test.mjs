import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createJiti } from 'jiti';
import ts from 'typescript';

const { formatComposerStatusText } = await createJiti(import.meta.url, { tsconfigPaths: true }).import('./composer-status-text.ts');
const path = new URL('../enhancements/modules/05-composer-and-input-workflow.js', import.meta.url);
const source = readFileSync(path, 'utf8');
const ast = ts.createSourceFile('legacy.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
const names = new Set(['extractTopLevelJsonBlocks', 'sanitizeGoalInlineText', 'cleanupStatusText', 'formatComposerModesStatusText']);
const declarations = [];
function visit(node) {
  if (ts.isFunctionDeclaration(node) && names.has(node.name?.text)) declarations.push(node.getText(ast));
  ts.forEachChild(node, visit);
}
visit(ast);
assert.equal(declarations.length, names.size);
const legacy = Function(`const ALLOWED_COMPOSER_MODE_KEYS = new Set(['version','mode','goal','toolsBeforePlan','pausePending','paused','goalElapsedMs','goalActiveSinceMs']);\n${declarations.join('\n')}\nreturn formatComposerModesStatusText`)();

const samples = [
  'LSP | {"version":1,"mode":"plan"} | Mail',
  '{"version":1,"mode":"normal"}',
  'before {"version":1,"mode":"goal","goal":"**Fix** \\n> braces {x} \\\"quoted\\\""} after',
  'one {"version":1,"mode":"goal"} two {"version":1,"mode":"plan"}',
  'unrelated {"version":1,"mode":"plan","extra":true}',
  'broken {"version":1,"mode":"plan"',
  '\u001b[32mready\u001b[0m | {"version":1,"mode":"normal"}',
  'LSP {"version":1,"mode":"plan","toolsBeforePlan":{"x":true}}',
  'arbitrary {"version":1,"mode":"unknown"} preserved',
];

test('native status formatting preserves existing legacy behavior for protocol and other text', () => {
  for (const sample of samples) for (const strip of [false, true]) {
    assert.equal(formatComposerStatusText(sample, strip), legacy(sample, strip ? { stripForBadge: true } : {}), sample);
  }
});
