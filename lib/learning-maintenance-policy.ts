/** A model suggestion is an untrusted review candidate, never an instruction to mutate Wiki. */
export type MaintenanceCandidate = { id: string; sha256: string; title: string; content: string };
export type MaintenanceLesson = { title: string; content: string; kind: "experience" | "skill" };
export type MaintenanceReview = { pageId: string; pageSha256: string; lessonIndex: number; relation: "conflict" | "superseded"; evidence: string; reason: string; action: "needs_review" };
const HASH = /^[a-f0-9]{64}$/;
const PAGE = /^sources\/[a-z0-9][a-z0-9-]{0,120}\.md$/;
const SECRET = /(?:-----BEGIN [^-]*PRIVATE KEY-----|\bBearer\s+\S+|\b(?:sk-|gh[pousr]_|github_pat_)[A-Za-z0-9_-]{12,}|(?:api[_-]?key|password|passwd|secret|token|cookie|authorization|密码|密钥)["']?\s*[:=：]\s*["']?[^\s,"'\n}]+)/i;
function plain(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}
function text(value: unknown, min: number, max: number): value is string {
  return typeof value === "string" && value.trim() === value && value.length >= min && value.length <= max && !SECRET.test(value.replace(/\[已移除\]/g, ""));
}
/** Validate only source binding and evidence provenance; semantic truth still requires review. */
export function validateMaintenanceProposals(input: { snapshot: unknown; lessons: unknown; transcript: unknown; proposals: unknown }): MaintenanceReview[] {
  if (!input || !Array.isArray(input.snapshot) || input.snapshot.length > 10 || !Array.isArray(input.lessons) || input.lessons.length > 3
      || typeof input.transcript !== "string" || input.transcript.length > 12000 || !Array.isArray(input.proposals) || input.proposals.length > 5) return [];
  const byId = new Map<string, MaintenanceCandidate>();
  for (const item of input.snapshot) {
    if (!plain(item) || typeof item.id !== "string" || !PAGE.test(item.id) || typeof item.sha256 !== "string" || !HASH.test(item.sha256)
        || !text(item.title, 1, 200) || !text(item.content, 1, 2000) || byId.has(item.id)) return [];
    byId.set(item.id, item as MaintenanceCandidate);
  }
  const result: MaintenanceReview[] = [], seen = new Set<string>();
  for (const item of input.proposals) {
    if (!plain(item)) continue;
    const keys = ["pageId", "pageSha256", "lessonIndex", "relation", "evidence", "reason"];
    if (Object.keys(item).length !== keys.length || keys.some(k => !Object.hasOwn(item, k))) continue;
    if (typeof item.pageId !== "string" || !PAGE.test(item.pageId) || typeof item.pageSha256 !== "string" || !HASH.test(item.pageSha256)
        || !Number.isInteger(item.lessonIndex) || (item.lessonIndex as number) < 0 || (item.lessonIndex as number) >= input.lessons.length
        || (item.relation !== "conflict" && item.relation !== "superseded") || !text(item.evidence, 12, 400) || !text(item.reason, 1, 200)
        || !input.transcript.includes(item.evidence)) continue;
    const candidate = byId.get(item.pageId), lesson = input.lessons[item.lessonIndex as number];
    if (!candidate || candidate.sha256 !== item.pageSha256 || !plain(lesson) || lesson.kind !== "experience"
        || !text(lesson.title, 1, 80) || !text(lesson.content, 1, 1200)) continue;
    if (seen.has(item.pageId)) return []; // Never pick between competing classifications.
    seen.add(item.pageId);
    result.push({ pageId: item.pageId, pageSha256: item.pageSha256, lessonIndex: item.lessonIndex as number,
      relation: item.relation, evidence: item.evidence, reason: item.reason, action: "needs_review" });
  }
  return result;
}
