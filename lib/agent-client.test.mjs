import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  interopDefault: true,
  moduleCache: true,
});
const { AgentCommandError, isPromptRejectedError, sendAgentCommand, checkExtensionUiState } = await jiti.import("./agent-client.ts");
// Use the browser store's published API with the same jiti module instance.
const { getPendingPromptSubmissions, retainPromptSubmission, releasePromptSubmission } = await jiti.import("./prompt-submissions.ts");
const entries = new Map();
const sessionStorage = { getItem: key => entries.get(key) ?? null, setItem: (key, value) => entries.set(key, value), removeItem: key => entries.delete(key) };
beforeEach(() => { entries.clear(); globalThis.window = { sessionStorage }; delete globalThis.indexedDB; });
afterEach(() => { for (const row of getPendingPromptSubmissions()) releasePromptSubmission(row.requestId, row.sessionId, row.clientAttemptId); });


test("agent command HTTP rejections are distinguishable from transport failures", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  globalThis.fetch = async () => new Response(
    JSON.stringify({
      error: "Authentication failed",
      code: "prompt_rejected",
      accepted: false,
    }),
    { status: 500, headers: { "Content-Type": "application/json" } },
  );

  await assert.rejects(
    sendAgentCommand("session-id", { type: "prompt", message: "hello" }),
    (error) => {
      assert.equal(error instanceof AgentCommandError, true);
      assert.equal(error.status, 500);
      assert.equal(error.message, "Authentication failed");
      assert.equal(error.code, "prompt_rejected");
      assert.equal(error.accepted, false);
      assert.equal(isPromptRejectedError(error), true);
      return true;
    },
  );

  const transportError = new TypeError("connection reset");
  globalThis.fetch = async () => {
    throw transportError;
  };

  await assert.rejects(
    sendAgentCommand("session-id", { type: "prompt", message: "hello" }),
    (error) => {
      assert.equal(error, transportError);
      assert.equal(error instanceof AgentCommandError, false);
      assert.equal(isPromptRejectedError(error), false);
      return true;
    },
  );
});

test("only an explicit negative prompt acknowledgement is definitive", () => {
  assert.equal(
    isPromptRejectedError(new AgentCommandError("proxy failure", 502)),
    false,
  );
  assert.equal(
    isPromptRejectedError(new AgentCommandError("generic API failure", 500, "internal_error", false)),
    false,
  );
});

test("queue cancellation clears only matching local receipts", async (t) => {
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; for (const row of getPendingPromptSubmissions()) releasePromptSubmission(row.requestId); });
  await retainPromptSubmission({requestId:"cancelled-request-1",sessionId:"sid",message:"same",status:"accepted",createdAt:1});
  await retainPromptSubmission({requestId:"retained-request-2",sessionId:"sid",message:"same",status:"accepted",createdAt:1});
  globalThis.fetch = async () => Response.json({success:true,data:{cancelledPromptRequestIds:["cancelled-request-1"]}});
  await sendAgentCommand("sid",{type:"delete_queued_message",token:"token"});
  assert.deepEqual(getPendingPromptSubmissions().map(row => row.requestId),["retained-request-2"]);
});
for (const lost of [false, true]) test(`cancelled prompt ${lost ? "readback" : "response"} keeps its durable original without replay`, async t => {
  const previous = globalThis.fetch, methods = [], images = [{ data: "eA==", mimeType: "image/png" }];
  let id;
  t.after(() => { globalThis.fetch = previous; });
  globalThis.fetch = async (url, options) => {
    methods.push(options?.method ?? "GET");
    if (options?.method === "POST") {
      id = JSON.parse(options.body).requestId;
      await retainPromptSubmission({requestId:id,sessionId:"other-session",message:"other original",status:"uncertain",createdAt:1});
      if (lost) throw new TypeError("response lost");
      return Response.json({success:true,receipt:{status:"cancelled"}});
    }
    assert.match(String(url), new RegExp(`requestId=${id}`));
    return Response.json({status:"cancelled"});
  };
  await assert.rejects(sendAgentCommand("sid",{type:"prompt",message:"original",images}), e => e.code === "prompt_recalled");
  assert.deepEqual(methods, lost ? ["POST","GET"] : ["POST"]);
  const rows=getPendingPromptSubmissions();
  assert.equal(rows.find(r=>r.sessionId==="sid").message,"original");
  assert.deepEqual(rows.find(r=>r.sessionId==="sid").images,images);
  assert.equal(rows.find(r=>r.sessionId==="sid").terminalObserved,true);
  assert.equal(rows.find(r=>r.sessionId==="other-session").message,"other original");
  const fresh=await createJiti(import.meta.url,{moduleCache:false}).import("./prompt-submissions.ts");
  await fresh.waitForPromptSubmissionRestore();
  assert.deepEqual(fresh.getPendingPromptSubmissions().find(r=>r.sessionId==="sid").images,images);
});

test("explicit queue deletion during a pending response is not undone by a late cancelled receipt", async t => {
 const oldFetch=globalThis.fetch; t.after(()=>{globalThis.fetch=oldFetch});
 let entered, finish, requestId; const ready=new Promise(r=>entered=r), gate=new Promise(r=>finish=r);
 globalThis.fetch=async(_url,init)=>{
  const body=JSON.parse(init.body);
  if(body.type==='prompt'){requestId=body.requestId;entered();await gate;return Response.json({success:true,receipt:{status:'cancelled'}})}
  return Response.json({success:true,data:{cancelledPromptRequestIds:[requestId]}});
 };
 const pending=sendAgentCommand('delete-race',{type:'prompt',message:'explicit delete'}); await ready;
 await sendAgentCommand('delete-race',{type:'delete_queued_message',token:'synthetic'});finish();
 await assert.rejects(pending,e=>e.code==='prompt_recalled' && !e.message.includes('已保留'));
 assert(!getPendingPromptSubmissions().some(row=>row.requestId===requestId));
});

test("recall acknowledgements require a saved draft and do not erase originals on transport loss", async t => {
 const previousFetch=globalThis.fetch, previousStorage=globalThis.localStorage;
 const storage=new Map();globalThis.localStorage={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k),key:i=>[...storage.keys()][i]??null,get length(){return storage.size}};
 t.after(()=>{globalThis.fetch=previousFetch;if(previousStorage===undefined)delete globalThis.localStorage;else globalThis.localStorage=previousStorage});
 const client=await jiti.import('./agent-client.ts'), drafts=await jiti.import('./draft-store.ts');
 const rid='recalled-request-0001',sid='recalled-owner';await retainPromptSubmission({requestId:rid,sessionId:sid,message:'withdrawn original',status:'accepted',createdAt:1});
 let calls=0;globalThis.fetch=async()=>{calls++;return Response.json({success:true,data:{cancelledPromptRequestIds:[],recalledPromptRequestIds:[rid]}})};
 await sendAgentCommand(sid,{type:'recall_all_queued_messages',tokens:['token']});
 assert.equal(getPendingPromptSubmissions()[0].status,'recalled');
 await client.acknowledgeRecalledPrompts(sid,[rid]);assert.equal(calls,1,'missing draft cannot acknowledge');
 drafts.setDraft(sid,{value:'withdrawn original',images:[]});globalThis.fetch=async()=>{calls++;throw TypeError('ack lost')};
 await client.acknowledgeRecalledPrompts(sid,[rid]);assert.equal(getPendingPromptSubmissions()[0].recallRestored,true);assert.equal(getPendingPromptSubmissions()[0].message,'withdrawn original');
 assert.ok([...storage.values()].some(v=>v.includes('withdrawn original')));
 globalThis.fetch=async()=>Response.json({success:true,data:{cancelledPromptRequestIds:[rid]}});
 await client.acknowledgeRecalledPrompts(sid,[rid]);assert.equal(getPendingPromptSubmissions().length,0);drafts.clearDraft(sid);
});

test('Codex recall wins over its legacy removed-from-queue cancellation list', async t => {
 const old=globalThis.fetch;t.after(()=>globalThis.fetch=old);
 const rid='native-recalled-request',deleted='native-deleted-request',sid='codex:fixture';
 const recalledAttempt='1'.repeat(32),deletedAttempt='2'.repeat(32);
 await retainPromptSubmission({requestId:rid,clientAttemptId:recalledAttempt,sessionId:sid,message:'keep original and image',images:[{data:'eA==',mimeType:'image/png'}],status:'accepted',createdAt:1});
 await retainPromptSubmission({requestId:deleted,clientAttemptId:deletedAttempt,sessionId:sid,message:'explicit deletion',status:'accepted',createdAt:2});
 globalThis.fetch=async()=>Response.json({success:true,data:{version:2,cancelledPromptRequestIds:[rid,deleted],recalledPromptRequestIds:[rid],
  cancelledClientAttempts:[{requestId:rid,clientAttemptId:recalledAttempt},{requestId:deleted,clientAttemptId:deletedAttempt}],
  recalledClientAttempts:[{requestId:rid,clientAttemptId:recalledAttempt}]}});
 await sendAgentCommand(sid,{type:'recall_queued_message',token:'native-token'});
 const rows=getPendingPromptSubmissions();assert.equal(rows.length,1);assert.equal(rows[0].requestId,rid);assert.equal(rows[0].status,'recalled');assert.deepEqual(rows[0].images,[{data:'eA==',mimeType:'image/png'}]);
});

test('Codex prompt persists and sends an independent clientAttemptId before receipt convergence',async t=>{
 let sent;const old=globalThis.fetch;t.after(()=>globalThis.fetch=old);
 globalThis.fetch=async(_url,init)=>{
  sent=JSON.parse(init.body);const [row]=getPendingPromptSubmissions();
  assert.equal(row.requestId,sent.requestId);assert.equal(row.clientAttemptId,sent.clientAttemptId,'the attempt id is durable before network dispatch');
  return Response.json({success:true,receipt:{status:'committed',clientAttemptId:sent.clientAttemptId}});
 };
 await sendAgentCommand('codex:attempt-fixture',{type:'prompt',message:'synthetic prompt'});
 assert.match(sent.requestId,/^[0-9a-f]{32}$/);assert.match(sent.clientAttemptId,/^[0-9a-f]{32}$/);assert.notEqual(sent.requestId,sent.clientAttemptId);
 assert.equal(getPendingPromptSubmissions().length,0,'only the matching generation receipt retires the backup');
});

test('Codex success with a missing or different attempt receipt stays uncertain and is never replayed',async t=>{
 for(const receiptAttempt of [undefined,'f'.repeat(32)]){
  let posts=0,sent;const old=globalThis.fetch;t.after(()=>globalThis.fetch=old);
  globalThis.fetch=async(_url,init)=>{posts++;sent=JSON.parse(init.body);return Response.json({success:true,receipt:{status:'committed',...(receiptAttempt?{clientAttemptId:receiptAttempt}:{})}});};
  await assert.rejects(sendAgentCommand('codex:receipt-mismatch',{type:'prompt',message:'retain after unbound receipt'}),error=>error.code==='prompt_attempt_mismatch');
  const row=getPendingPromptSubmissions().find(item=>item.requestId===sent.requestId);assert.equal(row.clientAttemptId,sent.clientAttemptId);assert.equal(row.status,'uncertain');assert.equal(posts,1);
 }
});

test('Codex server staging carries the same attempt identity and requires it in stage receipt',async t=>{
 const oldFetch=globalThis.fetch,oldSet=entries.set;t.after(()=>{globalThis.fetch=oldFetch;entries.set=oldSet});
 entries.set=()=>{throw Error('QuotaExceededError')};let stagedId,sentId,posts=0;
 globalThis.fetch=async(_url,init)=>{const body=JSON.parse(init.body);if(body.type==='stage_prompt'){
  stagedId=body.clientAttemptId;assert.equal(body.command.clientAttemptId,stagedId);assert.match(stagedId,/^[0-9a-f]{32}$/);
  return Response.json({success:true,requestId:body.requestId,receipt:{status:'staged',clientAttemptId:stagedId}});
 }posts++;sentId=body.clientAttemptId;return Response.json({success:true,receipt:{status:'accepted',clientAttemptId:sentId}});};
 await sendAgentCommand('codex:stage-fixture',{type:'prompt',message:'stage synthetic'});
 assert.equal(sentId,stagedId);assert.equal(posts,1);
});

test('Codex recall ACK is attempt-scoped and only a matching ACK retires the local original',async t=>{
 const oldFetch=globalThis.fetch,oldLocal=globalThis.localStorage;t.after(()=>{globalThis.fetch=oldFetch;if(oldLocal===undefined)delete globalThis.localStorage;else globalThis.localStorage=oldLocal;});
 const values=new Map();globalThis.localStorage={getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k),key:i=>[...values.keys()][i]??null,get length(){return values.size}};
 const drafts=await jiti.import('./draft-store.ts'),client=await jiti.import('./agent-client.ts'),sid='codex:ack-fixture';
 const requestId='ack-request-1',clientAttemptId='a'.repeat(32);await retainPromptSubmission({sessionId:sid,requestId,clientAttemptId,message:'restored original',status:'recalled',createdAt:1});
 drafts.setDraft(sid,{value:'restored original',images:[]});let posted;
 globalThis.fetch=async(_url,init)=>{posted=JSON.parse(init.body);return Response.json({success:true,data:{acknowledgedClientAttempts:[{requestId,clientAttemptId}]}})};
 await client.acknowledgeRecalledPrompts(sid,[requestId],sid,[{requestId,clientAttemptId}]);
 assert.deepEqual(posted.clientAttempts,[{requestId,clientAttemptId}]);assert.deepEqual(posted.requestIds,[requestId]);assert.equal(getPendingPromptSubmissions().some(row=>row.requestId===requestId),false);
 drafts.clearDraft(sid);
 const secondId='ack-request-2',secondAttempt='b'.repeat(32);await retainPromptSubmission({sessionId:sid,requestId:secondId,clientAttemptId:secondAttempt,message:'still backed up',status:'recalled',createdAt:2});
 drafts.setDraft(sid,{value:'still backed up',images:[]});globalThis.fetch=async()=>Response.json({success:true,data:{}});
 await client.acknowledgeRecalledPrompts(sid,[secondId],sid,[{requestId:secondId,clientAttemptId:secondAttempt}]);
 assert.equal(getPendingPromptSubmissions().find(row=>row.requestId===secondId)?.clientAttemptId,secondAttempt,'missing ACK identity leaves the backup');
 drafts.clearDraft(sid);
});

// Publishing a durable row must never precede identifying its optimistic copy.
test("queue identity is announced before retention, but registration waits for storage", async t => {
 const previousFetch=globalThis.fetch;t.after(()=>globalThis.fetch=previousFetch);
 const order=[];let id;
 globalThis.fetch=async()=>{order.push('fetch');return Response.json({success:true,receipt:{status:'accepted'}})};
 await sendAgentCommand('identity-before-retain',{type:'prompt',message:'排队原文',streamingBehavior:'followUp'},{
  onPromptIdentified: identity=>{id=identity.requestId;assert(!getPendingPromptSubmissions().some(row=>row.requestId===id));order.push('identified')},
  onPromptRegistered: identity=>{assert.equal(identity.requestId,id);assert(getPendingPromptSubmissions().some(row=>row.requestId===id));order.push('registered')},
 });
 assert.deepEqual(order,['identified','registered','fetch']);
});


test("recovery controls survive HTTP errors without changing delivery receipts or replaying", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  for (const recovery of ["connection", "session", "codex-client", "javascript:alert(1)"]) {
    let posts = 0;
    globalThis.fetch = async () => {
      posts++;
      return new Response(JSON.stringify({ error: "当前操作未完成", recovery, code: "prompt_rejected", accepted: false }), { status: 500 });
    };
    await assert.rejects(sendAgentCommand("session-id", { type: "prompt", message: "原文" }), error => {
      assert.equal(error.recovery, recovery.startsWith("javascript:") ? undefined : recovery);
      assert.equal(isPromptRejectedError(error), true);
      return true;
    });
    assert.equal(posts, 1);
  }
});

test("extension_ui commands enforce 12s timeout signal, reject corrupt 200, and query read-only state", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });

  let fetchOptions = null;
  globalThis.fetch = async (_url, options) => {
    fetchOptions = options;
    return new Response(JSON.stringify({ success: true, data: { id: "req-1", status: "closed" } }), { status: 200 });
  };

  const ack = await sendAgentCommand("sid", { type: "extension_ui_input", id: "req-1", data: "1" });
  assert.deepEqual(ack, { id: "req-1", status: "closed" });
  assert.ok(fetchOptions.signal, "extension_ui_input must set an AbortSignal");

  // Corrupt/empty HTTP 200 without success: true must reject and never be treated as success
  globalThis.fetch = async () => new Response("{}", { status: 200 });
  await assert.rejects(
    sendAgentCommand("sid", { type: "extension_ui_input", id: "req-1", data: "1" }),
    (err) => {
      assert.equal(err instanceof AgentCommandError, true);
      assert.match(err.message, /回答响应未确认/);
      return true;
    },
  );

  await assert.rejects(
    sendAgentCommand("sid", { type: "extension_ui_response", id: "req-1", value: "A" }),
    (err) => {
      assert.equal(err instanceof AgentCommandError, true);
      assert.match(err.message, /回答响应未确认/);
      return true;
    },
  );

  // Other commands like bash do not get arbitrary short timeouts
  fetchOptions = null;
  globalThis.fetch = async (_url, options) => {
    fetchOptions = options;
    return new Response(JSON.stringify({ success: true, data: { stdout: "ok" } }), { status: 200 });
  };
  await sendAgentCommand("sid", { type: "bash", command: "sleep 20" });
  assert.equal(fetchOptions.signal, undefined, "Long-running commands like bash must not be killed with an arbitrary timeout");

  // checkExtensionUiState issues a GET to ?extensionUi=1 without writing
  let queriedUrl = "";
  globalThis.fetch = async (url, options) => {
    queriedUrl = String(url);
    assert.equal(options?.method ?? "GET", "GET");
    return new Response(JSON.stringify({ running: true, runtimeAlive: true, pendingExtensionUiRequests: [{ id: "req-1", type: "extension_ui_request", method: "custom", lines: [] }] }), { status: 200 });
  };
  const pending = await checkExtensionUiState("sid-read-only");
  assert.match(queriedUrl, /\/api\/sessions\/sid-read-only\/state\?extensionUi=1/);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].id, "req-1");

  // checkExtensionUiState rejects missing runtimeAlive or missing/corrupt pendingExtensionUiRequests
  globalThis.fetch = async () => new Response(JSON.stringify({}), { status: 200 });
  await assert.rejects(() => checkExtensionUiState("sid-corrupt"), /missing runtimeAlive declaration/);

  globalThis.fetch = async () => new Response(JSON.stringify({ running: true, runtimeAlive: true }), { status: 200 });
  await assert.rejects(() => checkExtensionUiState("sid-corrupt"), /pendingExtensionUiRequests must be an array/);

  globalThis.fetch = async () => new Response(JSON.stringify({ running: true, runtimeAlive: true, pendingExtensionUiRequests: [{ id: "" }] }), { status: 200 });
  await assert.rejects(() => checkExtensionUiState("sid-corrupt"), /request missing/);
});

test("read-only recovery reconciles handoff receipt and releases local backup without replay", async (t) => {
  const oldFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = oldFetch; });
  let posts = 0, reads = 0;
  globalThis.fetch = async (url, init) => {
    if (init?.method === "POST") {
      posts++;
      throw new TypeError("network timeout");
    }
    reads++;
    return new Response(JSON.stringify({ status: "handoff" }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const result = await sendAgentCommand("sid-handoff-recovery", { type: "prompt", message: "handoff recovery test", streamingBehavior: "followUp" });
  assert.equal(result, undefined);
  assert.equal(posts, 1);
  assert.equal(reads, 1);
  // 本地 prompt 应该已被 release 退役
  assert.equal(getPendingPromptSubmissions().filter(r => r.message === "handoff recovery test").length, 0);
});

test("POST response containing handoffPromptRequestIds retires retained local backups without auto-recall", async (t) => {
  const oldFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = oldFetch; });
  let postedId = "";
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    postedId = body.requestId;
    return new Response(JSON.stringify({
      success: true,
      data: { handoffPromptRequestIds: [postedId] },
      receipt: { status: "handoff" },
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  await sendAgentCommand("sid-handoff-cmd", { type: "prompt", message: "handoff response test", streamingBehavior: "followUp" });
  assert.ok(postedId);
  assert.equal(getPendingPromptSubmissions().filter(r => r.requestId === postedId).length, 0);
});




test("active follow-up tracking is session scoped and clears after admission", async t => {
 const client=await jiti.import("./agent-client.ts"),oldFetch=globalThis.fetch;let release,ready;
 const entered=new Promise(resolve=>{ready=resolve}),gate=new Promise(resolve=>{release=resolve});
 t.after(()=>{globalThis.fetch=oldFetch;release?.()});
 globalThis.fetch=async (_url,opts)=>{const body=JSON.parse(opts.body);if(body.type==="stage_prompt")return Response.json({success:true,requestId:body.requestId,receipt:{status:"staged"}});return Response.json({success:true,receipt:{status:"accepted"}})};
 const pending=sendAgentCommand("session-a",{type:"prompt",message:"fixture",streamingBehavior:"followUp"},{beforeDispatch:async()=>{ready();await gate}});
 await entered;assert.equal(client.isStreamingPromptDispatchingForSession("session-a"),true);assert.equal(client.isStreamingPromptDispatchingForSession("session-b"),false);
 release();await pending;assert.equal(client.isStreamingPromptDispatchingForSession("session-a"),false);
});

test("failed follow-up releases the live admission state without replay", async t => {
 const client=await jiti.import("./agent-client.ts"),oldFetch=globalThis.fetch;let calls=0;
 t.after(()=>{globalThis.fetch=oldFetch});
 globalThis.fetch=async (_url,opts)=>{const body=JSON.parse(opts.body);if(body.type==="stage_prompt")return Response.json({success:true,requestId:body.requestId,receipt:{status:"staged"}});calls++;return Response.json({error:"fixture rejected",code:"prompt_rejected",accepted:false},{status:409})};
 await assert.rejects(sendAgentCommand("session-failure",{type:"prompt",message:"fixture",streamingBehavior:"followUp"}),isPromptRejectedError);
 assert.equal(client.isStreamingPromptDispatchingForSession("session-failure"),false);assert.equal(calls,1);
});

 test("unconfirmed readback is not successful delivery: retain original and never replay", async (t) => {
 const oldFetch=globalThis.fetch;t.after(()=>{globalThis.fetch=oldFetch});let posts=0,reads=0;
 globalThis.fetch=async(url,init)=>{
  if(init?.method==="POST"){posts++;return Response.json({error:"Prompt durability is unconfirmed",code:"prompt_uncertain"},{status:500})}
  reads++;return Response.json({status:"unconfirmed",inFlight:false});
 };
 await assert.rejects(sendAgentCommand("sid-unconfirmed-recovery",{type:"prompt",message:"original must survive",streamingBehavior:"followUp"}),e=>e instanceof AgentCommandError&&e.code==="prompt_uncertain");
 assert.equal(posts,1);assert.equal(reads,1);
 const rows=getPendingPromptSubmissions().filter(r=>r.message==="original must survive");assert.equal(rows.length,1);assert.equal(rows[0].status,"uncertain");
});

test("HTTP success carrying an unconfirmed receipt remains uncertain without another POST", async (t) => {
 const oldFetch=globalThis.fetch;t.after(()=>{globalThis.fetch=oldFetch});let posts=0;
 globalThis.fetch=async(url,init)=>{if(init?.method==="POST"){posts++;return Response.json({success:true,receipt:{status:"unconfirmed"}})}return Response.json({status:"unconfirmed",inFlight:false})};
 await assert.rejects(sendAgentCommand("sid-unconfirmed-200",{type:"prompt",message:"200 is not proof",streamingBehavior:"followUp"}),e=>e instanceof AgentCommandError&&e.code==="prompt_uncertain");
 assert.equal(posts,1);assert.equal(getPendingPromptSubmissions().filter(r=>r.message==="200 is not proof").length,1);
});
