import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { createJiti } from 'jiti';

test('actual Next route and authenticated gateway verify saved text and image contents', async t => {
  const root = process.cwd(), agentDir = mkdtempSync(join(tmpdir(), 'awp-proof-agent-'));
  process.env.PI_CODING_AGENT_DIR = agentDir;
  process.env.PI_WEB_LOCAL_CODEX_AUTOSTART = '0';
  const jiti = createJiti(import.meta.url, { alias: { '@': root, 'server-only':'next/dist/compiled/server-only/empty.js' } });
  const inbox = await jiti.import('../lib/prompt-delivery.ts');
  const thread = crypto.randomUUID(), rid = crypto.randomUUID().replaceAll('-', ''), sid = `codex:${thread}`;
  const original = { message:'synthetic proof message', clientAttemptId:crypto.randomUUID().replaceAll('-', ''),
    images:[{ data:Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),Buffer.from('isolation-only-content')]).toString('base64'), mimeType:'image/png' }] };
  await inbox.runPromptDelivery(sid, rid, original, async () => ({}));
  const nativeId = inbox.getNativePromptAttempt(sid, rid); assert.ok(nativeId);
  const child = spawn('python3', ['tests/fixture_content_proof_server.py'], {
    cwd: resolve(root, 'connectors/codex-bridge'),
    env: { ...process.env, PYTHONDONTWRITEBYTECODE:'1', PYTHONPATH:'.', FIXTURE_THREAD_ID:thread, FIXTURE_REQUEST_ID:rid, FIXTURE_NATIVE_ID:nativeId }, stdio:['ignore','pipe','pipe'],
  });
  t.after(async () => {
    if (child.exitCode === null) { child.kill('SIGTERM'); await Promise.race([once(child, 'exit'), new Promise(resolve => setTimeout(resolve, 3000))]); }
    rmSync(agentDir, { recursive:true, force:true });
  });
  const greeting = await new Promise((resolve, reject) => {
    let data = '', error = '';
    child.stderr.on('data', chunk => { error += chunk.toString(); });
    child.stdout.on('data', chunk => { data += chunk.toString(); const at = data.indexOf('\n'); if (at >= 0) { try { resolve(JSON.parse(data.slice(0, at))); } catch (e) { reject(e); } } });
    child.once('exit', code => reject(Error(`fixture exited ${code}: ${error.slice(-300)}`)));
    setTimeout(() => reject(Error('fixture startup timeout')), 15000).unref();
  });
  const settings = await jiti.import('../lib/execution-engine-settings.ts');
  await settings.saveExecutionEngineSettings({ codex:{ enabled:true, url:`http://127.0.0.1:${greeting.port}` } });
  const { POST } = await jiti.import('../app/api/agent/[id]/route.ts');
  assert.equal(greeting.thread,thread);assert.equal(greeting.request,rid);assert.equal(greeting.message,original.message);assert.equal(greeting.image,original.images[0].data);
  const verify = async () => {
    const request = new Request(`http://localhost/api/agent/${sid}`, { method:'POST', headers:{'content-type':'application/json'},
      body:JSON.stringify({ type:'verify_delivered_original', requestId:rid, original }) });
    return (await POST(request, { params:Promise.resolve({ id:sid }) })).json();
  };
  assert.equal((await verify()).verified, true);
  const foreign = structuredClone(greeting.record);
  foreign.payload.item.content[0].text += ' different';
  writeFileSync(greeting.rollout, JSON.stringify(foreign) + '\n');
  assert.equal((await verify()).verified, false, 'same ID with different native text must fail');
  writeFileSync(greeting.rollout, JSON.stringify(greeting.record) + '\n' + JSON.stringify(foreign) + '\n');
  assert.equal((await verify()).verified, false, 'conflicting duplicate IDs must fail');
  writeFileSync(greeting.rollout, JSON.stringify(greeting.record) + '\n');
  const saved = readFileSync(greeting.nativePath);
  writeFileSync(greeting.nativePath, Buffer.from('changed')); chmodSync(greeting.nativePath, 0o600);
  assert.equal((await verify()).verified, false, 'native image content must match');
  writeFileSync(greeting.nativePath, saved); chmodSync(greeting.nativePath, 0o600);
  assert.equal((await verify()).verified, true);
  assert.equal(inbox.getUncommittedPromptSubmissions(sid).length, 1, 'verification does not remove original');
});
