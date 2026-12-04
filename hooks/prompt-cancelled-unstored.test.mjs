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
    agentRunningRef: ref(false), bashRunningRef: ref(false), sessionIdRef: ref(isNew ? null : sid), ensuringNewSessionRef: ref(null),
    promptRunIdRef: ref(0), rpcPromptPendingRef: ref(false), optimisticUserMessageRef: ref(null), entryIdsRef: ref([]),
    pendingScrollToUserRef: ref(false), preparationRef: ref(null), stopRequestedRef: ref(false), stopInFlightRef: ref(null), executeBashRef: ref(null),
    ensureNewSession: async () => { scope.sessionIdRef.current = sid; return sid; }, maintainEventsConnected() {},
    sendAgentCommand: client.sendAgentCommand, getPendingPromptSubmissions: outbox.getPendingPromptSubmissions,
    confirmPromptRecoveryStored: outbox.confirmPromptRecoveryStored,
    releasePromptSubmission: outbox.releasePromptSubmission, restoreRejectedIdentity: async () => true,
    opts: { chatInputRef: { current: { migrateDraft: migrate } } },
    sessionHookMountedRef: ref(true), newSessionPromotedRef: ref(false), resolveComposerDraftKey: key => key, restoreDraftSubmission: () => {},
    restoreSubmission: (...args) => { state.restored.push(args); }, setMessages: update => { state.messages = update(state.messages); },
    setAgentRunning: value => { state.running = value; }, setBashRunning() {}, setPendingBash() {},
    setStopRequested: value => { state.stopping = value; }, setAgentPhase() {}, setPromptAnchorActive() {}, setPromptScrollRevision() {},
    setPendingModel() {}, dispatch() {}, bumpSessionEpoch() {}, cancelEventStreamGrace() {}, markOptimisticUserMessage() {},
    userMessageKey: () => 'synthetic', promoteNewSession() {}, waitForPromptSettlement() {}, reconcileAgentState() {},
    loadSession: async () => {}, closeEvents() {}, addNotice: notice => state.notices.push(notice), console,
  };
  return { ...vm.runInNewContext(code, scope), scope, sid, state };
}


const saved = new Map();
const storage = { getItem: key => saved.get(key) ?? null, setItem: () => { throw Error('quota'); }, removeItem: key => saved.delete(key) };
globalThis.window = { sessionStorage: storage };
delete globalThis.indexedDB;

for (const mode of ['response', 'readback', 'stage-terminal']) test(`storage failure and ${mode} restore original and images to its composer without replay`, async t => {
  const oldFetch = globalThis.fetch, calls = [];
  t.after(() => { globalThis.fetch = oldFetch; for (const row of outbox.getPendingPromptSubmissions()) outbox.releasePromptSubmission(row.requestId, row.sessionId); });
  globalThis.fetch = async (_url, options = {}) => {
    if (options.method !== 'POST') { calls.push('GET'); return Response.json({status:'cancelled'}); }
    const body=JSON.parse(options.body); calls.push(body.type);
    if (body.type === 'stage_prompt') return Response.json({success:true,requestId:body.requestId,receipt:{status:mode === 'stage-terminal' ? 'cancelled' : 'staged'}});
    if (mode === 'readback') throw Error('response lost');
    return Response.json({success:true,receipt:{status:'cancelled'}});
  };
  const h=harness('pi',async()=>true,false), images=[{data:'eA==',mimeType:'image/png'}];
  await h.handleSend('original',images,{text:'original',files:[]});
  assert.deepEqual(calls, mode === 'stage-terminal' ? ['stage_prompt'] : mode === 'readback' ? ['stage_prompt','prompt','GET'] : ['stage_prompt','prompt']);
  assert.equal(h.state.restored.length,1);
  assert.equal(h.state.restored[0][0],'original');
  assert.deepEqual(h.state.restored[0][1],images);
  assert.equal(h.state.restored[0][2],h.sid);
  assert.match(h.state.notices.at(-1).message,/持久备份未确认/);
  const row=outbox.getPendingPromptSubmissions().find(row=>row.sessionId===h.sid);
  assert.equal(row.message,'original'); assert.equal(row.images[0].data,images[0].data); assert.equal(row.images[0].mimeType,images[0].mimeType);
  assert.equal(await outbox.confirmPromptRecoveryStored(h.sid,row.requestId),false);
});

for (const mode of ['response','readback']) test(`queued ${mode} with failed storage restores original to its session`, async t => {
  const oldFetch=globalThis.fetch,calls=[];
  t.after(()=>{globalThis.fetch=oldFetch;for(const row of outbox.getPendingPromptSubmissions())outbox.releasePromptSubmission(row.requestId,row.sessionId)});
  globalThis.fetch=async(_url,options={})=>{
    if(options.method!=='POST'){calls.push('GET');return Response.json({status:'cancelled'})}
    const body=JSON.parse(options.body);calls.push(body.type);
    if(body.type==='stage_prompt')return Response.json({success:true,requestId:body.requestId,receipt:{status:'staged'}});
    if(mode==='readback')throw Error('response lost');
    return Response.json({success:true,receipt:{status:'cancelled'}});
  };
  const h=harness('pi',async()=>true,false), registered=[];
  const streaming=stripTypeScriptTypes(extract('  const sendStreamingPrompt = useCallback', '  // Queue editing and receipt recovery')+'\nsendStreamingPrompt');
  h.scope.sdkAgentActiveRef={current:false}; h.scope.isStreamingPromptDispatchingForSession=client.isStreamingPromptDispatchingForSession;
  const run=vm.runInNewContext(streaming,h.scope);
  const images=[{data:'eA==',mimeType:'image/png'}];
  const result=await run('queued original','followUp',images,identity=>registered.push(identity),{text:'queued original',files:[]});
  assert.equal(result,false);assert(registered.some(x=>x.durable===true));
  assert.deepEqual(calls,mode==='readback'?['stage_prompt','prompt','GET']:['stage_prompt','prompt']);
  assert.equal(h.state.restored.length,1);assert.equal(h.state.restored[0][0],'queued original');
  assert.deepEqual(h.state.restored[0][1],images);assert.equal(h.state.restored[0][2],h.sid);
  assert.match(h.state.notices.at(-1).message,/持久备份未确认/);
});

test('actual composer restoration merges later edits and images despite unavailable persistence', async () => {
  const ts=(await import('typescript')).default;
  const text=readFileSync(new URL('../components/ChatInput.tsx',import.meta.url),'utf8');
  const tree=ts.createSourceFile('ChatInput.tsx',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  let method; const visit=n=>{if(ts.isMethodDeclaration(n)&&n.name.getText(tree)==='restoreSubmission')method=n;else ts.forEachChild(n,visit)};visit(tree);assert(method);
  const expression=`(${method.parameters.map(p=>p.getText(tree)).join(',')}) => ${method.body.getText(tree)}`;
  const code=ts.transpileModule(expression,{compilerOptions:{target:ts.ScriptTarget.ES2020}}).outputText;
  const drafts=await jiti.import('../lib/draft-store.ts');
  const prior={data:'eQ==',mimeType:'image/png'}, incoming={data:'eA==',mimeType:'image/png'};
  const valueRef={current:'later edit'}, attachedImagesRef={current:[prior]},attachedFilesRef={current:[]};let value='later edit',images=[prior],stored;
  const restore=vm.runInNewContext(code,{
    draftKeyRef:{current:'A'},valueRef,attachedImagesRef,attachedFilesRef,textareaRef:{current:null},
    getDraft:()=>null,setDraft:(_key,draft)=>{stored=draft;return false},
    mergeRestoredSubmissionDraft:drafts.mergeRestoredSubmissionDraft,mergeRestoredSubmissionText:drafts.mergeRestoredSubmissionText,
    draftImagesToAttachedImages:rows=>rows??[],imageToDraftImage:image=>image,
    setValue:update=>{value=update(value)},setAttachedImages:update=>{images=update(images)},setAttachedFiles:()=>{},
    setAtQuery(){},setHistoryMenuOpen(){},requestAnimationFrame(){}
  });
  restore('original',[incoming],'A',[]);
  assert.equal(value,'original\n\nlater edit');
  assert.deepEqual(Array.from(images, image=>image.data),['eA==','eQ==']);
  assert.equal(stored.value,'original\n\nlater edit');
});

test('unmounted new session restores into its draft memory without replacing newer edits', async t => {
 const oldFetch=globalThis.fetch,drafts=await jiti.import('../lib/draft-store.ts'),h=harness('pi',async()=>true,true),calls=[];
 h.scope.restoreDraftSubmission=drafts.restoreDraftSubmission;
 h.scope.sessionHookMountedRef.current=false;
 drafts.setDraft('new:synthetic',{value:'later edit',images:[{data:'eQ==',mimeType:'image/png'}]});
 t.after(()=>{globalThis.fetch=oldFetch;drafts.clearDraft('new:synthetic');for(const row of outbox.getPendingPromptSubmissions())outbox.releasePromptSubmission(row.requestId,row.sessionId)});
 globalThis.fetch=async(_url,options)=>{const body=JSON.parse(options.body);calls.push(body.type);return Response.json({success:true,requestId:body.requestId,receipt:{status:'cancelled'}})};
 await h.handleSend('original',[{data:'eA==',mimeType:'image/png'}]);
 const restored=drafts.getDraftInMemory('new:synthetic');
 assert.equal(restored.value,'original\n\nlater edit');assert.deepEqual(restored.images.map(x=>x.data),['eA==','eQ==']);
 assert.deepEqual(calls,['stage_prompt']);assert.equal(h.state.restored.length,0);
});
