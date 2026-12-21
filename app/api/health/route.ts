import { accessSync, constants, readFileSync } from "node:fs";
import { join } from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { getRpcSessionDebugSnapshots } from "@/lib/rpc-manager";
import { getRuntimeTelemetrySnapshot } from "@/lib/runtime-telemetry";
import { getTerminalStats } from "@/lib/terminal-manager";
import { isAnyAuthEnabled, resolveRequestWebUser } from "@/lib/web-users";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;
const SDK_PACKAGES = [
  "pi-ai",
  "pi-agent-core",
  "pi-coding-agent",
  "pi-tui",
] as const;

let cachedVersion: string | undefined;

function readAppVersion(): string {
  if (process.env.NEXT_PUBLIC_APP_VERSION) {
    return process.env.NEXT_PUBLIC_APP_VERSION;
  }
  if (cachedVersion) return cachedVersion;
  try {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")) as {
      version?: string;
    };
    cachedVersion = typeof pkg.version === "string" ? pkg.version : "0.0.0";
  } catch {
    cachedVersion = "0.0.0";
  }
  return cachedVersion;
}

function readSdkVersions(): Record<string, string> {
  const result: Record<string, string> = {};
  for (const name of SDK_PACKAGES) {
    try {
      const pkgPath = join(process.cwd(), "node_modules", "@earendil-works", name, "package.json");
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: string };
      result[name] = typeof pkg.version === "string" ? pkg.version : "unknown";
    } catch {
      result[name] = "unknown";
    }
  }
  return result;
}

function isAuthorizedForDetail(request: NextRequest): boolean {
  const password = process.env.PI_WEB_PASSWORD;
  if (!isAnyAuthEnabled(password)) return true;

  const user = resolveRequestWebUser(request, password);
  return Boolean(user && user.role === "admin");
}

function checkDataDirWritable(): boolean {
  try {
    accessSync(getAgentDir(), constants.R_OK | constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function readDeployPending(): { targetVersion: string; restartAt: string } | null {
  try {
    const raw = JSON.parse(readFileSync(join(getAgentDir(), "state", "deploy-pending.json"), "utf8")) as {
      targetVersion?: unknown;
      restartAt?: unknown;
      noticeAt?: unknown;
    };
    if (typeof raw.targetVersion !== "string" || typeof raw.restartAt !== "string") return null;
    const noticeMs = typeof raw.noticeAt === "string" ? Date.parse(raw.noticeAt) : Date.parse(raw.restartAt);
    if (!Number.isFinite(noticeMs) || Date.now() - noticeMs > 5 * 60_000) return null;
    return { targetVersion: raw.targetVersion, restartAt: raw.restartAt };
  } catch {
    return null;
  }
}

/**
 * Health probe for Docker, CI, and operators.
 * - `GET /api/health` returns minimal public status with zero internal details.
 * - `GET /api/health?detail=1` requires authentication when password protection
 *   is enabled and reports writable storage + non-sensitive runtime counts and
 *   process telemetry (never exposing absolute host paths).
 */
export function GET(request: NextRequest) {
  const version = readAppVersion();
  const uptimeSeconds = Math.floor(process.uptime());
  const detail = request.nextUrl.searchParams.get("detail") === "1";

  const deployPending = readDeployPending();
  if (!detail) {
    return NextResponse.json(
      {
        ok: true,
        status: "ok",
        version,
        uptimeSeconds,
        ...(deployPending ? { deployPending } : {}),
      },
      { headers: NO_STORE_HEADERS },
    );
  }

  if (!isAuthorizedForDetail(request)) {
    return NextResponse.json(
      { error: "Authentication required" },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const dataDirWritable = checkDataDirWritable();
  let activeSessions = 0;
  let activeTerminals = 0;
  let telemetry = null;
  try {
    activeSessions = getRpcSessionDebugSnapshots().length;
  } catch {
    activeSessions = 0;
  }
  try {
    activeTerminals = getTerminalStats().count;
  } catch {
    activeTerminals = 0;
  }
  try {
    telemetry = getRuntimeTelemetrySnapshot();
  } catch {
    telemetry = null;
  }

  const ok = dataDirWritable;
  return NextResponse.json(
    {
      ok,
      status: ok ? "ok" : "degraded",
      version,
      uptimeSeconds,
      checks: {
        dataDirWritable,
      },
      runtime: {
        nodeVersion: process.versions.node,
        sdk: readSdkVersions(),
        activeSessions,
        activeTerminals,
        ...(telemetry ? {
          memory: telemetry.memory,
          eventLoop: telemetry.eventLoop,
          storageCleanup: telemetry.storageCleanup,
        } : {}),
      },
    },
    { status: ok ? 200 : 503, headers: NO_STORE_HEADERS },
  );
}
