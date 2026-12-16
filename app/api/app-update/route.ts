import { NextResponse } from "next/server";
import type { AppUpdateResponse } from "@/lib/api-types";
import { getPiWebReleaseUrl, getPiWebVersionFromReleaseRedirect, isNewerStableVersion, PI_WEB_LATEST_RELEASE_URL } from "@/lib/app-update";
import { isApiRequestAllowed } from "@/lib/request-security";
import { inspectAwpRuntimeLayout, readInstalledAppVersion, upgradeAwpApplication } from "@/lib/runtime-self-updater";
import { resolveRequestWebUser } from "@/lib/web-users";

export const dynamic = "force-dynamic";

const CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10_000;

interface AppUpdateCache {
  value?: AppUpdateResponse;
  expiresAt: number;
  inFlight?: Promise<AppUpdateResponse>;
}

declare global {
  var __piWebAppUpdateCache: AppUpdateCache | undefined;
}

function getCache(): AppUpdateCache {
  return globalThis.__piWebAppUpdateCache ??= { expiresAt: 0 };
}

function buildCapabilityFields(canManage: boolean) {
  const layout = inspectAwpRuntimeLayout();
  return {
    installMode: layout.installMode,
    canUpgrade: layout.appCanUpgrade,
    upgradeBlockedReason: layout.appUpgradeBlockedReason,
    canManage,
  };
}

async function fetchLatestVersion(): Promise<AppUpdateResponse> {
  const currentVersion = readInstalledAppVersion();
  // GitHub's public latest-release redirect carries the stable tag without the
  // REST API quota shared by every installation behind the same proxy exit.
  const response = await fetch(PI_WEB_LATEST_RELEASE_URL, {
    method: "HEAD",
    redirect: "manual",
    cache: "no-store",
    headers: {
      "User-Agent": "pi-web-standalone-update-check",
    },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (![301, 302, 303, 307, 308].includes(response.status)) {
    throw new Error(`GitHub Releases returned HTTP ${response.status}`);
  }
  const latestVersion = getPiWebVersionFromReleaseRedirect(response.headers.get("location"));
  const releaseUrl = latestVersion ? getPiWebReleaseUrl(latestVersion) : null;
  if (!latestVersion || !releaseUrl) throw new Error("GitHub Releases returned an invalid tag");

  return {
    currentVersion,
    latestVersion,
    updateAvailable: isNewerStableVersion(latestVersion, currentVersion),
    releaseUrl,
  };
}

async function loadUpdateStatus(force = false): Promise<AppUpdateResponse> {
  const cache = getCache();
  if (!force && cache.value && cache.expiresAt > Date.now()) return cache.value;
  if (!cache.inFlight || force) {
    cache.inFlight = fetchLatestVersion().then((value) => {
      cache.value = value;
      cache.expiresAt = Date.now() + CACHE_TTL_MS;
      return value;
    }).finally(() => {
      cache.inFlight = undefined;
    });
  }

  try {
    return await cache.inFlight;
  } catch (error) {
    if (!force && cache.value) return cache.value;
    throw error;
  }
}

export async function GET(request: Request) {
  const webUser = resolveRequestWebUser(request);
  const canManage = !webUser || webUser.role === "admin";
  const currentVersion = readInstalledAppVersion();
  const skipVersionCheck = process.env.PI_WEB_SKIP_VERSION_CHECK === "1";

  const params = new URL(request.url).searchParams;
  const force = params.get("force") === "1" || params.get("force") === "true";
  const localOnly = params.get("localOnly") === "1" || params.get("localOnly") === "true";

  if (skipVersionCheck || localOnly) {
    return NextResponse.json(
      {
        currentVersion,
        latestVersion: skipVersionCheck ? currentVersion : "",
        updateAvailable: false,
        releaseUrl: "",
        ...buildCapabilityFields(canManage),
      } satisfies AppUpdateResponse,
      { headers: { "Cache-Control": "no-store" } },
    );
  }
  try {
    const base = await loadUpdateStatus(force);
    return NextResponse.json(
      {
        ...base,
        currentVersion,
        updateAvailable: isNewerStableVersion(base.latestVersion, currentVersion),
        ...buildCapabilityFields(canManage),
      } satisfies AppUpdateResponse,
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export async function POST(request: Request) {
  if (!isApiRequestAllowed(request)) {
    return NextResponse.json({ error: "请求来源不受信任" }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }
  const webUser = resolveRequestWebUser(request);
  if (webUser?.role === "member") {
    return NextResponse.json({ error: "仅管理员可执行 Agent Web Plus 升级" }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }
  try {
    const status = await upgradeAwpApplication();
    return NextResponse.json(status, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const status = error && typeof error === "object" && "status" in error
      ? Number((error as { status?: unknown }).status)
      : 502;
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Agent Web Plus 升级失败" },
      { status: status >= 400 && status <= 599 ? status : 502, headers: { "Cache-Control": "no-store" } },
    );
  }
}
