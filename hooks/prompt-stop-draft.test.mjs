// Actual send hook + agent client; only in-memory storage and intercepted fetch.
import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { createJiti } from 'jiti';
import { pendingSessionInfo } from '../lib/session-catalog-client.ts';

const jiti = createJiti(import.meta.url, { alias: { '@': process.cwd() } });
const client = await jiti.import('../lib/agent-client.ts');
const outbox = await jiti.import('../lib/prompt-submissions.ts');
const source = readFileSync(new URL('./useAgentSession.ts', import.meta.url), 'utf8');
const draftStore = await jiti.import('../lib/draft-store.ts');
const promptRecovery = await jiti.import('../lib/prompt-recovery.ts');
const sendSource = readFileSync(new URL('./use-agent-session/runSessionSend.ts', import.meta.url), 'utf8');
const sendActionSource = sendSource.slice(sendSource.indexOf('export async function runSessionSendAction')).replace('export async function runSessionSendAction', 'async function runSessionSendAction');
const helper = readFileSync(new URL('../lib/prompt-preparation.ts', import.meta.url), 'utf8').replace('export function', 'function');
const extract = (a, b) => source.slice(source.indexOf(a), source.indexOf(b, source.indexOf(a)));
const code = stripTypeScriptTypes(helper + '\n' + sendActionSource + '\n' + extract('  const handleSend = useCallback', '  const executeBash = useCallback') + '\n' + extract('  const executeBash = useCallback', '  const handleFork = useCallback')) + '\n({handleSend,handleAbort})';
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { resolve, promise }; };
const tick = () => new Promise(resolve => setImmediate(resolve));

function harness(engine, migrate, isNew = true) {
  const ref = current => ({ current });
  const state = { messages: [], notices: [], restored: [], running: false, stopping: false };
  const sid = 'synthetic-' + engine;
  const scope = {
    crypto: webcrypto, AbortController, DOMException, Promise, useCallback: f => f,
    executionEngine: engine, isNew, newSessionCwd: '/synthetic', newSessionDraftKey: 'new:synthetic',
    newSessionModel: null, pendingSessionInfo, onSessionSubmissionChange() {}, session: isNew ? null : { id: sid }, composerDraftKey: isNew ? 'new:synthetic' : sid,
    assistantRunIdentityRef: ref(null), dataRef: ref(null), activeLeafIdRef: ref(null), assistantRunIdentityFor: () => null,
    newSessionModelOverrideRef: ref(null), pendingNewSessionSettingsPromiseRef: ref(null), bindUserMessageIdentity() {},
    AgentCommandError: client.AgentCommandError, isPromptRejectedError: client.isPromptRejectedError,
    sessionHookMountedRef: ref(true), newSessionPromotedRef: ref(false), restoreDraftSubmission: draftStore.restoreDraftSubmission, agentRunningRef: ref(false), bashRunningRef: ref(false), sessionIdRef: ref(isNew ? null : sid), ensuringNewSessionRef: ref(null),
    promptRunIdRef: ref(0), rpcPromptPendingRef: ref(false), optimisticUserMessageRef: ref(null), entryIdsRef: ref([]),
    pendingScrollToUserRef: ref(false), preparationRef: ref(null), stopRequestedRef: ref(false), stopInFlightRef: ref(null), executeBashRef: ref(null),
    ensureNewSession: async () => { scope.sessionIdRef.current = sid; return sid; }, maintainEventsConnected() {},
    sendAgentCommand: client.sendAgentCommand, getPendingPromptSubmissions: outbox.getPendingPromptSubmissions,
    confirmPromptRecoveryStored: outbox.confirmPromptRecoveryStored,
    releasePromptSubmission: outbox.releasePromptSubmission, restoreRejectedIdentity: async () => true,
    opts: { chatInputRef: { current: { migrateDraft: migrate } } },
    resolveComposerDraftKey: key => key,
    restoreSubmission: (...args) => { state.restored.push(args); }, setMessages: update => { state.messages = update(state.messages); },
    setAgentRunning: value => { state.running = value; }, setBashRunning() {}, setPendingBash() {},
    setStopRequested: value => { state.stopping = value; }, setAgentPhase() {}, setPromptAnchorActive() {}, setPromptScrollRevision() {},
    setPendingModel() {}, dispatch() {}, bumpSessionEpoch() {}, cancelEventStreamGrace() {}, markOptimisticUserMessage() {},
    userMessageKey: () => 'synthetic', promoteNewSession() {}, waitForPromptSettlement() {}, reconcileAgentState() {},
    isSwarmCommandText: () => false, loadSession: async () => {}, closeEvents() {}, addNotice: notice => state.notices.push(notice), console,
  };
  return { ...vm.runInNewContext(code, scope), scope, sid, state };
}

for (const engine of ['pi', 'codex']) test(`${engine}: Stop while draft move is pending never dispatches after the move`, async t => {
  const originalWindow = globalThis.window, originalFetch = globalThis.fetch, originalIndexedDB = globalThis.indexedDB;
  const storage = new Map(), posts = [], move = deferred(), entered = deferred();
  globalThis.window = { sessionStorage: { getItem: key => storage.get(key) ?? null, setItem: (key,value) => storage.set(key,value), removeItem: key => storage.delete(key) } };
  delete globalThis.indexedDB;
  globalThis.fetch = async (_url, options) => { const body = JSON.parse(options.body); posts.push(body.type); return Response.json({ success: true, receipt: { status: 'accepted' } }); };
  t.after(() => { for (const row of outbox.getPendingPromptSubmissions()) outbox.releasePromptSubmission(row.requestId, row.sessionId); globalThis.window = originalWindow; globalThis.fetch = originalFetch; globalThis.indexedDB = originalIndexedDB; });
  const h = harness(engine, async () => { entered.resolve(); return move.promise; });
  const images = [{ data: 'AQID', mimeType: 'image/png' }];
  const sending = h.handleSend('synthetic original', images);
  await entered.promise;
  assert.equal(outbox.getPendingPromptSubmissions().length, 1);
  await h.handleAbort();
  move.resolve(true);
  await sending;
  await tick();
  assert.deepEqual(posts, []);
  const row = outbox.getPendingPromptSubmissions()[0];
  assert.equal(row.message, 'synthetic original');
  assert.equal(row.images[0].data, 'AQID');
  assert.equal(h.state.running, false);
});

for (const engine of ['pi', 'codex']) test(`${engine}: normal draft move sends once`, async t => {
  const oldWindow = globalThis.window, oldFetch = globalThis.fetch, oldIndexedDB = globalThis.indexedDB;
  const storage = new Map(), posts = [];
  globalThis.window = { sessionStorage: { getItem: key => storage.get(key) ?? null, setItem: (key,value) => storage.set(key,value), removeItem: key => storage.delete(key) } };
  delete globalThis.indexedDB;
  globalThis.fetch = async (_url, options) => { posts.push(JSON.parse(options.body).type); return Response.json({ success: true, receipt: { status: 'accepted' } }); };
  t.after(() => { for (const row of outbox.getPendingPromptSubmissions()) outbox.releasePromptSubmission(row.requestId, row.sessionId); globalThis.window = oldWindow; globalThis.fetch = oldFetch; globalThis.indexedDB = oldIndexedDB; });
  const h = harness(engine, async () => true);
  await h.handleSend('synthetic normal');
  assert.deepEqual(posts, ['prompt']);
});

for (const engine of ['pi', 'codex']) test(`${engine}: Stop queued at migration completion wins before the actual POST boundary`, async t => {
  const oldWindow = globalThis.window, oldFetch = globalThis.fetch, oldIndexedDB = globalThis.indexedDB;
  const storage = new Map(), posts = [];
  globalThis.window = { sessionStorage: { getItem: key => storage.get(key) ?? null, setItem: (key,value) => storage.set(key,value), removeItem: key => storage.delete(key) } };
  delete globalThis.indexedDB;
  globalThis.fetch = async (_url, options) => { posts.push(JSON.parse(options.body).type); return Response.json({ success: true, receipt: { status: 'accepted' } }); };
  t.after(() => { for (const row of outbox.getPendingPromptSubmissions()) outbox.releasePromptSubmission(row.requestId, row.sessionId); globalThis.window = oldWindow; globalThis.fetch = oldFetch; globalThis.indexedDB = oldIndexedDB; });
  const h = harness(engine, async () => true);
  let queued = false;
  h.scope.promoteNewSession = () => { if (!queued) { queued = true; queueMicrotask(() => { void h.handleAbort(); }); } };
  await h.handleSend('synthetic boundary');
  await tick();
  assert.deepEqual(posts, []);
  assert.equal(outbox.getPendingPromptSubmissions()[0].message, 'synthetic boundary');
});

for (const engine of ['pi', 'codex']) for (const isNew of [true, false]) test(`${engine} ${isNew ? 'new' : 'existing'}: Stop after dispatch preserves unknown receipt and never resends`, async t => {
  const oldWindow = globalThis.window, oldFetch = globalThis.fetch, oldIndexedDB = globalThis.indexedDB;
  const storage = new Map(), posts = [], entered = deferred(), response = deferred();
  globalThis.window = { sessionStorage: { getItem: key => storage.get(key) ?? null, setItem: (key,value) => storage.set(key,value), removeItem: key => storage.delete(key) } };
  delete globalThis.indexedDB;
  globalThis.fetch = async (_url, options = {}) => {
    if (options.method !== 'POST') return Response.json({ status: 'unknown' });
    const type = JSON.parse(options.body).type; posts.push(type);
    if (type === 'prompt') { entered.resolve(); await response.promise; throw new Error('synthetic response lost'); }
    return Response.json({ success: true });
  };
  t.after(() => { for (const row of outbox.getPendingPromptSubmissions()) outbox.releasePromptSubmission(row.requestId, row.sessionId); globalThis.window = oldWindow; globalThis.fetch = oldFetch; globalThis.indexedDB = oldIndexedDB; });
  const h = harness(engine, async () => true, isNew);
  const sending = h.handleSend('synthetic unknown');
  await entered.promise;
  await h.handleAbort();
  response.resolve();
  await sending;
  assert.deepEqual(posts, ['prompt', 'abort']);
  assert.equal(outbox.getPendingPromptSubmissions()[0].status, 'uncertain');
  assert.equal(outbox.getPendingPromptSubmissions()[0].message, 'synthetic unknown');
  assert(h.state.notices.some(notice => notice.message.includes('待确认')));
});
