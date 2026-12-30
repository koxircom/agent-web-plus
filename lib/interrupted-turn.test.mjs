import test from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';

const { detectInterruptedTurn } = await createJiti(import.meta.url).import('./interrupted-turn.ts');

const START = 1_700_000_000_000;
const user = (timestamp, content = 'hello') => ({ role: 'user', timestamp, content });
const assistant = (timestamp) => ({ role: 'assistant', timestamp, content: [{ type: 'text', text: 'ok' }] });

test('detects a trailing user message written before the current process started', () => {
  const result = detectInterruptedTurn({
    serverStartedAtMs: START,
    busy: false,
    messages: [assistant(START - 5_000), user(START - 1_000, '这个token 帮我抄写一下')],
  });
  assert.deepEqual(result, { timestamp: START - 1_000, text: '这个token 帮我抄写一下' });
});

test('ignores a turn started by the current runtime (normal in-flight turn)', () => {
  assert.equal(detectInterruptedTurn({
    serverStartedAtMs: START,
    busy: false,
    messages: [user(START + 1_000)],
  }), null);
});

test('ignores a busy session even when the last message predates the process start', () => {
  assert.equal(detectInterruptedTurn({
    serverStartedAtMs: START,
    busy: true,
    messages: [user(START - 1_000)],
  }), null);
});

test('ignores transcripts whose last entry is not a user message', () => {
  assert.equal(detectInterruptedTurn({
    serverStartedAtMs: START,
    busy: false,
    messages: [user(START - 5_000), assistant(START - 1_000)],
  }), null);
});

test('ignores empty transcripts and unknown process start time', () => {
  assert.equal(detectInterruptedTurn({ serverStartedAtMs: START, busy: false, messages: [] }), null);
  assert.equal(detectInterruptedTurn({ serverStartedAtMs: null, busy: false, messages: [user(START - 1_000)] }), null);
});

test('ignores user messages without a usable timestamp', () => {
  assert.equal(detectInterruptedTurn({
    serverStartedAtMs: START,
    busy: false,
    messages: [{ role: 'user', content: 'no timestamp' }],
  }), null);
  assert.equal(detectInterruptedTurn({
    serverStartedAtMs: START,
    busy: false,
    messages: [{ role: 'user', timestamp: Number.NaN, content: 'bad' }],
  }), null);
});

test('extracts text from block content and leaves attachment-only messages empty', () => {
  const blocks = detectInterruptedTurn({
    serverStartedAtMs: START,
    busy: false,
    messages: [{
      role: 'user',
      timestamp: START - 1_000,
      content: [{ type: 'text', text: 'a' }, { type: 'image', data: 'x' }, { type: 'text', text: 'b' }],
    }],
  });
  assert.equal(blocks?.text, 'a\nb');

  const attachmentOnly = detectInterruptedTurn({
    serverStartedAtMs: START,
    busy: false,
    messages: [{ role: 'user', timestamp: START - 1_000, content: [{ type: 'image', data: 'x' }] }],
  });
  assert.equal(attachmentOnly?.text, '');
});
