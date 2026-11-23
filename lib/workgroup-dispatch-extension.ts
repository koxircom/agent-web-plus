import type { ExtensionAPI, InlineExtension } from "@earendil-works/pi-coding-agent";
import { configuredWorkgroupHandoffStoreOptions, createWorkgroupHandoffStore } from "./workgroup-handoff-store";
import { createHandoffCoordinator } from "./workgroup-handoff-coordinator";
import { createPiHandoffPorts } from "./workgroup-handoff-adapter";
import { getRpcSession } from "./rpc-manager";

const parameters = {
  type: "object", additionalProperties: false, required: ["action"], properties: {
    action: { type: "string", enum: ["list", "delegate", "status"], description: "查看可分派任务、分派选中任务或查看接力状态。" },
    token: { type: "string", description: "从 list 返回的当前队列令牌。" },
    requestId: { type: "string", description: "从 list 返回的原始请求标识。" },
    title: { type: "string", description: "新建被控会话的简短标题。" },
  },
};

/** Only the actual invoking Pi session can hand off its own queued requests. */
export function createWorkgroupDispatchExtension(options: { agentDir: string }): InlineExtension {
  return {
    name: "pi-web-workgroup-dispatch", hidden: true,
    factory: (pi: ExtensionAPI) => {
      pi.registerTool({
        name: "workgroup_dispatch", label: "工作组任务分派",
        description: "将当前主会话的独立后续任务安全转交给侧栏可见的被控会话。",
        promptSnippet: "查看当前后续队列，并将独立任务分派给可见的工作组会话。",
        promptGuidelines: [
          "仅在用户要求协作且任务适合独立并行时使用。调用 list 后按返回的 token 与 requestId 逐项分派；不要复制或自行重发队列消息。",
          "仅 delivered 代表任务已交给被控会话，不代表任务已完成。needs_review 或处理中表示结果未确认，不得另行重发或重复分派。",
          "完成结果由被控会话通过已有工作组报告机制交回主会话；内部子代理和被控会话不得建立新工作组。",
        ],
        parameters,
        async execute(_id, raw, _signal, _update, ctx) {
          const input = raw as unknown as { action: string; token?: string; requestId?: string; title?: string };
          const sid = ctx.sessionManager.getSessionId();
          const source = getRpcSession(sid);
          if (!source || source.inner.sessionManager !== ctx.sessionManager) throw new Error("无法确认调用会话，拒绝分派。");
          const ports = createPiHandoffPorts(options.agentDir, source);
          const reply = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }], details: {} });
          if (input.action === "list") return reply({ tasks: await ports.list() });
          // The store is created lazily so loading this extension does not
          // write state for unrelated sessions.
          const store = createWorkgroupHandoffStore(configuredWorkgroupHandoffStoreOptions(options.agentDir));
          if (input.action === "status") {
            await ports.list(); // Recheck current session and workgroup authority.
            return reply({ handoffs: store.listHandoffs().filter(row => row.sourceSessionId === sid).map(row => ({
              operationId: row.operationId, sourceRequestId: row.sourceRequestId,
              targetSessionId: row.targetSessionId, state: row.state, reviewFrom: row.reviewFrom,
            })) });
          }
          if (input.action !== "delegate" || !input.token || !input.requestId || !input.title) throw new Error("请先选择队列任务并提供标题。");
          const record = await createHandoffCoordinator(store, ports).delegate({ sourceSessionId: sid,
            sourceRequestId: input.requestId, token: input.token, title: input.title });
          return reply({ operationId: record.operationId, targetSessionId: record.targetSessionId, state: record.state,
            message: record.state === "delivered" ? "任务已交给被控会话；请等待其完成报告。" : "接力尚未确认，请核对状态，切勿重复发送。" });
        },
      });
    },
  };
}
