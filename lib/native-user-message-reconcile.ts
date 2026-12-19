export interface ReconcileContentPart {
  type?: string;
  text?: string;
  [key: string]: unknown;
}

export interface ReconcileMessage {
  id?: string;
  role?: string;
  timestamp?: number;
  content?: string | ReconcileContentPart[];
  __piEnhOptimistic?: boolean;
  [key: string]: unknown;
}

export interface ReconcileUserMessageOptions {
  fallback?: () => ReconcileMessage[];
  lastFingerprint?: string;
  serverFingerprint?: string;
  fingerprintFn?: (msg: ReconcileMessage) => string | null | undefined;
  isEnabled?: () => boolean;
}

export function extractContentText(content: ReconcileMessage["content"]): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) =>
        part &&
        typeof part === "object" &&
        part.type === "text" &&
        typeof part.text === "string"
          ? part.text
          : "",
      )
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

export function extractContentImages(
  content: ReconcileMessage["content"],
): ReconcileContentPart[] {
  if (!Array.isArray(content)) return [];
  return content.filter(
    (part) => Boolean(part && typeof part === "object" && part.type === "image"),
  );
}

export function stripDimensionNotes(text: string): string {
  if (typeof text !== "string") return "";
  return text.replace(/\n*\s*\[Image:\s*original\s+[\s\S]*?\]\s*/gi, "").trim();
}

export function reconcileUserMessage(
  prevMessages: ReconcileMessage[],
  serverMsg: ReconcileMessage,
  options: ReconcileUserMessageOptions = {},
): ReconcileMessage[] {
  const fallback =
    typeof options.fallback === "function"
      ? options.fallback
      : () => [...(Array.isArray(prevMessages) ? prevMessages : []), serverMsg];

  if (options.isEnabled && !options.isEnabled()) {
    return fallback();
  }

  if (!Array.isArray(prevMessages) || prevMessages.length === 0) {
    return [serverMsg];
  }

  if (!serverMsg || serverMsg.role !== "user") {
    return fallback();
  }

  const lastFingerprint = options.lastFingerprint;
  const serverFingerprint = options.serverFingerprint;
  const fingerprintFn =
    typeof options.fingerprintFn === "function" ? options.fingerprintFn : null;

  let targetIdx = -1;
  for (let i = prevMessages.length - 1; i >= 0; i--) {
    const msg = prevMessages[i];
    if (!msg) break;
    if (msg.role === "system" || msg.role === "custom") {
      continue;
    }
    if (msg.role === "user") {
      targetIdx = i;
      break;
    }
    break;
  }

  if (targetIdx === -1) {
    return fallback();
  }

  const targetMsg = prevMessages[targetIdx];
  if (!targetMsg) {
    return fallback();
  }

  const replaceTarget = () => [
    ...prevMessages.slice(0, targetIdx),
    serverMsg,
    ...prevMessages.slice(targetIdx + 1),
  ];

  if (targetMsg === serverMsg) {
    return prevMessages;
  }
  if (serverMsg.id && targetMsg.id) {
    if (serverMsg.id === targetMsg.id) {
      return prevMessages;
    }
    return fallback();
  }

  const isOptimistic = Boolean(targetMsg && targetMsg.__piEnhOptimistic);
  const hasValidTimestamp =
    typeof serverMsg.timestamp === "number" &&
    typeof targetMsg.timestamp === "number" &&
    serverMsg.timestamp === targetMsg.timestamp;

  if (!isOptimistic && hasValidTimestamp) {
    let isExactFingerprint = false;
    if (fingerprintFn) {
      const fpTarget = fingerprintFn(targetMsg);
      const fpServer =
        typeof serverFingerprint === "string"
          ? serverFingerprint
          : fingerprintFn(serverMsg);
      isExactFingerprint = Boolean(
        fpTarget && fpServer && fpTarget === fpServer,
      );
    } else if (serverFingerprint && typeof lastFingerprint === "string") {
      isExactFingerprint = lastFingerprint === serverFingerprint;
    } else {
      isExactFingerprint =
        JSON.stringify(targetMsg.content) === JSON.stringify(serverMsg.content);
    }
    if (isExactFingerprint) {
      return prevMessages;
    }
  }

  if (isOptimistic) {
    const textA = extractContentText(targetMsg.content).trim();
    const textB = extractContentText(serverMsg.content).trim();
    const imgsA = extractContentImages(targetMsg.content);
    const imgsB = extractContentImages(serverMsg.content);

    if (imgsA.length > 0 && imgsA.length === imgsB.length) {
      const cleanTextB = stripDimensionNotes(textB);
      const cleanTextA = stripDimensionNotes(textA);
      if (
        textA === textB ||
        textA === cleanTextB ||
        cleanTextA === cleanTextB
      ) {
        return replaceTarget();
      }
    }

    if (
      imgsA.length === 0 &&
      imgsB.length === 0 &&
      textA.length > 0 &&
      textA === textB
    ) {
      return replaceTarget();
    }
  }

  if (
    lastFingerprint &&
    fingerprintFn &&
    fingerprintFn(targetMsg) === lastFingerprint
  ) {
    return replaceTarget();
  }

  return fallback();
}

export function installNativeUserReconcileBridge(
  isPluginEnabledFn?: (id: string) => boolean,
): void {
  if (typeof window === "undefined") return;
  const wrapped = (
    prevMessages: ReconcileMessage[],
    serverMsg: ReconcileMessage,
    options: ReconcileUserMessageOptions = {},
  ) =>
    reconcileUserMessage(prevMessages, serverMsg, {
      ...options,
      isEnabled:
        options.isEnabled ??
        (() =>
          typeof isPluginEnabledFn === "function"
            ? isPluginEnabledFn("user-message-reconcile")
            : true),
    });
  const w = window as unknown as Record<string, unknown>;
  w.__PI_ENH_NATIVE_USER_RECONCILE__ = { reconcileUserMessage: wrapped };
  if (!w.__PI_ENH_RECONCILE_USER_MESSAGE__) {
    w.__PI_ENH_RECONCILE_USER_MESSAGE__ = wrapped;
  }
}
