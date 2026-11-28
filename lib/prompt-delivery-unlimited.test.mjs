import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createJiti } from 'jiti';
const { createPromptDeliveryStore } = await createJiti(import.meta.url).import('./prompt-delivery.ts');

test('stage and dispatch continue past 512 retained originals without removing them', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'awp-delivery-unlimited-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = createPromptDeliveryStore(dir), session = 'synthetic-capacity';
  const ids = [];
  for (let i = 0; i < 512; i++) {
    const requestId = crypto.randomUUID(); ids.push(requestId);
    assert.equal(store.stage(session, requestId, { type: 'prompt', message: `preserved-${i}` }).status, 'staged');
  }
  assert.equal(store.stage(session, crypto.randomUUID(), { type: 'prompt', message: 'staged-513' }).status, 'staged');
  let dispatches = 0;
  await store.run(session, crypto.randomUUID(), { type: 'prompt', message: 'dispatched-514' }, async () => { dispatches++; });
  assert.equal(dispatches, 1);
  const pending = createPromptDeliveryStore(dir).pending(session);
  assert.equal(pending.length, 514);
  assert.equal(pending.find(row => row.requestId === ids[0])?.message, 'preserved-0');
  assert.equal(pending.find(row => row.requestId === ids[511])?.message, 'preserved-511');
});
