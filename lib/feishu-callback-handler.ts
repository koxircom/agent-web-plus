import { NextResponse } from "next/server";
import { buildAskAnswerInputs } from "@/lib/ask-user";
import {
  buildFeishuInteractiveCard,
  consumeFeishuActionToken,
  decryptFeishuEncryptedPayload,
  hasFeishuCallbackEncryptKeyConfigured,
  hasFeishuCallbackTokenConfigured,
  recordFeishuCallbackDelivery,
  verifyFeishuCallbackToken,
  verifyFeishuLarkSignature,
  type FeishuActionTokenPayload,
} from "@/lib/feishu-webhook-notifier";
import { isAcpSessionId } from "@/lib/execution-engines/acp-session-id";
import { getRpcSession } from "@/lib/rpc-manager";
import { getSwarmOrchestrator } from "@/lib/swarm-orchestrator";
import type { ExtensionUiRequest } from "@/lib/types";

const NO_STORE = { "Cache-Control": "private, no-store" };
const MAX_CALLBACK_BODY_BYTES = 64 * 1024;

export interface FeishuCallbackDeps {
  agentDir?: string;
  resolveSwarmDecision?: (swarmId: string, workerName: string, answer: string) => Promise<unknown>;
  sendCodexDecision?: (
    sessionId: string,
    requestId: string,
    value: string,
    cancelled?: boolean,
  ) => Promise<unknown>;
  sendAskUserReply?: (
    sessionId: string,
    requestId: string,
    value: string,
    cancelled?: boolean,
  ) => Promise<unknown>;
}

function extractCallbackToken(body: Record<string, unknown>): string | undefined {
  if (typeof body.token === "string") return body.token;
  const header = body.header && typeof body.header === "object" && !Array.isArray(body.header)
    ? (body.header as Record<string, unknown>)
    : undefined;
  if (header && typeof header.token === "string") return header.token;
  return undefined;
}

function extractActionValue(body: Record<string, unknown>): Record<string, unknown> | null {
  const directAction = body.action && typeof body.action === "object" && !Array.isArray(body.action)
    ? (body.action as Record<string, unknown>)
    : undefined;
  if (directAction?.value && typeof directAction.value === "object" && !Array.isArray(directAction.value)) {
    return directAction.value as Record<string, unknown>;
  }
  const event = body.event && typeof body.event === "object" && !Array.isArray(body.event)
    ? (body.event as Record<string, unknown>)
    : undefined;
  const eventAction = event?.action && typeof event.action === "object" && !Array.isArray(event.action)
    ? (event.action as Record<string, unknown>)
    : undefined;
  if (eventAction?.value && typeof eventAction.value === "object" && !Array.isArray(eventAction.value)) {
    return eventAction.value as Record<string, unknown>;
  }
  return null;
}

function describeActionDecision(payload: FeishuActionTokenPayload): { title: string; summary: string } {
  if (payload.kind === "swarm_decision") {
    return {
      title: `Swarm Worker(${payload.workerName}) 已完成拍板`,
      summary: `已确认处理结果：**${payload.answer}**`,
    };
  }
  if (payload.kind === "codex_decision") {
    return {
      title: "Codex 请求已在飞书侧处理",
      summary: payload.cancelled ? "已通过飞书卡片取消当前操作。" : `已通过飞书卡片提交：**${payload.value}**`,
    };
  }
  if (payload.kind === "ask_user_reply" && isAcpSessionId(payload.sessionId)) {
    return {
      title: "Antigravity 请求已在飞书侧处理",
      summary: payload.cancelled ? "已通过飞书卡片取消当前操作。" : `已通过飞书卡片提交：**${payload.value}**`,
    };
  }
  return {
    title: "Pi Agent 询问已通过飞书回复",
    summary: `已选择：**${payload.value}**`,
  };
}

export async function handleFeishuCallbackRequest(
  req: Request,
  deps: FeishuCallbackDeps = {},
): Promise<NextResponse> {
  const contentLengthHeader = req.headers.get("content-length");
  if (contentLengthHeader) {
    const len = Number(contentLengthHeader);
    if (Number.isFinite(len) && len > MAX_CALLBACK_BODY_BYTES) {
      return NextResponse.json({ error: "请求体过大" }, { status: 413, headers: NO_STORE });
    }
  }

  let rawText: string;
  try {
    rawText = await req.text();
  } catch {
    return NextResponse.json({ error: "读取请求体失败" }, { status: 400, headers: NO_STORE });
  }
  if (Buffer.byteLength(rawText, "utf8") > MAX_CALLBACK_BODY_BYTES) {
    return NextResponse.json({ error: "请求体过大" }, { status: 413, headers: NO_STORE });
  }

  if (!hasFeishuCallbackTokenConfigured(deps.agentDir)) {
    return NextResponse.json(
      { error: "未配置飞书回调校验 Token，回调端点已关闭（fail-closed）" },
      { status: 503, headers: NO_STORE },
    );
  }

  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return NextResponse.json({ error: "请求体必须为 JSON 对象" }, { status: 400, headers: NO_STORE });
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "请求体不是有效的 JSON" }, { status: 400, headers: NO_STORE });
  }

  const sigHeader = req.headers.get("x-lark-signature");
  const isEncryptedPayload = typeof body.encrypt === "string";
  const encryptKeyConfigured = hasFeishuCallbackEncryptKeyConfigured(deps.agentDir);
  if (isEncryptedPayload && !encryptKeyConfigured) {
    return NextResponse.json(
      { error: "收到加密飞书回调，但尚未配置 Encrypt Key" },
      { status: 503, headers: NO_STORE },
    );
  }
  if (encryptKeyConfigured && !isEncryptedPayload) {
    return NextResponse.json(
      { error: "已配置 Encrypt Key，拒绝未加密的飞书回调" },
      { status: 403, headers: NO_STORE },
    );
  }
  if (sigHeader !== null || encryptKeyConfigured) {
    const sigOk = verifyFeishuLarkSignature(
      rawText,
      {
        timestamp: req.headers.get("x-lark-request-timestamp"),
        nonce: req.headers.get("x-lark-request-nonce"),
        signature: sigHeader,
      },
      deps.agentDir,
    );
    if (!sigOk) {
      return NextResponse.json({ error: "飞书回调签名校验失败" }, { status: 403, headers: NO_STORE });
    }
  }

  if (isEncryptedPayload) {
    try {
      body = decryptFeishuEncryptedPayload(String(body.encrypt), deps.agentDir);
    } catch {
      return NextResponse.json({ error: "飞书回调负载解密失败" }, { status: 403, headers: NO_STORE });
    }
  }

  const providedToken = extractCallbackToken(body);

  // Feishu URL verification handshake
  if (body.type === "url_verification" && typeof body.challenge === "string") {
    if (!verifyFeishuCallbackToken(providedToken, deps.agentDir)) {
      return NextResponse.json({ error: "回调校验 Token 不匹配" }, { status: 403, headers: NO_STORE });
    }
    return NextResponse.json({ challenge: body.challenge }, { headers: NO_STORE });
  }

  if (!verifyFeishuCallbackToken(providedToken, deps.agentDir)) {
    return NextResponse.json({ error: "回调校验 Token 不匹配" }, { status: 403, headers: NO_STORE });
  }

  const actionValue = extractActionValue(body);
  const actionToken = actionValue && typeof actionValue.actionToken === "string" ? actionValue.actionToken.trim() : "";
  if (!actionToken) {
    return NextResponse.json({ error: "缺少 actionToken" }, { status: 400, headers: NO_STORE });
  }

  const consumed = consumeFeishuActionToken(actionToken, { agentDir: deps.agentDir });
  if (!consumed.ok) {
    const status = consumed.reason === "replayed" ? 409 : 403;
    return NextResponse.json(
      {
        error: consumed.reason === "replayed" ? "该操作已被执行，不可重复点击" : "无效或已过期的操作令牌",
        reason: consumed.reason,
      },
      { status, headers: NO_STORE },
    );
  }

  const { payload, tokenId } = consumed;
  try {
    if (payload.kind === "swarm_decision") {
      if (deps.resolveSwarmDecision) {
        await deps.resolveSwarmDecision(payload.swarmId, payload.workerName, payload.answer);
      } else {
        await getSwarmOrchestrator().resolveDecision(
          payload.swarmId,
          payload.workerName,
          payload.answer,
          "feishu-card",
        );
      }
    } else if (payload.kind === "codex_decision") {
      if (deps.sendCodexDecision) {
        await deps.sendCodexDecision(payload.sessionId, payload.requestId, payload.value, payload.cancelled);
      } else {
        const { getCodexRuntime } = await import("@/lib/execution-engines/codex-engine");
        const runtime = await getCodexRuntime(payload.sessionId);
        await runtime.send({
          type: "extension_ui_response",
          id: payload.requestId,
          value: payload.value,
          ...(payload.cancelled ? { cancelled: true } : {}),
        });
      }
    } else if (payload.kind === "ask_user_reply") {
      if (deps.sendAskUserReply) {
        await deps.sendAskUserReply(payload.sessionId, payload.requestId, payload.value, payload.cancelled);
      } else if (isAcpSessionId(payload.sessionId)) {
        const { getAcpRuntime } = await import("@/lib/execution-engines/acp-engine");
        const runtime = await getAcpRuntime(payload.sessionId);
        const replyResult = await runtime.send({
          type: "extension_ui_response",
          id: payload.requestId,
          value: payload.value,
          ...(payload.cancelled ? { cancelled: true } : {}),
        }) as { ok?: boolean } | null | undefined;
        if (replyResult && replyResult.ok === false) {
          recordFeishuCallbackDelivery({
            tokenId,
            eventType: `callback.${payload.kind}`,
            status: "rejected",
            reason: "request_not_pending",
            agentDir: deps.agentDir,
          });
          return NextResponse.json({ error: "Antigravity 会话交互请求已过期或已处理" }, { status: 409, headers: NO_STORE });
        }
      } else {
        const existing = getRpcSession(payload.sessionId);
        if (!existing?.isAlive()) {
          recordFeishuCallbackDelivery({
            tokenId,
            eventType: `callback.${payload.kind}`,
            status: "rejected",
            reason: "session_inactive",
            agentDir: deps.agentDir,
          });
          return NextResponse.json({ error: "Pi 会话当前未处于等待交互状态" }, { status: 409, headers: NO_STORE });
        }
        const pending = existing
          .getPendingExtensionUiRequests?.()
          .find((item) => (item as { id?: string }).id === payload.requestId) as ExtensionUiRequest | undefined;
        if (pending?.method === "custom" && pending.askUser) {
          let data: string[];
          if (payload.cancelled) {
            data = ["\x03"];
          } else {
            const optIdx =
              typeof payload.optionIndex === "number" &&
              Number.isInteger(payload.optionIndex) &&
              payload.optionIndex >= 0 &&
              payload.optionIndex < pending.askUser.options.length
                ? payload.optionIndex
                : Math.max(0, pending.askUser.options.findIndex((o) => o.title === payload.value));
            data = buildAskAnswerInputs(pending.askUser, pending.lines ?? [], [optIdx], "", false);
          }
          await existing.send({
            type: "extension_ui_input",
            id: payload.requestId,
            data,
          });
        } else if (pending?.method === "confirm" || payload.method === "confirm") {
          await existing.send({
            type: "extension_ui_response",
            id: payload.requestId,
            confirmed: !payload.cancelled && payload.value !== "__cancel__" && payload.value !== "取消",
          });
        } else {
          await existing.send({
            type: "extension_ui_response",
            id: payload.requestId,
            value: payload.value,
            ...(payload.cancelled ? { cancelled: true } : {}),
          });
        }
      }
    }

    recordFeishuCallbackDelivery({
      tokenId,
      eventType: `callback.${payload.kind}`,
      status: "sent",
      agentDir: deps.agentDir,
    });

    const resolvedMeta = describeActionDecision(payload);
    return NextResponse.json(
      {
        ok: true,
        toast: { type: "success", content: resolvedMeta.title },
        card: buildFeishuInteractiveCard({
          title: resolvedMeta.title,
          template: "green",
          bodyMarkdown: resolvedMeta.summary,
          buttons: [],
        }),
      },
      { headers: NO_STORE },
    );
  } catch (err) {
    const reason = err instanceof Error ? err.message.slice(0, 120) : "dispatch_failed";
    recordFeishuCallbackDelivery({
      tokenId,
      eventType: `callback.${payload.kind}`,
      status: "rejected",
      reason,
      agentDir: deps.agentDir,
    });
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "处理飞书回调失败" },
      { status: 409, headers: NO_STORE },
    );
  }
}
