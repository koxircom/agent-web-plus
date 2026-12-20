import { NextResponse } from "next/server";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import {
  isToolSafetyMode,
  readToolSafetyPolicy,
  setToolSafetyMode,
  TOOL_SAFETY_BACKEND_CAPABILITIES,
} from "@/lib/tool-safety-policy";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };
const MAX_POLICY_BODY_BYTES = 16 * 1024;
const ALLOWED_BODY_KEYS = new Set(["mode"]);

function json(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, { status, headers: NO_STORE });
}

export async function GET(req: Request): Promise<NextResponse> {
  if (!isApiRequestAllowed(req)) {
    return json({ error: "请求来源不受信任" }, 403);
  }
  try {
    const policy = readToolSafetyPolicy();
    return json(
      {
        ...policy,
        capabilities: TOOL_SAFETY_BACKEND_CAPABILITIES,
      },
      200,
    );
  } catch {
    return json({ error: "读取工具安全策略失败" }, 500);
  }
}

export async function POST(req: Request): Promise<NextResponse> {
  if (!isApiRequestAllowed(req)) {
    return json({ error: "请求来源不受信任" }, 403);
  }
  if (!hasJsonContentType(req)) {
    return json({ error: "请使用 JSON 格式请求" }, 415);
  }

  const contentLengthHeader = req.headers.get("content-length");
  if (contentLengthHeader) {
    const declaredBytes = Number(contentLengthHeader);
    if (Number.isFinite(declaredBytes) && declaredBytes > MAX_POLICY_BODY_BYTES) {
      return json({ error: "请求体过大" }, 413);
    }
  }

  let rawBody: string;
  try {
    rawBody = await req.text();
  } catch {
    return json({ error: "请求体读取失败" }, 400);
  }
  if (!rawBody || Buffer.byteLength(rawBody, "utf8") > MAX_POLICY_BODY_BYTES) {
    return json({ error: "请求体为空或超出大小限制" }, 400);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return json({ error: "请求体不是有效的 JSON" }, 400);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return json({ error: "请求体必须为 JSON 对象" }, 400);
  }

  const body = parsed as Record<string, unknown>;
  const keys = Object.keys(body);
  if (keys.length === 0 || keys.some((key) => !ALLOWED_BODY_KEYS.has(key))) {
    return json({ error: "请求体包含不支持的字段" }, 400);
  }

  if (!isToolSafetyMode(body.mode)) {
    return json(
      { error: "安全策略模式无效，仅支持 auto、confirm_destructive 或 read_only" },
      400,
    );
  }

  try {
    const updated = setToolSafetyMode(body.mode);
    return json(
      {
        ...updated,
        capabilities: TOOL_SAFETY_BACKEND_CAPABILITIES,
      },
      200,
    );
  } catch {
    return json({ error: "保存工具安全策略失败" }, 500);
  }
}
