import { syntheticMaintenanceEnabled } from "./synthetic-maintenance";
import "server-only";
import { createHash } from "node:crypto";
import { acceptsReconcileCapability, acceptsReconcileResult, reconcileProfile } from "./codex-reconcile-protocol";
import { CodexBridgeError, codexBridgeConnectionIdentity, codexBridgeJson } from "./execution-engines/codex-bridge-client";
async function sourceFor(id: string) {
 const profile = reconcileProfile(id);
 if (!syntheticMaintenanceEnabled() || process.env.PORT !== "30140" || !profile) throw new CodexBridgeError("此会话不支持核对操作", 403);
 const identity = createHash("sha256").update(JSON.stringify({ enabled: true, url: profile.url, username: "", password: "" })).digest("hex");
 if (await codexBridgeConnectionIdentity(profile.connectionId) !== identity) throw new CodexBridgeError("连接来源已变化，未发送请求", 409);
 const threadId = id.slice(("codex:" + profile.connectionId + ":").length);
 return { threadId, options: { connectionId: profile.connectionId, connectionIdentity: identity } };
}
export async function readCodexReconcileCapability(id: string) {
 const source = await sourceFor(id);
 const capability = await codexBridgeJson("/api/sessions/" + source.threadId + "/reconcile-capability", undefined, source.options);
 if (!acceptsReconcileCapability(id, capability)) throw new CodexBridgeError("原操作暂不可核对", 409);
 return capability;
}
export async function reconcileCodexUnconfirmed(id: string) {
 const capability = await readCodexReconcileCapability(id);
 const source = await sourceFor(id);
 const result = await codexBridgeJson("/api/sessions/" + source.threadId + "/reconcile", { action: "reconcile" }, { ...source.options, timeout: 25_000 });
 if (!acceptsReconcileResult(id, capability, result)) throw new CodexBridgeError("核对证据未确认，原操作仍未确认；没有重新删除", 502);
 return result;
}
