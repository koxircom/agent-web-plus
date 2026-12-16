import { decodeCodexSessionId } from "@/lib/codex-connection-session-id";
import { decodeAcpSessionId } from "@/lib/execution-engines/acp-session-id";
import { NextResponse } from "next/server";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { generateSessionTitle } from "@/lib/session-title";
import { getRpcSession, startRpcSession } from "@/lib/rpc-manager";
import { invalidateSessionListCache, resolveSessionPath } from "@/lib/session-reader";
import { authorizeRequestSessionAccess } from "@/lib/web-session-access";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const auth = await authorizeRequestSessionAccess(req, id);
  if (auth.denied) {
    return NextResponse.json({ error: "Access denied" }, { status: 403 });
  }
  if (id === "acp" || id.startsWith("acp:")) {
    try { decodeAcpSessionId(id); }
    catch { return NextResponse.json({ error: "Antigravity ACP 会话标识格式不正确" }, { status: 400 }); }
    try {
      const [{ getAcpRuntime, readAcpSession }, { deriveAcpSessionTitle }] = await Promise.all([
        import("@/lib/execution-engines/acp-engine"),
        import("@/lib/execution-engines/acp-projection"),
      ]);
      const snap = await readAcpSession(id);
      const title = deriveAcpSessionTitle(snap.context?.messages ?? []);
      const runtime = await getAcpRuntime(id);
      await runtime.send({ type: "set_session_name", name: title });
      invalidateSessionListCache();
      return NextResponse.json({ title, usage: null });
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : String(error) },
        { status: 500 },
      );
    }
  }
  if (id === "codex" || id.startsWith("codex:")) {
    try { decodeCodexSessionId(id); }
    catch { return NextResponse.json({ error: "Codex 会话标识格式不正确" }, { status: 400 }); }
    return NextResponse.json({ error: "此 Codex 会话入口尚不支持该操作" }, { status: 501 });
  }

  try {
    const filePath = await resolveSessionPath(id);
    if (!filePath) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    const existing = getRpcSession(id);
    const { session } = existing?.isAlive()
      ? { session: existing }
      : await startRpcSession(id, filePath, undefined, auth.user ? { webUser: auth.user } : undefined);

    // globalThis keeps wrappers alive across dev hot reloads; older instances
    // may predate waitUntilReady(), but those have already completed startup.
    await session.waitUntilReady?.();
    const result = await generateSessionTitle(session.inner as unknown as AgentSession);

    if (!session.isAlive()) {
      return NextResponse.json(
        { error: "The session was closed while its title was being generated. Please try again." },
        { status: 409 },
      );
    }

    const title = typeof result?.title === "string" ? result.title.trim() : "";
    if (title) {
      session.inner.setSessionName(title);
      invalidateSessionListCache();
    }
    return NextResponse.json({ title: title || null, usage: result?.usage ?? null });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}
