'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm'), path = require('node:path');
const { createJiti } = require('jiti');
const jiti = createJiti(__filename, { tsconfigPaths: true });
const { createNativeSessionCacheEngine } = jiti(path.resolve(__dirname, '../../lib/native-session-cache-engine.ts'));
test('Pi stop runtime checks exclude Codex sessions and active runtimes before reload', async () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../../lib/enhancements-runtime/session-and-cache.ts'), 'utf8');
  assert.match(src, /commandType === "prompt" && !agentTarget\?\.sessionId\?\.startsWith\?\.\("codex:"\)/);
  assert.match(src, /getSessionCacheEng\(\)\?\.prepareStopRuntimeForPrompt/);
  const engine = createNativeSessionCacheEngine();
  const calls = [];
  let state = {};
  const baseFetch = async (_url, init) => {
    const op = JSON.parse(init.body).type;
    calls.push(op);
    return { ok: true, json: async () => ({ data: state }) };
  };
  const deps = {
    pendingStopRuntimePreparations: new Map(),
    baseFetch,
    originalWindowFetch: null,
    win: {},
  };
  const ctx = {
    prepare: (target, input, init) => engine.prepareStopRuntimeForPrompt(target, input, init, deps),
  };
  await ctx.prepare({ sessionId: 'codex:fixture', urlStr: '/api/agent/codex:fixture' }, '/x', {});
  assert.deepEqual(calls, []);
  state = { model: { provider: 'codex' }, isStreaming: false };
  await ctx.prepare({ sessionId: 'ambiguous', urlStr: '/x' }, '/x', {});
  assert.deepEqual(calls, ['get_state']);
  calls.length = 0;
  state = { isStreaming: true };
  await ctx.prepare({ sessionId: 'pi-streaming', urlStr: '/x' }, '/x', {});
  assert.deepEqual(calls, ['get_state']);
  calls.length = 0;
  state = { isStreaming: false };
  await ctx.prepare({ sessionId: 'pi-idle', urlStr: '/x' }, '/x', {});
  assert.deepEqual(calls, ['get_state', 'reload']);
  assert.equal(deps.pendingStopRuntimePreparations.size, 0);
});

test('empty-send continue is owned natively by ChatInput and excludes inline suggestion composition without disabling ordinary empty continue', () => {
  const m05 = fs.readFileSync(path.resolve(__dirname, '../../lib/enhancements-runtime/session-and-cache.ts'), 'utf8');
  const chatInput = fs.readFileSync(path.resolve(__dirname, '../../components/ChatInput.tsx'), 'utf8');
  assert.doesNotMatch(m05, /function\s+canUseEmptySendContinue\s*\(/);
  assert.match(chatInput, /const allowEmptyContinue = !displayedQuickReply && !compact && hasConversation && !isLoading && emptyContinueEnabled && !isStreaming && !suggestionComposing/);
  assert.match(chatInput, /data-pi-inline-suggestion=\{visibleSuggestion \? suggestionKey : undefined\}/);
  assert.match(chatInput, /event\?\.type === "click" && allowEmptyContinue && currentImageCount === 0 && readyFiles\.length === 0 && references\.length === 0 \? "继续" : ""/);
});
