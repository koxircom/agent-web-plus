import test from 'node:test';
import assert from 'node:assert/strict';
import { splitAssistantDisplayRuns } from './enhancement-chat-bridge.ts';
test('progress before and after tools stays public and in original order without exposing reasoning',()=>{const blocks=[{type:'text',text:'先检查实际入口'},{type:'thinking',thinking:'内部推理'},{type:'toolCall',toolCallId:'a',toolName:'read',input:{}},{type:'text',text:'发现版本不一致，接下来修复'},{type:'toolCall',toolCallId:'b',toolName:'edit',input:{}},{type:'text',text:'修复已验收'}];const m={role:'assistant',content:blocks,usage:{total:1},stopReason:'stop'};const runs=splitAssistantDisplayRuns(m);assert.deepEqual(runs.map(x=>x.kind),['public','process','public','process','public']);assert.deepEqual(runs.flatMap(x=>x.message.content),blocks);assert.equal(runs.slice(0,-1).filter(x=>x.message.usage).length,0);assert.equal(runs.at(-1).message.usage,m.usage);assert(runs.filter(x=>x.kind==='public').every(x=>x.message.content.every(b=>b.type!=='thinking'&&b.type!=='toolCall')));});
test('empty provider errors remain visible without a fabricated success',()=>{const m={role:'assistant',content:[],stopReason:'error',errorMessage:'连接失败'};const runs=splitAssistantDisplayRuns(m);assert.equal(runs[0].kind,'public');assert.equal(runs[0].message.errorMessage,'连接失败');});

test('empty auto-retried provider attempts retain a public status row',()=>{const m={role:'assistant',content:[],stopReason:'error',errorMessage:'临时连接失败',retryAttempt:true};const runs=splitAssistantDisplayRuns(m);assert.equal(runs.length,1);assert.equal(runs[0].kind,'public');assert.equal(runs[0].message.retryAttempt,true);});

test('deferred thinking retains its saved block index after splitting and error after tool stays public',()=>{const m={role:'assistant',content:[{type:'text',text:'实际进展'},{type:'thinking',thinking:'摘要',deferred:true},{type:'toolCall',toolCallId:'t',toolName:'read',input:{}}],stopReason:'error',errorMessage:'服务失败'};const runs=splitAssistantDisplayRuns(m);assert.deepEqual(runs[1].message.displayBlockIndices,[1,2]);assert.equal(runs.at(-1).kind,'public');assert.equal(runs.at(-1).message.errorMessage,'服务失败');assert(!runs[1].message.errorMessage);});

test("unclosed inline thinking on stop promotes a trailing public notice run", () => {
  const m = {
    role: "assistant",
    provider: "workbuddy2api",
    model: "deepseek-v4.1-flash-sg",
    content: [{ type: "text", text: "<thinking>思考\n你截图里的这块面板就是看板本体" }],
    stopReason: "stop",
    usage: { totalTokens: 100 },
  };
  const runs = splitAssistantDisplayRuns(m);
  assert.deepEqual(runs.map((r) => r.kind), ["process", "public"]);
  assert.equal(runs[0].message.noReplyReason, undefined);
  assert.equal(runs[1].message.noReplyReason, "unclosed-thinking");
  assert.equal(runs[1].message.usage, m.usage);
});

test("leaked XML pseudo-tool tag on stop promotes public notice instead of invisible text", () => {
  const m = {
    role: "assistant",
    provider: "workbuddy2api",
    model: "deepseek-v4.1-flash",
    content: [
      { type: "thinking", thinking: " " },
      { type: "text", text: "<thinking>准备执行</thinking>\n\n<parameter name=\"bash\">" },
    ],
    stopReason: "stop",
  };
  const runs = splitAssistantDisplayRuns(m);
  assert.deepEqual(runs.map((r) => r.kind), ["process", "public"]);
  assert.equal(runs[1].message.noReplyReason, "leaked-tool-call");
  assert.deepEqual(runs[1].message.content, []);
});

test("splitAssistantDisplayRuns clears stopReason on non-final chunks so [thinking, text, toolCall] never triggers thinking-only notice", async () => {
  const { getAssistantNoReplyReason } = await import("./message-display.ts");
  const deepseekMultiRun = {
    role: "assistant",
    provider: "workbuddy2api",
    model: "deepseek-v4.1-flash",
    content: [
      { type: "thinking", thinking: "用户要求优化门户登录后的询价单列表页面操作列：" },
      { type: "text", text: "我先定位截图里客户门户询价单列表的实际模板与插件归属。" },
      { type: "toolCall", toolCallId: "tc-1", toolName: "bash", input: { command: "ls" } },
    ],
    stopReason: "toolUse",
  };
  const runs = splitAssistantDisplayRuns(deepseekMultiRun);
  assert.deepEqual(runs.map((r) => r.kind), ["process", "public", "process"]);
  for (const r of runs) {
    assert.equal(getAssistantNoReplyReason(r.message, { isStreaming: false }), null);
  }

  const thinkingThenAnswerStop = {
    role: "assistant",
    provider: "workbuddy2api",
    model: "deepseek-v4.1-flash",
    content: [
      { type: "thinking", thinking: "内部推演过程" },
      { type: "text", text: "已完成修改。" },
    ],
    stopReason: "stop",
  };
  const runs2 = splitAssistantDisplayRuns(thinkingThenAnswerStop);
  assert.deepEqual(runs2.map((r) => r.kind), ["process", "public"]);
  assert.equal(getAssistantNoReplyReason(runs2[0].message, { isStreaming: false }), null);
  assert.equal(getAssistantNoReplyReason(runs2[1].message, { isStreaming: false }), null);
});
