export const SESSION_TAGS_STORAGE_KEY = "pi-enh-session-tags-definitions-v1";
export const SESSION_TAG_MAPPING_STORAGE_KEY = "pi-enh-session-tags-mapping-v1";
export const SESSION_TAGS_CHANGE_EVENT = "pi-enh-session-tags-change";

export interface SessionTagDefinition {
  id: string;
  name: string;
  color: string;
  createdAt?: number;
}

export type SessionTagMappings = Record<string, string[]>;

export interface TagPaletteItem {
  name: string;
  color: string;
  bg: string;
  border: string;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const SESSION_TAG_PALETTE: readonly TagPaletteItem[] = Object.freeze([
  { name: "天蓝", color: "#38bdf8", bg: "rgba(56, 189, 248, 0.16)", border: "rgba(56, 189, 248, 0.35)" },
  { name: "翠绿", color: "#34d399", bg: "rgba(52, 211, 153, 0.16)", border: "rgba(52, 211, 153, 0.35)" },
  { name: "珊瑚橙", color: "#fb923c", bg: "rgba(251, 146, 60, 0.16)", border: "rgba(251, 146, 60, 0.35)" },
  { name: "玫红", color: "#f472b6", bg: "rgba(244, 114, 182, 0.16)", border: "rgba(244, 114, 182, 0.35)" },
  { name: "紫罗兰", color: "#a78bfa", bg: "rgba(167, 139, 250, 0.16)", border: "rgba(167, 139, 250, 0.35)" },
  { name: "青碧", color: "#2dd4bf", bg: "rgba(45, 212, 191, 0.16)", border: "rgba(45, 212, 191, 0.35)" },
  { name: "琥珀黄", color: "#facc15", bg: "rgba(250, 204, 21, 0.16)", border: "rgba(250, 204, 21, 0.35)" },
  { name: "朱红", color: "#fb7185", bg: "rgba(251, 113, 133, 0.16)", border: "rgba(251, 113, 133, 0.35)" },
  { name: "靛蓝", color: "#818cf8", bg: "rgba(129, 140, 248, 0.16)", border: "rgba(129, 140, 248, 0.35)" },
  { name: "薄荷绿", color: "#4ade80", bg: "rgba(74, 222, 128, 0.16)", border: "rgba(74, 222, 128, 0.35)" },
  { name: "洋红", color: "#e879f9", bg: "rgba(232, 121, 249, 0.16)", border: "rgba(232, 121, 249, 0.35)" },
  { name: "石墨灰", color: "#9ca3af", bg: "rgba(156, 163, 175, 0.16)", border: "rgba(156, 163, 175, 0.35)" },
]);

function getBrowserStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage) return storage;
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function getTagPaletteItem(colorHex?: string | null): TagPaletteItem {
  const hex = (colorHex || "").trim().toLowerCase();
  const found = SESSION_TAG_PALETTE.find((item) => item.color.toLowerCase() === hex);
  if (found) return found;
  return {
    name: "自定义",
    color: colorHex?.trim() || "#9ca3af",
    bg: "rgba(156, 163, 175, 0.16)",
    border: "rgba(156, 163, 175, 0.35)",
  };
}

export function notifySessionTagsChanged(): void {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(new CustomEvent(SESSION_TAGS_CHANGE_EVENT));
  } catch {}
  try {
    const w = window as unknown as {
      __PI_ENH_SYNC_SESSION_TAGS__?: () => void;
      __PI_ENH_RERENDER_SESSIONS__?: () => void;
    };
    if (typeof w.__PI_ENH_SYNC_SESSION_TAGS__ === "function") {
      w.__PI_ENH_SYNC_SESSION_TAGS__();
    } else if (typeof w.__PI_ENH_RERENDER_SESSIONS__ === "function") {
      w.__PI_ENH_RERENDER_SESSIONS__();
    }
  } catch {}
}

export function readSessionTags(storage?: StorageLike | null): SessionTagDefinition[] {
  const store = getBrowserStorage(storage);
  if (!store) return [];
  try {
    const raw = store.getItem(SESSION_TAGS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is SessionTagDefinition =>
        Boolean(item && typeof item === "object" && typeof (item as SessionTagDefinition).id === "string" && typeof (item as SessionTagDefinition).name === "string"),
    );
  } catch {
    return [];
  }
}

export function writeSessionTags(tags: SessionTagDefinition[], storage?: StorageLike | null): void {
  const store = getBrowserStorage(storage);
  if (!store) return;
  store.setItem(SESSION_TAGS_STORAGE_KEY, JSON.stringify(tags || []));
}

export function readSessionTagMappings(storage?: StorageLike | null): SessionTagMappings {
  const store = getBrowserStorage(storage);
  if (!store) return {};
  try {
    const raw = store.getItem(SESSION_TAG_MAPPING_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as SessionTagMappings;
  } catch {
    return {};
  }
}

export function writeSessionTagMappings(mappings: SessionTagMappings, storage?: StorageLike | null): void {
  const store = getBrowserStorage(storage);
  if (!store) return;
  store.setItem(SESSION_TAG_MAPPING_STORAGE_KEY, JSON.stringify(mappings || {}));
}

export function countSessionTagUsage(tagId: string, mappings?: SessionTagMappings, storage?: StorageLike | null): number {
  if (!tagId) return 0;
  const map = mappings ?? readSessionTagMappings(storage);
  let count = 0;
  for (const sid of Object.keys(map)) {
    const list = map[sid];
    if (Array.isArray(list) && list.includes(tagId)) count += 1;
  }
  return count;
}

export function getRecommendedTagColor(existingTags?: readonly SessionTagDefinition[], storage?: StorageLike | null): TagPaletteItem {
  const tags = existingTags ?? readSessionTags(storage);
  const counts = new Map<string, number>();
  for (const item of SESSION_TAG_PALETTE) {
    counts.set(item.color.toLowerCase(), 0);
  }
  for (const tag of tags) {
    if (tag.color) {
      const c = tag.color.toLowerCase();
      counts.set(c, (counts.get(c) ?? 0) + 1);
    }
  }
  let minCount = Infinity;
  let candidates: TagPaletteItem[] = [];
  for (const item of SESSION_TAG_PALETTE) {
    const count = counts.get(item.color.toLowerCase()) ?? 0;
    if (count < minCount) {
      minCount = count;
      candidates = [item];
    } else if (count === minCount) {
      candidates.push(item);
    }
  }
  return candidates[0] ?? SESSION_TAG_PALETTE[0];
}

export function createSessionTag(
  name: string,
  color?: string | null,
  storage?: StorageLike | null,
): SessionTagDefinition | null {
  const trimmed = (name || "").trim();
  if (!trimmed) return null;

  if (!storage && typeof window !== "undefined") {
    const bridge = window as unknown as {
      __PI_ENH_CREATE_SESSION_TAG__?: (name: string, color?: string | null) => SessionTagDefinition | null;
    };
    if (typeof bridge.__PI_ENH_CREATE_SESSION_TAG__ === "function") {
      const created = bridge.__PI_ENH_CREATE_SESSION_TAG__(trimmed, color ?? null);
      notifySessionTagsChanged();
      return created;
    }
  }

  const existing = readSessionTags(storage);
  const found = existing.find((t) => t.name.toLowerCase() === trimmed.toLowerCase());
  if (found) return found;

  const assignedColor = color || getRecommendedTagColor(existing, storage).color;
  const created: SessionTagDefinition = {
    id: `tag_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    name: trimmed,
    color: assignedColor,
    createdAt: Date.now(),
  };
  writeSessionTags([...existing, created], storage);
  if (!storage) notifySessionTagsChanged();
  return created;
}

export function updateSessionTag(
  tagId: string,
  patch: { name?: string; color?: string },
  storage?: StorageLike | null,
): boolean {
  if (!tagId || !patch) return false;

  if (!storage && typeof window !== "undefined") {
    const bridge = window as unknown as {
      __PI_ENH_UPDATE_SESSION_TAG__?: (id: string, updates: { name?: string; color?: string }) => boolean;
    };
    if (typeof bridge.__PI_ENH_UPDATE_SESSION_TAG__ === "function") {
      const ok = bridge.__PI_ENH_UPDATE_SESSION_TAG__(tagId, patch);
      if (ok) notifySessionTagsChanged();
      return ok;
    }
  }

  const existing = readSessionTags(storage);
  const idx = existing.findIndex((t) => t.id === tagId);
  if (idx === -1) return false;
  const next = [...existing];
  const updated = { ...next[idx] };
  if (typeof patch.name === "string" && patch.name.trim()) {
    updated.name = patch.name.trim();
  }
  if (typeof patch.color === "string" && patch.color.trim()) {
    updated.color = patch.color.trim();
  }
  next[idx] = updated;
  writeSessionTags(next, storage);
  if (!storage) notifySessionTagsChanged();
  return true;
}

export function deleteSessionTag(tagId: string, storage?: StorageLike | null): boolean {
  if (!tagId) return false;

  if (!storage && typeof window !== "undefined") {
    const bridge = window as unknown as {
      __PI_ENH_DELETE_SESSION_TAG__?: (id: string) => boolean;
    };
    if (typeof bridge.__PI_ENH_DELETE_SESSION_TAG__ === "function") {
      const ok = bridge.__PI_ENH_DELETE_SESSION_TAG__(tagId);
      if (ok) notifySessionTagsChanged();
      return ok;
    }
  }

  const existing = readSessionTags(storage);
  const filtered = existing.filter((t) => t.id !== tagId);
  writeSessionTags(filtered, storage);

  const mappings = readSessionTagMappings(storage);
  let changed = false;
  const nextMappings: SessionTagMappings = { ...mappings };
  for (const sid of Object.keys(nextMappings)) {
    const ids = nextMappings[sid];
    if (Array.isArray(ids) && ids.includes(tagId)) {
      const kept = ids.filter((id) => id !== tagId);
      if (kept.length === 0) delete nextMappings[sid];
      else nextMappings[sid] = kept;
      changed = true;
    }
  }
  if (changed) writeSessionTagMappings(nextMappings, storage);
  if (!storage) notifySessionTagsChanged();
  return true;
}
