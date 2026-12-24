import { NextResponse } from "next/server";
import {
  USER_UI_STATE_KEYS,
  pickUserUiState,
  readMemberUiState,
  updateMemberUiState,
} from "@/lib/member-ui-state";
import {
  ModelsConfigConflictError,
  ModelsConfigReadError,
  ModelsConfigWriteError,
  readModelsConfig,
  writeModelsConfig,
} from "@/lib/models-config-store";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { resolveRequestWebUser } from "@/lib/web-users";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;
const ALLOWED_KEY_SET: ReadonlySet<string> = new Set(USER_UI_STATE_KEYS);
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const MAX_BODY_BYTES = 1024 * 1024;

export async function GET(req: Request) {
  if (!isApiRequestAllowed(req)) {
    return NextResponse.json({ error: "请求来源不受信任" }, { status: 403, headers: NO_STORE_HEADERS });
  }
  const user = resolveRequestWebUser(req);
  try {
    if (user && user.role === "member") {
      const state = readMemberUiState(user.username);
      return NextResponse.json(
        { ok: true, scope: "member", username: user.username, ...state },
        { headers: NO_STORE_HEADERS },
      );
    }
    const config = readModelsConfig();
    return NextResponse.json(
      { ok: true, scope: "global", ...pickUserUiState(config) },
      { headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "读取界面状态失败" },
      { status: error instanceof ModelsConfigReadError ? 409 : 500, headers: NO_STORE_HEADERS },
    );
  }
}

export async function PUT(req: Request) {
  if (!isApiRequestAllowed(req)) {
    return NextResponse.json({ error: "请求来源不受信任" }, { status: 403, headers: NO_STORE_HEADERS });
  }
  if (!hasJsonContentType(req)) {
    return NextResponse.json({ error: "请求格式无效" }, { status: 415, headers: NO_STORE_HEADERS });
  }

  const contentLength = Number(req.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "请求过大" }, { status: 413, headers: NO_STORE_HEADERS });
  }

  let body: unknown;
  try {
    const reader = req.body?.getReader();
    if (!reader) {
      return NextResponse.json({ error: "请求内容无效" }, { status: 400, headers: NO_STORE_HEADERS });
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      total += next.value.byteLength;
      if (total > MAX_BODY_BYTES) {
        void reader.cancel().catch(() => {});
        return NextResponse.json({ error: "请求过大" }, { status: 413, headers: NO_STORE_HEADERS });
      }
      chunks.push(next.value);
    }
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "请求内容无效" }, { status: 400, headers: NO_STORE_HEADERS });
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "界面状态参数无效" }, { status: 400, headers: NO_STORE_HEADERS });
  }

  const patch = body as Record<string, unknown>;
  for (const key of Object.getOwnPropertyNames(patch)) {
    if (DANGEROUS_KEYS.has(key) || !ALLOWED_KEY_SET.has(key)) {
      return NextResponse.json({ error: `不允许的字段: ${key}` }, { status: 400, headers: NO_STORE_HEADERS });
    }
  }

  const user = resolveRequestWebUser(req);
  try {
    if (user && user.role === "member") {
      const updated = await updateMemberUiState(user.username, patch);
      return NextResponse.json(
        { ok: true, scope: "member", username: user.username, ...updated },
        { headers: NO_STORE_HEADERS },
      );
    }
    const current = readModelsConfig();
    const merged: Record<string, unknown> = { ...current };
    for (const key of Object.keys(patch)) {
      if ((key === "archivedSessions" || key === "archivedRevision") && Array.isArray(current.archivedSessions) && current.archivedSessions.length > 0) {
        continue;
      }
      merged[key] = patch[key];
    }
    writeModelsConfig(merged, undefined, { protectArchive: true });
    return NextResponse.json(
      { ok: true, scope: "global", ...pickUserUiState(readModelsConfig()) },
      { headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    if (error instanceof TypeError || error instanceof ModelsConfigWriteError) {
      return NextResponse.json({ error: error.message }, { status: 400, headers: NO_STORE_HEADERS });
    }
    if (error instanceof ModelsConfigReadError || error instanceof ModelsConfigConflictError) {
      return NextResponse.json({ error: error.message }, { status: 409, headers: NO_STORE_HEADERS });
    }
    if (error instanceof Error && error.message.includes("LOCK_BUSY")) {
      return NextResponse.json(
        { error: "界面状态服务繁忙，请重试" },
        { status: 503, headers: { ...NO_STORE_HEADERS, "Retry-After": "1" } },
      );
    }
    return NextResponse.json({ error: "保存界面状态失败" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
