import { existsSync } from "node:fs";
import path from "node:path";
import { DefaultResourceLoader, getAgentDir } from "@earendil-works/pi-coding-agent";
import type { SkillInfo, SkillsResponse } from "@/lib/api-types";
import { annotateSkillsWithInstallInfo } from "@/lib/skill-lock";
import { getProjectTrustStatus, projectTrustReloadOptions } from "@/lib/project-trust";

const SKILLS_CACHE_TTL_MS = 10 * 60_000;
const SKILLS_CACHE_STALE_MS = 12 * 60 * 60_000;
const MAX_SKILLS_CACHE_ENTRIES = 32;

interface SkillsCacheEntry {
  data: SkillsResponse;
  expiresAt: number;
  staleUntil: number;
}

interface SkillsCacheState {
  entries: Map<string, SkillsCacheEntry>;
  inFlight: Map<string, Promise<SkillsResponse>>;
  generation: number;
}

declare global {
  var __piSkillsServiceCache: SkillsCacheState | undefined;
}

function getSkillsCacheState(): SkillsCacheState {
  if (!globalThis.__piSkillsServiceCache) {
    globalThis.__piSkillsServiceCache = {
      entries: new Map(),
      inFlight: new Map(),
      generation: 0,
    };
  }
  return globalThis.__piSkillsServiceCache;
}

export function invalidateSkillsCache(): void {
  const state = getSkillsCacheState();
  state.generation += 1;
  state.entries.clear();
  state.inFlight.clear();
}

async function computeSkillsWithInstallInfo(
  cwd: string,
  agentDir: string,
  trusted: boolean,
): Promise<SkillsResponse> {
  // Skip loading extensions (e.g. mcp-bridge), prompt templates, themes, and context files:
  // getSkills() only needs skill discovery, cutting cold reload latency ~60x (2.6s -> ~44ms).
  const loader = new DefaultResourceLoader({
    cwd,
    agentDir,
    noExtensions: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
  });
  await loader.reload(projectTrustReloadOptions(cwd, agentDir));
  const { skills, diagnostics } = loader.getSkills();
  return {
    skills: annotateSkillsWithInstallInfo(skills as SkillInfo[], { cwd, agentDir }),
    diagnostics,
    projectResourcesLoaded: trusted,
  };
}

function refreshSkillsCacheEntry(
  cacheKey: string,
  cwd: string,
  agentDir: string,
  trusted: boolean,
): Promise<SkillsResponse> {
  const state = getSkillsCacheState();
  const existing = state.inFlight.get(cacheKey);
  if (existing) return existing;

  const generation = state.generation;
  const promise = computeSkillsWithInstallInfo(cwd, agentDir, trusted)
    .then((data) => {
      if (state.generation === generation && state.inFlight.get(cacheKey) === promise) {
        const now = Date.now();
        state.entries.delete(cacheKey);
        for (const [k, entry] of state.entries) {
          if (entry.staleUntil <= now) state.entries.delete(k);
        }
        while (state.entries.size >= MAX_SKILLS_CACHE_ENTRIES) {
          const oldest = state.entries.keys().next().value;
          if (oldest === undefined) break;
          state.entries.delete(oldest);
        }
        state.entries.set(cacheKey, {
          data,
          expiresAt: now + SKILLS_CACHE_TTL_MS,
          staleUntil: now + SKILLS_CACHE_TTL_MS + SKILLS_CACHE_STALE_MS,
        });
      }
      return data;
    })
    .finally(() => {
      if (state.inFlight.get(cacheKey) === promise) {
        state.inFlight.delete(cacheKey);
      }
    });

  state.inFlight.set(cacheKey, promise);
  return promise;
}

export async function loadSkillsWithInstallInfo(cwd: string): Promise<SkillsResponse> {
  const agentDir = getAgentDir();
  const trusted = getProjectTrustStatus(cwd, agentDir).trusted;
  const cacheKey = `${agentDir}\0${path.resolve(cwd)}\0${trusted ? "1" : "0"}`;
  const state = getSkillsCacheState();
  const cached = state.entries.get(cacheKey);
  const now = Date.now();

  if (cached) {
    if (cached.expiresAt > now) {
      return cached.data;
    }
    if (cached.staleUntil > now) {
      if (!state.inFlight.has(cacheKey)) {
        void refreshSkillsCacheEntry(cacheKey, cwd, agentDir, trusted).catch(() => {});
      }
      return cached.data;
    }
    state.entries.delete(cacheKey);
  }

  return refreshSkillsCacheEntry(cacheKey, cwd, agentDir, trusted);
}

export async function warmSkillsForCwds(cwds: readonly string[], maxCount = 4): Promise<void> {
  const seen = new Set<string>();
  const targets: string[] = [];
  for (const raw of cwds) {
    if (targets.length >= maxCount) break;
    const trimmed = typeof raw === "string" ? raw.trim() : "";
    if (!trimmed) continue;
    const resolved = path.resolve(trimmed);
    if (seen.has(resolved) || !existsSync(resolved)) continue;
    seen.add(resolved);
    targets.push(resolved);
  }
  for (let i = 0; i < targets.length; i += 1) {
    try {
      await loadSkillsWithInstallInfo(targets[i]);
    } catch {
      // Best-effort warmup only.
    }
    if (i + 1 < targets.length) {
      await new Promise((r) => setTimeout(r, 40));
    }
  }
}
