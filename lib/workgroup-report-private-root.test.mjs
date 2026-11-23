import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { configuredWorkgroupReportStoreOptions, createWorkgroupReportStore } from './workgroup-report-store.ts';

test('private Btrfs report ledger persists, isolates agents and refuses unsafe or legacy roots', t => {
  const root = fs.mkdtempSync(path.join(process.env.AWP_TEST_PRIVATE_ROOT, 'report-root-'));
  const previous = process.env.PI_WEB_WORKGROUP_STATE_DIR;
  t.after(() => { if (previous === undefined) delete process.env.PI_WEB_WORKGROUP_STATE_DIR; else process.env.PI_WEB_WORKGROUP_STATE_DIR = previous; fs.rmSync(root, { recursive: true, force: true }); });
  const agent = path.join(root, 'agent'), other = path.join(root, 'other'), privateRoot = path.join(root, 'private');
  for (const dir of [agent, other, privateRoot]) fs.mkdirSync(dir, { mode: 0o700 });
  fs.mkdirSync(path.join(agent, 'state'), { mode: 0o700 });
  process.env.PI_WEB_WORKGROUP_STATE_DIR = privateRoot;
  const store = createWorkgroupReportStore(configuredWorkgroupReportStoreOptions(agent));
  const row = store.createReport({ groupCode:'A', masterSessionId:'master', workerSessionId:'worker', taskId:'task', turnEntryId:'turn', outcome:'settled', sessionTitle:'被控测试' });
  assert.equal(createWorkgroupReportStore(configuredWorkgroupReportStoreOptions(agent)).listForMaster('master')[0].reportId, row.reportId);
  assert.deepEqual(createWorkgroupReportStore(configuredWorkgroupReportStoreOptions(other)).listForMaster('master'), []);
  fs.mkdirSync(path.join(agent, 'state', 'workgroup-reports-v1'));
  assert.throws(() => configuredWorkgroupReportStoreOptions(agent), e => e.code === 'LEGACY_STORE_REQUIRES_REVIEW');
  fs.chmodSync(privateRoot, 0o777);
  assert.throws(() => createWorkgroupReportStore(configuredWorkgroupReportStoreOptions(other)), e => ['PATH_REJECTED','PRIVATE_PATH_REJECTED'].includes(e.code));
});
