export const PHONE_TOOL_ACTIVE_EVENT = "awp:phone-tool-active";

export interface PhoneTouchHint {
  kind: "tap" | "drag";
  x: number;
  y: number;
  endX?: number;
  endY?: number;
  toolName: string;
  timestamp: number;
}

export interface PhoneToolActiveDetail {
  sessionId?: string | null;
  toolName: string;
  touchHint?: PhoneTouchHint | null;
  timestamp: number;
}

const PHONE_TOOL_NAME_RE = /^(?:phone_|scrcpy[_-]|mcp__scrcpy[_-])/i;

export function isPhoneToolName(toolName: string | null | undefined): boolean {
  if (typeof toolName !== "string") return false;
  return PHONE_TOOL_NAME_RE.test(toolName.trim());
}

export function isPhoneOperatorSubagent(subagent: {
  name?: string | null;
  relation?: {
    kind?: string;
    profile?: string | null;
    agentType?: string | null;
    description?: string | null;
  } | null;
} | null | undefined): boolean {
  if (!subagent) return false;
  const rel = subagent.relation;
  const profile = typeof rel?.profile === "string" ? rel.profile.toLowerCase() : "";
  const agentType = typeof rel?.agentType === "string" ? rel.agentType.toLowerCase() : "";
  if (profile === "phone-operator" || agentType === "phone-operator") return true;
  if (profile.includes("phone") || agentType.includes("phone")) return true;
  return false;
}

function asUnit(v: unknown): number | null {
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  if (v < 0 || v > 1) return null;
  return v;
}

export function extractPhoneTouchHint(
  toolName: string,
  args?: Record<string, unknown> | null,
): PhoneTouchHint | null {
  if (!args || typeof args !== "object") return null;
  const now = Date.now();
  const sx = asUnit(args.startX);
  const sy = asUnit(args.startY);
  const ex = asUnit(args.endX);
  const ey = asUnit(args.endY);
  if (sx !== null && sy !== null && ex !== null && ey !== null) {
    return { kind: "drag", x: sx, y: sy, endX: ex, endY: ey, toolName, timestamp: now };
  }
  const x = asUnit(args.x);
  const y = asUnit(args.y);
  if (x !== null && y !== null) {
    return { kind: "tap", x, y, toolName, timestamp: now };
  }
  return null;
}

export function emitPhoneToolActive(detail: PhoneToolActiveDetail): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<PhoneToolActiveDetail>(PHONE_TOOL_ACTIVE_EVENT, { detail }));
}

const KNOWN_ANDROID_APPS: Record<string, string> = {
  "com.miui.home": "桌面",
  "com.tencent.mm": "微信",
  "com.tencent.wework": "企业微信",
  "com.taobao.idlefish": "闲鱼",
  "com.taobao.taobao": "淘宝",
  "com.xunmeng.pinduoduo": "拼多多",
  "com.achievo.vipshop": "唯品会",
  "com.eg.android.AlipayGphone": "支付宝",
  "com.android.settings": "设置",
  "com.miui.gallery": "相册",
  "com.android.chrome": "Chrome",
  "com.autonavi.minimap": "高德地图",
  "com.xiaopeng.mycarinfo": "小鹏汽车",
  "com.google.android.apps.bard": "Gemini",
  "com.larus.nova": "豆包",
  "com.aliyun.tongyi": "通义",
};

export function formatPhoneAppLabel(pkg?: string | null): string {
  if (!pkg || typeof pkg !== "string") return "";
  const trimmed = pkg.trim();
  if (!trimmed) return "";
  if (KNOWN_ANDROID_APPS[trimmed]) return KNOWN_ANDROID_APPS[trimmed];
  const parts = trimmed.split(".").filter(Boolean);
  return parts.at(-1) || trimmed;
}
