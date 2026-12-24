import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { fauxProvider, fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const composerModesExtension = (await jiti.import("../bin/runtime-extensions/composer-modes.ts")).default;
const { AgentSessionWrapper } = await jiti.import("./rpc-manager.ts");

const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
const waitFor = async (fn, label, timeout = 8000) => {
  const end = Date.now() + timeout;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`fixture timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 5));
  }
};

async function createFixture(t) {
  const outputRoot = process.env.AWP_TEST_TMP_ROOT || path.join(process.cwd(), "tmp");
  await mkdir(outputRoot, { recursive: true });
  const dir = await mkdtemp(path.join(outputRoot, "awp-pause-queue-sdk-"));
  const oldAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(async () => {
    if (oldAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = oldAgentDir;
    await rm(dir, { recursive: true, force: true });
  });
  const faux = fauxProvider({ models: [{ id: "fixture" }] });
  const runtime = await ModelRuntime.create({ authPath: path.join(dir, "auth.json"), modelsPath: null, refreshOnCreate: false });
  runtime.registerNativeProvider(faux.provider);
  const settingsManager = SettingsManager.inMemory();
  const loader = new DefaultResourceLoader({
    cwd: process.cwd(),
    agentDir: dir,
    settingsManager,
    extensionFactories: [composerModesExtension],
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
  });
  await loader.reload();
  const { session } = await createAgentSession({
    cwd: process.cwd(),
    agentDir: dir,
    modelRuntime: runtime,
    model: faux.getModel("fixture"),
    tools: [],
    sessionManager: SessionManager.inMemory(process.cwd()),
    settingsManager,
    resourceLoader: loader,
  });
  const wrapper = new AgentSessionWrapper(session, { suppressCompletionNotifications: true });
  wrapper.beginExtensionBinding();
  await wrapper.waitUntilReady();
  wrapper.start();
  t.after(() => wrapper.destroy());
  return { faux, session, wrapper };
}

test("real SDK: idle promote starts a draining run and delivers the queued item once", async t => {
  const { faux, session, wrapper } = await createFixture(t);
  const gate = deferred();
  let calls = 0;
  faux.setResponses([async () => { calls += 1; await gate.promise; return fauxAssistantMessage([fauxText("queued task done")]); }]);
  await session.followUp("idle queued task", undefined, { source: "rpc" });
  assert.equal(session.isStreaming, false);
  assert.equal(session.agent.followUpQueue.messages.length, 1);
  const snap = await wrapper.send({ type: "get_queue_actions" });
  const promoted = await wrapper.send({ type: "promote_queued_message", token: snap.followUp[0].token });
  assert.deepEqual(promoted.queuedMessages, { steering: ["idle queued task"], followUp: [] });
  await waitFor(() => calls === 1, "faux model call");
  assert.equal(session.isStreaming, true, "idle promote must start a real run");
  gate.resolve();
  await waitFor(() => !wrapper.isRunning(), "idle promote run settle");
  const branch = session.sessionManager.getBranch();
  const userTexts = branch.filter((e) => e.type === "message" && e.message.role === "user").map((e) => e.message.content?.[0]?.text);
  assert.equal(userTexts.filter((text) => text === "idle queued task").length, 1);
  assert.equal(branch.some((e) => e.type === "message" && e.message.role === "assistant" && JSON.stringify(e.message.content).includes("queued task done")), true);
  assert.equal(session.agent.steeringQueue.messages.length + session.agent.followUpQueue.messages.length, 0);
});

test("real SDK: busy goal pause waits for the active turn and queued follow-up, then settles paused", async t => {
  const { faux, session, wrapper } = await createFixture(t);
  await wrapper.send({ type: "set_composer_mode", mode: "goal" });
  const firstGate = deferred();
  let calls = 0;
  faux.setResponses([
    async () => { calls += 1; await firstGate.promise; return fauxAssistantMessage([fauxText("current turn done")]); },
    async () => { calls += 1; return fauxAssistantMessage([fauxText("follow-up done")]); },
  ]);
  const promptPromise = wrapper.send({ type: "prompt", message: "goal work in progress" });
  await waitFor(() => calls === 1, "first model call");
  await promptPromise;
  assert.equal(session.isStreaming, true);
  await wrapper.send({ type: "prompt", message: "queued follow-up task", streamingBehavior: "followUp" });
  const snap = await wrapper.send({ type: "get_queue_actions" });
  assert.equal(snap.followUp.length, 1);

  const pauseRes = await wrapper.send({ type: "composer_goal_action", action: "pause", expected: { objective: "goal work in progress" } });
  const ack = JSON.parse(pauseRes.extensionStatuses[0].text);
  assert.equal(ack.pausePending, true);
  assert.equal(ack.paused, undefined);
  assert.equal(ack.goalStatus, "pending");
  assert.equal(session.isStreaming, true, "pause must not abort the active turn");

  firstGate.resolve();
  await waitFor(() => calls === 2 && !wrapper.isRunning(), "follow-up run completion");
  const status = JSON.parse(wrapper.extensionStatuses.get("composer-modes"));
  assert.equal(status.paused, true);
  assert.equal(status.pausePending, undefined);
  assert.equal(status.goalStatus, "paused");
  const branch = session.sessionManager.getBranch();
  const assistantTexts = branch.filter((e) => e.type === "message" && e.message.role === "assistant").map((e) => JSON.stringify(e.message.content));
  assert.equal(assistantTexts.some((text) => text.includes("current turn done")), true);
  assert.equal(assistantTexts.some((text) => text.includes("follow-up done")), true);
});

test("real SDK: resume after an aborted turn starts recovery and completes the queued task", async t => {
  const { faux, session, wrapper } = await createFixture(t);
  await wrapper.send({ type: "set_composer_mode", mode: "goal" });
  let calls = 0;
  faux.setResponses([
    async () => { calls += 1; return fauxAssistantMessage([fauxText("initial goal step")]); },
    async () => { calls += 1; return fauxAssistantMessage([fauxText("resumed work done")]); },
    async () => { calls += 1; return fauxAssistantMessage([fauxText("queued resume task done")]); },
  ]);
  await wrapper.send({ type: "prompt", message: "interrupted goal work" });
  await waitFor(() => !wrapper.isRunning() && calls === 1, "initial goal turn");
  await wrapper.send({ type: "composer_goal_action", action: "pause", expected: { objective: "interrupted goal work" } });
  session.sessionManager.appendMessage({ role: "assistant", content: [], stopReason: "aborted", api: "faux", provider: "faux", model: "fixture", timestamp: Date.now() });
  await session.followUp("queued task after resume", undefined, { source: "rpc" });
  assert.equal(session.isStreaming, false);
  const resumeRes = await wrapper.send({ type: "composer_goal_action", action: "resume", expected: { objective: "interrupted goal work" } });
  const resumed = JSON.parse(resumeRes.extensionStatuses[0].text);
  assert.equal(resumed.paused, undefined);
  await waitFor(() => calls >= 3 && !wrapper.isRunning(), "resume recovery run");
  const branch = session.sessionManager.getBranch();
  const assistantTexts = branch.filter((e) => e.type === "message" && e.message.role === "assistant").map((e) => JSON.stringify(e.message.content));
  assert.equal(assistantTexts.some((text) => text.includes("resumed work done")), true);
  assert.equal(assistantTexts.some((text) => text.includes("queued resume task done")), true);
  assert.equal(session.agent.steeringQueue.messages.length + session.agent.followUpQueue.messages.length, 0);
});
