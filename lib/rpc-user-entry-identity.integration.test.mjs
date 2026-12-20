import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createJiti } from 'jiti';
import { fauxProvider, fauxAssistantMessage, fauxText } from '@earendil-works/pi-ai';
import { createAgentSession, ModelRuntime, SessionManager, SettingsManager, DefaultResourceLoader } from '@earendil-works/pi-coding-agent';

const workspace = process.env.AWP_TEST_WORKSPACE || process.cwd();
const waitFor = async fn => {
  const until = Date.now() + 5000;
  while (!fn()) {
    if (Date.now() > until) assert.fail('timed out waiting for synthetic session');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
};

test('native user events expose exact newly persisted IDs in order, even for identical prompts', {timeout: 15000}, async t => {
  await mkdir(join(workspace, 'tmp'), {recursive: true});
  const dir = await mkdtemp(join(workspace, 'tmp', 'awp-user-entry-'));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  delete globalThis[Symbol.for('pi-web:durable-prompt-delivery-v1')];
  t.after(async () => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previous;
    delete globalThis[Symbol.for('pi-web:durable-prompt-delivery-v1')];
    await rm(dir, {recursive: true, force: true});
  });
  const j = createJiti(import.meta.url, {tsconfigPaths: true});
  const {AgentSessionWrapper} = await j.import('./rpc-manager.ts');
  const {runPromptDelivery, getPromptReceipt} = await j.import('./prompt-delivery.ts');
  const faux = fauxProvider({models: [{id: 'fixture'}]});
  const runtime = await ModelRuntime.create({authPath: join(dir, 'auth.json'), modelsPath: null, refreshOnCreate: false});
  runtime.registerNativeProvider(faux.provider);
  const settingsManager = SettingsManager.inMemory();
  const loader = new DefaultResourceLoader({cwd: workspace, agentDir: dir, settingsManager, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true});
  await loader.reload();
  const manager = SessionManager.create(workspace, join(dir, 'sessions'));
  const {session} = await createAgentSession({cwd: workspace, agentDir: dir, resourceLoader: loader, modelRuntime: runtime, model: faux.getModel('fixture'), tools: [], sessionManager: manager, settingsManager});
  const wrapper = new AgentSessionWrapper(session);
  wrapper.beginExtensionBinding(); await wrapper.waitUntilReady(); wrapper.start();
  t.after(() => wrapper.destroy());
  const seen = [], nativeObservations = [];
  let failLookup = false;
  wrapper.onEvent(event => { if ((event.type === 'message_end' && event.message?.role === 'user') || event.type === 'synthetic_after') seen.push(event); });
  session.subscribe(event => {
    if (event.type !== 'message_end' || event.message?.role !== 'user') return;
    nativeObservations.push(manager.getEntries().some(e => e.type === 'message' && e.message === event.message));
    session._emit({type: 'synthetic_after'});
    if (failLookup) {
      const original = manager.getEntries;
      manager.getEntries = () => { throw new Error('synthetic lookup failure'); };
      queueMicrotask(() => { manager.getEntries = original; });
    }
  });
  faux.setResponses([fauxAssistantMessage([fauxText('one')]), fauxAssistantMessage([fauxText('two')]), fauxAssistantMessage([fauxText('three')])]);
  const ids = [crypto.randomUUID(), crypto.randomUUID()];
  for (const requestId of ids) {
    const command = {type: 'prompt', requestId, message: 'same text'};
    await runPromptDelivery(session.sessionId, requestId, command, () => wrapper.send(command));
    await waitFor(() => getPromptReceipt(session.sessionId, requestId).status === 'committed' && !wrapper.isRunning());
  }
  assert.deepEqual(nativeObservations, [false, false], 'SDK emits each event before appendMessage');
  assert.deepEqual(seen.map(e => e.type), ['message_end', 'synthetic_after', 'message_end', 'synthetic_after']);
  const ends = seen.filter(e => e.type === 'message_end');
  assert.deepEqual(ends.map(e => e.requestId), ids);
  assert.deepEqual(ends.map(e => e.entryId), ids.map(id => getPromptReceipt(session.sessionId, id).entryId));
  assert.ok(ends[0].entryId && ends[1].entryId && ends[0].entryId !== ends[1].entryId, 'same text retains two native identities');

  // Force the post-append lookup to fail: the event must still precede the
  // synchronously emitted follower, and the receipt must remain unconfirmed.
  failLookup = true;
  const failedId = crypto.randomUUID(), command = {type: 'prompt', requestId: failedId, message: 'lookup failure'};
  await runPromptDelivery(session.sessionId, failedId, command, () => wrapper.send(command));
  await waitFor(() => getPromptReceipt(session.sessionId, failedId).status === 'unconfirmed' && !wrapper.isRunning());
  assert.deepEqual(seen.slice(-2).map(e => e.type), ['message_end', 'synthetic_after']);
  assert.equal(seen.at(-2).requestId, failedId);
  assert.equal(seen.at(-2).entryId, undefined);
  assert.equal(getPromptReceipt(session.sessionId, failedId).status, 'unconfirmed');
  failLookup = false;

  // Capture a snapshot before changing the queue in the same synchronous turn.
  const queued = {role: 'user', content: [{type: 'text', text: 'queued at event'}], timestamp: Date.now()};
  session.agent.followUpQueue.messages.push(queued);
  session._emit({type: 'message_end', message: {role: 'user', content: [{type: 'text', text: 'not appended'}], timestamp: Date.now()}});
  session.agent.followUpQueue.messages.pop();
  await new Promise(resolve => queueMicrotask(resolve));
  assert.deepEqual(seen.at(-2).queuedMessages.followUp, ['queued at event']);
  assert.equal(seen.at(-2).entryId, undefined, 'an event without an appended entry is never assigned an invented identity');

  // A caller may re-emit the same object before either event resolves. Even
  // one matching append cannot prove which event owns it, so neither may claim it.
  const repeated = {role: 'user', content: [{type: 'text', text: 'reused object'}], timestamp: Date.now()};
  session._emit({type: 'message_end', message: repeated});
  session._emit({type: 'message_end', message: repeated});
  manager.appendMessage(repeated);
  await new Promise(resolve => queueMicrotask(resolve));
  assert.deepEqual(seen.slice(-4).map(e => e.type), ['message_end', 'synthetic_after', 'message_end', 'synthetic_after']);
  assert.equal(seen.at(-4).entryId, undefined);
  assert.equal(seen.at(-2).entryId, undefined);
});
