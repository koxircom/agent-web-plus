import type { OdooAddonLatestEntry } from "./session-addon-updates";

export interface AddonLatestSourceInfo {
  sessionId: string;
  updatedAt?: string;
  version?: string;
  engine?: string;
  sessionTitle?: string;
}

type TitleEntry = { title?: string; engine?: string };

const CACHE_TTL_MS = 60_000;
let titleCache: { at: number; map: Map<string, TitleEntry> } | null = null;
let inflightTitleMap: Promise<Map<string, TitleEntry>> | null = null;

export function resetAddonSessionTitleCacheForTest(): void {
  titleCache = null;
  inflightTitleMap = null;
}

async function collectTitleMap(): Promise<Map<string, TitleEntry>> {
  const map = new Map<string, TitleEntry>();
  const put = (id: unknown, title: unknown, engine: string) => {
    const raw = typeof id === "string" ? id.trim() : "";
    if (!raw) return;
    const cleanTitle = typeof title === "string" && title.trim() ? title.trim() : undefined;
    const keys = [raw];
    if (raw.startsWith("acp:")) keys.push(raw.slice(4));
    for (const key of keys) {
      const prev = map.get(key);
      if (!prev) {
        map.set(key, { ...(cleanTitle ? { title: cleanTitle } : {}), engine });
      } else if (!prev.title && cleanTitle) {
        map.set(key, { ...prev, title: cleanTitle });
      }
    }
  };

  try {
    const { listSessionSummaries } = await import("./session-reader");
    const sessions = await listSessionSummaries();
    for (const session of sessions || []) put(session?.id, session?.name, "pi");
  } catch {}
  try {
    const { listAcpSessions } = await import("./execution-engines/acp-engine");
    const sessions = await listAcpSessions();
    for (const session of sessions || []) put(session?.id, session?.name, "antigravity");
  } catch {}
  try {
    const { listCodexSessions } = await import("./execution-engines/codex-engine");
    const result: unknown = await listCodexSessions({});
    const sessions = Array.isArray(result)
      ? result
      : (result && typeof result === "object" && Array.isArray((result as { sessions?: unknown[] }).sessions)
        ? (result as { sessions: unknown[] }).sessions
        : []);
    for (const session of sessions as Array<{ id?: unknown; name?: unknown; title?: unknown }>) {
      put(session?.id, session?.name ?? session?.title, "codex");
    }
  } catch {}
  return map;
}

async function getAddonSessionTitleMap(): Promise<Map<string, TitleEntry>> {
  const now = Date.now();
  if (titleCache && now - titleCache.at < CACHE_TTL_MS) return titleCache.map;
  if (inflightTitleMap) return inflightTitleMap;
  const run = collectTitleMap()
    .then((map) => {
      titleCache = { at: Date.now(), map };
      return map;
    })
    .finally(() => {
      inflightTitleMap = null;
    });
  inflightTitleMap = run;
  return run;
}

export async function resolveAddonLatestSources(
  latestByAddon: Record<string, OdooAddonLatestEntry>,
): Promise<Record<string, AddonLatestSourceInfo>> {
  const entries = Object.entries(latestByAddon || {});
  if (entries.length === 0) return {};
  const titleMap = await getAddonSessionTitleMap();
  const sources: Record<string, AddonLatestSourceInfo> = {};
  for (const [technical, entry] of entries) {
    const sessionId = typeof entry?.sessionId === "string" ? entry.sessionId.trim() : "";
    if (!sessionId) continue;
    const info = titleMap.get(sessionId) || titleMap.get(sessionId.replace(/^acp:/, ""));
    const engine = entry.engine || info?.engine;
    const sessionTitle = entry.sessionTitle || info?.title;
    sources[technical] = {
      sessionId,
      ...(entry.updatedAt ? { updatedAt: entry.updatedAt } : {}),
      ...(entry.version ? { version: entry.version } : {}),
      ...(engine ? { engine } : {}),
      ...(sessionTitle ? { sessionTitle } : {}),
    };
  }
  return sources;
}
