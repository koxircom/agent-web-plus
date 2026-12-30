export interface QuickActionConfigItem {
  id: string;
  label: string;
  message: string;
  condition: string;
  mode: "send" | "fill";
  priority: number;
  enabled: boolean;
}

export interface QuickActionsConfig {
  schemaVersion: 1;
  revision: number;
  enabled: boolean;
  actions: QuickActionConfigItem[];
}

export interface QuickReplyMatchOptions {
  awaitingUserReply?: boolean;
}

export interface QuickReplyMatchedAction extends QuickActionConfigItem {
  source?: "fallback-text";
}

export const QUICK_ACTIONS_MAX_ITEMS = 12;
export const QUICK_ACTION_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const COMPOSER_MAX_ROWS_DEFAULT = 4;
export const COMPOSER_MAX_ROWS_MIN = 2;
export const COMPOSER_MAX_ROWS_MAX = 30;
export const COMPOSER_UNDO_MAX_STACK = 100;

export const DEFAULT_QUICK_ACTIONS_CONFIG: QuickActionsConfig = {
  schemaVersion: 1,
  revision: 1,
  enabled: true,
  actions: [
    {
      id: "install-production",
      label: "安装到正式版",
      message: "安装到正式版",
      condition: "测试版、候选版或临时环境已经验证完成，但正式版或生产环境尚未更新，可以进入正式发布阶段。",
      mode: "send",
      priority: 100,
      enabled: true,
    },
    {
      id: "start-implementation",
      label: "开始实施",
      message: "开始实施",
      condition: "方案已经明确并等待用户批准，可以开始实施。",
      mode: "send",
      priority: 50,
      enabled: true,
    },
  ],
};

function hasValidLength(text: unknown, maxLen: number): text is string {
  return typeof text === "string" && text.trim().length > 0 && [...text].length <= maxLen;
}

export function normalizeQuickAction(value: unknown): QuickActionConfigItem | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  const allowed = ["id", "label", "message", "condition", "mode", "priority", "enabled"];
  const keys = Object.keys(candidate);
  if (keys.length !== allowed.length || keys.some((key) => !allowed.includes(key))) return null;
  if (!hasValidLength(candidate.id, 64) || !QUICK_ACTION_ID_RE.test(candidate.id)) return null;
  if (!hasValidLength(candidate.label, 24) || !hasValidLength(candidate.message, 200) || !hasValidLength(candidate.condition, 500)) {
    return null;
  }
  if (candidate.mode !== "send" && candidate.mode !== "fill") return null;
  if (!Number.isSafeInteger(candidate.priority) || typeof candidate.enabled !== "boolean") return null;
  return {
    id: candidate.id,
    label: candidate.label,
    message: candidate.message,
    condition: candidate.condition,
    mode: candidate.mode,
    priority: candidate.priority as number,
    enabled: candidate.enabled,
  };
}

export function normalizeQuickActionsConfig(value: unknown): QuickActionsConfig | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  if (candidate.schemaVersion !== 1 || typeof candidate.enabled !== "boolean") return null;
  if (!Number.isSafeInteger(candidate.revision) || (candidate.revision as number) < 0) return null;
  if (!Array.isArray(candidate.actions) || candidate.actions.length > QUICK_ACTIONS_MAX_ITEMS) return null;
  const seen = new Set<string>();
  const actions: QuickActionConfigItem[] = [];
  for (const raw of candidate.actions) {
    const action = normalizeQuickAction(raw);
    if (!action || seen.has(action.id)) return null;
    seen.add(action.id);
    actions.push(action);
  }
  return {
    schemaVersion: 1,
    revision: candidate.revision as number,
    enabled: candidate.enabled,
    actions,
  };
}

export function extractNormalText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block): block is { type: string; text: string } => (
      Boolean(block) && typeof block === "object" && (block as { type?: unknown }).type === "text" && typeof (block as { text?: unknown }).text === "string"
    ))
    .map((block) => block.text)
    .join("\n");
}

/**
 * Conservatively derives a one-click quick reply suggestion from the latest
 * assistant message when structured post-turn analysis is absent.
 * Rejects negated, blocked, completed, or multi-option replies to prevent misfires.
 */
export function matchConservativeQuickReplyFromText(
  rawText: string,
  config: QuickActionsConfig | null | undefined,
  options: QuickReplyMatchOptions = {},
): QuickReplyMatchedAction | null {
  if (typeof rawText !== "string" || !config || !config.enabled) return null;

  // Strip fenced code blocks, inline code, blockquotes, inline examples, and quoted spans.
  let cleanText = rawText.replace(/```[\s\S]*?```/g, " ");
  cleanText = cleanText.replace(/`[^`\n]+`/g, " ");
  cleanText = cleanText.replace(/^>[^\n]*$/gm, " ");
  cleanText = cleanText.replace(/(?:例如|比如|举例|示例|样例|如)[:：\s][^\n。！？；]*/g, " ");
  cleanText = cleanText.replace(/(?:“[^”\n]*”|‘[^’\n]*’|"[^"\n]*"|'[^'\n]*'|「[^」\n]*」)/g, " ");
  cleanText = cleanText.trim();
  if (!cleanText) return null;

  const hasNegativeTest = /(?:测试|验证)[^\n。！？]*?(?:未通过|失败|尚未通过|未完成|尚未完成|存在报错|出现报错|有报错|发生异常)/.test(cleanText);
  const hasNegativeDeploy =
    /(?:请勿|切勿|严禁|暂不|不要|不能|不可|未|尚未|失败|暂缓|无法|禁止|不必|不用|无需)(?:[^\n。！？]*?)(?:发布|更新|升级|安装|上线)(?:到|至)?(?:正式|生产)/.test(cleanText) ||
    /(?:不进行|暂不进行|无需进行|不执行|暂不执行)(?:[^\n。！？]*?)(?:后续操作|发布|更新|升级|安装)/.test(cleanText);
  const hasNoFollowUp =
    /(?:只说明现状|仅说明现状|说明现状)[^\n。！？]*?(?:不进行|暂不进行|无需进行|不执行)/.test(cleanText) ||
    /(?:不进行|暂不进行|无需进行|不执行)[^\n。！？]*?(?:后续操作|进一步操作|其他操作)/.test(cleanText);
  const hasAlreadyCompleted = /(?:正式|生产)(?:环境|版)?[^\n。！？]*?(?:已(?:完成|成功)?(?:发布|升级|更新|上线)|已经(?:发布|升级|更新|上线))/.test(cleanText);
  const hasMultipleOptions = /(?:方案[一1二2三3A-Za-z]|选项[一1二2三3A-Za-z]|两(?:个|种)方案|三(?:个|种)方案|以下(?:几|两|三)个(?:可选|方案|方向)|请选择|二选一)/.test(cleanText);

  const actions = Array.isArray(config.actions) ? config.actions.filter((action) => action.enabled) : [];
  const installProdAction = actions.find((action) => action.id === "install-production");

  if (installProdAction && !hasNegativeTest && !hasNegativeDeploy && !hasNoFollowUp && !hasAlreadyCompleted && !hasMultipleOptions) {
    const testVerified =
      /(?:测试|候选|临时)(?:环境|容器|库)?[^\n。！？]*?(?:已验证通过|测试通过|验证通过|已通过验证|测试顺利完成|运行平稳无报错)/.test(cleanText) ||
      /(?:测试|单元测试)[^\n。！？]*?(?:0 failed|全部通过|验证通过)/.test(cleanText);
    const deploySuggested =
      /(?:确认无误后)?(?:建议|可(?:一键)?|可以|支持|下一步可|下一步可以)(?:直接)?(?:发布|平滑升级|更新|安装|上线)(?:到|至)?(?:正式|生产)(?:环境|版)?/.test(cleanText) ||
      /(?:可一键发布|可以发布|建议发布|支持发布)(?:到|至)?(?:正式|生产)(?:环境|版)?/.test(cleanText);

    if (testVerified && deploySuggested) {
      return {
        id: installProdAction.id,
        label: installProdAction.label,
        message: installProdAction.message,
        condition: installProdAction.condition || "测试版、候选版或临时环境已经验证完成，但正式版或生产环境尚未更新，可以进入正式发布阶段。",
        mode: installProdAction.mode || "send",
        priority: installProdAction.priority ?? 100,
        enabled: true,
      };
    }
  }

  if (!hasMultipleOptions && !hasNegativeTest && !hasNoFollowUp) {
    const stepMatch = cleanText.match(/(?:下一步可以|建议下一步|可以继续|接下来可以)(?:直接)?([^\n。！？；，,]{2,22})/);
    if (stepMatch && stepMatch[1]) {
      const phrase = stepMatch[1].trim().replace(/^[，,：:\s]+|[。！？；，,\s]+$/g, "");
      const isDeploymentRef = /(?:发布|升级|更新|安装|上线)(?:到|至)?(?:正式|生产)/.test(phrase);
      if (!isDeploymentRef && phrase.length >= 2 && phrase.length <= 20) {
        return {
          id: "dynamic-next-step",
          label: phrase.slice(0, 14),
          message: phrase,
          condition: "fallback-text",
          mode: "send",
          priority: 10,
          enabled: true,
          source: "fallback-text",
        };
      }
    }
  }

  const startImplAction = actions.find((action) => action.id === "start-implementation");
  if (startImplAction && !hasMultipleOptions && !hasNegativeTest && !hasNoFollowUp && options.awaitingUserReply) {
    const planProposed =
      /(?:方案已(?:明确|就绪|整理)|请确认(?:后|是否)?(?:开始)?(?:实施|执行|开发)|是否开始实施|回复确认后(?:开始|执行)|确认后即可开始实施|等待(?:您的|你的)?确认(?:后)?(?:开始|实施))/.test(cleanText);
    if (planProposed) {
      return {
        id: startImplAction.id,
        label: startImplAction.label,
        message: startImplAction.message,
        condition: startImplAction.condition || "方案已经明确并等待用户批准，可以开始实施。",
        mode: startImplAction.mode || "send",
        priority: startImplAction.priority ?? 50,
        enabled: true,
      };
    }
  }

  return null;
}

export function clampComposerMaxRows(value: unknown): number | null {
  const num = typeof value === "number" ? value : typeof value === "string" ? Number.parseInt(value, 10) : Number.NaN;
  if (!Number.isFinite(num)) return null;
  const rounded = Math.round(num);
  if (rounded < COMPOSER_MAX_ROWS_MIN || rounded > COMPOSER_MAX_ROWS_MAX) return null;
  return rounded;
}

export function readComposerMaxRowsPreference(win: (Window & { __PI_ENH_GET_COMPOSER_MAX_ROWS__?: () => unknown }) | undefined = typeof window !== "undefined" ? window : undefined): number {
  if (!win) return COMPOSER_MAX_ROWS_DEFAULT;
  try {
    const fromEnh = typeof win.__PI_ENH_GET_COMPOSER_MAX_ROWS__ === "function"
      ? clampComposerMaxRows(win.__PI_ENH_GET_COMPOSER_MAX_ROWS__())
      : null;
    if (fromEnh !== null) return fromEnh;
    const settingsRaw = win.localStorage?.getItem("pi-enh-settings-v1");
    if (settingsRaw) {
      const parsed = JSON.parse(settingsRaw) as { settings?: Record<string, Record<string, unknown>> };
      const fromSettings = clampComposerMaxRows(parsed?.settings?.["codex-composer-layout"]?.maxRows);
      if (fromSettings !== null) return fromSettings;
    }
    const legacy = clampComposerMaxRows(win.localStorage?.getItem("pi-enh-composer-max-rows"));
    if (legacy !== null) return legacy;
  } catch {
    // Ignore storage parse or security errors and fall back to default.
  }
  return COMPOSER_MAX_ROWS_DEFAULT;
}

export function shouldBlockComposerImeShortcut(
  event: Pick<KeyboardEvent, "key" | "isComposing" | "keyCode">,
  isComposing: boolean,
  lastCompositionEndAt: number,
  now = Date.now(),
  graceMs = 100,
): boolean {
  if (isComposing || event.isComposing || event.keyCode === 229) return true;
  if (event.key === "Enter" && now - lastCompositionEndAt < graceMs) return true;
  return false;
}

export interface ComposerUndoSnapshot {
  value: string;
  selectionStart: number;
  selectionEnd: number;
}

export class ComposerUndoStack {
  private undoStack: ComposerUndoSnapshot[] = [];
  private redoStack: ComposerUndoSnapshot[] = [];
  private lastAnchorLength = 0;
  private readonly maxDepth: number;

  constructor(initialValue = "", maxDepth = COMPOSER_UNDO_MAX_STACK) {
    this.maxDepth = Math.max(2, maxDepth);
    this.reset(initialValue);
  }

  reset(initialValue = ""): void {
    this.undoStack = [{
      value: initialValue,
      selectionStart: initialValue.length,
      selectionEnd: initialValue.length,
    }];
    this.redoStack = [];
    this.lastAnchorLength = initialValue.length;
  }

  current(): ComposerUndoSnapshot {
    return this.undoStack[this.undoStack.length - 1] ?? { value: "", selectionStart: 0, selectionEnd: 0 };
  }

  shouldCommitImmediately(nextValue: string, previousValue: string): boolean {
    if (!nextValue || !previousValue) return true;
    if (nextValue.length < previousValue.length) return true;
    if (Math.abs(nextValue.length - this.lastAnchorLength) >= 10) return true;
    return /[\s\n，。！？；：、,.!?;:]$/.test(nextValue);
  }

  push(value: string, selectionStart = value.length, selectionEnd = selectionStart): boolean {
    const top = this.undoStack[this.undoStack.length - 1];
    if (top && top.value === value) return false;
    this.undoStack.push({ value, selectionStart, selectionEnd });
    if (this.undoStack.length > this.maxDepth) {
      this.undoStack.shift();
    }
    this.redoStack = [];
    this.lastAnchorLength = value.length;
    return true;
  }

  canUndo(): boolean {
    return this.undoStack.length > 1;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  undo(): ComposerUndoSnapshot | null {
    if (this.undoStack.length <= 1) return null;
    const popped = this.undoStack.pop();
    if (popped) this.redoStack.push(popped);
    const target = this.undoStack[this.undoStack.length - 1] ?? null;
    if (target) this.lastAnchorLength = target.value.length;
    return target;
  }

  redo(): ComposerUndoSnapshot | null {
    const next = this.redoStack.pop();
    if (!next) return null;
    this.undoStack.push(next);
    this.lastAnchorLength = next.value.length;
    return next;
  }
}

export function registerNativeComposerEnhancementsBridge(): void {
  if (typeof window === "undefined") return;
  const win = window as Window & {
    __PI_NATIVE_COMPOSER_ENHANCEMENTS__?: {
      matchConservativeQuickReplyFromText: typeof matchConservativeQuickReplyFromText;
      extractNormalText: typeof extractNormalText;
      normalizeQuickAction: typeof normalizeQuickAction;
      normalizeQuickActionsConfig: typeof normalizeQuickActionsConfig;
    };
  };
  win.__PI_NATIVE_COMPOSER_ENHANCEMENTS__ = {
    matchConservativeQuickReplyFromText,
    extractNormalText,
    normalizeQuickAction,
    normalizeQuickActionsConfig,
  };
}

export type MobileEnterDeviceMode = "auto" | "desktop" | "mobile";

export function resolveMobileEnterDeviceMode(
  getPluginSetting?: (id: string, key: string) => unknown,
): MobileEnterDeviceMode | null {
  try {
    const configured = getPluginSetting?.("mobile-enter-newline", "deviceMode")
      ?? getPluginSetting?.("mobile-enter-newline", "environmentMode");
    if (configured === "auto" || configured === "desktop" || configured === "mobile") return configured;
    if (typeof window === "undefined") return null;
    const raw = window.localStorage?.getItem("pi-enh-settings-v1");
    if (raw) {
      const settings = JSON.parse(raw)?.settings?.["mobile-enter-newline"];
      const mode = settings?.deviceMode ?? settings?.environmentMode;
      if (mode === "auto" || mode === "desktop" || mode === "mobile") return mode;
    }
    const legacy = window.localStorage?.getItem("pi-enh-mobile-enter-device-mode")
      ?? window.localStorage?.getItem("pi-enh-device-mode-override");
    if (legacy === "auto" || legacy === "desktop" || legacy === "mobile") return legacy;
  } catch {}
  return null;
}

export function readMobileEnterDeviceMode(): MobileEnterDeviceMode | null {
  return resolveMobileEnterDeviceMode();
}

export function isMobileEnvironment(modeOverride?: MobileEnterDeviceMode | null): boolean {
  try {
    if (typeof window !== "undefined") {
      const win = window as Window & {
        __PI_ENH_FORCE_MOBILE__?: boolean;
        __PI_FORCE_MOBILE__?: boolean;
      };
      if (typeof win.__PI_ENH_FORCE_MOBILE__ === "boolean") return win.__PI_ENH_FORCE_MOBILE__;
      if (typeof win.__PI_FORCE_MOBILE__ === "boolean") return win.__PI_FORCE_MOBILE__;
    }
    const mode = modeOverride ?? resolveMobileEnterDeviceMode();
    if (mode === "desktop") return false;
    if (mode === "mobile") return true;

    const nav = typeof navigator !== "undefined" ? navigator : null;
    if (!nav) return false;
    const win = typeof window !== "undefined" ? window : null;
    const ua = nav.userAgent || "";
    const maxTouchPoints = typeof nav.maxTouchPoints === "number" ? nav.maxTouchPoints : 0;
    const hasCoarsePrimary = Boolean(win?.matchMedia?.("(pointer: coarse)")?.matches);
    const hasFinePrimary = Boolean(win?.matchMedia?.("(pointer: fine)")?.matches);
    const hasHover = Boolean(win?.matchMedia?.("(hover: hover)")?.matches);
    const hasTouch = Boolean(win && ("ontouchstart" in win || maxTouchPoints > 0));
    const uaData = (nav as Navigator & { userAgentData?: { mobile?: boolean; platform?: string } })?.userAgentData;

    // iPadOS 13+ may expose a Macintosh UA. Touch-capable "Macs" without a fine
    // pointer are tablets; an attached trackpad/keyboard still counts as desktop.
    const isIPadDesktopUa = /Macintosh|Mac OS X/i.test(ua)
      && !/iPhone|iPad|iPod|Mobile/i.test(ua)
      && maxTouchPoints > 1
      && !hasFinePrimary;
    if (isIPadDesktopUa) return !(hasFinePrimary && hasHover);

    // Android Chrome "Desktop site" (including auto-enabled desktop mode on
    // unfolded foldables and Android tablets) spoofs both UA (`X11; Linux ...`)
    // and Client Hints (`uaData = { mobile: false, platform: "Linux" }`), while
    // still reporting a touch screen with coarse primary pointer and no fine
    // primary pointer. Detect this before the desktop platform early-return so
    // unfolded phones/tablets keep Enter-to-newline instead of accidental send.
    const isLinuxDesktopUa =
      (/Linux|X11/i.test(ua) && !/Windows NT|Macintosh|Mac OS X|CrOS/i.test(ua))
      || (typeof uaData?.platform === "string" && /^linux$/i.test(uaData.platform));
    if (isLinuxDesktopUa && hasTouch && (hasCoarsePrimary || maxTouchPoints > 1) && !hasFinePrimary) {
      return true;
    }

    // HarmonyOS / OpenHarmony phones, foldables, and tablets (excluding desktop PC UA).
    if (/(?:HarmonyOS|OpenHarmony)/i.test(ua) && !/\bPC\b/i.test(ua)) {
      return !(hasFinePrimary && hasHover);
    }

    // Desktop platform signals outrank coarse/touch heuristics so touch-screen
    // Windows laptops, 2-in-1s and tablet-mode PCs never switch Enter to
    // "insert newline" merely because the primary pointer reports as coarse.
    if (uaData && typeof uaData.mobile === "boolean") {
      if (typeof uaData.platform === "string" && /android|ios|iphone|ipad/i.test(uaData.platform)) return true;
      if (uaData.mobile === false && typeof uaData.platform === "string"
        && ["Windows", "macOS", "Linux", "Chrome OS", "Chromium OS"].includes(uaData.platform)) {
        return false;
      }
      if (uaData.mobile === true) return true;
    }
    if (/Windows NT|Macintosh|Mac OS X|X11|CrOS/i.test(ua) && !/Mobile|Android|iPhone|iPad/i.test(ua)) {
      return false;
    }

    if (/Android.*Mobile|iPhone|iPod|Windows Phone|BlackBerry|IEMobile|Opera Mini/i.test(ua)) return true;
    if (/iPad|Android/i.test(ua)) return !(hasFinePrimary && hasHover);

    // Pure-touch fallback: phones requesting "desktop site" may hide mobile UA
    // tokens, but still expose a coarse primary pointer without hover.
    if (hasTouch && hasCoarsePrimary && !hasFinePrimary && !hasHover) return true;
    if (hasTouch && !hasFinePrimary && !hasHover && win) {
      const screenWidth = typeof win.screen !== "undefined" && win.screen ? win.screen.width : win.innerWidth;
      const screenHeight = typeof win.screen !== "undefined" && win.screen ? win.screen.height : win.innerHeight;
      if (Math.min(screenWidth, screenHeight) <= 600) return true;
    }
    return false;
  } catch {
    return false;
  }
}
