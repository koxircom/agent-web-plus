export const MAX_INLINE_QUEUE_ACTIONS = 3;

export type QueueRowActionId = "stop" | "promote" | "send-now" | "undo" | "delete";

export type QueueRowActionIcon = "stop" | "promote" | "send" | "undo" | "delete";

export interface QueueRowAction {
  id: QueueRowActionId;
  label: string;
  icon: QueueRowActionIcon;
  disabled?: boolean;
}

export interface RunningQueueRowInput {
  deliveryStatus?: string | null;
  backupStatus?: string | null;
}

export interface ResolveQueueRowActionsParams extends RunningQueueRowInput {
  kind: "steer" | "follow-up";
  isStreaming: boolean;
  isRunning?: boolean;
  canStop?: boolean;
  canPromote?: boolean;
  canSendNow?: boolean;
  canUndo?: boolean;
  canDelete?: boolean;
}

const RUNNING_QUEUE_STATUSES = new Set(["running", "executing", "in_progress"]);

function normalizeStatus(status?: string | null): string {
  return typeof status === "string" ? status.trim().toLowerCase() : "";
}

export function isRunningQueueRow({ deliveryStatus, backupStatus }: RunningQueueRowInput): boolean {
  return RUNNING_QUEUE_STATUSES.has(normalizeStatus(deliveryStatus))
    || RUNNING_QUEUE_STATUSES.has(normalizeStatus(backupStatus));
}

export function resolveQueueRowActions(params: ResolveQueueRowActionsParams): QueueRowAction[] {
  const running = Boolean(params.isRunning) || isRunningQueueRow({
    deliveryStatus: params.deliveryStatus,
    backupStatus: params.backupStatus,
  });

  if (running) {
    return [
      { id: "stop", label: "停止", icon: "stop", disabled: params.canStop === false },
    ];
  }

  const undoAction: QueueRowAction = {
    id: "undo",
    label: "撤销",
    icon: "undo",
    disabled: params.canUndo === false,
  };
  const deleteAction: QueueRowAction = {
    id: "delete",
    label: "删除",
    icon: "delete",
    disabled: params.canDelete === false,
  };

  if (!params.isStreaming) {
    return [
      { id: "send-now", label: "立即发送", icon: "send", disabled: params.canSendNow === false },
      undoAction,
      deleteAction,
    ];
  }

  if (params.kind === "follow-up") {
    return [
      { id: "promote", label: "引导", icon: "promote", disabled: params.canPromote === false },
      undoAction,
      deleteAction,
    ];
  }

  return [undoAction, deleteAction];
}

export function splitQueueRowActions<T>(
  actions: readonly T[],
  maxInline: number = MAX_INLINE_QUEUE_ACTIONS,
): { inline: T[]; overflow: T[] } {
  const limit = Number.isFinite(maxInline) ? Math.max(0, Math.floor(maxInline)) : MAX_INLINE_QUEUE_ACTIONS;
  if (actions.length <= limit) {
    return { inline: [...actions], overflow: [] };
  }
  const inlineCount = Math.max(0, limit - 1);
  return {
    inline: actions.slice(0, inlineCount),
    overflow: actions.slice(inlineCount),
  };
}
