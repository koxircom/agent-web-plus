import type { PendingPromptSubmission } from "./prompt-submissions";

/** Display only. Unknown delivery is not a queued retry and never authorizes a resend. */
export function queueBackupPresentation(status: PendingPromptSubmission["status"]) {
  switch (status) {
    case "accepted": return { label: "等待队列确认", title: "服务器已接收，正在核对队列状态" };
    case "sending": return { label: "发送中", title: "正在发送，内容已保留" };
    case "uncertain":
    case "unconfirmed": return { label: "发送待确认", title: "发送结果尚未确认；内容已保留，不会自动重发" };
    case "staged": return { label: "待发送", title: "尚未发送" };
    case "recalled": return { label: "已撤回", title: "已移回输入框" };
  }
}
