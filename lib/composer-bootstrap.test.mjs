import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';

const component = fs.readFileSync(new URL('../components/ComposerQueue.tsx', import.meta.url), 'utf8');
const hook = fs.readFileSync(new URL('../hooks/useComposerQueueBridge.ts', import.meta.url), 'utf8');

test('native queue starts from explicit React session identity without synchronous enhancement bootstrap', () => {
  assert.equal(fs.existsSync(new URL('../enhancements/modules/05-composer-and-input-workflow.js', import.meta.url)), false);
  assert.match(component, /useComposerQueueBridge\(/);
  assert.match(hook, /fetchQueueActions\(sessionId, controller\.signal\)/);
  assert.match(hook, /generationRef\.current !== gen/);
  assert.match(hook, /\[sessionId, signature, actionsEnabled, pluginEnabled\]/);
});

test('enhancements runtime directory is retired', () => {
  assert.equal(fs.existsSync(new URL('../lib/enhancements-runtime', import.meta.url)), false);
  assert.deepEqual(
    fs.readdirSync(new URL('../enhancements/modules/', import.meta.url)).filter(file => file.endsWith('.js')),
    [],
  );
});
