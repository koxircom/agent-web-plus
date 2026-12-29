import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { isAnyAuthEnabled, resolveRequestWebUser } from "@/lib/web-users";
import {
  clearAllLearnedLspBlocks,
  clearLearnedLspBlock,
  evaluateEffectiveLspDecision,
  loadLspAutoPolicyStore,
  recordLspOutcome,
  resolvePolicyAgentDir,
  setGlobalLspPolicyEnabled,
  setWorkspaceLspOverride,
  type LspFailureReasonCode,
  type LspHookModeRecommendation,
  type LspWorkspaceOverride,
} from "@/lib/lsp-auto-policy";
import {
  getLspToolchainStatus,
  installLspToolchain,
  syncInstalledPiLspExtension,
  type LspToolchainInstallTarget,
} from "@/lib/lsp-toolchain";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };

function requireAdmin(request: Request): NextResponse | null {
  if (!isApiRequestAllowed(request)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE });
  }
  if (isAnyAuthEnabled()) {
    const user = resolveRequestWebUser(request);
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
    }
    if (user.role !== "admin") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE });
    }
  }
  return null;
}

function readAgentLspHookMode(agentDir: string): string {
  const settingsPath = path.join(agentDir, "settings.json");
  if (!existsSync(settingsPath)) return "agent_end";
  try {
    const parsed = JSON.parse(readFileSync(settingsPath, "utf8")) as { lsp?: { hookMode?: unknown } };
    const mode = parsed?.lsp?.hookMode;
    if (mode === "agent_end" || mode === "edit_write" || mode === "disabled") return mode;
    return "agent_end";
  } catch {
    return "agent_end";
  }
}

function writeAgentLspHookMode(agentDir: string, hookMode: "agent_end" | "edit_write" | "disabled"): void {
  const settingsPath = path.join(agentDir, "settings.json");
  mkdirSync(agentDir, { recursive: true });
  let parsed: Record<string, unknown> = {};
  if (existsSync(settingsPath)) {
    try {
      const raw = JSON.parse(readFileSync(settingsPath, "utf8"));
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        parsed = raw as Record<string, unknown>;
      }
    } catch {
      parsed = {};
    }
  }
  const existingLsp = parsed.lsp && typeof parsed.lsp === "object" && !Array.isArray(parsed.lsp)
    ? (parsed.lsp as Record<string, unknown>)
    : {};
  parsed.lsp = { ...existingLsp, hookMode };
  const tmpPath = path.join(agentDir, `.settings.json.${process.pid}.${Date.now()}.tmp`);
  writeFileSync(tmpPath, JSON.stringify(parsed, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  renameSync(tmpPath, settingsPath);
}

function buildSnapshot(cwd: string | null, forceRefreshToolchain = false) {
  const agentDir = resolvePolicyAgentDir();
  const policy = loadLspAutoPolicyStore(agentDir);
  const agentSettingsHookMode = readAgentLspHookMode(agentDir);
  const toolchain = getLspToolchainStatus({ agentDir, forceRefresh: forceRefreshToolchain });
  const evaluation = cwd
    ? evaluateEffectiveLspDecision({
        cwd,
        agentDir,
        settingsHookMode: agentSettingsHookMode as LspHookModeRecommendation,
      })
    : null;
  return { policy, evaluation, agentSettingsHookMode, toolchain };
}

export async function GET(request: Request) {
  const denied = requireAdmin(request);
  if (denied) return denied;
  const { searchParams } = new URL(request.url);
  const cwd = searchParams.get("cwd")?.trim() || null;
  const refresh = searchParams.get("refresh") === "1";
  return NextResponse.json(buildSnapshot(cwd, refresh), { headers: NO_STORE });
}

export async function POST(request: Request) {
  const denied = requireAdmin(request);
  if (denied) return denied;
  if (!hasJsonContentType(request)) {
    return NextResponse.json({ error: "Expected application/json" }, { status: 415, headers: NO_STORE });
  }

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400, headers: NO_STORE });
  }

  const agentDir = resolvePolicyAgentDir();
  const action = String(body.action || "");
  const cwd = typeof body.cwd === "string" && body.cwd.trim() ? body.cwd.trim() : null;

  if (action === "set_global_enabled") {
    setGlobalLspPolicyEnabled(Boolean(body.enabled), agentDir);
  } else if (action === "set_workspace_override") {
    const mode = body.mode as LspWorkspaceOverride;
    if (!cwd || (mode !== "auto" && mode !== "force_enable" && mode !== "force_disable")) {
      return NextResponse.json({ error: "Invalid cwd or override mode" }, { status: 400, headers: NO_STORE });
    }
    setWorkspaceLspOverride(cwd, mode, agentDir);
  } else if (action === "clear_learned_block") {
    const key = typeof body.key === "string" ? body.key.trim() : "";
    if (!key) return NextResponse.json({ error: "Missing block key" }, { status: 400, headers: NO_STORE });
    clearLearnedLspBlock(key, agentDir);
  } else if (action === "clear_all_learned") {
    clearAllLearnedLspBlocks(agentDir);
  } else if (action === "record_outcome") {
    const targetCwd = cwd || process.cwd();
    const serverId = typeof body.serverId === "string" && body.serverId.trim() ? body.serverId.trim() : "unknown";
    const outcome = String(body.outcome || "") as "ok" | LspFailureReasonCode;
    const allowed = new Set(["ok", "binary_missing", "crash", "init_failed", "timeout", "no_response", "false_positive_noise"]);
    if (!allowed.has(outcome)) {
      return NextResponse.json({ error: "Invalid outcome" }, { status: 400, headers: NO_STORE });
    }
    recordLspOutcome(
      {
        cwd: targetCwd,
        serverId,
        outcome,
        message: typeof body.message === "string" ? body.message : undefined,
        diagnostics: Array.isArray(body.diagnostics) ? body.diagnostics : undefined,
      },
      agentDir,
    );
  } else if (action === "set_hook_mode") {
    const mode = body.hookMode;
    if (mode !== "agent_end" && mode !== "edit_write" && mode !== "disabled") {
      return NextResponse.json({ error: "Invalid hookMode" }, { status: 400, headers: NO_STORE });
    }
    writeAgentLspHookMode(agentDir, mode);
  } else if (action === "install_toolchain") {
    const rawTarget = String(body.target || "recommended");
    const allowedTargets = new Set<LspToolchainInstallTarget>(["recommended", "typescript-language-server", "ruff"]);
    if (!allowedTargets.has(rawTarget as LspToolchainInstallTarget)) {
      return NextResponse.json({ error: "Invalid toolchain target" }, { status: 400, headers: NO_STORE });
    }
    try {
      await installLspToolchain(rawTarget as LspToolchainInstallTarget, { agentDir, awpRoot: process.cwd() });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return NextResponse.json({ error: msg }, { status: 502, headers: NO_STORE });
    }
    return NextResponse.json(buildSnapshot(cwd, true), { headers: NO_STORE });
  } else if (action === "sync_extension") {
    await syncInstalledPiLspExtension(agentDir, process.cwd());
    return NextResponse.json(buildSnapshot(cwd, true), { headers: NO_STORE });
  } else {
    return NextResponse.json({ error: "Unsupported action" }, { status: 400, headers: NO_STORE });
  }

  return NextResponse.json(buildSnapshot(cwd), { headers: NO_STORE });
}
