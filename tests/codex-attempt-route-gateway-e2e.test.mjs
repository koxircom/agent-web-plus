import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { createJiti } from 'jiti';

test('Next stage and send preserve browser and native attempt identity through a real local gateway', async t => {
  const root = process.cwd();
  const testRoot = join(root, 'tmp');
  mkdirSync(testRoot, { recursive: true });
  const agentDir = mkdtempSync(join(testRoot, 'codex-attempt-route-e2e-'));
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  const previousAutostart = process.env.PI_WEB_LOCAL_CODEX_AUTOSTART;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  process.env.PI_WEB_LOCAL_CODEX_AUTOSTART = '0';

  const threadId = crypto.randomUUID();
  let gatewayErrors = '';
  const child = spawn('python3', ['tests/fixture_attempt_route_gateway.py'], {
    cwd: resolve(root, 'connectors/codex-bridge'),
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONPATH: '.', FIXTURE_THREAD_ID: threadId },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([once(child, 'exit'), new Promise(resolve => setTimeout(resolve, 3000))]);
    }
    rmSync(agentDir, { recursive: true, force: true });
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    if (previousAutostart === undefined) delete process.env.PI_WEB_LOCAL_CODEX_AUTOSTART;
    else process.env.PI_WEB_LOCAL_CODEX_AUTOSTART = previousAutostart;
  });

  const greeting = await new Promise((resolve, reject) => {
    let output = '';
    const timeout = setTimeout(() => reject(Error('gateway fixture startup timeout')), 15000);
    child.stderr.on('data', chunk => { gatewayErrors += chunk.toString(); });
    child.stdout.on('data', chunk => {
      output += chunk.toString();
      const newline = output.indexOf('\n');
      if (newline < 0) return;
      clearTimeout(timeout);
      try { resolve(JSON.parse(output.slice(0, newline))); }
      catch (error) { reject(error); }
    });
    child.once('exit', code => {
      clearTimeout(timeout);
      reject(Error(`gateway fixture exited ${code}: ${gatewayErrors.slice(-500)}`));
    });
  });
  assert.equal(greeting.threadId, threadId);

  const jiti = createJiti(import.meta.url, {
    alias: { '@': root, 'server-only': 'next/dist/compiled/server-only/empty.js' },
  });
  const inbox = await jiti.import('../lib/prompt-delivery.ts');
  const settings = await jiti.import('../lib/execution-engine-settings.ts');
  await settings.saveExecutionEngineSettings({
    codex: { enabled: true, url: `http://127.0.0.1:${greeting.port}` },
  });
  const engine = await jiti.import('../lib/execution-engines/codex-engine.ts');
  const { POST, GET } = await jiti.import('../app/api/agent/[id]/route.ts');

  const sessionId = `codex:${threadId}`;
  const requestId = crypto.randomUUID();
  const clientAttemptId = crypto.randomUUID().replace(/-/g, '');
  const imageBytes = Buffer.from('89504e470d0a1a0a6177702d69736f6c617465642d696d616765','hex');
  const command = {
    type: 'prompt',
    message: 'isolated attempt route gateway message',
    clientAttemptId,
    streamingBehavior: 'followUp',
    images: [{ data: imageBytes.toString('base64'), mimeType: 'image/png' }],
  };
  const routePost = async body => POST(
    new Request(`http://localhost/api/agent/${sessionId}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: sessionId }) },
  );

  const stagedResponse = await routePost({ type: 'stage_prompt', requestId, command });
  assert.equal(stagedResponse.status, 200);
  const staged = await stagedResponse.json();
  assert.equal(staged.receipt.status, 'staged');
  assert.equal(staged.receipt.clientAttemptId, clientAttemptId);
  const nativeAttemptId = inbox.getNativePromptAttempt(sessionId, requestId);
  assert.ok(nativeAttemptId);

  const sentResponse = await routePost({ ...command, requestId });
  const sent = await sentResponse.json();
  const failedFixtureState = existsSync(greeting.statePath) ? readFileSync(greeting.statePath, 'utf8') : 'no send state';
  assert.equal(sentResponse.status, 200, `${JSON.stringify(sent)}; fixture=${failedFixtureState}; stderr=${gatewayErrors.slice(-1000)}`);
  assert.equal(sent.data.id, nativeAttemptId);
  assert.equal(sent.data.nativeQueueConfirmed, true);
  assert.equal(sent.receipt.clientAttemptId, clientAttemptId);
  assert.equal(sent.receipt.status, 'committed');

  const receiptResponse = await GET(
    new Request(`http://localhost/api/agent/${sessionId}?requestId=${encodeURIComponent(requestId)}`),
    { params: Promise.resolve({ id: sessionId }) },
  );
  assert.equal(receiptResponse.status, 200);
  const receipt = await receiptResponse.json();
  assert.equal(receipt.status, 'committed');
  assert.equal(receipt.clientAttemptId, clientAttemptId);

  const fixtureState = JSON.parse(readFileSync(greeting.statePath, 'utf8'));
  assert.equal(fixtureState.sendCount, 1, 'one staged submission dispatches once');
  assert.equal(fixtureState.threadId, threadId);
  assert.equal(fixtureState.submissionId, nativeAttemptId);
  assert.equal(fixtureState.clientRequestId, requestId);
  assert.equal(fixtureState.queueItem.nativeSubmissionId, nativeAttemptId);
  assert.equal(fixtureState.queueItem.clientRequestId, requestId);
  assert.equal(fixtureState.queueItem.id, sent.data.nativeQueueId);
  assert.notEqual(fixtureState.queueItem.id, nativeAttemptId, 'queue token remains distinct from attempt identity');
  assert.deepEqual(fixtureState.attachments, [engine.submissionUuid(nativeAttemptId + ':image:0')]);
  assert.deepEqual(fixtureState.uploaded.map(item => item.sha256), [createHash('sha256').update(imageBytes).digest('hex')]);
  assert.equal(fixtureState.receiptReadCount, 1);
  assert.deepEqual(fixtureState.receiptReadIds, [nativeAttemptId]);
});
