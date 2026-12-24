import type { PendingPromptSubmission } from "./prompt-submissions";

/** Display only. Unknown delivery is not a queued retry and never authorizes a resend. */
export function queueBackupPresentation(
  status: PendingPromptSubmission["status"],
  recoveryReason?: PendingPromptSubmission["recoveryReason"],
) {
  switch (status) {
    case "accepted": return { label: "排队中", title: "已进入队列，等待 agent 处理；执行前可撤销" };
    case "sending": return { label: "排队中", title: "正在加入队列，内容已保留；等待处理前可撤销" };
    case "uncertain":
    case "unconfirmed": return { label: "发送待确认", title: "发送结果尚未确认；内容已保留，不会自动重发" };
    case "staged": return { label: "待发送", title: "尚未发送" };
    case "recalled":
      return recoveryReason === "runtime_exit"
        ? { label: "重启未发出", title: "服务重启后未发出，原文和附件已保留待恢复，可移回输入框或放弃" }
        : { label: "已撤回", title: "已移回输入框" };
  }
}
