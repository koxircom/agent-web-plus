import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export interface AdminSkillCatalogEntry {
  name: string;
  description: string;
}

export function parseSkillFrontmatter(markdown: string): { name?: string; description?: string } {
  const normalized = markdown.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) return {};
  const endIdx = normalized.indexOf("\n---", 4);
  if (endIdx === -1) return {};
  const frontmatter = normalized.slice(4, endIdx);
  const lines = frontmatter.split("\n");

  const out: { name?: string; description?: string } = {};
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const match = /^(name|description)\s*:\s*(.*)$/.exec(line);
    if (!match) {
      i += 1;
      continue;
    }
    const key = match[1] as "name" | "description";
    const rawValue = match[2].trim();
    if (rawValue === "|" || rawValue === ">" || rawValue === "|-" || rawValue === ">-") {
      const collected: string[] = [];
      i += 1;
      while (i < lines.length) {
        const sub = lines[i];
        if (!sub.trim()) {
          collected.push("");
          i += 1;
          continue;
        }
        if (!/^\s+/.test(sub)) break;
        collected.push(sub.trim());
        i += 1;
      }
      const joined = collected.filter(Boolean).join(" ").trim();
      if (joined) out[key] = joined;
      continue;
    }
    let cleaned = rawValue;
    if (
      (cleaned.startsWith('"') && cleaned.endsWith('"') && cleaned.length >= 2)
      || (cleaned.startsWith("'") && cleaned.endsWith("'") && cleaned.length >= 2)
    ) {
      cleaned = cleaned.slice(1, -1).trim();
    }
    if (cleaned) out[key] = cleaned;
    i += 1;
  }

  return out;
}

const ADMIN_SKILLS_CATALOG_TTL_MS = 30_000;

declare global {
  var __piAdminSkillsCatalogCache:
    | Map<string, { expiresAt: number; dirSig: string; entries: AdminSkillCatalogEntry[] }>
    | undefined;
}

function getAdminSkillsCatalogCache() {
  if (!globalThis.__piAdminSkillsCatalogCache) {
    globalThis.__piAdminSkillsCatalogCache = new Map();
  }
  return globalThis.__piAdminSkillsCatalogCache;
}

export function clearAdminSkillsCatalogCache(): void {
  globalThis.__piAdminSkillsCatalogCache?.clear();
}

function computeRootsSignature(absRoots: readonly string[]): string {
  return absRoots
    .map((absRoot) => {
      try {
        const st = statSync(absRoot);
        return `${absRoot}:${st.ino}:${st.mtimeMs}:${st.size}`;
      } catch {
        return `${absRoot}:missing`;
      }
    })
    .join("|");
}

export function discoverAdminSkillsCatalog(options?: {
  cwd?: string | null;
  extraRoots?: readonly string[];
  homeDir?: string;
}): AdminSkillCatalogEntry[] {
  const home = options?.homeDir || os.homedir();
  const cwd = (options?.cwd || "").trim();
  const candidateRoots = [
    ...(cwd ? [path.join(cwd, ".agents", "skills"), path.join(cwd, ".pi", "skills")] : []),
    path.join(home, ".pi", "agent", "skills"),
    path.join(home, ".pi", "skills"),
    path.join(home, ".agents", "skills"),
    path.join(home, ".codex", "skills"),
    ...(options?.extraRoots ?? []),
  ];

  const orderedRoots: string[] = [];
  const seenKeySet = new Set<string>();
  for (const root of candidateRoots) {
    const absRoot = path.resolve(root);
    if (seenKeySet.has(absRoot)) continue;
    seenKeySet.add(absRoot);
    orderedRoots.push(absRoot);
  }

  const cacheKey = orderedRoots.join("|");
  const dirSig = computeRootsSignature(orderedRoots);
  const cache = getAdminSkillsCatalogCache();
  const cached = cache.get(cacheKey);
  const now = Date.now();
  if (cached && cached.dirSig === dirSig && cached.expiresAt > now) {
    return cached.entries.map((entry) => ({ ...entry }));
  }

  const byName = new Map<string, string>();
  for (const absRoot of orderedRoots) {
    if (!existsSync(absRoot)) continue;

    let entries: Array<{ name: string; isDirectory: () => boolean; isSymbolicLink: () => boolean }> = [];
    try {
      entries = readdirSync(absRoot, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const skillMd = path.join(absRoot, entry.name, "SKILL.md");
      if (!existsSync(skillMd)) continue;
      let parsed: { name?: string; description?: string } = {};
      try {
        const content = readFileSync(skillMd, "utf8");
        parsed = parseSkillFrontmatter(content);
      } catch {
        parsed = {};
      }
      const name = (parsed.name || entry.name).trim();
      if (!name) continue;
      const desc = (parsed.description || "").trim();
      const prev = byName.get(name);
      if (prev === undefined || (!prev && desc)) {
        byName.set(name, desc);
      }
    }
  }

  const result = Array.from(byName.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([name, description]) => ({ name, description }));

  cache.set(cacheKey, {
    expiresAt: now + ADMIN_SKILLS_CATALOG_TTL_MS,
    dirSig,
    entries: result,
  });
  return result.map((entry) => ({ ...entry }));
}
