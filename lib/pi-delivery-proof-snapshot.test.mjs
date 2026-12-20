import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { createJiti } from 'jiti';

const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { 'server-only': 'next/dist/compiled/server-only/empty.js' } });
const { SessionManager } = await jiti.import('@earendil-works/pi-coding-agent');
const { readPiDeliverySnapshot } = await jiti.import('./pi-delivery-proof-snapshot.ts');
const { verifyPiPersistedOriginal } = await jiti.import('./pi-delivery-proof.ts');
const { getSessionFileFingerprint } = await jiti.import('./session-reader.ts');
const workspace = process.env.AWP_TEST_WORKSPACE || process.cwd();
const artifacts = join(workspace, 'tmp');
mkdirSync(artifacts, { recursive: true });
function fixture(t) {
  const dir = mkdtempSync(join(artifacts, 'awp-proof-snapshot-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const session = SessionManager.create(workspace, dir);
  const id = session.appendMessage({ role: 'user', content: [{ type: 'text', text: '合成原文' }, { type: 'image', data: 'eA==', mimeType: 'image/png' }], timestamp: Date.now() });
  return { session, id, path: session.getSessionFile() };
}

test('proof reads a complete final entry without repairing the missing newline', async t => {
  const { session, id, path } = fixture(t);
  const bytes = readFileSync(path); assert.equal(bytes.at(-1), 10);
  writeFileSync(path, bytes.subarray(0, -1));
  const before = readFileSync(path), fingerprint = getSessionFileFingerprint(path);
  const snapshot = readPiDeliverySnapshot(path);
  assert.equal(snapshot.sessionId, session.getSessionId());
  assert.ok(snapshot.branch.some(entry => entry.id === id));
  assert.deepEqual(readFileSync(path), before);
  assert.equal(getSessionFileFingerprint(path), fingerprint);
  const rid = 'synthetic-request-0001', sid = session.getSessionId();
  const original = { message:'合成原文', images:[{data:'eA==',mimeType:'image/png'}] };
  const access = {matches:()=>true,mapping:()=>({[rid]:id}),resolve:async()=>path,fingerprint:getSessionFileFingerprint,read:readPiDeliverySnapshot,runtime:()=>null};
  assert.equal(await verifyPiPersistedOriginal(sid, rid, original, access), true);
  assert.equal(await verifyPiPersistedOriginal(sid, rid, {...original, message:'不匹配'}, access), false);
  assert.equal(await verifyPiPersistedOriginal('another-session', rid, original, access), false);
  assert.deepEqual(readFileSync(path), before);
});

test('old session migration occurs in memory without changing the file', t => {
  const { path, id } = fixture(t);
  const lines = readFileSync(path, 'utf8').trimEnd().split('\n');
  const header = JSON.parse(lines[0]); header.version = 2;
  lines[0] = JSON.stringify(header); writeFileSync(path, lines.join('\n') + '\n');
  const before = readFileSync(path), fingerprint = getSessionFileFingerprint(path);
  const snapshot = readPiDeliverySnapshot(path);
  assert.ok(snapshot.branch.some(entry => entry.id === id));
  assert.deepEqual(readFileSync(path), before);
  assert.equal(getSessionFileFingerprint(path), fingerprint);
});

test('invalid or incomplete entries fail closed and a later replacement invalidates the snapshot', t => {
  const { path, id } = fixture(t);
  const clean = readFileSync(path);
  const first = readPiDeliverySnapshot(path); assert.ok(first.branch.some(entry => entry.id === id));
  writeFileSync(path, Buffer.concat([clean, Buffer.from('{"type":')]));
  assert.throws(() => readPiDeliverySnapshot(path), /Invalid session proof entry/);
  writeFileSync(path, clean);
  const next = readPiDeliverySnapshot(path);
  assert.ok(next.branch.some(entry => entry.id === id));
  assert.notStrictEqual(next, first);
});

test('default proof path confirms durable receipt without changing the source file', async t => {
  const dir = mkdtempSync(join(artifacts, 'awp-proof-default-'));
  const oldAgentDir = process.env.PI_CODING_AGENT_DIR, oldPrivate = process.env.PI_WEB_PROMPT_STATE_DIR;
  const key = Symbol.for('pi-web:durable-prompt-delivery-v1'), previous = globalThis[key];
  process.env.PI_CODING_AGENT_DIR = dir; delete process.env.PI_WEB_PROMPT_STATE_DIR; delete globalThis[key];
  t.after(() => {
    if (oldAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = oldAgentDir;
    if (oldPrivate === undefined) delete process.env.PI_WEB_PROMPT_STATE_DIR; else process.env.PI_WEB_PROMPT_STATE_DIR = oldPrivate;
    if (previous === undefined) delete globalThis[key]; else globalThis[key] = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  const delivery = await jiti.import('./prompt-delivery.ts');
  const { cacheSessionPath, invalidateSessionPathCache } = await jiti.import('./session-reader.ts');
  const session = SessionManager.create(workspace, dir), sid = session.getSessionId(), rid = 'synthetic-proof-request-0001';
  const original = { type:'prompt', message:'合成原文', images:[{data:'eA==',mimeType:'image/png'}], streamingBehavior:'followUp' };
  await delivery.runPromptDelivery(sid, rid, original, async () => null);
  const entryId = session.appendMessage({role:'user',content:[{type:'text',text:original.message},{type:'image',...original.images[0]}],timestamp:Date.now()});
  const path = session.getSessionFile(); await delivery.commitPromptDelivery(sid, rid, {sessionFile:path,entryId});
  cacheSessionPath(sid, path); t.after(() => invalidateSessionPathCache(sid));
  const bytes = readFileSync(path); writeFileSync(path, bytes.subarray(0, -1));
  const before = readFileSync(path), fingerprint = getSessionFileFingerprint(path);
  assert.equal(await verifyPiPersistedOriginal(sid, rid, original), true);
  assert.equal(await verifyPiPersistedOriginal(sid, rid, {...original, message:'错误内容'}), false);
  const { POST } = await jiti.import('../app/api/agent/[id]/route.ts');
  const response = await POST(new Request('http://localhost/api/agent/' + sid, { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({type:'verify_delivered_original',requestId:rid,original}) }), { params:Promise.resolve({id:sid}) });
  assert.equal(response.status, 200); assert.deepEqual(await response.json(), { verified:true });
  assert.deepEqual(readFileSync(path), before);
  assert.equal(getSessionFileFingerprint(path), fingerprint);
});

test('streaming preserves multibyte text split across read buffers', t => {
  const { session, path } = fixture(t);
  const text = 'a'.repeat(65505) + '图片中文' + 'z'.repeat(3000);
  const id = session.appendMessage({role:'user',content:text,timestamp:Date.now()});
  const bytes = readFileSync(path);
  const snapshot = readPiDeliverySnapshot(path);
  assert.equal(snapshot.branch.find(entry => entry.id === id)?.message?.content, text);
  assert.deepEqual(readFileSync(path), bytes);
});


test('compacts non-user payloads from cached proof snapshots and serves repeat reads from cache', async t => {
  const { SessionManager } = await import('@earendil-works/pi-coding-agent');
  const dir = mkdtempSync(join(artifacts, 'awp-proof-compact-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const session = SessionManager.create(workspace, dir);
  const userId = session.appendMessage({ role: 'user', content: [{ type: 'text', text: '紧凑缓存测试' }], timestamp: Date.now() });
  session.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(200_000) }], timestamp: Date.now(), api: 'anthropic', provider: 'test', model: 'test', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: 'stop' });
  const filePath = session.getSessionFile();
  const s1 = readPiDeliverySnapshot(filePath);
  const s2 = readPiDeliverySnapshot(filePath);
  assert.strictEqual(s1, s2);
  const userEntry = s1.entries.find(e => e.id === userId);
  const nonUser = s1.entries.find(e => e.type === 'message' && e.id !== userId);
  assert.ok(userEntry && userEntry.message);
  assert.equal(nonUser.message, undefined);
  const rid = 'compact-req-1';
  const access = { matches: () => true, mapping: () => ({ [rid]: userId }), resolve: async () => filePath, fingerprint: getSessionFileFingerprint, read: readPiDeliverySnapshot, runtime: () => null };
  assert.equal(await verifyPiPersistedOriginal(session.getSessionId(), rid, { message: '紧凑缓存测试' }, access), true);
});
