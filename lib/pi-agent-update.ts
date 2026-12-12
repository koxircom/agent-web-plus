/* eslint-disable @typescript-eslint/no-explicit-any */
import { isRestrictedMemberClient } from "./web-user-client.ts";

export const PI_AGENT_UPDATE_STORAGE_KEY = "pi_enh_agent_update_cache_v2";
export const PI_AGENT_UPDATE_CACHE_TTL = 6 * 3600 * 1000;
export const PI_AGENT_OFFICIAL_REPO = "https://github.com/earendil-works/pi";

export interface PiAgentUpdateState {
  currentVersion: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  releaseUrl: string;
  checkedAt: number;
  isChecking: boolean;
  error: string | null;
}

export function parseSemVer(v: any): [number, number, number] | null {
  const m = v ? /^(\d+)\.(\d+)\.(\d+)/.exec(String(v).replace(/^v/i, "").trim()) : null;
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export function isNewerSemVer(latest: any, current: any): boolean {
  const l = parseSemVer(latest);
  const c = parseSemVer(current);
  if (!l || !c) return false;
  for (let i = 0; i < 3; i++) {
    if (l[i] > c[i]) return true;
    if (l[i] < c[i]) return false;
  }
  return false;
}

export function getPiAgentUpdateState(
  winArg?: any,
  storageArg?: any,
  storageKey = PI_AGENT_UPDATE_STORAGE_KEY,
  cacheTtl = PI_AGENT_UPDATE_CACHE_TTL,
): PiAgentUpdateState {
  const win = winArg ?? (typeof window !== "undefined" ? window : ({} as any));
  const storage = storageArg ?? (typeof localStorage !== "undefined" ? localStorage : null);
  const currentVer = typeof win.__PI_OFFICIAL_AGENT_VERSION__ === "string" ? win.__PI_OFFICIAL_AGENT_VERSION__.trim() || null : null;
  if (!win.__PI_AGENT_UPDATE_STATE__) {
    win.__PI_AGENT_UPDATE_STATE__ = {
      currentVersion: currentVer,
      latestVersion: null,
      updateAvailable: false,
      releaseUrl: `${PI_AGENT_OFFICIAL_REPO}/releases`,
      checkedAt: 0,
      isChecking: false,
      error: null,
    };
    try {
      const raw = storage?.getItem?.(storageKey);
      if (raw) {
        const cached = JSON.parse(raw);
        if (cached && cached.latestVersion && cached.checkedAt) {
          if (Date.now() - cached.checkedAt <= cacheTtl && cached.currentVersion === currentVer) {
            win.__PI_AGENT_UPDATE_STATE__.latestVersion = cached.latestVersion;
            win.__PI_AGENT_UPDATE_STATE__.updateAvailable = Boolean(cached.updateAvailable);
            win.__PI_AGENT_UPDATE_STATE__.releaseUrl = cached.releaseUrl || `${PI_AGENT_OFFICIAL_REPO}/releases/tag/v${cached.latestVersion}`;
            win.__PI_AGENT_UPDATE_STATE__.checkedAt = cached.checkedAt;
          }
        }
      }
    } catch {}
  }
  return win.__PI_AGENT_UPDATE_STATE__;
}

let piAgentCheckInFlight: Promise<PiAgentUpdateState> | null = null;
let piAgentCheckInFlightIncludesUpstream = false;

export async function checkPiAgentUpdate(force = false, scheduleDomSync?: () => void): Promise<PiAgentUpdateState> {
  const state = getPiAgentUpdateState();
  if (piAgentCheckInFlight) {
    return !force || piAgentCheckInFlightIncludesUpstream
      ? piAgentCheckInFlight
      : piAgentCheckInFlight.then(() => checkPiAgentUpdate(true, scheduleDomSync));
  }
  if (!force && state.checkedAt && Date.now() - state.checkedAt <= PI_AGENT_UPDATE_CACHE_TTL) return state;
  state.isChecking = true;
  state.error = null;
  piAgentCheckInFlightIncludesUpstream = Boolean(force);
  piAgentCheckInFlight = (async () => {
    try {
      if (await isRestrictedMemberClient()) {
        state.checkedAt = Date.now();
        return state;
      }
      let latestVer: string | null = null;
      const readVer = async (url: string, ms: number, pick: (j: any) => string, headers?: Record<string, string>) => {
        try {
          const ctrl = new AbortController();
          const tid = setTimeout(() => ctrl.abort(), ms);
          const resp = await fetch(url, { signal: ctrl.signal, cache: "no-store", ...(headers ? { headers } : {}) });
          clearTimeout(tid);
          if (resp?.ok) {
            const v = pick(await resp.json());
            if (v && (!latestVer || isNewerSemVer(v, latestVer))) latestVer = v;
          }
        } catch {}
      };
      await readVer("/api/pi-update?cachedOnly=1", 2000, (j) => (typeof j?.latestVersion === "string" ? j.latestVersion.trim() : ""));
      if (force) {
        await readVer(
          "https://registry.npmjs.org/@earendil-works/pi-coding-agent/latest",
          4000,
          (j) => (typeof j?.version === "string" ? j.version.trim() : ""),
        );
        await readVer(
          "https://api.github.com/repos/earendil-works/pi/releases/latest",
          4000,
          (j) => (typeof j?.tag_name === "string" ? j.tag_name.replace(/^v/i, "").trim() : ""),
          { Accept: "application/vnd.github.v3+json" },
        );
      }
      state.checkedAt = Date.now();
      if (latestVer) {
        state.latestVersion = latestVer;
        state.updateAvailable = isNewerSemVer(latestVer, state.currentVersion);
        state.releaseUrl = `${PI_AGENT_OFFICIAL_REPO}/releases/tag/v${latestVer}`;
        try {
          if (typeof localStorage !== "undefined") {
            localStorage.setItem(
              PI_AGENT_UPDATE_STORAGE_KEY,
              JSON.stringify({
                currentVersion: state.currentVersion,
                latestVersion: state.latestVersion,
                updateAvailable: state.updateAvailable,
                releaseUrl: state.releaseUrl,
                checkedAt: state.checkedAt,
              }),
            );
          }
        } catch {}
      }
    } catch (err) {
      state.error = err instanceof Error ? err.message : String(err);
      state.checkedAt = Date.now();
    } finally {
      state.isChecking = false;
      piAgentCheckInFlight = null;
      piAgentCheckInFlightIncludesUpstream = false;
      if (state.latestVersion) scheduleDomSync?.();
      try {
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("pi-agent-update-state-change"));
        }
      } catch {}
    }
    return state;
  })();
  return piAgentCheckInFlight;
}
