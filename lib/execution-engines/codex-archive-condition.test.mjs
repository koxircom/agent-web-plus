import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createJiti } from 'jiti';

test('legacy 条件归档绑定同锁捕获来源并回传非秘密 source；预检拒绝与请求后未知结果分开', async t => {
  const agentDir = await mkdtemp(join(tmpdir(), 'codex-archive-condition-'));
  const priorDir = process.env.PI_CODING_AGENT_DIR;
  const priorFetch = globalThis.fetch;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(async () => {
    globalThis.fetch = priorFetch;
    if (priorDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = priorDir;
    await rm(agentDir, { recursive: true, force: true });
  });

  const jiti = createJiti(import.meta.url, {
    alias: { '@': process.cwd(), 'server-only': 'next/dist/compiled/server-only/empty.js' },
  });
  const settings = await jiti.import('../execution-engine-settings.ts');
  const { PATCH } = await jiti.import('../../app/api/sessions/[id]/route.ts');
  await settings.saveExecutionEngineSettings({
    codex: {
      enabled: true,
      url: 'http://127.0.0.1:19123',
      username: 'synthetic-user',
      password: 'synthetic-secret',
    },
  });
  const registry = await settings.migrateLegacyCodexSettings(0);
  const id = 'codex:01901234-5678-7000-8000-000000000001';
  let actionCalls = 0;
  let mode = 'ok';
  globalThis.fetch = async (url, options) => {
    if (url.endsWith('/api/login')) return new Response('{}', { headers: { 'Set-Cookie': 'fixture=owned' } });
    if (url.endsWith('/api/auth')) return Response.json({ csrf: 'fixture', authenticated: true });
    assert.equal(url, 'http://127.0.0.1:19123/api/sessions/01901234-5678-7000-8000-000000000001/message-action');
    assert.equal(options.method, 'POST');
    assert.deepEqual(JSON.parse(options.body), { action: 'archive' });
    actionCalls++;
    if (mode === 'unknown') return Response.json({ error: 'temporary failure' }, { status: 502 });
    return Response.json({
      ok: true,
      session: {
        id: '01901234-5678-7000-8000-000000000001',
        title: '测试归档',
        cwd: '/fixture',
        pinned: false,
        archived: true,
        nativeMetadata: { desktopShared: true, pinningSupported: true },
      },
    });
  };
  const invoke = expectedSource => PATCH(
    new Request('http://localhost/api/sessions/' + encodeURIComponent(id), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'archive', expectedSource }),
    }),
    { params: Promise.resolve({ id }) },
  );

  const success = await invoke({ connectionId: 'legacy', registryRevision: registry.revision });
  assert.equal(success.status, 200);
  const payload = await success.json();
  assert.equal(payload.accepted, true);
  assert.deepEqual(payload.source, { connectionId: 'legacy', registryRevision: registry.revision });
  assert.equal(JSON.stringify(payload).includes('synthetic-secret'), false);
  assert.equal(actionCalls, 1);

  const rejected = await invoke({ connectionId: 'legacy', registryRevision: registry.revision - 1 });
  assert.equal(rejected.status, 409);
  assert.equal((await rejected.json()).accepted, false);
  assert.equal(actionCalls, 1, 'revision conflict stops before business request');

  mode = 'unknown';
  const uncertain = await invoke({ connectionId: 'legacy', registryRevision: registry.revision });
  assert.equal(uncertain.status, 502);
  assert.equal((await uncertain.json()).accepted, null);
  assert.equal(actionCalls, 2, 'uncertain writes are not retried');
});

test('malformed expectedSource is rejected before dispatch with accepted false', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'codex-archive-condition-invalid-'));
  const priorDir = process.env.PI_CODING_AGENT_DIR, priorFetch = globalThis.fetch;
  process.env.PI_CODING_AGENT_DIR = dir;
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error('must not dispatch'); };
  t.after(async () => {
    globalThis.fetch = priorFetch;
    if (priorDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = priorDir;
    await rm(dir, { recursive: true, force: true });
  });
  const jiti = createJiti(import.meta.url, {
    alias: { '@': process.cwd(), 'server-only': 'next/dist/compiled/server-only/empty.js' },
  });
  const { PATCH } = await jiti.import('../../app/api/sessions/[id]/route.ts');
  const id = 'codex:01901234-5678-7000-8000-000000000001';
  const response = await PATCH(
    new Request('http://localhost/api/sessions/' + id, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'archive', expectedSource: { connectionId: 'legacy', registryRevision: '1' } }),
    }),
    { params: Promise.resolve({ id }) },
  );
  assert.equal(response.status, 400);
  assert.equal((await response.json()).accepted, false);
  assert.equal(calls, 0);
});


test('认证阶段连接凭据改变时请求固定在捕获端点，且不会派发归档到新身份', async t => {
  const agentDir = await mkdtemp(join(tmpdir(), 'codex-archive-source-race-'));
  const priorDir = process.env.PI_CODING_AGENT_DIR, priorFetch = globalThis.fetch;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(async () => {
    globalThis.fetch = priorFetch;
    if (priorDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = priorDir;
    await rm(agentDir, { recursive: true, force: true });
  });
  const jiti = createJiti(import.meta.url, {
    alias: { '@': process.cwd(), 'server-only': 'next/dist/compiled/server-only/empty.js' },
  });
  const settings = await jiti.import('../execution-engine-settings.ts');
  const { PATCH } = await jiti.import('../../app/api/sessions/[id]/route.ts');
  const created = await settings.createCodexConnectionWithLegacyGuard(
    { name: 'fixture', url: 'http://127.0.0.1:19124', username: 'before-user', password: 'before-secret' },
    0,
  );
  const connectionId = created.connections[0].id;
  const revision = created.revision;
  const threadId = '01901234-5678-7000-8000-000000000002';
  const id = 'codex:' + connectionId + ':' + threadId;
  const seenUrls = [];
  let actionCalls = 0;
  globalThis.fetch = async (url, options) => {
    seenUrls.push(String(url));
    if (url.endsWith('/api/login')) {
      assert.equal(String(url), 'http://127.0.0.1:19124/api/login');
      assert.deepEqual(JSON.parse(options.body), { username: 'before-user', password: 'before-secret' });
      const path = join(agentDir, 'codex-connections.json');
      const stored = JSON.parse(await readFile(path, 'utf8'));
      stored.revision++;
      stored.connections[0].url = 'http://127.0.0.1:19125';
      stored.connections[0].password = 'after-secret';
      await writeFile(path, JSON.stringify(stored), { mode: 0o600 });
      return new Response('{}', { headers: { 'Set-Cookie': 'fixture=old' } });
    }
    if (url.endsWith('/api/auth')) return Response.json({ csrf: 'old', authenticated: true });
    if (url.includes('/message-action')) actionCalls++;
    throw new Error('unexpected request');
  };
  const response = await PATCH(
    new Request('http://localhost/api/sessions/' + encodeURIComponent(id), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'archive',
        expectedSource: { connectionId, registryRevision: revision },
      }),
    }),
    { params: Promise.resolve({ id }) },
  );
  assert.equal(response.status, 409);
  assert.equal((await response.json()).accepted, null, 'a post-preflight bridge failure is not reported as a proven rejection');
  assert.equal(actionCalls, 0, 'the archive endpoint is never called after identity rotation');
  assert(seenUrls.every(url => url.startsWith('http://127.0.0.1:19124/')));
  assert.equal(seenUrls.some(url => url.startsWith('http://127.0.0.1:19125/')), false, 'captured endpoint is never silently replaced');
});
