import test from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { AgentSessionWrapper } = await jiti.import('./rpc-manager.ts');
const composerModesExtension = (await jiti.import(process.env.PI_GOAL_TEST_EXTENSION || '../bin/runtime-extensions/composer-modes.ts')).default;

function createSessionFixture(t, options = {}) {
  const registeredCommands = new Map();
  const eventHandlers = new Map();
  const sessionEntries = [];
  let activeTools = ["read", "write", "bash", "edit", "grep", "find", "ls"];
  let isIdleVal = typeof options.idle === "boolean" ? options.idle : true;
  let aborted = false;
  let pendingMessages = false;
  const sentMessages = [];

  const mockPi = {
    sendMessage(message, sendOptions) {
      sentMessages.push({ message, options: sendOptions });
    },
    registerCommand(name, def) {
      registeredCommands.set(name, def);
    },
    on(event, handler) {
      if (!eventHandlers.has(event)) eventHandlers.set(event, []);
      eventHandlers.get(event).push(handler);
    },
    appendEntry(type, data) {
      sessionEntries.push({ type: "custom", customType: type, data });
    },
    getActiveTools() {
      return [...activeTools];
    },
    setActiveTools(tools) {
      activeTools = [...tools];
    },
    async emit(event, arg1, arg2) {
      const list = eventHandlers.get(event) || [];
      const results = [];
      for (const fn of list) {
        results.push(await fn(arg1, arg2));
      }
      return results;
    },
  };

  // 执行真实 extension 工厂注入
  composerModesExtension(mockPi);

  const inner = {
    sessionId: 'real-ext-goal-session',
    isStreaming: false,
    isCompacting: false,
    isBashRunning: false,
    abortBash() {},
    getActiveToolNames: () => [...activeTools],
    setActiveToolsByName: (tools) => { activeTools = [...tools]; },
    sessionManager: {
      getBranch: () => sessionEntries,
      getEntries: () => sessionEntries,
    },
    extensionRunner: {
      getRegisteredCommands: () => Array.from(registeredCommands.entries()).map(([name]) => ({ invocationName: name })),
      getCommand: (name) => registeredCommands.get(name),
      createCommandContext: () => ({
        isIdle: () => isIdleVal,
        hasPendingMessages: () => pendingMessages,
        abort: () => { aborted = true; },
        ui: {
          setStatus: (key, text) => {
            wrapper.extensionStatuses.set(key, text);
          },
          notify: () => {},
        },
        sessionManager: inner.sessionManager,
      }),
      emit: async () => {},
    },
    dispose() {},
    prompt: () => { throw new Error('direct goal control must not enter model prompt'); },
    getContextUsage: () => { throw new Error('must not read full context'); },
  };

  const wrapper = new AgentSessionWrapper(inner);
  wrapper.extensionsBound = true;

  t.after(() => wrapper.shutdown());

  return {
    wrapper,
    inner,
    mockPi,
    sentMessages,
    sessionEntries,
    setIdle: (v) => { isIdleVal = v; },
    setPendingMessages: (v) => { pendingMessages = v; },
    isAborted: () => aborted,
    resetAborted: () => { aborted = false; },
  };
}

test('real extension + wrapper: set goal mode, idle status is idle with timer zero', async t => {
  const h = createSessionFixture(t, { idle: true });

  // 1. 切换至 goal 模式
  await h.wrapper.send({ type: 'set_composer_mode', mode: 'goal' });
  const rawStatus = h.wrapper.extensionStatuses.get('composer-modes');
  assert.equal(JSON.parse(rawStatus).mode, 'goal');

  // 2. 注入目标文本（模拟用户首条非 slash 输入）
  const ctx = h.inner.extensionRunner.createCommandContext();
  await h.mockPi.emit('input', { text: '全链路验收自动化', source: 'user' }, ctx);

  const statusAfterInput = JSON.parse(h.wrapper.extensionStatuses.get('composer-modes'));
  assert.equal(statusAfterInput.goal, '全链路验收自动化');
  assert.equal(statusAfterInput.goalStatus, 'idle');
  assert.equal(statusAfterInput.goalElapsedMs, 0);
  assert.equal(statusAfterInput.goalActiveSinceMs, undefined, 'idle 状态下捕获目标不启动计时');
});

test('real extension + wrapper: pause during busy Pi run waits for active turn and queue to settle without aborting', async t => {
  const h = createSessionFixture(t, { idle: true });
  const ctx = h.inner.extensionRunner.createCommandContext();

  await h.wrapper.send({ type: 'set_composer_mode', mode: 'goal' });
  await h.mockPi.emit('input', { text: '实施重构', source: 'user' }, ctx);

  // 模拟进入运行状态（busy 模型 + 运行 bash）
  h.setIdle(false);
  h.inner.isStreaming = true;
  h.inner.isBashRunning = true;
  await h.mockPi.emit('agent_start', null, ctx);

  const activeStatus = JSON.parse(h.wrapper.extensionStatuses.get('composer-modes'));
  assert.equal(activeStatus.goalStatus, 'active');
  assert.equal(typeof activeStatus.goalActiveSinceMs, 'number');

  await new Promise(r => setTimeout(r, 20));

  // 通过 wrapper 的 composer_goal_action 发送 pause（busy 状态无锁直通）
  const pauseRes = await h.wrapper.send({
    type: 'composer_goal_action',
    action: 'pause',
    expected: { objective: '实施重构' },
  });

  const parsedAck = JSON.parse(pauseRes.extensionStatuses[0].text);
  assert.equal(parsedAck.paused, undefined, '暂停等待期间尚未进入 paused 状态');
  assert.equal(parsedAck.pausePending, true, '运行中暂停保持 pausePending，等待当前任务完成');
  assert.equal(parsedAck.goalStatus, 'pending');
  assert.equal(typeof parsedAck.goalActiveSinceMs, 'number', '任务仍在运行，计时器保持计时');
  assert.equal(h.isAborted(), false, '暂停不得调用 ctx.abort() 中断当前 Pi 轮');

  // 等待暂停期间仍注入当前目标上下文，但阻断一切自动续跑
  const pendingContext = await h.mockPi.emit('before_agent_start', {}, ctx);
  assert.equal(pendingContext[0]?.message?.customType, 'composer-goal-context');
  const boundary = { outcome: 'completed', context: { canContinue: false, llmMessages: [{ role: 'assistant' }], pendingMessages: [] } };
  const continuation = (await h.mockPi.emit('agent_before_settle', boundary, ctx))[0];
  assert.equal(continuation, undefined, 'pausePending 状态下严禁任何 goal 自动续跑');

  // 当前回合完成后 settle，才真正转为 paused 并冻结计时
  h.setIdle(true);
  h.inner.isStreaming = false;
  h.inner.isBashRunning = false;
  await h.mockPi.emit('agent_settled', { aborted: false }, ctx);
  const settled = JSON.parse(h.wrapper.extensionStatuses.get('composer-modes'));
  assert.equal(settled.paused, true);
  assert.equal(settled.pausePending, undefined);
  assert.equal(settled.goalStatus, 'paused');
  assert.equal(settled.goalActiveSinceMs, undefined, '暂停生效后冻结计时器');
  assert.ok(settled.goalElapsedMs >= 15);
  const pausedContext = await h.mockPi.emit('before_agent_start', {}, ctx);
  assert.equal(pausedContext[0], undefined, '完全 paused 后不再注入目标上下文');
});

test('real extension: idle pause with pending queue drains queue before settling paused', async t => {
  const h = createSessionFixture(t, { idle: true });
  const ctx = h.inner.extensionRunner.createCommandContext();
  await h.wrapper.send({ type: 'set_composer_mode', mode: 'goal' });
  await h.mockPi.emit('input', { text: '暂停前收尾队列', source: 'user' }, ctx);
  h.setIdle(true);
  h.setPendingMessages(true);

  const res = await h.wrapper.send({ type: 'composer_goal_action', action: 'pause', expected: { objective: '暂停前收尾队列' } });
  const ack = JSON.parse(res.extensionStatuses[0].text);
  assert.equal(ack.paused, undefined);
  assert.equal(ack.pausePending, true);
  assert.equal(ack.goalStatus, 'pending');
  assert.equal(h.sentMessages.length, 1, '队列仍有任务时应触发一次队列收尾运行');
  assert.equal(h.sentMessages[0].message.customType, 'composer-goal-pause-drain');
  assert.equal(h.sentMessages[0].options.triggerTurn, true);
  assert.equal(h.isAborted(), false);

  await h.mockPi.emit('agent_settled', { aborted: false }, ctx);
  const settled = JSON.parse(h.wrapper.extensionStatuses.get('composer-modes'));
  assert.equal(settled.paused, true);
  assert.equal(settled.pausePending, undefined);

  // Resuming with a residual queue starts exactly one continuation turn.
  const resumed = await h.wrapper.send({ type: 'composer_goal_action', action: 'resume', expected: { objective: '暂停前收尾队列' } });
  const state = JSON.parse(resumed.extensionStatuses[0].text);
  assert.equal(state.paused, undefined);
  assert.equal(state.pausePending, undefined);
  assert.equal(h.sentMessages.length, 2, '恢复目标时应继续执行保留的队列任务');
  assert.equal(h.sentMessages[1].message.customType, 'composer-goal-resume-continuation');
  assert.equal(h.sentMessages[1].options.triggerTurn, true);
  assert.match(h.sentMessages[1].message.content, /队列/);
});

test('real extension: busy pause is idempotent and resume cancels pending without starting a prompt', async t => {
  const h = createSessionFixture(t, { idle: true });
  const ctx = h.inner.extensionRunner.createCommandContext();
  await h.wrapper.send({ type: 'set_composer_mode', mode: 'goal' });
  await h.mockPi.emit('input', { text: '取消待暂停', source: 'user' }, ctx);
  h.setIdle(false);
  h.inner.isStreaming = true;
  await h.mockPi.emit('agent_start', null, ctx);
  await new Promise(r => setTimeout(r, 15));

  const pause1 = JSON.parse((await h.wrapper.send({ type: 'composer_goal_action', action: 'pause', expected: { objective: '取消待暂停' } })).extensionStatuses[0].text);
  assert.equal(pause1.paused, undefined);
  assert.equal(pause1.pausePending, true);
  assert.equal(pause1.goalStatus, 'pending');
  const pause2 = JSON.parse((await h.wrapper.send({ type: 'composer_goal_action', action: 'pause', expected: { objective: '取消待暂停' } })).extensionStatuses[0].text);
  assert.equal(pause2.paused, undefined);
  assert.equal(pause2.pausePending, true);
  assert.equal(pause2.goalStatus, 'pending');
  assert.equal(h.sentMessages.length, 0);
  assert.equal(h.isAborted(), false);

  const resumed = JSON.parse((await h.wrapper.send({ type: 'composer_goal_action', action: 'resume', expected: { objective: '取消待暂停' } })).extensionStatuses[0].text);
  assert.equal(resumed.paused, undefined);
  assert.equal(resumed.pausePending, undefined);
  assert.equal(resumed.goalStatus, 'active');
  assert.equal(typeof resumed.goalActiveSinceMs, 'number');
  assert.equal(h.sentMessages.length, 0, '运行中恢复只解除暂停栅栏，不自动发送 prompt');
  assert.equal(h.isAborted(), false);
});

test('real extension: resume continues legacy interrupted turn and pending queue together', async t => {
  const h = createSessionFixture(t, { idle: true });
  const ctx = h.inner.extensionRunner.createCommandContext();
  await h.wrapper.send({ type: 'set_composer_mode', mode: 'goal' });
  await h.mockPi.emit('input', { text: '恢复中断任务', source: 'user' }, ctx);
  h.setIdle(true);
  await h.wrapper.send({ type: 'composer_goal_action', action: 'pause', expected: { objective: '恢复中断任务' } });
  // Legacy pause aborted the turn: transcript ends with an aborted assistant message.
  h.sessionEntries.push({ type: 'message', id: 'aborted-assistant', message: { role: 'assistant', content: [], stopReason: 'aborted' } });
  h.setPendingMessages(true);

  const resumed = await h.wrapper.send({ type: 'composer_goal_action', action: 'resume', expected: { objective: '恢复中断任务' } });
  const state = JSON.parse(resumed.extensionStatuses[0].text);
  assert.equal(state.paused, undefined);
  assert.equal(state.pausePending, undefined);
  assert.equal(state.goalStatus, 'idle');
  assert.equal(h.sentMessages.length, 1, '恢复时应对未完成回合与队列发起一次续做');
  assert.equal(h.sentMessages[0].message.customType, 'composer-goal-resume-continuation');
  assert.equal(h.sentMessages[0].options.triggerTurn, true);
  assert.match(h.sentMessages[0].message.content, /未完成/);
  assert.match(h.sentMessages[0].message.content, /队列/);
});

test('real extension: resume without pending queue or interrupted turn stays idle for user input', async t => {
  const h = createSessionFixture(t, { idle: true });
  const ctx = h.inner.extensionRunner.createCommandContext();
  await h.wrapper.send({ type: 'set_composer_mode', mode: 'goal' });
  await h.mockPi.emit('input', { text: '正常暂停', source: 'user' }, ctx);
  h.setIdle(true);
  await h.wrapper.send({ type: 'composer_goal_action', action: 'pause', expected: { objective: '正常暂停' } });
  await h.wrapper.send({ type: 'composer_goal_action', action: 'resume', expected: { objective: '正常暂停' } });
  assert.equal(h.sentMessages.length, 0);
});

test('real extension + wrapper: agent_settled transitions run to idle, freezeTimer, and sets goalStatus idle', async t => {
  const h = createSessionFixture(t, { idle: true });
  const ctx = h.inner.extensionRunner.createCommandContext();

  await h.wrapper.send({ type: 'set_composer_mode', mode: 'goal' });
  await h.mockPi.emit('input', { text: '验证流程', source: 'user' }, ctx);

  // 启动并模拟工具调用完成
  h.setIdle(false);
  await h.mockPi.emit('agent_start', null, ctx);
  await h.mockPi.emit('turn_end', { toolResults: [{ success: true }] });
  await new Promise(r => setTimeout(r, 20));

  // 结束本轮 run（回到 idle 触发 agent_settled）
  h.setIdle(true);
  await h.mockPi.emit('agent_settled', null, ctx);

  const settledStatus = JSON.parse(h.wrapper.extensionStatuses.get('composer-modes'));
  assert.equal(settledStatus.goalStatus, 'idle', 'settled 后 goalStatus 必须是 idle');
  assert.equal(settledStatus.paused, undefined);
  assert.equal(settledStatus.goalActiveSinceMs, undefined, '计时器必须冻结');
  assert.ok(settledStatus.goalElapsedMs >= 15);
});

test('real extension + wrapper: restore idle does not accumulate offline wall-clock delta', async t => {
  const h = createSessionFixture(t, { idle: true });
  const ctx = h.inner.extensionRunner.createCommandContext();

  // 模拟从历史恢复，包含 50 秒前的活跃时间戳
  const offlineSince = Date.now() - 50000;
  const branchData = [
    {
      type: "custom",
      customType: "composer-modes",
      data: {
        version: 1,
        mode: "goal",
        goal: "长效持续目标",
        goalElapsedMs: 8000,
        goalActiveSinceMs: offlineSince,
      },
    },
  ];
  h.inner.sessionManager.getBranch = () => branchData;

  await h.mockPi.emit('session_start', null, ctx);
  const restored = JSON.parse(h.wrapper.extensionStatuses.get('composer-modes'));
  assert.equal(restored.goalElapsedMs, 8000, '恢复处于 idle 时绝对不能累加离线 50000ms');
  assert.equal(restored.goalActiveSinceMs, undefined);
  assert.equal(restored.goalStatus, 'idle');
});

test('real extension: restore keeps running pending state and normalizes idle pending to paused', async t => {
  const h = createSessionFixture(t, { idle: false });
  const ctx = h.inner.extensionRunner.createCommandContext();
  h.inner.sessionManager.getBranch = () => [{
    type: 'custom',
    customType: 'composer-modes',
    data: {
      version: 1,
      mode: 'goal',
      goal: '重载暂停',
      paused: true,
      pausePending: true,
      goalElapsedMs: 1200,
      goalActiveSinceMs: Date.now() - 500,
    },
  }];

  await h.mockPi.emit('session_start', null, ctx);
  const running = JSON.parse(h.wrapper.extensionStatuses.get('composer-modes'));
  assert.equal(running.paused, undefined, '等待暂停期间不提前标记为完全 paused');
  assert.equal(running.pausePending, true);
  assert.equal(running.goalStatus, 'pending');
  assert.equal(typeof running.goalActiveSinceMs, 'number', '运行中重载后暂停等待期仍保持计时');
  assert.equal(h.sentMessages.length, 0);

  h.setIdle(true);
  await h.mockPi.emit('session_start', null, ctx);
  const idle = JSON.parse(h.wrapper.extensionStatuses.get('composer-modes'));
  assert.equal(idle.paused, true);
  assert.equal(idle.pausePending, undefined, '空闲重载时 pending 归一为完全 paused');
  assert.equal(idle.goalStatus, 'paused');
  assert.equal(idle.goalActiveSinceMs, undefined);
  assert.equal(h.sentMessages.length, 0, '重载空闲暂停不得自动触发任务');
});

test('real extension: plan mode tool guard remains strict and disallows write tools', async t => {
  const h = createSessionFixture(t, { idle: true });

  await h.wrapper.send({ type: 'set_composer_mode', mode: 'plan' });

  // 验证 plan mode guard
  const blockedBash = (await h.mockPi.emit('tool_call', { toolName: 'bash' }))[0];
  assert.equal(blockedBash.block, true);
  assert.match(blockedBash.reason, /计划模式限制/);

  const blockedWrite = (await h.mockPi.emit('tool_call', { toolName: 'write' }))[0];
  assert.equal(blockedWrite.block, true);

  const allowedRead = (await h.mockPi.emit('tool_call', { toolName: 'read' }))[0];
  assert.equal(allowedRead, undefined, 'read 允许执行');
});

test('plan restore without a saved tool snapshot does not enable undeclared tools', async t => {
  const h = createSessionFixture(t);
  h.inner.setActiveToolsByName(['read', 'grep']);
  h.inner.sessionManager.getBranch = () => [{ type: 'custom', customType: 'composer-modes', data: { version: 1, mode: 'plan' } }];
  const ctx = h.inner.extensionRunner.createCommandContext();
  await h.mockPi.emit('session_start', {}, ctx);
  await h.wrapper.send({ type: 'set_composer_mode', mode: 'normal' });
  assert.deepEqual(h.inner.getActiveToolNames(), ['read', 'grep']);
});

test('real extension + wrapper: goal delete clears objective, resets timer, and restores normal mode', async t => {
  const h = createSessionFixture(t, { idle: true });
  const ctx = h.inner.extensionRunner.createCommandContext();

  await h.wrapper.send({ type: 'set_composer_mode', mode: 'goal' });
  await h.mockPi.emit('input', { text: '完成录像修复', source: 'user' }, ctx);

  // 模拟已完成进入 idle 状态
  h.setIdle(true);
  await h.mockPi.emit('agent_settled', null, ctx);

  const beforeDelete = JSON.parse(h.wrapper.extensionStatuses.get('composer-modes'));
  assert.equal(beforeDelete.mode, 'goal');
  assert.equal(beforeDelete.goal, '完成录像修复');

  // 发送 delete 操作删除目标
  await h.wrapper.send({
    type: 'composer_goal_action',
    action: 'delete',
    expected: { objective: '完成录像修复' },
  });

  const afterDelete = JSON.parse(h.wrapper.extensionStatuses.get('composer-modes'));
  assert.equal(afterDelete.mode, 'normal');
  assert.equal(afterDelete.goal, undefined);
  assert.equal(afterDelete.goalStatus, undefined);
  assert.equal(afterDelete.goalElapsedMs, undefined);
  assert.equal((await h.mockPi.emit('before_agent_start', {}, ctx))[0], undefined, 'cleared goal is no longer injected');
  await h.mockPi.emit('session_start', {}, ctx);
  const restored = JSON.parse(h.wrapper.extensionStatuses.get('composer-modes'));
  assert.equal(restored.mode, 'normal');
  assert.equal(restored.goal, undefined, 'session restore keeps the persisted clear');
});


test('goal clear rejects an extension which returns without clearing', async t => {
  const h = createSessionFixture(t);
  await h.wrapper.send({ type: 'set_composer_mode', mode: 'goal' });
  await h.mockPi.emit('input', { text: '保留目标', source: 'user' }, h.inner.extensionRunner.createCommandContext());
  const lookup = h.inner.extensionRunner.getCommand;
  h.inner.extensionRunner.getCommand = name => name === 'composer-goal' ? { handler: async () => {} } : lookup(name);
  await assert.rejects(h.wrapper.send({ type: 'composer_goal_action', action: 'delete', expected: { objective: '保留目标' } }), /未由扩展状态确认/);
  assert.equal(JSON.parse(h.wrapper.extensionStatuses.get('composer-modes')).goal, '保留目标');
});

test('goal clear cancels a pending mode and stops the active goal turn', async t => {
  const h = createSessionFixture(t);
  const ctx = h.inner.extensionRunner.createCommandContext();
  await h.wrapper.send({ type: 'set_composer_mode', mode: 'goal' });
  await h.mockPi.emit('input', { text: '待清目标', source: 'user' }, ctx);
  await assert.rejects(h.wrapper.send({ type: 'composer_goal_action', action: 'delete', expected: { objective: '其他目标' } }), /目标状态已改变/);
  h.setIdle(false);
  await h.wrapper.send({ type: 'set_composer_mode', mode: 'plan' });
  // The displayed next-turn mode must not hide the still-active goal.
  const pending = JSON.parse(h.wrapper.extensionStatuses.get('composer-modes'));
  assert.equal(pending.mode, 'plan'); assert.equal(pending.activeMode, 'goal');
  await h.wrapper.send({ type: 'composer_goal_action', action: 'clear', expected: { objective: '待清目标' } });
  const after = JSON.parse(h.wrapper.extensionStatuses.get('composer-modes'));
  assert.equal(after.mode, 'normal'); assert.equal(after.goal, undefined); assert.equal(after.pendingMode, undefined);
  assert.equal(h.isAborted(), true, 'the installed Pi goal-delete contract stops the active turn');
});

test('direct goal delete rejects extra arguments and leaves the objective intact', async t => {
  const h = createSessionFixture(t);
  const ctx = h.inner.extensionRunner.createCommandContext();
  await h.wrapper.send({ type: 'set_composer_mode', mode: 'goal' });
  await h.mockPi.emit('input', { text: '必须保留', source: 'user' }, ctx);
  await h.inner.extensionRunner.getCommand('composer-goal').handler('delete extra', ctx);
  const state = JSON.parse(h.wrapper.extensionStatuses.get('composer-modes'));
  assert.equal(state.goal, '必须保留');
  assert.equal(state.mode, 'goal');
});


test('pause/resume confirm the active goal while next-turn plan selection is pending', async t => {
  const h = createSessionFixture(t);
  const ctx = h.inner.extensionRunner.createCommandContext();
  await h.wrapper.send({ type: 'set_composer_mode', mode: 'goal' });
  await h.mockPi.emit('input', { text: '活动目标', source: 'user' }, ctx);
  h.setIdle(false);
  await h.wrapper.send({ type: 'set_composer_mode', mode: 'plan' });
  for (const action of ['pause', 'resume']) {
    const result = await h.wrapper.send({ type: 'composer_goal_action', action, expected: { objective: '活动目标' } });
    const state = JSON.parse(result.extensionStatuses[0].text);
    assert.equal(state.activeMode, 'goal'); assert.equal(state.mode, 'plan');
    assert.equal(state.pausePending === true, action === 'pause');
    assert.equal(state.paused === true, false);
  }
});
