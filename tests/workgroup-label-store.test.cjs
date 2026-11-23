'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');

const { createStateStore } = require('../lib/enhancement-state-store.cjs');
const crypto = require('node:crypto');
const originalAgentDir = process.env.PI_CODING_AGENT_DIR;

const tempDirs = [];

function createIsolatedAgentDir(prefix = 'pi-wg-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

test.after(() => {
  if (originalAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = originalAgentDir;
  for (const dir of tempDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (_) {}
  }
});

function initBasicStore(agentDir, initialTags = [], initialMappings = {}) {
  const modelsPath = path.join(agentDir, 'models.json');
  fs.writeFileSync(
    modelsPath,
    JSON.stringify({
      providers: {},
      sessionTagsDefinitions: initialTags,
      sessionTagMappings: initialMappings,
      sessionColors: {}
    }, null, 2),
    'utf8'
  );
  const store = createStateStore({ agentDir });
  return store.initializeFromLegacy({ modelsConfigPath: modelsPath });
}

function diskHashes(dir) {
  const hashes = {};
  function visit(current, prefix) {
    for (const name of fs.readdirSync(current).sort()) {
      const full = path.join(current, name);
      const relative = prefix + name;
      if (fs.statSync(full).isDirectory()) visit(full, relative + '/');
      else hashes[relative] = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
    }
  }
  visit(dir, '');
  return hashes;
}

function rejectWithoutWrites(dir, action, pattern, description) {
  const before = diskHashes(dir);
  assert.throws(action, pattern, description);
  assert.deepEqual(diskHashes(dir), before, '拒绝操作不得改变任何合成数据文件');
}

function manualFixture() {
  const dir = createIsolatedAgentDir('wg-manual-prefixed-');
  const tags = [
    { id: 'root', name: '主控 A', color: 'blue' },
    { id: 'w1', name: '被控 A1' },
    { id: 'w2', name: '被控 A2' },
    { id: 'w3', name: '被控 A3' },
    { id: 'user-tag', name: '用户已有标签', color: 'green' }
  ];
  const mappings = { master: ['user-tag', 'root'], s1: ['w1'], s2: ['w2'], s3: ['w3'] };
  initBasicStore(dir, tags, mappings);
  const store = createStateStore({ agentDir: dir });
  const adopt = {
    opId: 'adopt', type: 'workgroup_adopt', masterSessionId: 'master', rootTagId: 'root',
    workers: [1, 2, 3].map((i) => ({ sessionId: `s${i}`, tagId: `w${i}` }))
  };
  return { dir, tags, mappings, store, adopt };
}

function mutateLatestJournal(dir, mutate) {
  const journal = path.join(dir, 'state', 'enhancement-state', 'journal.jsonl');
  const lines = fs.readFileSync(journal, 'utf8').trim().split('\n');
  const entry = JSON.parse(lines.pop());
  mutate(entry.state);
  const normalized = {
    revision: entry.revision, timestamp: entry.timestamp, type: entry.type,
    operations: entry.operations, state: entry.state, acknowledgedOpIds: entry.acknowledgedOpIds || [],
    tagIdRemap: entry.tagIdRemap || {}, previousHash: entry.previousHash ?? null, storageVersion: 1
  };
  entry.hash = crypto.createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
  fs.writeFileSync(journal, [...lines, JSON.stringify(entry)].join('\n') + '\n');
}

test('deleted or renamed unregistered historical labels permanently reserve their group code', () => {
  const dir = createIsolatedAgentDir('wg-history-code-');
  initBasicStore(dir, [{ id: 'old-a', name: '主控 A' }, { id: 'old-b1', name: '被控 B1' }], { oldMaster: ['old-a'], oldWorker: ['old-b1'] });
  createStateStore({ agentDir: dir }).commitSync([
    { opId: 'delete-a', type: 'tag_delete', tagId: 'old-a' },
    { opId: 'rename-b', type: 'tag_update', tagId: 'old-b1', updates: { name: '旧标签' } },
  ]);
  const restarted = createStateStore({ agentDir: dir });
  const result = restarted.commitSync([{ opId: 'new-master', type: 'workgroup_master_assign', sessionId: 'new-master' }]);
  assert.ok(result.state.workgroups.C, 'historical A and B cannot be reused after deletion, rename or restart');
  assert.equal(result.state.workgroups.A, undefined);
  assert.equal(result.state.workgroups.B, undefined);
});

test('a workgroup name created and deleted within one batch still reserves its code', () => {
  const dir = createIsolatedAgentDir('wg-batch-code-');
  initBasicStore(dir);
  const store = createStateStore({ agentDir: dir });
  const result = store.commitSync([
    { opId: 'make-a', type: 'tag_create', tag: { id: 'temporary-a', name: '主控 A' } },
    { opId: 'remove-a', type: 'tag_delete', tagId: 'temporary-a' },
    { opId: 'allocate', type: 'workgroup_master_assign', sessionId: 'master' },
  ]);
  assert.ok(result.state.workgroups.B, 'transient same-batch A must not be reused');
  const restarted = createStateStore({ agentDir: dir });
  const next = restarted.commitSync([{ opId: 'after-restart', type: 'workgroup_master_assign', sessionId: 'master-two' }]);
  assert.ok(next.state.workgroups.C, 'transient historical A must remain reserved after restart');
});

// =========================================================================
// 验收 1: 存储旧数据无迁移/无覆盖，现有用户标签保留
// =========================================================================
test('验收 1: 存储旧数据无迁移/无覆盖，现有用户标签保留', () => {
  const agentDir = createIsolatedAgentDir('wg-test-legacy-preserve-');
  const userTag1 = { id: 'tag-user-1', name: 'Frontend', color: '#10b981', createdAt: 1000, updatedAt: 1000 };
  const userTag2 = { id: 'tag-user-2', name: 'BugFix', color: '#ef4444', createdAt: 1001, updatedAt: 1001 };
  const initialMappings = {
    'session-user-1': ['tag-user-1'],
    'session-user-2': ['tag-user-2']
  };

  initBasicStore(agentDir, [userTag1, userTag2], initialMappings);
  const store = createStateStore({ agentDir });

  const initialFiles = diskHashes(agentDir);
  const journalPath = path.join(agentDir, 'state', 'enhancement-state', 'journal.jsonl');
  const originalJournal = fs.readFileSync(journalPath, 'utf8');
  const initialRead = store.read();
  assert.deepEqual(diskHashes(agentDir), initialFiles, '读取旧 journal 不迁移、不补字段');
  assert.equal(initialRead.ok, true);
  assert.equal(initialRead.state.sessionTagsDefinitions.length, 2);
  assert.equal(initialRead.state.workgroups, undefined);

  // 执行 master assign
  const masterCommit = store.commitSync([
    {
      opId: 'op-m1',
      type: 'workgroup_master_assign',
      sessionId: 'session-master-1',
      color: '#6366f1'
    }
  ]);

  assert.equal(masterCommit.ok, true);
  const tagsAfterMaster = masterCommit.state.sessionTagsDefinitions;
  // 必须保留原有的用户标签定义，且新增了主控 A
  assert.equal(tagsAfterMaster.length, 3);
  assert.ok(tagsAfterMaster.some((t) => t.id === 'tag-user-1' && t.name === 'Frontend'));
  assert.ok(tagsAfterMaster.some((t) => t.id === 'tag-user-2' && t.name === 'BugFix'));
  const masterTag = tagsAfterMaster.find((t) => t.name === '主控 A');
  assert.ok(masterTag, '精确名称 主控 A 必须存在');
  assert.equal(masterTag.color, '#6366f1');

  // 原有用户 mapping 完好保留，并新增了主控 mapping
  assert.deepEqual(masterCommit.state.sessionTagMappings['session-user-1'], ['tag-user-1']);
  assert.deepEqual(masterCommit.state.sessionTagMappings['session-user-2'], ['tag-user-2']);
  assert.deepEqual(masterCommit.state.sessionTagMappings['session-master-1'], [masterTag.id]);

  // 执行 worker assign
  const workerCommit = store.commitSync([
    {
      opId: 'op-w1',
      type: 'workgroup_worker_assign',
      groupId: 'A',
      sessionId: 'session-worker-1'
    }
  ]);

  assert.equal(workerCommit.ok, true);
  const tagsAfterWorker = workerCommit.state.sessionTagsDefinitions;
  assert.equal(tagsAfterWorker.length, 4);
  assert.ok(tagsAfterWorker.some((t) => t.id === 'tag-user-1'));
  assert.ok(tagsAfterWorker.some((t) => t.id === 'tag-user-2'));
  const workerTag = tagsAfterWorker.find((t) => t.name === '被控 A1');
  assert.ok(workerTag, '精确名称 被控 A1 必须存在');
  assert.deepEqual(workerCommit.state.sessionTagMappings['session-worker-1'], [workerTag.id]);

  // 组元数据权威记录
  assert.equal(workerCommit.state.workgroups.A.groupCode, 'A');
  assert.equal(workerCommit.state.workgroups.A.masterSessionId, 'session-master-1');
  assert.equal(workerCommit.state.workgroups.A.workers.length, 1);
  assert.equal(workerCommit.state.workgroups.A.workers[0].workerIndex, 1);
  assert.equal(workerCommit.state.workgroups.A.workers[0].name, '被控 A1');
  assert.ok(fs.readFileSync(journalPath, 'utf8').startsWith(originalJournal));
  assert.equal(diskHashes(agentDir)['models.json'], initialFiles['models.json']);
  assert.deepEqual(workerCommit.state.sessionTagsDefinitions.slice(0, 2), [userTag1, userTag2]);
});

// =========================================================================
// 验收 2: 同/多进程同时创建不同组与同组 worker 不重号，跨重启继续递增
// =========================================================================
test('验收 2a: 同进程连续分配多组及同组多 worker，单调且无冲突', () => {
  const agentDir = createIsolatedAgentDir('wg-test-mono-seq-');
  initBasicStore(agentDir);
  const store = createStateStore({ agentDir });

  // 创建两个组
  const res1 = store.commitSync([
    { opId: 'op-m-a', type: 'workgroup_master_assign', sessionId: 'sess-a' },
    { opId: 'op-m-b', type: 'workgroup_master_assign', sessionId: 'sess-b' }
  ]);
  assert.equal(res1.ok, true);
  assert.ok(res1.state.workgroups.A);
  assert.ok(res1.state.workgroups.B);

  // 为组 A 分配 3 个 worker，为组 B 分配 2 个 worker
  const res2 = store.commitSync([
    { opId: 'op-w-a1', type: 'workgroup_worker_assign', groupId: 'A', sessionId: 'sess-a1' },
    { opId: 'op-w-a2', type: 'workgroup_worker_assign', groupId: 'A', sessionId: 'sess-a2' },
    { opId: 'op-w-b1', type: 'workgroup_worker_assign', groupId: 'B', sessionId: 'sess-b1' },
    { opId: 'op-w-a3', type: 'workgroup_worker_assign', groupId: 'A', sessionId: 'sess-a3' },
    { opId: 'op-w-b2', type: 'workgroup_worker_assign', groupId: 'B', sessionId: 'sess-b2' }
  ]);
  assert.equal(res2.ok, true);

  const groupA = res2.state.workgroups.A;
  const groupB = res2.state.workgroups.B;
  assert.equal(groupA.nextWorkerIndex, 4);
  assert.equal(groupB.nextWorkerIndex, 3);
  assert.deepEqual(groupA.workers.map((w) => w.name), ['被控 A1', '被控 A2', '被控 A3']);
  assert.deepEqual(groupB.workers.map((w) => w.name), ['被控 B1', '被控 B2']);
  assert.ok(res2.state.sessionTagsDefinitions.some((tag) => tag.name === '主控 B'));

  // 跨 26 组的字母分配验证：连续建到 AA
  const ops = [];
  for (let i = 3; i <= 27; i++) {
    ops.push({
      opId: `op-m-fill-${i}`,
      type: 'workgroup_master_assign',
      sessionId: `sess-master-fill-${i}`
    });
  }
  const res3 = store.commitSync(ops);
  assert.equal(res3.ok, true);
  assert.ok(res3.state.workgroups.Z, 'Group Z must exist');
  assert.ok(res3.state.workgroups.AA, 'Group AA must exist after Z');
});

test('验收 2b: 跨重启重新加载，组号与 worker 序号继续递增不重号', () => {
  const agentDir = createIsolatedAgentDir('wg-test-restart-seq-');
  initBasicStore(agentDir);

  // 第一次运行：建立组 A 和 worker A1, A2
  {
    const store1 = createStateStore({ agentDir });
    store1.commitSync([
      { opId: 'op-init-m', type: 'workgroup_master_assign', sessionId: 'sess-m' },
      { opId: 'op-init-w1', type: 'workgroup_worker_assign', groupId: 'A', sessionId: 'sess-w1' },
      { opId: 'op-init-w2', type: 'workgroup_worker_assign', groupId: 'A', sessionId: 'sess-w2' }
    ]);
  }

  // 模拟重启：全新实例化 store2
  {
    const store2 = createStateStore({ agentDir });
    const readResult = store2.read();
    assert.equal(readResult.state.workgroups.A.nextWorkerIndex, 3);

    // 新增组 B，以及为组 A 继续分配 worker
    const commit2 = store2.commitSync([
      { opId: 'op-post-w3', type: 'workgroup_worker_assign', groupId: 'A', sessionId: 'sess-w3' },
      { opId: 'op-post-m-b', type: 'workgroup_master_assign', sessionId: 'sess-m2' }
    ]);

    assert.equal(commit2.ok, true);
    assert.equal(commit2.state.workgroups.A.nextWorkerIndex, 4);
    assert.equal(commit2.state.workgroups.A.workers.length, 3);
    assert.equal(commit2.state.workgroups.A.workers[2].name, '被控 A3');
    assert.ok(commit2.state.workgroups.B, 'New group B assigned cleanly');
  }
});

test('验收 2c: IPC 屏障释放六个子进程，竞争不同组与同组 worker 不重号', async () => {
  const agentDir = createIsolatedAgentDir('wg-test-multi-proc-');
  initBasicStore(agentDir);

  // 先建立初始组 A
  const initStore = createStateStore({ agentDir });
  initStore.commitSync([
    { opId: 'op-base-a', type: 'workgroup_master_assign', sessionId: 'sess-master-a' }
  ]);

  // 并发启动 6 个子进程，每个子进程向组 A 添加 1 个 worker
  const workerScript = `
    const { createStateStore } = require('./lib/enhancement-state-store.cjs');
    const store = createStateStore({ agentDir: process.env.AGENT_DIR });
    const id = process.env.PROC_ID;
    process.once('message', async () => {
      await store.commit([
        { opId: 'proc-op-' + id, type: 'workgroup_worker_assign', groupId: 'A', sessionId: 'sess-worker-p-' + id },
        { opId: 'proc-master-' + id, type: 'workgroup_master_assign', sessionId: 'sess-master-p-' + id }
      ]);
      await store.commit([
        { opId: 'proc-own-worker-' + id, type: 'workgroup_worker_assign', masterSessionId: 'sess-master-p-' + id, sessionId: 'sess-own-worker-' + id }
      ]);
      process.disconnect();
    });
    process.send('ready');
  `;

  const children = [];
  const ready = [];
  const exits = [];
  for (let i = 1; i <= 6; i++) {
    const child = spawn(process.execPath, ['-e', workerScript], {
      cwd: path.resolve(__dirname, '..'),
      env: { ...process.env, AGENT_DIR: agentDir, PROC_ID: String(i) },
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      timeout: 15000
    });
    children.push(child);
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    ready.push(new Promise((resolve, reject) => {
      child.once('message', resolve);
      child.once('error', reject);
      child.once('exit', (code) => { if (code !== 0) reject(new Error(stderr)); });
    }));
    exits.push(new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code) => code === 0 ? resolve() : reject(new Error(stderr)));
    }));
  }
  await Promise.all(ready);
  for (const child of children) child.send('go');
  await Promise.all(exits);

  const finalStore = createStateStore({ agentDir });
  const finalRead = finalStore.read();
  const groupA = finalRead.state.workgroups.A;
  assert.equal(groupA.workers.length, 6);
  assert.equal(groupA.nextWorkerIndex, 7);

  const workerIndices = groupA.workers.map((w) => w.workerIndex).sort((a, b) => a - b);
  assert.deepEqual(workerIndices, [1, 2, 3, 4, 5, 6]);

  const workerNames = groupA.workers.map((w) => w.name).sort();
  assert.deepEqual(workerNames, ['被控 A1', '被控 A2', '被控 A3', '被控 A4', '被控 A5', '被控 A6']);
  assert.deepEqual(Object.keys(finalRead.state.workgroups).sort(), ['A', 'B', 'C', 'D', 'E', 'F', 'G']);
  const definitions = finalRead.state.sessionTagsDefinitions;
  assert.equal(new Set(definitions.map((tag) => tag.id)).size, definitions.length);
  assert.equal(new Set(definitions.map((tag) => tag.name)).size, definitions.length);
  for (const code of ['B', 'C', 'D', 'E', 'F', 'G']) {
    assert.equal(finalRead.state.workgroups[code].workers[0].name, `被控 ${code}1`);
  }
});

// =========================================================================
// 验收 3: 手动删除/改名/移除标签后拒绝自动接管；避开同模式标签
// =========================================================================
test('验收 3a: 主控标签被手动删除、改名或解除映射后，拒绝继续分配 worker (fail-closed)', () => {
  const agentDir = createIsolatedAgentDir('wg-test-tamper-');
  initBasicStore(agentDir);
  const store = createStateStore({ agentDir });

  // 建立组 A
  store.commitSync([
    { opId: 'op-create-a', type: 'workgroup_master_assign', sessionId: 'sess-a' }
  ]);

  const state1 = store.read().state;
  const masterTagId = state1.workgroups.A.masterTagId;

  // 1. 删除主控标签后，拒绝 worker 分配
  store.commitSync([
    { opId: 'op-del-tag', type: 'tag_delete', tagId: masterTagId }
  ]);

  assert.throws(() => {
    store.commitSync([
      { opId: 'op-w-fail-del', type: 'workgroup_worker_assign', groupId: 'A', sessionId: 'sess-w-1' }
    ]);
  }, /WORKGROUP_CORRUPTED/);

  // 2. 改名主控标签后，拒绝分配
  const agentDir2 = createIsolatedAgentDir('wg-test-tamper2-');
  initBasicStore(agentDir2);
  const store2 = createStateStore({ agentDir: agentDir2 });
  store2.commitSync([
    { opId: 'op-create-b', type: 'workgroup_master_assign', sessionId: 'sess-b' }
  ]);
  const masterTagB = store2.read().state.workgroups.A.masterTagId;

  store2.commitSync([
    { opId: 'op-rename-tag', type: 'tag_update', tagId: masterTagB, updates: { name: 'RenamedA' } }
  ]);

  assert.throws(() => {
    store2.commitSync([
      { opId: 'op-w-fail-ren', type: 'workgroup_worker_assign', groupId: 'A', sessionId: 'sess-w-2' }
    ]);
  }, /WORKGROUP_CORRUPTED/);

  // 3. 移除主控 session 的 mapping 后，拒绝分配
  const agentDir3 = createIsolatedAgentDir('wg-test-tamper3-');
  initBasicStore(agentDir3);
  const store3 = createStateStore({ agentDir: agentDir3 });
  store3.commitSync([
    { opId: 'op-create-c', type: 'workgroup_master_assign', sessionId: 'sess-c' }
  ]);
  const masterTagC = store3.read().state.workgroups.A.masterTagId;

  store3.commitSync([
    { opId: 'op-unmap-tag', type: 'session_tag_remove', sessionId: 'sess-c', tagId: masterTagC }
  ]);

  assert.throws(() => {
    store3.commitSync([
      { opId: 'op-w-fail-unmap', type: 'workgroup_worker_assign', groupId: 'A', sessionId: 'sess-w-3' }
    ]);
  }, /WORKGROUP_CORRUPTED/);
});

test('验收 3b: 被控 worker 删除后不可复用序号；新组号避开已有同模式标签名', () => {
  const agentDir = createIsolatedAgentDir('wg-test-skip-collision-');
  initBasicStore(agentDir);
  const store = createStateStore({ agentDir });

  // 建立组 A 和 worker A1
  store.commitSync([
    { opId: 'op-m-a', type: 'workgroup_master_assign', sessionId: 'sess-m-a' },
    { opId: 'op-w-a1', type: 'workgroup_worker_assign', groupId: 'A', sessionId: 'sess-w-1' }
  ]);

  const state1 = store.read().state;
  const w1TagId = state1.workgroups.A.workers[0].tagId;

  // 用户删除了 worker A1 的标签
  store.commitSync([
    { opId: 'op-del-w1', type: 'tag_delete', tagId: w1TagId }
  ]);

  // 删除后拒绝继续自动分配；保留墓碑关系及计数，不复用被控 A1。
  const before = store.read();
  rejectWithoutWrites(agentDir, () => store.commitSync([
    { opId: 'op-w-a2', type: 'workgroup_worker_assign', groupId: 'A', sessionId: 'sess-w-2' }
  ]), /WORKGROUP_CORRUPTED/);
  assert.deepEqual(store.read(), before);
  assert.equal(createStateStore({ agentDir }).read().state.workgroups.A.nextWorkerIndex, 2);

  // 仅有被控 A9 也占 A 组；主控 B/被控 B1 占 B 组，不劫持、不改写用户标签。
  const collisionDir = createIsolatedAgentDir('wg-prefixed-collision-');
  const tags = [
    { id: 'user-a9', name: '被控 A9' },
    { id: 'user-b', name: '主控 B' },
    { id: 'user-b1', name: '被控 B1' }
  ];
  initBasicStore(collisionDir, tags);
  const collisionStore = createStateStore({ agentDir: collisionDir });
  const commitC = collisionStore.commitSync([
    { opId: 'op-m-new', type: 'workgroup_master_assign', sessionId: 'sess-m-c' }
  ]);
  assert.ok(commitC.state.workgroups.C);
  assert.equal(commitC.state.workgroups.A, undefined);
  assert.equal(commitC.state.workgroups.B, undefined);
  assert.deepEqual(commitC.state.sessionTagsDefinitions.slice(0, 3), tags);
  assert.equal(commitC.state.sessionTagsDefinitions[3].name, '主控 C');
});

// =========================================================================
// 验收 4: adopt 正反例、重复 opId、损坏状态、拒绝非白名单字段
// =========================================================================
test('验收 4a: workgroup_adopt 正例：平滑接轨已有手动标签与映射，单调递增并可续加 worker', () => {
  const agentDir = createIsolatedAgentDir('wg-test-adopt-ok-');
  const initialTags = [
    { id: 'tag-manual-root-a', name: '主控 A', color: '#3b82f6' },
    { id: 'tag-manual-w-a1', name: '被控 A1', color: '#3b82f6' },
    { id: 'tag-manual-w-a2', name: '被控 A2', color: '#3b82f6' },
    { id: 'tag-manual-w-a3', name: '被控 A3', color: '#3b82f6' }
  ];
  const initialMappings = {
    'session-root-a': ['tag-manual-root-a'],
    'session-w1': ['tag-manual-w-a1'],
    'session-w2': ['tag-manual-w-a2'],
    'session-w3': ['tag-manual-w-a3']
  };

  initBasicStore(agentDir, initialTags, initialMappings);
  const store = createStateStore({ agentDir });

  const adoptRes = store.commitSync([
    {
      opId: 'op-adopt-1',
      type: 'workgroup_adopt',
      rootTagId: 'tag-manual-root-a',
      workers: [
        { sessionId: 'session-w1', tagId: 'tag-manual-w-a1' },
        { sessionId: 'session-w2', tagId: 'tag-manual-w-a2' },
        { sessionId: 'session-w3', tagId: 'tag-manual-w-a3' }
      ]
    }
  ]);

  assert.equal(adoptRes.ok, true);
  const groupA = adoptRes.state.workgroups.A;
  assert.ok(groupA);
  assert.equal(groupA.groupCode, 'A');
  assert.equal(groupA.masterSessionId, 'session-root-a');
  assert.equal(groupA.masterTagId, 'tag-manual-root-a');
  assert.equal(groupA.nextWorkerIndex, 4);
  assert.equal(groupA.workers.length, 3);
  assert.deepEqual(groupA.workers.map((w) => w.workerIndex), [1, 2, 3]);

  // 不重写原有标签
  assert.deepEqual(adoptRes.state.sessionTagsDefinitions, initialTags);
  assert.deepEqual(adoptRes.state.sessionTagMappings, initialMappings);

  // 后续继续分配 worker：自动分配 A4
  const nextWorkerRes = store.commitSync([
    {
      opId: 'op-w4',
      type: 'workgroup_worker_assign',
      groupId: 'A',
      sessionId: 'session-w4'
    }
  ]);
  assert.equal(nextWorkerRes.state.workgroups.A.workers.length, 4);
  assert.equal(nextWorkerRes.state.workgroups.A.workers[3].name, '被控 A4');
  assert.equal(nextWorkerRes.state.workgroups.A.nextWorkerIndex, 5);
});

test('验收 4b: workgroup_adopt 反例：各项校验不通过一律 fail-closed 拒绝', () => {
  const agentDir = createIsolatedAgentDir('wg-test-adopt-err-');
  initBasicStore(agentDir, [
    { id: 'tag-a', name: '主控 A' },
    { id: 'tag-bad-name', name: 'not_uppercase' },
    { id: 'tag-w-a1', name: '被控 A1' },
    { id: 'tag-w-wrong', name: '被控 B1' }
  ], {
    'sess-a': ['tag-a'],
    'sess-w1': ['tag-w-a1'],
    'sess-bad': ['tag-bad-name'],
    'sess-wrong': ['tag-w-wrong']
  });
  const store = createStateStore({ agentDir });

  // 1. rootTagId 不存在
  assert.throws(() => {
    store.commitSync([{
      opId: 'err-1',
      type: 'workgroup_adopt',
      rootTagId: 'non-existent-tag',
      workers: []
    }]);
  }, /TAG_NOT_FOUND/);

  // 2. rootTag name 不是大写字母
  assert.throws(() => {
    store.commitSync([{
      opId: 'err-2',
      type: 'workgroup_adopt',
      rootTagId: 'tag-bad-name',
      workers: []
    }]);
  }, /INVALID_GROUP_CODE/);

  // 3. worker tag 名称与组号不匹配
  assert.throws(() => {
    store.commitSync([{
      opId: 'err-3',
      type: 'workgroup_adopt',
      rootTagId: 'tag-a',
      workers: [{ sessionId: 'sess-wrong', tagId: 'tag-w-wrong' }]
    }]);
  }, /WORKER_TAG_NAME_MISMATCH/);

  // 4. worker session 未映射该 tag
  assert.throws(() => {
    store.commitSync([{
      opId: 'err-4',
      type: 'workgroup_adopt',
      rootTagId: 'tag-a',
      workers: [{ sessionId: 'unmapped-session', tagId: 'tag-w-a1' }]
    }]);
  }, /MAPPING_NOT_FOUND/);

  // 5. worker session 是 master session
  assert.throws(() => {
    store.commitSync([{
      opId: 'err-5',
      type: 'workgroup_adopt',
      rootTagId: 'tag-a',
      workers: [{ sessionId: 'sess-a', tagId: 'tag-w-a1' }]
    }]);
  }, /SESSION_IS_MASTER/);
});

test('验收 4c: 重复 opId 幂等性；拒绝非白名单字段与原型污染', () => {
  const agentDir = createIsolatedAgentDir('wg-test-idemp-schema-');
  initBasicStore(agentDir);
  const store = createStateStore({ agentDir });

  // 1. 成功提交一次
  const res1 = store.commitSync([
    { opId: 'op-idemp-1', type: 'workgroup_master_assign', sessionId: 'sess-1' }
  ]);
  const rev1 = res1.revision;

  // 重复提交相同 opId：不增 revision，返回已记录 ack
  const res2 = store.commitSync([
    { opId: 'op-idemp-1', type: 'workgroup_master_assign', sessionId: 'sess-1' }
  ]);
  assert.equal(res2.revision, rev1);
  assert.deepEqual(res2.acknowledgedOpIds, ['op-idemp-1']);

  // 2. 拒绝未知字段
  assert.throws(() => {
    store.commitSync([
      {
        opId: 'op-unknown-1',
        type: 'workgroup_master_assign',
        sessionId: 'sess-2',
        extraField: 'hacked'
      }
    ]);
  }, /Unknown field in operation: extraField/);

  assert.throws(() => {
    store.commitSync([
      {
        opId: 'op-unknown-2',
        type: 'workgroup_worker_assign',
        groupId: 'A',
        sessionId: 'sess-3',
        bogus: true
      }
    ]);
  }, /Unknown field in operation: bogus/);

  assert.throws(() => {
    store.commitSync([
      {
        opId: 'op-unknown-3',
        type: 'workgroup_adopt',
        rootTagId: 'tag-1',
        workers: [{ sessionId: 'sess-4', tagId: 'tag-4', unauthorized: 123 }]
      }
    ]);
  }, /Unknown field in worker item: unauthorized/);

  // 3. 拒绝原型污染
  assert.throws(() => {
    store.commitSync([
      JSON.parse('{"opId":"op-proto","type":"workgroup_master_assign","sessionId":"s-p","__proto__":{"polluted":true}}')
    ]);
  }, /Dangerous prototype pollution/);
});

test('验收 4d: 损坏元数据 fail-closed 拒绝加载与写入', () => {
  const agentDir = createIsolatedAgentDir('wg-test-corrupt-meta-');
  initBasicStore(agentDir);
  const store = createStateStore({ agentDir });

  store.commitSync([
    { opId: 'op-m1', type: 'workgroup_master_assign', sessionId: 'sess-1' }
  ]);

  // 人为篡改 journal 插入损坏的 workgroups（非数字的 nextWorkerIndex）
  const journalPath = path.join(agentDir, 'state', 'enhancement-state', 'journal.jsonl');
  const content = fs.readFileSync(journalPath, 'utf8');
  const lines = content.trim().split('\n');
  const lastEntry = JSON.parse(lines[lines.length - 1]);

  lastEntry.state.workgroups.A.nextWorkerIndex = 'corrupted_string';
  // 重新计算 hash
  const crypto = require('node:crypto');
  const normalized = {
    revision: lastEntry.revision,
    timestamp: lastEntry.timestamp,
    type: lastEntry.type,
    operations: lastEntry.operations,
    state: lastEntry.state,
    acknowledgedOpIds: lastEntry.acknowledgedOpIds || [],
    tagIdRemap: lastEntry.tagIdRemap || {},
    previousHash: lastEntry.previousHash !== undefined ? lastEntry.previousHash : null,
    storageVersion: 1
  };
  lastEntry.hash = crypto.createHash('sha256').update(JSON.stringify(normalized), 'utf8').digest('hex');

  lines[lines.length - 1] = JSON.stringify(lastEntry);
  fs.writeFileSync(journalPath, lines.join('\n') + '\n', 'utf8');

  // 新 store 实例尝试加载损坏的 journal：直接抛出 CORRUPTED_JOURNAL
  const freshStore = createStateStore({ agentDir });
  assert.throws(() => {
    freshStore.read();
  }, /CORRUPTED_JOURNAL/);
});

test('返修：adopt 精确前缀、唯一映射及名称/ID 防复用反例全部零写入', () => {
  const cases = [
    ['明确主控也不能共享 rootTagId', (f) => f.store.commitSync([{ opId: 'share-root', type: 'session_tag_add', sessionId: 'other', tagId: 'root' }])],
    ['workerTagId 不能共享', (f) => f.store.commitSync([{ opId: 'share-w1', type: 'session_tag_add', sessionId: 'other', tagId: 'w1' }])],
    ['root 曾被其他会话复用', (f) => f.store.commitSync([
      { opId: 'share-root', type: 'session_tag_add', sessionId: 'other', tagId: 'root' },
      { opId: 'unshare-root', type: 'session_tag_remove', sessionId: 'other', tagId: 'root' }
    ])],
    ['worker 曾被其他会话复用', (f) => f.store.commitSync([
      { opId: 'share-w1', type: 'session_tag_add', sessionId: 'other', tagId: 'w1' },
      { opId: 'unshare-w1', type: 'session_tag_remove', sessionId: 'other', tagId: 'w1' }
    ])],
    ['裸主控名称', (f) => f.store.commitSync([{ opId: 'bare', type: 'tag_update', tagId: 'root', updates: { name: 'A' } }])],
    ['裸被控名称', (f) => f.store.commitSync([{ opId: 'bare', type: 'tag_update', tagId: 'w1', updates: { name: 'A1' } }])],
    ['被控前导零名称', (f) => f.store.commitSync([{ opId: 'zero', type: 'tag_update', tagId: 'w1', updates: { name: '被控 A01' } }])],
    ['遗漏同组已存在 worker', (f) => { f.adopt.workers.pop(); }],
    ['重复 worker 会话', (f) => { f.adopt.workers[1].sessionId = 's1'; }],
    ['重复 worker 标签', (f) => { f.adopt.workers[1].tagId = 'w1'; }],
    ['已存在其他同名主控定义', (f) => mutateLatestJournal(f.dir, (s) => s.sessionTagsDefinitions.push({ id: 'other-root', name: '主控 A' }))],
    ['已存在其他同名被控定义', (f) => mutateLatestJournal(f.dir, (s) => s.sessionTagsDefinitions.push({ id: 'other-w1', name: '被控 A1' }))],
    ['复用定义 ID', (f) => mutateLatestJournal(f.dir, (s) => s.sessionTagsDefinitions.push({ id: 'w1', name: '普通标签' }))],
    ['重复同一映射', (f) => mutateLatestJournal(f.dir, (s) => s.sessionTagMappings.s1.push('w1'))],
    ['主控归属不匹配', (f) => { f.adopt.masterSessionId = 'other'; }],
    ['ID 删除后重建', (f) => f.store.commitSync([
      { opId: 'delete', type: 'tag_delete', tagId: 'w1' }
    ]) && f.store.commitSync([
      { opId: 'recreate', type: 'tag_create', tag: { id: 'w1', name: '被控 A1' } },
      { opId: 'remap', type: 'session_tag_add', sessionId: 's1', tagId: 'w1' }
    ])],
    ['改名后恢复', (f) => {
      f.store.commitSync([{ opId: 'rename', type: 'tag_update', tagId: 'w1', updates: { name: '临时名称' } }]);
      f.store.commitSync([{ opId: 'restore', type: 'tag_update', tagId: 'w1', updates: { name: '被控 A1' } }]);
    }]
  ];
  for (const [description, arrange] of cases) {
    const fixture = manualFixture();
    arrange(fixture);
    rejectWithoutWrites(fixture.dir, () => createStateStore({ agentDir: fixture.dir }).commitSync([fixture.adopt]),
      /WORKGROUP_|MAPPING_NOT_FOUND|INVALID_GROUP_CODE|WORKER_TAG_NAME_MISMATCH|DUPLICATE_/, description);
    assert.equal(createStateStore({ agentDir: fixture.dir }).read().state.workgroups, undefined, description);
  }
});

test('返修：所有已登记主控/被控的删除、改名、解除或共享映射均拒绝继续分配', () => {
  for (const role of ['root', 'w1', 'w2', 'w3']) {
    for (const tamper of ['delete', 'rename', 'remove', 'share']) {
      const f = manualFixture();
      f.store.commitSync([f.adopt]);
      const sessionId = role === 'root' ? 'master' : 's' + role.slice(1);
      const operation = {
        delete: { type: 'tag_delete', tagId: role },
        rename: { type: 'tag_update', tagId: role, updates: { name: '用户改名' } },
        remove: { type: 'session_tag_remove', sessionId, tagId: role },
        share: { type: 'session_tag_add', sessionId: 'other', tagId: role }
      }[tamper];
      f.store.commitSync([{ opId: 'tamper', ...operation }]);
      const before = f.store.read();
      rejectWithoutWrites(f.dir, () => createStateStore({ agentDir: f.dir }).commitSync([
        { opId: 'after-tamper', type: 'workgroup_worker_assign', groupId: 'A', sessionId: 'new-worker' }
      ]), /WORKGROUP_CORRUPTED/);
      assert.deepEqual(f.store.read(), before);
      assert.equal(before.state.workgroups.A.nextWorkerIndex, 4);
    }
  }
});

test('返修：损坏关系元数据/计数/指纹，读取和提交均 fail-closed', () => {
  const mutations = [
    (s) => { s.workgroups.B = s.workgroups.A; delete s.workgroups.A; },
    (s) => { s.workgroups.A.groupCode = 'B'; },
    (s) => { s.workgroups.A.groupId = 'B'; },
    (s) => { s.workgroups.A.id = 'B'; },
    (s) => { s.workgroups.A.rootTagId = 'wrong'; },
    (s) => { s.workgroups.A.workers[1].sessionId = s.workgroups.A.workers[0].sessionId; },
    (s) => { s.workgroups.A.workers[0].sessionId = s.workgroups.A.masterSessionId; },
    (s) => { s.workgroups.A.workers[1].tagId = s.workgroups.A.workers[0].tagId; },
    (s) => { s.workgroups.A.workers[0].tagId = s.workgroups.A.masterTagId; },
    (s) => { s.workgroups.A.workers[1].workerIndex = 1; s.workgroups.A.workers[1].name = '被控 A1'; },
    (s) => { s.workgroups.A.workers[0].workerIndex = 0; },
    (s) => { s.workgroups.A.workers[0].workerIndex = Number.MAX_SAFE_INTEGER + 1; },
    (s) => { s.workgroups.A.workers[0].name = 'A1'; },
    (s) => { s.workgroups.A.nextWorkerIndex = 3; },
    (s) => { s.workgroups.A.nextWorkerIndex = 1.5; },
    (s) => { s.workgroups.A.nextWorkerIndex = Number.MAX_SAFE_INTEGER + 1; },
    (s) => { s.workgroups.A.unapproved = true; },
    (s) => { s.workgroups.B = { ...s.workgroups.A, id: 'B', groupId: 'B', groupCode: 'B', workers: [] }; },
    (s) => { s.workgroupOperationFingerprints.adopt = 'broken'; },
    (s) => { s.workgroupOperationFingerprints.adopt = '0'.repeat(64); },
    (s) => { s.workgroupOperationFingerprints.fake = '0'.repeat(64); }
  ];
  for (const mutate of mutations) {
    const f = manualFixture();
    f.store.commitSync([f.adopt]);
    mutateLatestJournal(f.dir, mutate);
    const store = createStateStore({ agentDir: f.dir });
    rejectWithoutWrites(f.dir, () => store.read(), /CORRUPTED_JOURNAL/);
    rejectWithoutWrites(f.dir, () => store.commitSync([
      { opId: 'bad-state-write', type: 'workgroup_worker_assign', groupId: 'A', sessionId: 'new' }
    ]), /CORRUPTED_JOURNAL/);
  }
});

test('返修：workgroup opId 指纹跨重启绑定内容，同批次不同内容/旧操作碰撞拒绝', () => {
  const dir = createIsolatedAgentDir('wg-fingerprint-');
  initBasicStore(dir);
  const store = createStateStore({ agentDir: dir });
  const master = { opId: 'bound', type: 'workgroup_master_assign', sessionId: 'm', timestamp: 123, color: ' blue ' };
  const first = store.commitSync([master]);
  const before = diskHashes(dir);
  const reordered = { color: 'blue', sessionId: 'm', type: 'workgroup_master_assign', timestamp: 123, opId: 'bound' };
  assert.deepEqual(createStateStore({ agentDir: dir }).commitSync([reordered, reordered]).state, first.state);
  assert.deepEqual(diskHashes(dir), before);
  for (const changed of [
    { ...master, sessionId: 'different' },
    { ...master, timestamp: 124 },
    { ...master, tagId: 'different' },
    { opId: 'bound', type: 'workgroup_worker_assign', groupId: 'A', sessionId: 'w' }
  ]) {
    rejectWithoutWrites(dir, () => createStateStore({ agentDir: dir }).commitSync([changed]), /WORKGROUP_OP_ID_CONFLICT/);
  }
  const worker = { opId: 'worker', type: 'workgroup_worker_assign', groupId: 'A', sessionId: 'w' };
  const added = store.commitSync([worker, worker]);
  assert.equal(added.state.workgroups.A.workers.length, 1);
  assert.equal(createStateStore({ agentDir: dir }).commitSync([
    { opId: 'worker', type: 'workgroup_worker_assign', groupId: 'A', workerSessionId: 'w' }
  ]).revision, added.revision);
  for (const ops of [
    [{ ...master, opId: 'batch' }, { ...master, opId: 'batch', sessionId: 'other' }],
    [{ ...worker, opId: 'batch' }, { ...master, opId: 'batch' }],
    [{ opId: 'mixed', type: 'session_color_set', sessionId: 'm', color: 'blue' }, { ...master, opId: 'mixed' }],
    [{ ...master, opId: 'mixed' }, { opId: 'mixed', type: 'session_color_set', sessionId: 'm', color: 'blue' }]
  ]) rejectWithoutWrites(dir, () => store.commitSync(ops), /WORKGROUP_OP_ID_CONFLICT/);

  store.commitSync([{ opId: 'old-op', type: 'session_color_set', sessionId: 'm', color: 'green' }]);
  rejectWithoutWrites(dir, () => store.commitSync([{ ...master, opId: 'old-op' }]), /WORKGROUP_OP_ID_CONFLICT/);
  // 旧非 workgroup opId 仍按原语义确认，不能擅自改成内容冲突。
  const oldRevision = store.read().revision;
  assert.equal(store.commitSync([{ opId: 'old-op', type: 'session_color_set', sessionId: 'other', color: 'red' }]).revision, oldRevision);
});

test('返修：adopt 指纹规范化成员顺序，但不同目标/成员内容拒绝', () => {
  const f = manualFixture();
  const first = f.store.commitSync([f.adopt]);
  const before = diskHashes(f.dir);
  const retry = { ...f.adopt, workers: [...f.adopt.workers].reverse() };
  assert.equal(createStateStore({ agentDir: f.dir }).commitSync([retry]).revision, first.revision);
  assert.deepEqual(diskHashes(f.dir), before);
  rejectWithoutWrites(f.dir, () => f.store.commitSync([{ ...retry, workers: retry.workers.slice(1) }]), /WORKGROUP_OP_ID_CONFLICT/);
  rejectWithoutWrites(f.dir, () => f.store.commitSync([{ ...retry, masterSessionId: 'other' }]), /WORKGROUP_OP_ID_CONFLICT/);
  rejectWithoutWrites(f.dir, () => f.store.commitSync([{ ...retry, rootTagId: 'w1' }]), /WORKGROUP_OP_ID_CONFLICT/);
});

test('返修：历史无指纹的旧 workgroup opId 拒绝自动绑定；旧 journal 只读不迁移', () => {
  const f = manualFixture();
  f.store.commitSync([f.adopt]);
  mutateLatestJournal(f.dir, (s) => { delete s.workgroupOperationFingerprints; });
  const before = diskHashes(f.dir);
  const fresh = createStateStore({ agentDir: f.dir });
  assert.equal(fresh.read().state.workgroupOperationFingerprints, undefined);
  assert.deepEqual(diskHashes(f.dir), before);
  rejectWithoutWrites(f.dir, () => fresh.commitSync([f.adopt]), /WORKGROUP_OP_ID_CONFLICT/);
});

test('返修：同进程 Promise 并发与同 opId 不同目标竞争，最多一次提交', async () => {
  const dir = createIsolatedAgentDir('wg-promises-');
  initBasicStore(dir);
  const store = createStateStore({ agentDir: dir });
  await store.commit([{ opId: 'm', type: 'workgroup_master_assign', sessionId: 'master' }]);
  await Promise.all(Array.from({ length: 8 }, (_, i) => createStateStore({ agentDir: dir }).commit([
    { opId: `p-${i}`, type: 'workgroup_worker_assign', groupId: 'A', sessionId: `w-${i}` }
  ])));
  const group = store.read().state.workgroups.A;
  assert.deepEqual(group.workers.map((w) => w.workerIndex).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(group.nextWorkerIndex, 9);
  const outcomes = await Promise.allSettled(['new-master-1', 'new-master-2'].map((sessionId) => createStateStore({ agentDir: dir }).commit([
    { opId: 'racing-id', type: 'workgroup_master_assign', sessionId }
  ])));
  assert.equal(outcomes.filter((result) => result.status === 'fulfilled').length, 1);
  assert.match(outcomes.find((result) => result.status === 'rejected').reason.message, /WORKGROUP_OP_ID_CONFLICT/);
  assert.deepEqual(Object.keys(store.read().state.workgroups), ['A', 'B']);
});

// =========================================================================
// 验收 5: 旧 store 可读写含新增字段的隔离 journal 并保留元数据
// =========================================================================
test('验收 5: 旧 store 可读写含新增字段的隔离 journal 并保留元数据', async () => {
  const agentDir = createIsolatedAgentDir('wg-test-compat-');
  initBasicStore(agentDir);

  // 1. 新 store 创建协作组 A 和 worker A1
  const newStore = createStateStore({ agentDir });
  newStore.commitSync([
    { opId: 'op-n1', type: 'workgroup_master_assign', sessionId: 'sess-m1' },
    { opId: 'op-n2', type: 'workgroup_worker_assign', groupId: 'A', sessionId: 'sess-w1' }
  ]);

  const stateBeforeLegacy = newStore.read().state;
  assert.ok(stateBeforeLegacy.workgroups.A);
  assert.equal(stateBeforeLegacy.workgroups.A.workers.length, 1);

  // 2. 加载旧 store 脚本（tests/fixtures/lock-runtime/scripts/pi-enhancement-state-store.cjs）
  const legacyStoreScriptPath = path.resolve(__dirname, 'fixtures/lock-runtime/scripts/pi-enhancement-state-store.cjs');
  assert.ok(fs.existsSync(legacyStoreScriptPath), 'Legacy store reference script must exist');
  const { createStateStore: createLegacyStore } = require(legacyStoreScriptPath);

  const legacyStore = createLegacyStore({ agentDir });
  // 旧 store 可以正常读取包含 workgroups 的状态
  const legacyRead = legacyStore.read();
  assert.equal(legacyRead.ok, true);
  assert.ok(legacyRead.state.workgroups, 'Legacy store read preserved workgroups in state');
  assert.equal(legacyRead.state.workgroups.A.groupCode, 'A');

  // 旧 store 异步提交常规标签操作（如 session_color_set）
  const legacyCommit = await legacyStore.commit([
    {
      opId: 'op-legacy-color',
      type: 'session_color_set',
      sessionId: 'sess-m1',
      color: '#ffaa00'
    }
  ]);
  assert.equal(legacyCommit.ok, true);

  // 3. 新 store 重新读取：验证 session_color_set 成功，且 workgroups 元数据被完整保留！
  const verifyStore = createStateStore({ agentDir });
  const verifyRead = verifyStore.read();
  assert.equal(verifyRead.state.sessionColors['sess-m1'], '#ffaa00');
  assert.ok(verifyRead.state.workgroups.A, 'Workgroup A metadata must still exist intact');
  assert.equal(verifyRead.state.workgroups.A.masterSessionId, 'sess-m1');
  assert.equal(verifyRead.state.workgroups.A.workers[0].name, '被控 A1');
  assert.deepEqual(verifyRead.state.workgroupOperationFingerprints, stateBeforeLegacy.workgroupOperationFingerprints);

  // 4. 新 store 可以在旧 store 提交之后继续追加 worker：成功分配 A2！
  const commitAfterLegacy = verifyStore.commitSync([
    { opId: 'op-n3', type: 'workgroup_worker_assign', groupId: 'A', sessionId: 'sess-w2' }
  ]);
  assert.equal(commitAfterLegacy.state.workgroups.A.workers.length, 2);
  assert.equal(commitAfterLegacy.state.workgroups.A.workers[1].name, '被控 A2');
  assert.equal(commitAfterLegacy.state.workgroups.A.nextWorkerIndex, 3);
});

// =========================================================================
// 验收 6: API 层（POST /api/enhancement-state/operations）端到端集成
// =========================================================================
test('验收 6: enhancement-state-api HTTP POST 验证', async () => {
  const { createJiti } = require('jiti');
  const jiti = createJiti(__filename, {
    alias: { '@': path.resolve(__dirname, '..') },
    interopDefault: true
  });
  const { POST } = await jiti.import('../app/api/enhancement-state/operations/route.ts');
  const agentDir = createIsolatedAgentDir('wg-test-api-');
  process.env.PI_CODING_AGENT_DIR = agentDir;

  initBasicStore(agentDir);

  function createPostReq(body) {
    return new Request('http://localhost/api/enhancement-state/operations', {
      method: 'POST',
      headers: {
        Host: 'localhost',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    });
  }

  // 1. POST workgroup_master_assign 成功
  const res1 = await POST(createPostReq({
    operations: [
      {
        opId: 'api-op-m1',
        type: 'workgroup_master_assign',
        sessionId: 'api-sess-m1'
      }
    ]
  }));
  assert.equal(res1.status, 200);
  const data1 = await res1.json();
  assert.equal(data1.ok, true);
  assert.ok(data1.state.workgroups.A);
  assert.equal(data1.state.workgroups.A.masterSessionId, 'api-sess-m1');

  // 2. POST workgroup_worker_assign 成功
  const res2 = await POST(createPostReq({
    operations: [
      {
        opId: 'api-op-w1',
        type: 'workgroup_worker_assign',
        groupId: 'A',
        sessionId: 'api-sess-w1'
      }
    ]
  }));
  assert.equal(res2.status, 200);
  const data2 = await res2.json();
  assert.equal(data2.ok, true);
  assert.equal(data2.state.workgroups.A.workers.length, 1);
  assert.equal(data2.state.workgroups.A.workers[0].name, '被控 A1');
  assert.ok(data1.state.sessionTagsDefinitions.some((tag) => tag.name === '主控 A'));
  assert.ok(data2.state.sessionTagsDefinitions.some((tag) => tag.name === '被控 A1'));

  // 3. POST 携带非法字段拒绝：返回 400 BAD_REQUEST
  const resErr = await POST(createPostReq({
    operations: [
      {
        opId: 'api-op-err',
        type: 'workgroup_master_assign',
        sessionId: 'api-sess-m2',
        badKey: 'disallowed'
      }
    ]
  }));
  assert.equal(resErr.status, 400);
  const dataErr = await resErr.json();
  assert.equal(dataErr.ok, false);
  assert.equal(dataErr.error, 'BAD_REQUEST');

  // 名称与指纹字段禁止从客户端注入，身份/组号严格校验且零写入。
  const before = diskHashes(agentDir);
  for (const operation of [
    { opId: 'name', type: 'workgroup_master_assign', sessionId: 'new', name: 'A' },
    { opId: 'fp', type: 'workgroup_master_assign', sessionId: 'new', fingerprint: 'forged' },
    { opId: 'code', type: 'workgroup_worker_assign', groupId: '主控 A', sessionId: 'new' },
    { opId: 'trim', type: 'workgroup_master_assign', sessionId: ' new ' },
    { opId: 'workers', type: 'workgroup_adopt', rootTagId: 'root', workers: [{ sessionId: 's1', tagId: 'w1', name: '被控 A1' }] }
  ]) {
    const invalid = await POST(createPostReq({ operations: [operation] }));
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).error, 'BAD_REQUEST');
    assert.deepEqual(diskHashes(agentDir), before);
  }
  const conflict = await POST(createPostReq({ operations: [
    { opId: 'api-op-w1', type: 'workgroup_worker_assign', groupId: 'A', sessionId: 'different' }
  ] }));
  assert.equal(conflict.status, 400);
  assert.equal((await conflict.json()).error, 'WORKGROUP_OP_ID_CONFLICT');
  assert.deepEqual(diskHashes(agentDir), before);

  const f = manualFixture();
  process.env.PI_CODING_AGENT_DIR = f.dir;
  const adopted = await POST(createPostReq({ operations: [f.adopt] }));
  assert.equal(adopted.status, 200);
  const adoptedState = (await adopted.json()).state;
  assert.deepEqual(adoptedState.sessionTagsDefinitions, f.tags);
  assert.deepEqual(adoptedState.sessionTagMappings, f.mappings);
  assert.equal(adoptedState.workgroups.A.nextWorkerIndex, 4);
  assert.ok(adoptedState.workgroupOperationFingerprints.adopt);
});
