export interface ArchivedEntry {
  id: string;
  name?: string;
  cwd?: string;
  archivedAt?: number;
}

export function getDefaultArchivedDateCutoff(): string {
  const d = new Date(Date.now() - 30 * 86400000);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

export function getArchivedEntryTimestamp(
  entry: ArchivedEntry | null | undefined,
  knownSessionsMap?: Map<string, Record<string, unknown>>,
): number {
  if (!entry) return 0;
  if (entry.archivedAt && Number(entry.archivedAt) > 0) return Number(entry.archivedAt);
  const session = knownSessionsMap?.get(entry.id);
  const rawTime =
    session?.modified ||
    session?.createdAt ||
    session?.updatedAt ||
    session?.lastModified ||
    session?.time ||
    session?.timestamp;
  if (rawTime) {
    const parsed = typeof rawTime === "number" ? rawTime : Date.parse(String(rawTime));
    if (!Number.isNaN(parsed) && parsed > 0) return parsed;
  }
  return 0;
}

export function getSessionIdsBeforeDate(
  dateStr: string,
  entries: ArchivedEntry[],
  knownSessionsMap?: Map<string, Record<string, unknown>>,
): string[] {
  if (!dateStr || !Array.isArray(entries)) return [];
  const parts = String(dateStr).split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return [];
  const cutoffTime = new Date(parts[0], parts[1] - 1, parts[2], 0, 0, 0, 0).getTime();
  if (Number.isNaN(cutoffTime)) return [];
  const matched: string[] = [];
  for (const entry of entries) {
    const t = getArchivedEntryTimestamp(entry, knownSessionsMap);
    if (t > 0 && t < cutoffTime) {
      matched.push(entry.id);
    }
  }
  return matched;
}

export function formatArchiveDate(archivedAt?: number): string {
  if (!archivedAt) return "";
  const d = new Date(archivedAt);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const isSameYear = d.getFullYear() === now.getFullYear();
  const m = d.getMonth() + 1;
  const day = d.getDate();
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const isToday = isSameYear && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  if (isToday) return `今天 ${hh}:${mm}`;
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const isYesterday =
    isSameYear && d.getMonth() === yesterday.getMonth() && d.getDate() === yesterday.getDate();
  if (isYesterday) return `昨天 ${hh}:${mm}`;
  if (isSameYear) return `${m}/${day} ${hh}:${mm}`;
  return `${d.getFullYear()}/${m}/${day} ${hh}:${mm}`;
}

export function formatCwdShort(cwd?: string): string {
  if (!cwd) return "";
  const s = String(cwd).trim();
  if (s.length <= 22) return s;
  const parts = s.split(/[\\/]/).filter(Boolean);
  if (parts.length >= 2) {
    const sep = s.includes("\\") ? "\\" : "/";
    return `${parts[0]}${sep}…${sep}${parts[parts.length - 1]}`;
  }
  return s.slice(0, 20) + "…";
}
