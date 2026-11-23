import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createJiti } from 'jiti';

const jiti = createJiti(import.meta.url);
const { createWorkgroupHandoffStore } = await jiti.import('./workgroup-handoff-store.ts');
const { readWorkgroupHandoffTarget, listWorkgroupHandoffReviews } = await jiti.import('./workgroup-handoff-review.ts');

test('an interrupted handoff can inspect only its own confirmed worker without a source receipt', async t => {
  const root = fs.mkdtempSync(path.join(process.env.AWP_TEST_PRIVATE_ROOT || '/workspace/work/tmp', 'wg-target-review-'));
  fs.mkdirSync(path.join(root, 'state'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = createWorkgroupHandoffStore({ agentDir: root });
  let row = store.createIntent({ operationId: 'operation-123456789', sourceSessionId: 'source-123456789',
    sourceRequestId: 'request-123456789', targetSessionId: 'target-123456789', targetRequestId: 'target-request-12345',
    requestIdentity: 'request-123456789', payload: { text: '隔离任务', images: [] } });
  row = store.transitionState(row.operationId, { expectedState: 'intent', expectedRevision: row.revision, newState: 'parking' });
  row = store.markNeedsReview(row.operationId, { expectedState: 'parking', expectedRevision: row.revision, reviewReason: 'unknown' });
  const digest = value => createHash('sha256').update(value).digest('hex');
  const receipts = path.join(root, 'state', 'prompt-deliveries-v1', digest(row.sourceSessionId));
  fs.mkdirSync(receipts, { recursive: true });
  fs.writeFileSync(path.join(receipts, digest(row.sourceRequestId) + '.json'), '{bad receipt');
  assert.equal(listWorkgroupHandoffReviews(root, row.sourceSessionId).length, 1, 'a damaged source receipt must not hide the retained original');
  const file = path.join(root, 'worker.jsonl');
  const write = (source = row.sourceSessionId, target = row.targetSessionId) => fs.writeFileSync(file,
    JSON.stringify({ type: 'session', id: row.targetSessionId }) + '\n' +
    JSON.stringify({ type: 'custom', customType: 'pi-web-workgroup-handoff', data: { version: 1, masterSessionId: source, targetSessionId: target } }) + '\n');
  const resolve = async () => file;
  write();
  assert.equal(await readWorkgroupHandoffTarget(root, row.sourceSessionId, row.operationId, resolve), row.targetSessionId);
  assert.equal(await readWorkgroupHandoffTarget(root, 'other-123456789', row.operationId, resolve), null);
  write('other-123456789');
  assert.equal(await readWorkgroupHandoffTarget(root, row.sourceSessionId, row.operationId, resolve), null);
  write(row.sourceSessionId, 'other-target-123');
  assert.equal(await readWorkgroupHandoffTarget(root, row.sourceSessionId, row.operationId, resolve), null);
  fs.writeFileSync(file, JSON.stringify({ type: 'session', id: 'other-session-123' }) + '\n');
  assert.equal(await readWorkgroupHandoffTarget(root, row.sourceSessionId, row.operationId, resolve), null);
  const alias = path.join(root, 'alias.jsonl');
  write(); fs.symlinkSync(file, alias);
  assert.equal(await readWorkgroupHandoffTarget(root, row.sourceSessionId, row.operationId, async () => alias), null);
  fs.unlinkSync(file);
  assert.equal(await readWorkgroupHandoffTarget(root, row.sourceSessionId, row.operationId, resolve), null);
  assert.equal(await readWorkgroupHandoffTarget(root, row.sourceSessionId, row.operationId, async () => null), null);
  assert.deepEqual(store.getHandoff(row.operationId), row);
});
