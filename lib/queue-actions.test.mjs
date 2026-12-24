import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Agent } from "@earendil-works/pi-agent-core";
import { createJiti } from "jiti";

const isolatedAgentDir = mkdtempSync(join(tmpdir(), "queue-actions-agent-"));
process.env.PI_CODING_AGENT_DIR = isolatedAgentDir;
test.after(() => rmSync(isolatedAgentDir, { recursive: true, force: true }));
const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const queueActions = await import("./queue-actions.ts");
const { AgentSessionWrapper } = await jiti.import("./rpc-manager.ts");

function createQueuedUserMessage(text, images = []) {
  const content = [{ type: "text", text }];
  for (const img of images) {
    content.push({
      type: "image",
      data: img.data,
      mimeType: img.mimeType,
    });
  }
  return {
    role: "user",
    content,
    timestamp: Date.now(),
  };
}

function createFakeQueueSession({ isStreaming = true, isCompacting = false } = {}) {
  const agent = new Agent({
    streamFn: async () => {
      throw new Error("Model streamFn must not be invoked during queue actions");
    },
  });
  agent.state.isStreaming = isStreaming;

  const session = {
    sessionId: `fake-session-${Math.random().toString(36).slice(2)}`,
    sessionFile: undefined,
    isStreaming,
    isCompacting,
    isBashRunning: false,
    agent,
    _steeringMessages: [],
    _followUpMessages: [],
    emitCount: 0,
    clearQueueCalls: 0,
    _emitQueueUpdate() {
      this.emitCount += 1;
    },
    enqueueSteering(text, images = []) {
      const msg = createQueuedUserMessage(text, images);
      this.agent.steer(msg);
      this._steeringMessages.push(text);
      return msg;
    },
    enqueueFollowUp(text, images = []) {
      const msg = createQueuedUserMessage(text, images);
      this.agent.followUp(msg);
      this._followUpMessages.push(text);
      return msg;
    },
    getSteeringMessages() {
      return [...this._steeringMessages];
    },
    getFollowUpMessages() {
      return [...this._followUpMessages];
    },
    clearQueue() {
      this.clearQueueCalls += 1;
      const steering = [...this._steeringMessages];
      const followUp = [...this._followUpMessages];
      this.agent.clearAllQueues();
      this._steeringMessages.length = 0;
      this._followUpMessages.length = 0;
      return { steering, followUp };
    },
    extensionRunner: {},
    sessionManager: {
      getCwd: () => "/tmp",
    },
    dispose() {},
  };

  return session;
}

test("duplicate text with different images stays isolated across snapshot, getQueuedMessage, promote, recall, and delete", () => {
  const session = createFakeQueueSession({ isStreaming: true });
  const imgA = [{ data: "aW1hZ2UtYQ==", mimeType: "image/png" }];
  const imgB = [
    { data: "aW1hZ2UtYjE=", mimeType: "image/jpeg" },
    { data: "aW1hZ2UtYjI=", mimeType: "image/webp" },
  ];

  session.enqueueFollowUp("same text", imgA);
  session.enqueueFollowUp("same text", imgB);

  const snap1 = queueActions.snapshot(session);
  assert.equal(snap1.version, 2);
  assert.equal(snap1.followUp.length, 2);
  assert.notEqual(snap1.followUp[0].token, snap1.followUp[1].token);
  assert.equal(snap1.followUp[0].text, "same text");
  assert.equal(snap1.followUp[0].imageCount, 1);
  assert.equal(snap1.followUp[1].text, "same text");
  assert.equal(snap1.followUp[1].imageCount, 2);

  const tokenA = snap1.followUp[0].token;
  const tokenB = snap1.followUp[1].token;

  const detailA = queueActions.getQueuedMessage(session, tokenA);
  const detailB = queueActions.getQueuedMessage(session, tokenB);
  assert.deepEqual(detailA.images, imgA);
  assert.deepEqual(detailB.images, imgB);

  // Recall only the second identical-text message; first must remain untouched with its own image
  const recalledB = queueActions.recall(session, tokenB);
  assert.equal(recalledB.version, 2);
  assert.equal(recalledB.token, tokenB);
  assert.equal(recalledB.kind, "followUp");
  assert.equal(recalledB.text, "same text");
  assert.deepEqual(recalledB.images, imgB);
  assert.equal(session.clearQueueCalls, 0);

  const snapAfterRecall = queueActions.snapshot(session);
  assert.equal(snapAfterRecall.followUp.length, 1);
  assert.equal(snapAfterRecall.followUp[0].token, tokenA);
  assert.deepEqual(queueActions.getQueuedMessage(session, tokenA).images, imgA);
});

test("recallAll atomically verifies expectedTokens and preserves all images without clear+requeue", () => {
  const session = createFakeQueueSession({ isStreaming: true });
  const steerImg = [{ data: "c3RlZXItaW1n", mimeType: "image/png" }];
  const followImg = [
    { data: "Zm9sbG93LWltZy0x", mimeType: "image/png" },
    { data: "Zm9sbG93LWltZy0y", mimeType: "image/gif" },
  ];

  session.enqueueSteering("steer with image", steerImg);
  session.enqueueFollowUp("follow plain", []);
  session.enqueueFollowUp("follow with 2 images", followImg);

  const snap = queueActions.snapshot(session);
  const allTokens = [
    ...snap.steering.map((item) => item.token),
    ...snap.followUp.map((item) => item.token),
  ];

  // Mismatched token order or subset must fail closed with zero mutation
  assert.throws(
    () => queueActions.recallAll(session, [allTokens[0], allTokens[1]]),
    /expectedTokens mismatch/,
  );
  assert.throws(
    () => queueActions.recallAll(session, [...allTokens].reverse()),
    /expectedTokens mismatch/,
  );
  assert.equal(session.agent.steeringQueue.messages.length, 1);
  assert.equal(session.agent.followUpQueue.messages.length, 2);
  assert.equal(session.emitCount, 0);

  // Exact token sequence drains all queues atomically and preserves images
  const recalled = queueActions.recallAll(session, allTokens);
  assert.equal(recalled.version, 2);
  assert.equal(recalled.entries.length, 3);
  assert.deepEqual(
    recalled.entries.map((e) => ({ text: e.text, kind: e.kind, token: e.token, images: e.images })),
    [
      { text: "steer with image", kind: "steering", token: allTokens[0], images: steerImg },
      { text: "follow plain", kind: "followUp", token: allTokens[1], images: [] },
      { text: "follow with 2 images", kind: "followUp", token: allTokens[2], images: followImg },
    ],
  );
  assert.equal(session.agent.steeringQueue.messages.length, 0);
  assert.equal(session._steeringMessages.length, 0);
  assert.equal(session.agent.followUpQueue.messages.length, 0);
  assert.equal(session._followUpMessages.length, 0);
  assert.equal(session.emitCount, 1);
  assert.equal(session.clearQueueCalls, 0);
});

test("stale tokens and cross-session tokens are rejected without mutating either session", () => {
  const sessionA = createFakeQueueSession({ isStreaming: true });
  const sessionB = createFakeQueueSession({ isStreaming: true });

  sessionA.enqueueFollowUp("msg A1", [{ data: "YTE=", mimeType: "image/png" }]);
  sessionA.enqueueFollowUp("msg A2");
  sessionB.enqueueFollowUp("msg B1", [{ data: "YjE=", mimeType: "image/png" }]);

  const snapA = queueActions.snapshot(sessionA);
  const snapB = queueActions.snapshot(sessionB);
  const tokenA1 = snapA.followUp[0].token;
  const tokenB1 = snapB.followUp[0].token;

  // Cross-session token usage must fail and leave sessionB untouched
  assert.throws(() => queueActions.getQueuedMessage(sessionB, tokenA1), /Token invalid/);
  assert.throws(() => queueActions.promote(sessionB, tokenA1), /Token invalid/);
  assert.throws(() => queueActions.recall(sessionB, tokenA1), /Token invalid/);
  assert.throws(() => queueActions.deleteQueued(sessionB, tokenA1), /Token invalid/);
  assert.throws(() => queueActions.recallAll(sessionB, [tokenA1]), /expectedTokens mismatch/);
  assert.equal(sessionB.agent.followUpQueue.messages.length, 1);
  assert.equal(sessionB._followUpMessages[0], "msg B1");
  assert.equal(sessionB.emitCount, 0);

  // Delete tokenA1 in sessionA, then verify tokenA1 is now stale
  const delRes = queueActions.deleteQueued(sessionA, tokenA1);
  assert.deepEqual(delRes, { version: 2, success: true });
  assert.equal(sessionA.agent.followUpQueue.messages.length, 1);
  assert.equal(sessionA._followUpMessages[0], "msg A2");

  const emitBeforeStale = sessionA.emitCount;
  assert.throws(() => queueActions.getQueuedMessage(sessionA, tokenA1), /Token invalid/);
  assert.throws(() => queueActions.promote(sessionA, tokenA1), /Token invalid/);
  assert.throws(() => queueActions.recall(sessionA, tokenA1), /Token invalid/);
  assert.throws(() => queueActions.deleteQueued(sessionA, tokenA1), /Token invalid/);
  assert.equal(sessionA.agent.followUpQueue.messages.length, 1);
  assert.equal(sessionA.emitCount, emitBeforeStale);
  assert.ok(tokenB1);
});

test("invalid attachment schema or two-layer queue desync fails closed before any mutation", () => {
  const session = createFakeQueueSession({ isStreaming: true });
  session.enqueueFollowUp("valid msg", [{ data: "dmFsaWQ=", mimeType: "image/png" }]);
  const { followUp } = queueActions.snapshot(session);
  const validToken = followUp[0].token;

  // Corrupt the image schema on a second message
  const badMsg = {
    role: "user",
    content: [
      { type: "text", text: "corrupt image" },
      { type: "image", data: "", mimeType: "text/plain" },
    ],
  };
  session.agent.followUpQueue.messages.push(badMsg);
  session._followUpMessages.push("corrupt image");

  assert.throws(() => queueActions.snapshot(session), /Incompatible message attachment schema/);
  assert.throws(() => queueActions.getQueuedMessage(session, validToken), /Incompatible message attachment schema/);
  assert.throws(() => queueActions.promote(session, validToken), /Incompatible message attachment schema/);
  assert.throws(() => queueActions.recall(session, validToken), /Incompatible message attachment schema/);
  assert.throws(() => queueActions.deleteQueued(session, validToken), /Incompatible message attachment schema/);
  assert.throws(() => queueActions.recallAll(session, [validToken]), /Incompatible message attachment schema/);

  // Ensure nothing was mutated when validation failed
  assert.equal(session.agent.followUpQueue.messages.length, 2);
  assert.equal(session._followUpMessages.length, 2);
  assert.equal(session.agent.steeringQueue.messages.length, 0);
  assert.equal(session.emitCount, 0);

  // Remove corrupt message and test two-layer length desync fail-closed
  session.agent.followUpQueue.messages.pop();
  assert.throws(() => queueActions.recall(session, validToken), /Queue desynchronized/);
  assert.equal(session.agent.followUpQueue.messages.length, 1);
  assert.equal(session.emitCount, 0);
});

test("AgentSessionWrapper queue commands require retained originals and preserve exact request identities", async () => {
  const { runPromptDelivery, getPromptReceipt } = await jiti.import("./prompt-delivery.ts");
  const session = createFakeQueueSession({ isStreaming: true });
  const wrapper = new AgentSessionWrapper(session);
  const img1 = [{ data: "aW1nLTE=", mimeType: "image/png" }];
  const img2 = [{ data: "aW1nLTI=", mimeType: "image/jpeg" }];
  async function enqueue(text, images = []) {
    const id = crypto.randomUUID();
    await runPromptDelivery(session.sessionId, id, { message: text, images, streamingBehavior: "followUp" }, async () => {
      const message = session.enqueueFollowUp(text, images);
      wrapper.promptReceiptMessages.set(message, id);
    });
    return id;
  }
  try {
    const r1 = await enqueue("first follow-up", img1);
    const r2 = await enqueue("second follow-up", img2);
    const r3 = await enqueue("third follow-up");
    const snap = await wrapper.send({ type: "get_queue_actions" });
    assert.equal(snap.version, 2);
    const [t1, t2, t3] = snap.followUp.map(entry => entry.token);
    assert.deepEqual(await wrapper.send({type:"get_queued_message", token:t1}), {
      text:"first follow-up", kind:"followUp", token:t1, images:img1,
    });
    const promoted = await wrapper.send({type:"promote_queued_message", token:t1});
    assert.deepEqual(promoted.queuedMessages, {steering:["first follow-up"],followUp:["second follow-up","third follow-up"]});
    assert.equal(getPromptReceipt(session.sessionId,r1).status,"accepted");
    const recalled = await wrapper.send({type:"recall_queued_message", token:t2});
    assert.equal(recalled.requestId,r2);assert.deepEqual(recalled.images,img2);
    assert.deepEqual(recalled.recalledPromptRequestIds,[r2]);assert.deepEqual(recalled.cancelledPromptRequestIds,[]);
    const deleted = await wrapper.send({type:"delete_queued_message", token:t3});
    assert.equal(deleted.success,true);assert.deepEqual(deleted.cancelledPromptRequestIds,[r3]);
    const all = await wrapper.send({type:"recall_all_queued_messages",tokens:[t1]});
    assert.equal(all.entries[0].requestId,r1);assert.deepEqual(all.entries[0].images,img1);
    assert.deepEqual(all.recalledPromptRequestIds,[r1]);
    const r4 = await enqueue("to be cleared");
    const cleared = await wrapper.send({type:"clear_queue"});
    assert.deepEqual(cleared.followUp,["to be cleared"]);assert.deepEqual(cleared.cancelledPromptRequestIds,[r4]);
  } finally { wrapper.destroy(); }
});

test("idle promote_queued_message starts a draining turn instead of rejecting non-streaming", async () => {
  const { runPromptDelivery, getPromptReceipt } = await jiti.import("./prompt-delivery.ts");
  const session = createFakeQueueSession({ isStreaming: false });
  const customCalls = [];
  session.sendCustomMessage = async (message, options) => { customCalls.push({ message, options }); };
  const wrapper = new AgentSessionWrapper(session);
  const id = crypto.randomUUID();
  let queued;
  try {
    await runPromptDelivery(session.sessionId, id, { message: "idle queued", images: [], streamingBehavior: "followUp" }, async () => {
      queued = session.enqueueFollowUp("idle queued", []);
      wrapper.promptReceiptMessages.set(queued, id);
    });
    const snap = await wrapper.send({ type: "get_queue_actions" });
    const token = snap.followUp[0].token;
    const promoted = await wrapper.send({ type: "promote_queued_message", token });
    assert.deepEqual(promoted.queuedMessages, { steering: ["idle queued"], followUp: [] });
    assert.equal(customCalls.length, 1);
    assert.equal(customCalls[0].message.customType, "pi-web-queued-dispatch");
    assert.equal(customCalls[0].options.triggerTurn, true);
    assert.equal(session.agent.steeringQueue.messages.length, 1);
    assert.equal(session.agent.followUpQueue.messages.length, 0);
    assert.equal(getPromptReceipt(session.sessionId, id).status, "accepted");

    // Promoting an already-steering idle item still starts a turn without duplicating it.
    const again = await wrapper.send({ type: "promote_queued_message", token });
    assert.deepEqual(again.queuedMessages, { steering: ["idle queued"], followUp: [] });
    assert.equal(customCalls.length, 2);
    assert.equal(session.agent.steeringQueue.messages.length, 1);
  } finally { wrapper.destroy(); }
});

test("idle promote_queued_message fails closed while compaction is active and preserves the queue", async () => {
  const session = createFakeQueueSession({ isStreaming: false, isCompacting: true });
  const customCalls = [];
  session.sendCustomMessage = async (message, options) => { customCalls.push({ message, options }); };
  const wrapper = new AgentSessionWrapper(session);
  try {
    session.enqueueFollowUp("keep queued", []);
    const snap = queueActions.snapshot(session);
    await assert.rejects(wrapper.send({ type: "promote_queued_message", token: snap.followUp[0].token }), /currently compacting/);
    assert.equal(customCalls.length, 0);
    assert.deepEqual(session.getFollowUpMessages(), ["keep queued"]);
    assert.deepEqual(session.getSteeringMessages(), []);
  } finally { wrapper.destroy(); }
});

test("queue-actions promote keeps requiring streaming unless allowIdle is explicit", () => {
  const session = createFakeQueueSession({ isStreaming: false });
  session.enqueueFollowUp("idle item", []);
  const token = queueActions.snapshot(session).followUp[0].token;
  assert.throws(() => queueActions.promote(session, token), /session is not streaming/);
  const moved = queueActions.promote(session, token, { allowIdle: true });
  assert.deepEqual(moved.queuedMessages, { steering: ["idle item"], followUp: [] });
});

test("wrapper refuses a queue without durable request identity without removing it", async () => {
  const session = createFakeQueueSession({isStreaming:true});
  const wrapper = new AgentSessionWrapper(session);
  try {
    session.enqueueFollowUp("unowned original", []);
    const snap = await wrapper.send({type:"get_queue_actions"});
    await assert.rejects(wrapper.send({type:"delete_queued_message",token:snap.followUp[0].token}),/Queue request identity is unavailable/);
    assert.deepEqual(session.getFollowUpMessages(),["unowned original"]);
  } finally { wrapper.destroy(); }
});


test("delivered image-only steering retires the SDK text ghost without resending or clearing other images", () => {
  const session = createFakeQueueSession();
  const image = [{ data: "aW1hZ2UtYQ==", mimeType: "image/png" }];
  const delivered = session.enqueueSteering("", image);
  const next = session.enqueueSteering("", image);
  session.agent.steeringQueue.messages.shift();
  assert.throws(() => queueActions.snapshot(session), /steering queue length mismatch/);
  assert.equal(queueActions.reconcileDeliveredImageOnlyMessage(session, delivered), true);
  assert.deepEqual(session._steeringMessages, [""]);
  const snapshot = queueActions.snapshot(session);
  assert.equal(snapshot.steering[0].imageCount, 1);
  assert.equal(queueActions.getQueuedMessage(session, snapshot.steering[0].token).images.length, 1);
  assert.equal(queueActions.reconcileDeliveredImageOnlyMessage(session, next), false);
  assert.equal(queueActions.deleteQueued(session, snapshot.steering[0].token).success, true);
  assert.equal(session.clearQueueCalls, 0);
});

test("image-only follow-up delivery reconciles once and fails closed on unrelated corruption", () => {
  const session = createFakeQueueSession();
  const message = session.enqueueFollowUp("", [{ data: "aW1hZ2U=", mimeType: "image/png" }]);
  session.agent.followUpQueue.messages.shift();
  assert.equal(queueActions.reconcileDeliveredImageOnlyMessage(session, message), true);
  assert.equal(queueActions.reconcileDeliveredImageOnlyMessage(session, message), false);
  assert.equal(queueActions.snapshot(session).followUp.length, 0);
  session._steeringMessages.push("unrelated");
  assert.equal(queueActions.reconcileDeliveredImageOnlyMessage(session, message), false);
  assert.deepEqual(session._steeringMessages, ["unrelated"]);
});

 test("wrapper reconciles image-only delivery before broadcasting the user event", async () => {
 const session = createFakeQueueSession();
 let receive;
 session.subscribe = (handler) => { receive = handler; return () => {}; };
 const wrapper = new AgentSessionWrapper(session);
 wrapper.start();
 try {
  const delivered = session.enqueueSteering("", [{data:"aW1n",mimeType:"image/png"}]);
  session.agent.steeringQueue.messages.shift();
  receive({type:"message_start",message:delivered});
  const state = await wrapper.send({type:"get_queue_actions"});
  assert.equal(state.steering.length, 0);
  assert.equal(session.emitCount, 1);
  assert.equal(session.clearQueueCalls, 0);
 } finally { wrapper.destroy(); }
});


test("wrapper delivers user message and authoritative queue snapshot atomically", async () => {
 const session = createFakeQueueSession(); let receive; const events = [];
 session.subscribe = handler => { receive = handler; return () => {}; };
 const wrapper = new AgentSessionWrapper(session);
 wrapper.onEvent(event => events.push(event)); wrapper.start();
 try {
  session.enqueueSteering("same text", [{data:"aW1n",mimeType:"image/png"}]);
  session.enqueueFollowUp("same text");
  const delivered = createQueuedUserMessage("same text");
  receive({type:"message_end",message:delivered});
  session.agent.steeringQueue.messages.length = 0;
  await new Promise(resolve => queueMicrotask(resolve));
  assert.equal(events.length, 1);
  assert.equal(events[0].message, delivered);
  assert.deepEqual(events[0].queuedMessages, {steering:["same text"],followUp:["same text"],requestIds:{steering:[null],followUp:[null]}});
  // Snapshot is detached, and no text-guess mutation removes duplicate entries.
  session._steeringMessages.length = 0;
  assert.deepEqual(events[0].queuedMessages.steering, ["same text"]);
  assert.equal(session.clearQueueCalls, 0);
 } finally { wrapper.destroy(); }
});

test("reorder preserves exact message/image identity and steering priority", async () => {
 const s = createFakeQueueSession();
 s.enqueueSteering("priority");
 const image = [{data: "aW1n", mimeType: "image/png"}];
 const a = s.enqueueFollowUp("duplicate", image);
 const b = s.enqueueFollowUp("duplicate");
 const snap = queueActions.snapshot(s);
 assert.equal(snap.reorder, true);
 const tokens = [...snap.steering, ...snap.followUp].map(x => x.token);
 assert.throws(() => queueActions.reorderQueued(s, tokens, tokens[1], tokens[0]), /same queue/);
 assert.throws(() => queueActions.reorderQueued(s, tokens.slice(1), tokens[1], tokens[2]), /expectedTokens/);
 assert.equal(s.emitCount, 0);
 const result = queueActions.reorderQueued(s, tokens, tokens[1], tokens[2]);
 assert.equal(result.version, 2);
 assert.deepEqual(s.agent.followUpQueue.messages, [b, a]);
 assert.deepEqual(queueActions.getQueuedMessage(s, tokens[1]).images, image);
 assert.equal(s.emitCount, 1);
 assert.equal(s.clearQueueCalls, 0);
 assert.throws(() => queueActions.reorderQueued(s, tokens, tokens[1], tokens[2]), /expectedTokens/);
 const now = queueActions.snapshot(s);
 const reordered = [...now.steering, ...now.followUp].map(x => x.token);
 queueActions.reorderQueued(s, reordered, reordered[1], reordered[1]);
 assert.equal(s.emitCount, 1);
 const wrapper = new AgentSessionWrapper(s);
 let ack;
 try {
  const w = await wrapper.send({type: "get_queue_actions"});
  const wt = [...w.steering, ...w.followUp].map(x => x.token);
  ack = await wrapper.send({type: "reorder_queued_message", tokens: wt, token: wt[2], targetToken: wt[1]});
 } finally { wrapper.destroy(); }
 assert.equal(ack.version, 2);
 assert.deepEqual(s.agent.followUpQueue.messages, [a, b]);
 const other = createFakeQueueSession(); other.enqueueFollowUp("other");
 assert.throws(() => queueActions.reorderQueued(other, tokens, tokens[1], tokens[2]), /expectedTokens/);
});

test("closing idle owner preserves exact text/images once through recalled receipts", async () => {
 const {runPromptDelivery,getPromptReceipt,getUncommittedPromptSubmissions}=await jiti.import("./prompt-delivery.ts");
 const inner=createFakeQueueSession({isStreaming:false}),w=new AgentSessionWrapper(inner);
 const images=[{data:"eA==",mimeType:"image/png"}]; const ids=[];
 try {
  for(const img of [[],images]) {
   const rid=crypto.randomUUID();ids.push(rid);
   await runPromptDelivery(inner.sessionId,rid,{message:"same text",images:img,streamingBehavior:"followUp"},async()=>{
    const m=inner.enqueueFollowUp("same text",img); w.promptReceiptMessages.set(m,rid);
   });
  }
  await w.preserveOwnedQueueBeforeShutdown(); assert.equal(inner.agent.followUpQueue.messages.length,2);
  w.closing=true; await w.preserveOwnedQueueBeforeShutdown();
  assert.equal(inner.agent.followUpQueue.messages.length,0);
  for(const rid of ids)assert.equal(getPromptReceipt(inner.sessionId,rid).status,"recalled");
  assert.deepEqual(getUncommittedPromptSubmissions(inner.sessionId).map(r=>r.images),[[],images]);
  await w.preserveOwnedQueueBeforeShutdown();
  assert.equal(getUncommittedPromptSubmissions(inner.sessionId).length,2);
 } finally { w.destroy(); }
});
test("shutdown recovery refuses busy, admitting, aborting and missing identity owners", async () => {
 for(const state of ["busy","admitting","aborting","mutating","identity"]) {
  const inner=createFakeQueueSession({isStreaming:false}),w=new AgentSessionWrapper(inner);
  try {
   inner.enqueueFollowUp("not owned");w.closing=true;
   if(state==="busy")inner.isStreaming=true;
   if(state==="admitting")w.pendingNativePrompts.add(Promise.resolve());
   if(state==="aborting")w.abortCleanupPromise=Promise.resolve();
   if(state==="mutating")w.activeMutatingCommands=1;
   if(state==="identity")await assert.rejects(w.preserveOwnedQueueBeforeShutdown(),/identity/);
   else await w.preserveOwnedQueueBeforeShutdown();
   assert.equal(inner.agent.followUpQueue.messages.length,1);
  } finally { w.destroy(); }
 }
});
test("another process terminal receipt prevents withdrawal of stale owner queue",async()=>{
 const {runPromptDelivery,createPromptDeliveryStore}=await jiti.import("./prompt-delivery.ts");
 const inner=createFakeQueueSession({isStreaming:false}),w=new AgentSessionWrapper(inner),rid=crypto.randomUUID();
 try {
  await runPromptDelivery(inner.sessionId,rid,{message:"other owner",images:[],streamingBehavior:"followUp"},async()=>{
   const m=inner.enqueueFollowUp("other owner");w.promptReceiptMessages.set(m,rid);
  });
  const {spawnSync}=await import("node:child_process");
  const child=spawnSync(process.execPath,["--input-type=module","-e", `
   import {createJiti} from "jiti";
   const j=createJiti(process.cwd()+"/child-recovery-check.mjs",{tsconfigPaths:true});
   const {createPromptDeliveryStore}=await j.import("./lib/prompt-delivery.ts");
   await createPromptDeliveryStore(process.env.PI_CODING_AGENT_DIR).commit(process.argv[1],process.argv[2],{handled:true});
  `,inner.sessionId,rid],{cwd:new URL("..",import.meta.url),env:process.env,encoding:"utf8"});
  assert.equal(child.status,0,child.stderr);
  const other=createPromptDeliveryStore(isolatedAgentDir);
  w.closing=true;await assert.rejects(w.preserveOwnedQueueBeforeShutdown(),/not safely mutable/);
  assert.equal(inner.agent.followUpQueue.messages.length,1);
  assert.equal(other.receipt(inner.sessionId,rid).status,"committed");
 }finally{w.destroy()}
});

test("orderly shutdown recalls owned queue before disposal; repeat shutdown is idempotent", async()=>{
 const {runPromptDelivery,getPromptReceipt}=await jiti.import("./prompt-delivery.ts");
 const inner=createFakeQueueSession({isStreaming:false}),w=new AgentSessionWrapper(inner),rid=crypto.randomUUID();
 let disposed=0;inner.dispose=()=>disposed++;
 await runPromptDelivery(inner.sessionId,rid,{message:"exit",images:[],streamingBehavior:"followUp"},async()=>{
  const m=inner.enqueueFollowUp("exit");w.promptReceiptMessages.set(m,rid);
 });
 await w.shutdown();await w.shutdown();
 assert.equal(getPromptReceipt(inner.sessionId,rid).status,"recalled");
 assert.equal(inner.agent.followUpQueue.messages.length,0);assert.equal(disposed,1);
});

test("extension timeout and later completion cannot recall the old queue",async(t)=>{
 const {runPromptDelivery,getPromptReceipt}=await jiti.import("./prompt-delivery.ts");
 const inner=createFakeQueueSession({isStreaming:false}),w=new AgentSessionWrapper(inner),rid=crypto.randomUUID();
 let settle;inner.extensionRunner.emit=()=>new Promise(r=>settle=r);
 await runPromptDelivery(inner.sessionId,rid,{message:"timeout",images:[],streamingBehavior:"followUp"},async()=>{
  const m=inner.enqueueFollowUp("timeout");w.promptReceiptMessages.set(m,rid);
 });
 t.mock.timers.enable({apis:["setTimeout"]});
 const closing=w.shutdown();await new Promise(r=>setImmediate(r));t.mock.timers.tick(6000);await closing;
 assert.equal(getPromptReceipt(inner.sessionId,rid).status,"accepted");
 settle();await new Promise(r=>setImmediate(r));
 assert.equal(getPromptReceipt(inner.sessionId,rid).status,"accepted");
});
test("failed extension shutdown never grants recovery",async()=>{
 const inner=createFakeQueueSession({isStreaming:false}),w=new AgentSessionWrapper(inner);let called=0;
 inner.extensionRunner.emit=async()=>{throw new Error("fixture rejection")};
 w.preserveOwnedQueueBeforeShutdown=async()=>called++;
 await assert.rejects(w.shutdown(),/fixture rejection/);assert.equal(called,0);
});
test("outstanding admission does not block shutdown or get guessed safe",async()=>{
 const inner=createFakeQueueSession({isStreaming:false}),w=new AgentSessionWrapper(inner);
 const release=await w.acquirePromptAdmission();let mutated=0;w.mutatePromptQueue=()=>mutated++;
 try {await w.shutdown();assert.equal(mutated,0)}finally{release()}
});
test("persistence failure is reported without payload and not retried",async()=>{
 const inner=createFakeQueueSession({isStreaming:false}),w=new AgentSessionWrapper(inner);let called=0;
 inner.enqueueFollowUp("fixture");w.mutatePromptQueue=()=>{called++;throw new Error("SECRET_PAYLOAD_FIXTURE")};
 const original=console.error,logs=[];console.error=(...args)=>logs.push(args.join(" "));
 try{await w.shutdown();await w.shutdown()}finally{console.error=original}
 assert.equal(called,1);assert.ok(logs.some(s=>s.includes("remains unconfirmed")));assert.ok(!logs.join("").includes("SECRET_PAYLOAD_FIXTURE"));
 assert.equal(inner.agent.followUpQueue.messages.length,1);
});

test("closing old wrapper refuses every queue mutation and delayed send after binding",async()=>{
 const inner=createFakeQueueSession({isStreaming:false}),w=new AgentSessionWrapper(inner);
 try {
  w.closing=true;
  for(const type of ["prompt","steer","follow_up","clear_queue","recall_queued_message","retain_stopped_prompt","promote_queued_message","extension_ui_input"])
   await assert.rejects(w.send({type,message:"not sent"}),/owner is closing/);
  w.closing=false;let release;w.shouldWaitForExtensions=()=>true;
  w.waitForExtensionsBound=()=>new Promise(r=>release=r);
  const send=w.send({type:"follow_up",message:"delayed"});
  await new Promise(r=>setImmediate(r));assert.equal(w.activeMutatingCommands,1);
  w.closing=true;release();await assert.rejects(send,/owner is closing/);
  assert.equal(w.activeMutatingCommands,0);assert.equal(inner.agent.followUpQueue.messages.length,0);
 }finally{w.destroy()}
});

for(const added of [0,2])test(`ambiguous queued admission (${added} objects) stays unconfirmed with original intact`,async()=>{
 const {runPromptDelivery,getPromptReceipt,getUncommittedPromptSubmissions}=await jiti.import('./prompt-delivery.ts');
 const inner=createFakeQueueSession({isStreaming:true}),w=new AgentSessionWrapper(inner),rid=crypto.randomUUID();w.extensionsBound=true;
 const images=[{type:'image',data:'aGVsbG8=',mimeType:'image/png'}];let prompts=0;
 inner.prompt=async(text,options)=>{prompts++;for(let i=0;i<added;i++)inner.enqueueFollowUp(text,images);options.preflightResult('queued')};
 const command={type:'prompt',requestId:rid,message:'synthetic retained ambiguous',images,streamingBehavior:'followUp'};
 try{
  await assert.rejects(runPromptDelivery(inner.sessionId,rid,command,()=>w.send(command)),e=>e.deliveryUncertain===true);
  assert.equal(getPromptReceipt(inner.sessionId,rid).status,'unconfirmed');
  const row=getUncommittedPromptSubmissions(inner.sessionId)[0];assert.equal(row.message,command.message);assert.deepEqual(row.images,images);
  await runPromptDelivery(inner.sessionId,rid,command,()=>w.send(command));assert.equal(prompts,1);
  assert.equal(inner.agent.followUpQueue.messages.length,added);
 }finally{w.destroy()}
});

test('lock-blocked uncertainty write cannot later become accepted',async()=>{
 const {runPromptDelivery,getPromptReceipt,getUncommittedPromptSubmissions}=await jiti.import('./prompt-delivery.ts');const mutex=await jiti.import('./agent-state-mutex.cjs');
 const inner=createFakeQueueSession({isStreaming:true}),w=new AgentSessionWrapper(inner),rid=crypto.randomUUID();w.extensionsBound=true;let release;
 const {createHash}=await import('node:crypto');const hash=createHash('sha256').update(inner.sessionId).digest('hex');
 inner.prompt=async(text,options)=>{
  const held=mutex.tryAcquireLockSync(join(isolatedAgentDir,'state','prompt-deliveries-v1',hash));assert(held);
  release=()=>mutex.releaseLockSync(held);setTimeout(()=>{release();release=null},30);
  options.preflightResult('queued');
 };
 const command={type:'prompt',requestId:rid,message:'retained lock-race',streamingBehavior:'followUp'};
 try{
  await assert.rejects(runPromptDelivery(inner.sessionId,rid,command,()=>w.send(command)),e=>e.deliveryUncertain===true);
  assert.equal(getPromptReceipt(inner.sessionId,rid).status,'unconfirmed');
  assert.equal(getUncommittedPromptSubmissions(inner.sessionId)[0].message,command.message);
 }finally{if(release)release();w.destroy()}
});


for(const persistent of [false,true])test(`unavailable receipt directory (${persistent?'persistent':'transient'}) never promotes acceptance`,async()=>{
 const {runPromptDelivery,getPromptReceipt,getUncommittedPromptSubmissions}=await jiti.import('./prompt-delivery.ts');
 const fs=(await import('node:fs')).default,{createHash}=await import('node:crypto');
 const inner=createFakeQueueSession({isStreaming:true}),w=new AgentSessionWrapper(inner),rid=crypto.randomUUID();w.extensionsBound=true;
 const target=join(isolatedAgentDir,'state','prompt-deliveries-v1',createHash('sha256').update(inner.sessionId).digest('hex')),saved=target+'-fixture-backup';let sdkCalls=0,displaced=false;
 const restore=()=>{if(displaced){fs.unlinkSync(target);fs.renameSync(saved,target);displaced=false}};
 inner.prompt=async(text,options)=>{
  sdkCalls++;fs.renameSync(target,saved);fs.writeFileSync(target,'synthetic path unavailable');displaced=true;assert(fs.statSync(target).isFile());
  options.preflightResult('queued');if(!persistent)restore();
 };
 const images=[{type:'image',data:'aGVsbG8=',mimeType:'image/png'}],command={type:'prompt',requestId:rid,message:'original fault preserved',images,streamingBehavior:'followUp'};
 try{
  await assert.rejects(runPromptDelivery(inner.sessionId,rid,command,()=>w.send(command)));
  restore();assert.notEqual(getPromptReceipt(inner.sessionId,rid).status,'accepted');
  const row=getUncommittedPromptSubmissions(inner.sessionId)[0];assert.equal(row.message,command.message);assert.deepEqual(row.images,images);
  await runPromptDelivery(inner.sessionId,rid,command,()=>w.send(command));assert.equal(sdkCalls,1,'uncertain same-ID retry never replays');
 }finally{restore();w.destroy()}
});
