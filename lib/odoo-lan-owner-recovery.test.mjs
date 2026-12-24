import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createOdooOwnerRecovery } from './odoo-lan-owner-recovery.ts';
import { configureOdooLanHealthPersistence, recordOdooLanHealth, getOdooLanHealth, clearOdooLanHealth } from './odoo-lan-health.ts';
import { projectOdooWaitingSessions } from './odoo-lan-service.ts';

function fixture(overrides = {}) {
  let clock = 0;
  const claims = [];
  let busy = false;
  let stop = false;
  let cancelled = false;
  let restores = 0;
  const endpoint = { isBusy: () => busy, recoverOwner: async claim => { claims.push(claim); return 'sent'; } };
  const resource = { resource: 'recovery_policy_test', status: 'held',
    owner: { instanceId: 'local', instanceLabel: '本地', sessionId: 'original', sessionName: '原持有者', token: 'private-credential', generation: 7, ownerPid: 123 },
    queue: [{ instanceId: 'local', sessionId: 'waiter', sessionName: '等待者', queueId: 'q-1', sequence: 1 }] };
  const snapshot = { protocol: 'odoo-addon-lan-v1', version: 1, revision: 1, updatedAt: '', resources: [resource] };
  const options = { instanceId: 'local', now: () => clock, idleMs: 100, retryMs: 1000,
    getConsumer: () => endpoint, restoreConsumer: async () => { restores++; return endpoint; },
    isStopped: () => stop, isCancelled: () => cancelled, ...overrides };
  return { policy: createOdooOwnerRecovery(options), snapshot, resource, endpoint, claims,
    advance: delta => { clock += delta; }, setBusy: value => { busy = value; },
    setStopped: value => { stop = value; }, cancel: () => { cancelled = true; }, restores: () => restores };
}

test('idle observation initiates original-owner negotiation, never expiration or release', async () => {
  const f = fixture();
  await f.policy.scan(f.snapshot);
  f.advance(99); await f.policy.scan(f.snapshot);
  assert.equal(f.claims.length, 0);
  f.advance(1); await f.policy.scan(f.snapshot);
  assert.equal(f.claims.length, 1);
  assert.equal(f.claims[0].sessionId, 'original');
  assert.equal(f.claims[0].token, 'private-credential');
  assert.equal(f.claims[0].generation, 7);
  assert.equal(f.resource.owner.sessionId, 'original');
  assert.equal(f.resource.status, 'held');
  assert.equal(getOdooLanHealth(f.resource.resource).state, 'recovering-owner');
  f.policy.stop();
});

test('busy owner is not interrupted; idle grace starts again after activity', async () => {
  const f = fixture();
  await f.policy.scan(f.snapshot);
  f.advance(100); f.setBusy(true); await f.policy.scan(f.snapshot);
  assert.equal(f.claims.length, 0);
  f.setBusy(false); f.advance(99); await f.policy.scan(f.snapshot);
  assert.equal(f.claims.length, 0);
  f.advance(1); await f.policy.scan(f.snapshot);
  assert.equal(f.claims.length, 1);
});

test('only local held ownership with real waiters is considered', async () => {
  const f = fixture({ idleMs: 0 });
  f.resource.owner.instanceId = 'remote'; await f.policy.scan(f.snapshot);
  f.resource.owner.instanceId = 'local'; f.resource.status = 'unknown'; await f.policy.scan(f.snapshot);
  f.resource.status = 'held'; f.resource.queue = []; await f.policy.scan(f.snapshot);
  assert.equal(f.claims.length, 0);
});

test('explicit user Stop preserves lock and produces an actionable diagnosis', async () => {
  const f = fixture({ idleMs: 0 });
  f.setStopped(true); await f.policy.scan(f.snapshot);
  assert.equal(f.claims.length, 0);
  assert.equal(f.resource.status, 'held');
  assert.match(getOdooLanHealth(f.resource.resource).reason, /明确停止/);
});

test('unverifiable legacy ownership fails closed without attempting a takeover', async () => {
  const f = fixture({ idleMs: 0 });
  delete f.resource.owner.token; await f.policy.scan(f.snapshot);
  assert.equal(f.claims.length, 0);
  assert.match(getOdooLanHealth(f.resource.resource).reason, /不完整持锁凭据/);
});

test('restore failures use capped backoff but recover after more than three failures', async () => {
  let attempts = 0;
  const f = fixture({ idleMs: 0, getConsumer: () => undefined,
    restoreConsumer: async () => { attempts++; if (attempts < 5) throw new Error('offline'); return f.endpoint; } });
  for (let i = 0; i < 4; i++) {
    await f.policy.scan(f.snapshot);
    assert.equal(attempts, i + 1);
    await f.policy.scan(f.snapshot);
    assert.equal(attempts, i + 1, 'no tight retry loop');
    f.advance(1000);
  }
  await f.policy.scan(f.snapshot);
  assert.equal(attempts, 5);
  assert.equal(f.claims.length, 1);
});

test('shutdown during awaited restore fences owner message', async () => {
  const f = fixture({ idleMs: 0, getConsumer: () => undefined,
    restoreConsumer: async () => { f.policy.stop(); return f.endpoint; } });
  await f.policy.scan(f.snapshot);
  assert.equal(f.claims.length, 0);
});

test('recovery notices are rate limited and automatic model turns have a finite budget', async () => {
  const f = fixture({ idleMs: 0 });
  for (let i = 0; i < 3; i++) {
    await f.policy.scan(f.snapshot);
    assert.equal(f.claims.length, i + 1);
    await f.policy.scan(f.snapshot);
    assert.equal(f.claims.length, i + 1);
    f.advance(1000);
  }
  await f.policy.scan(f.snapshot);
  assert.equal(f.claims.length, 3);
  assert.equal(new Set(f.claims.map(row => row.recoveryId)).size, 3);
  assert.equal(getOdooLanHealth(f.resource.resource).state, 'needs-attention');
  assert.equal(f.resource.status, 'held');
});

test('new ownership generation resets the grace and cannot reuse the old event key', async () => {
  const f = fixture();
  await f.policy.scan(f.snapshot); f.advance(100); await f.policy.scan(f.snapshot);
  const old = f.claims[0].recoveryId;
  f.resource.owner.generation++;
  await f.policy.scan(f.snapshot);
  assert.equal(f.claims.length, 1);
  f.advance(100); await f.policy.scan(f.snapshot);
  assert.equal(f.claims.length, 2);
  assert.notEqual(f.claims[1].recoveryId, old);
});

test('recreated controller reuses deterministic event ID for active-branch deduplication', async () => {
  const first = fixture({ idleMs: 0 }); await first.policy.scan(first.snapshot);
  const second = fixture({ idleMs: 0 }); await second.policy.scan(second.snapshot);
  assert.equal(first.claims[0].recoveryId, second.claims[0].recoveryId);
});

test('stale or gone claim clears recovery diagnosis without modifying authority', async () => {
  const f = fixture({ idleMs: 0 });
  f.endpoint.recoverOwner = async () => 'stale';
  await f.policy.scan(f.snapshot);
  assert.equal(getOdooLanHealth(f.resource.resource), undefined);
  f.endpoint.recoverOwner = async claim => { f.claims.push(claim); return 'sent'; };
  await f.policy.scan(f.snapshot);
  assert.ok(getOdooLanHealth(f.resource.resource));
  f.snapshot.resources = []; await f.policy.scan(f.snapshot);
  assert.equal(getOdooLanHealth(f.resource.resource), undefined);
});

test('one disposed consumer cannot starve recovery of another held resource', async () => {
  const f = fixture({ idleMs: 0, getConsumer: id => {
    if (id === 'original') throw new Error('disposed wrapper');
    return f.endpoint;
  } });
  f.snapshot.resources.push({ ...f.resource, resource: 'second_recovery_resource',
    owner: { ...f.resource.owner, sessionId: 'other-original' } });
  await f.policy.scan(f.snapshot);
  assert.equal(f.claims.length, 1);
  assert.equal(f.claims[0].sessionId, 'other-original');
  assert.match(getOdooLanHealth(f.resource.resource).reason, /暂无法恢复/);
});

test('waiting projection carries diagnosis but not credentials or owner identity IDs', () => {
  const f = fixture();
  recordOdooLanHealth(f.resource.resource, 'needs-attention', '原持有者无法恢复，已安排退避重试');
  const result = projectOdooWaitingSessions(f.snapshot, 'local');
  assert.equal(result.waiter.ownerTitle, '原持有者');
  assert.equal(result.waiter.recovery.state, 'needs-attention');
  assert.ok(!JSON.stringify(result).includes('private-credential'));
  assert.ok(!JSON.stringify(result).includes('ownerPid'));
  clearOdooLanHealth(f.resource.resource);
});

test('diagnostic persistence is private, sanitized, change-only, and non-authoritative', () => {
  const dir = fs.mkdtempSync('/workspace/work/tmp/odoo-lock-health-test-');
  const file = path.join(dir, 'health.json');
  configureOdooLanHealthPersistence(file);
  recordOdooLanHealth('health_persistence_test', 'needs-attention', 'token=do-not-expose\n需要协商');
  const initial = fs.statSync(file);
  const contents = fs.readFileSync(file, 'utf8');
  assert.ok(!contents.includes('do-not-expose'));
  assert.equal(initial.mode & 0o777, 0o600);
  recordOdooLanHealth('health_persistence_test', 'needs-attention', 'token=do-not-expose\n需要协商');
  assert.equal(fs.statSync(file).ino, initial.ino, 'no repeated rewrite of unchanged diagnosis');
  clearOdooLanHealth('health_persistence_test');
  assert.ok(!fs.readFileSync(file, 'utf8').includes('health_persistence_test'));
});
