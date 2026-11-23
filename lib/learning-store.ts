import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import lockfile from "proper-lockfile";
import { load as parseYaml } from "js-yaml";
import { readRegularFileText } from "./regular-file";
import type { LearningLesson, LearningReview, LearningStatus } from "./learning-types";

export const LEARNING_MAX_LESSONS = 100;
export const LEARNING_MAX_CONTENT = 1200;
interface ProjectData { lessons: LearningLesson[]; reviews: LearningReview[] }
function root(agentDir = getAgentDir()): string { return join(agentDir, "learning"); }
function regular(path: string): void {
  if (existsSync(path) && lstatSync(path).isSymbolicLink()) throw new Error("学习存储不能是符号链接");
}
function directory(path: string): void { regular(path); mkdirSync(path, { recursive: true, mode: 0o700 }); }
function read<T>(path: string, fallback: T): T {
  regular(path); const text = readRegularFileText(path, 512 * 1024); return text === undefined ? fallback : JSON.parse(text) as T;
}
function atomic(path: string, data: unknown): void {
  regular(path); const temp = path + "." + randomUUID() + ".tmp";
  try { writeFileSync(temp, JSON.stringify(data, null, 2), { flag: "wx", mode: 0o600 }); renameSync(temp, path); }
  finally { if (existsSync(temp)) unlinkSync(temp); }
}
export function learningEnabled(agentDir = getAgentDir()): boolean {
  const data = read<{ enabled?: unknown }>(join(root(agentDir), "settings.json"), {});
  return data.enabled === true;
}
export function setLearningEnabled(enabled: boolean, agentDir = getAgentDir()): void {
  directory(root(agentDir)); const release = lockfile.lockSync(root(agentDir), { realpath: false });
  try { atomic(join(root(agentDir), "settings.json"), { enabled }); } finally { release(); }
}
export function learningProject(cwd: string): string { return realpathSync(resolve(cwd)); }
function projectFile(cwd: string, agentDir = getAgentDir()): string {
  regular(root(agentDir)); regular(join(root(agentDir), "projects"));
  const id = createHash("sha256").update(learningProject(cwd)).digest("hex");
  return join(root(agentDir), "projects", id + ".json");
}
export function readLearningProject(cwd: string, agentDir = getAgentDir()): ProjectData {
  const data = read<ProjectData>(projectFile(cwd, agentDir), { lessons: [], reviews: [] });
  if (!data || !Array.isArray(data.lessons) || !Array.isArray(data.reviews)
    || data.lessons.some(l => !l || !/^[a-f0-9]{24}$/.test(l.id) || typeof l.title !== "string" || typeof l.content !== "string" || !["experience", "skill"].includes(l.kind) || !["active", "candidate", "dismissed", "published"].includes(l.status))
    || data.reviews.some(r => !r || typeof r.id !== "string" || typeof r.updatedAt !== "string" || !["queued", "running", "completed", "failed", "skipped"].includes(r.status))) throw new Error("学习记录格式无效，请检查存储文件");
  return data;
}
function update(cwd: string, apply: (data: ProjectData) => void, agentDir = getAgentDir()): void {
  directory(root(agentDir)); const projects = join(root(agentDir), "projects"); directory(projects);
  const release = lockfile.lockSync(projects, { realpath: false });
  try { const data = readLearningProject(cwd, agentDir); apply(data); atomic(projectFile(cwd, agentDir), data); }
  finally { release(); }
}
export function learningStatus(cwd: string | null, agentDir = getAgentDir()): LearningStatus {
  const data = cwd ? readLearningProject(cwd, agentDir) : { lessons: [], reviews: [] };
  return { enabled: learningEnabled(agentDir), project: cwd ? learningProject(cwd) : null,
    lessons: data.lessons.filter(l => l.status !== "dismissed").slice().reverse(), lastReview: (() => {
      const review = data.reviews.at(-1);
      if (review && ["queued", "running"].includes(review.status) && Date.now() - Date.parse(review.updatedAt) > 12 * 60000)
        return { ...review, status: "failed" as const, error: "上次后台复盘中断，请完成新任务后再次复盘" };
      return review ?? null;
    })() };
}
export function saveLearningReview(cwd: string, review: LearningReview, agentDir = getAgentDir()): void {
  update(cwd, data => {
    const index = data.reviews.findIndex(r => r.id === review.id);
    if (index >= 0) data.reviews[index] = review; else data.reviews.push(review);
    data.reviews = data.reviews.slice(-40);
  }, agentDir);
}
export function reviewAlreadySeen(cwd: string, id: string, agentDir = getAgentDir()): boolean {
  return readLearningProject(cwd, agentDir).reviews.some(r => r.id === id);
}
export function redactLearningText(text: string): string {
  return text.replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g, "[私钥已移除]")
    .replace(/\bBearer\s+[^\s"']+/gi, "Bearer [已移除]")
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_)[A-Za-z0-9_-]{12,}/g, "[凭据已移除]")
    .replace(/((?:api[_-]?key|password|passwd|secret|token|cookie|authorization|密码|密钥)["']?\s*[:=：]\s*["']?)[^\s,"'\n}]+/gi, "$1[已移除]")
    .replace(/https?:\/\/[^\s/]+:[^\s/@]+@/g, "https://[凭据已移除]@");
}
export function normalizeLearningOutput(value: unknown): Pick<LearningLesson, "title" | "content" | "kind">[] {
  if (!value || typeof value !== "object" || !Array.isArray((value as { lessons?: unknown }).lessons)) throw new Error("复盘结果格式无效");
  return ((value as { lessons: unknown[] }).lessons).slice(0, 3).map(item => {
    if (!item || typeof item !== "object") throw new Error("复盘经验格式无效");
    const row = item as Record<string, unknown>;
    if (typeof row.title !== "string" || typeof row.content !== "string" || !["experience", "skill"].includes(String(row.kind))) throw new Error("复盘经验字段无效");
    const title = redactLearningText(row.title.trim()).slice(0, 80);
    const content = redactLearningText(row.content.trim()).slice(0, LEARNING_MAX_CONTENT);
    if (!title || !content) throw new Error("复盘经验不能为空");
    return { title, content, kind: row.kind as LearningLesson["kind"] };
  });
}
export function saveLearningLessons(cwd: string, rows: ReturnType<typeof normalizeLearningOutput>, agentDir = getAgentDir(), sourceReviewId?: string): number {
  update(cwd, data => {
    const now = new Date().toISOString();
    for (const row of rows) {
      const id = createHash("sha256").update(row.kind + "\n" + row.content).digest("hex").slice(0, 24);
      const existing = data.lessons.find(l => l.id === id);
      if (existing) { existing.occurrences++; existing.updatedAt = now; continue; }
      if (data.lessons.length >= LEARNING_MAX_LESSONS) throw new Error("项目经验已达上限，请先整理记录");
      data.lessons.push({ ...row, id, status: row.kind === "skill" ? "candidate" : "active", createdAt: now, updatedAt: now, occurrences: 1, sourceReviewId });
    }
  }, agentDir); return rows.length;
}
type ReviewedLearning = { lessonId: string; lessonHash: string; wikiLayout: "new" | "legacy"; wikiPath: string; wikiPageHash: string; evidence: string; reviewedAt: string; sourceSnapshotHash: string };
type ReviewedStore = { version: 1; projectHash: string; decisions: ReviewedLearning[] };
const SHA256 = /^[a-f0-9]{64}$/;
function hashBytes(value: string | Buffer): string { return createHash("sha256").update(value).digest("hex"); }
function lessonBinding(l: LearningLesson): string { return hashBytes(JSON.stringify([l.id, l.kind, l.title, l.content])); }
function reviewedFile(cwd: string, agentDir: string): string {
  const dir = join(root(agentDir), "reviewed"); regular(root(agentDir)); regular(dir);
  return join(dir, hashBytes(learningProject(cwd)) + ".json");
}
function validDecision(value: unknown): value is ReviewedLearning {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const d = value as ReviewedLearning;
  const fields = ["lessonId", "lessonHash", "wikiLayout", "wikiPath", "wikiPageHash", "evidence", "reviewedAt", "sourceSnapshotHash"];
  if (Object.keys(d).length !== fields.length || fields.some(key => !Object.hasOwn(d, key))) return false;
  return /^[a-f0-9]{24}$/.test(d.lessonId) && SHA256.test(d.lessonHash) && SHA256.test(d.sourceSnapshotHash)
    && (d.wikiLayout === "new" || d.wikiLayout === "legacy") && typeof d.wikiPath === "string" && /^sources\/[a-z0-9][a-z0-9-]{0,120}\.md$/.test(d.wikiPath) && SHA256.test(d.wikiPageHash)
    && typeof d.evidence === "string" && d.evidence.trim() === d.evidence && d.evidence.length > 0 && d.evidence.length <= 500
    && typeof d.reviewedAt === "string" && Number.isFinite(Date.parse(d.reviewedAt))
    && redactLearningText(d.evidence) === d.evidence;
}
/** Read the reviewed text from its project Wiki; the receipt holds no copy. */
function reviewedWikiText(cwd: string, d: ReviewedLearning): { title: string; content: string } | null {
  try {
    const project = learningProject(cwd); const dotWiki = join(project, d.wikiLayout === "new" ? ".llm-wiki" : ".wiki");
    const wiki = d.wikiLayout === "new" ? join(dotWiki, "wiki") : join(project, "wiki");
    const sources = join(wiki, "sources");
    for (const dir of [dotWiki, wiki, sources]) { const st = lstatSync(dir); if (st.isSymbolicLink() || !st.isDirectory()) return null; }
    const config = lstatSync(join(dotWiki, "config.json")); if (config.isSymbolicLink() || !config.isFile()) return null;
    const page = join(wiki, d.wikiPath); const fd = openSync(page, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
    let bytes: Buffer;
    try {
      const before = fstatSync(fd); if (!before.isFile() || before.size > 128 * 1024) return null;
      const buffer = Buffer.alloc(128 * 1024 + 1); let count = 0;
      while (count < buffer.length) { const n = readSync(fd, buffer, count, buffer.length - count, null); if (!n) break; count += n; }
      bytes = buffer.subarray(0, count); const after = fstatSync(fd); const entry = lstatSync(page);
      if (bytes.length > 128 * 1024 || entry.isSymbolicLink() || before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs || after.dev !== entry.dev || after.ino !== entry.ino) return null;
    } finally { closeSync(fd); }
    if (hashBytes(bytes) !== d.wikiPageHash) return null;
    const text = bytes.toString("utf8").replace(/\r\n/g, "\n");
    const frontmatter = text.match(/^---\n([\s\S]*?)\n---\n/);
    if (!frontmatter || frontmatter[1].length > 16384) return null;
    const metadata = parseYaml(frontmatter[1]);
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
    const fields = metadata as Record<string, unknown>;
    if (fields.type !== "source" || fields.status !== "observation" || fields.target_status !== undefined || fields.stale_after !== undefined
        || (fields.tags !== undefined && (!Array.isArray(fields.tags) || fields.tags.some(tag => typeof tag !== "string")))
        || (Array.isArray(fields.tags) && fields.tags.some(tag => typeof tag === "string" && /(?:quarantin|conflict|needs.review)/i.test(tag)))) return null;
    const match = text.match(/<!-- awp-reviewed-legacy:v1 -->\n标题：([^\n]+)\n正文：\n([\s\S]*?)\n<!-- \/awp-reviewed-legacy -->/g);
    if (!match || match.length !== 1) return null;
    const parts = match[0].match(/^<!-- awp-reviewed-legacy:v1 -->\n标题：([^\n]+)\n正文：\n([\s\S]*?)\n<!-- \/awp-reviewed-legacy -->$/);
    if (!parts) return null; const title = parts[1].trim(), content = parts[2].trim();
    if (!title || title.length > 80 || !content || content.length > LEARNING_MAX_CONTENT || redactLearningText(title) !== title || redactLearningText(content) !== content) return null;
    return { title, content };
  } catch { return null; }
}
function reviewedState(cwd: string, agentDir: string): ReviewedStore {
  const projectHash = hashBytes(learningProject(cwd));
  const data = read<ReviewedStore>(reviewedFile(cwd, agentDir), { version: 1, projectHash, decisions: [] });
  if (!data || data.version !== 1 || data.projectHash !== projectHash || !Array.isArray(data.decisions)
      || data.decisions.length > LEARNING_MAX_LESSONS || data.decisions.some(d => !validDecision(d))
      || new Set(data.decisions.map(d => d.lessonId)).size !== data.decisions.length) throw new Error("经验核验记录格式无效");
  return data;
}
/** Record an explicit reviewed correction without modifying the original project data. */
export function saveReviewedLearning(cwd: string, input: Omit<ReviewedLearning, "sourceSnapshotHash">, expectedSourceHash: string, expectedReviewHash: string | null, agentDir = getAgentDir()): void {
  if (!SHA256.test(expectedSourceHash) || (expectedReviewHash !== null && !SHA256.test(expectedReviewHash))) throw new Error("核验摘要无效");
  const decision = { ...input, sourceSnapshotHash: expectedSourceHash };
  if (!validDecision(decision)) throw new Error("经验核验内容无效");
  directory(root(agentDir)); const projects = join(root(agentDir), "projects"); directory(projects);
  const release = lockfile.lockSync(projects, { realpath: false });
  try {
    const sourcePath = projectFile(cwd, agentDir); const sourceText = readRegularFileText(sourcePath, 512 * 1024);
    if (sourceText === undefined || hashBytes(sourceText) !== expectedSourceHash) throw new Error("原始经验已变更");
    const lesson = readLearningProject(cwd, agentDir).lessons.find(l => l.id === decision.lessonId);
    if (!lesson || lesson.kind !== "experience" || lesson.status !== "active" || lessonBinding(lesson) !== decision.lessonHash) throw new Error("原始经验已变更");
    if (!reviewedWikiText(cwd, decision)) throw new Error("已核验的 Wiki 页面无效或已变更");
    const file = reviewedFile(cwd, agentDir); regular(file);
    const current = readRegularFileText(file, 512 * 1024);
    if ((current === undefined ? null : hashBytes(current)) !== expectedReviewHash) throw new Error("核验记录已变更");
    const state = reviewedState(cwd, agentDir);
    const next = { ...state, decisions: [...state.decisions.filter(d => d.lessonId !== decision.lessonId), decision] };
    directory(join(root(agentDir), "reviewed"));
    const temp = file + "." + randomUUID() + ".tmp";
    try {
      const fd = openSync(temp, "wx", 0o600);
      try { writeFileSync(fd, JSON.stringify(next, null, 2)); fsyncSync(fd); } finally { closeSync(fd); }
      renameSync(temp, file);
      const dirfd = openSync(join(root(agentDir), "reviewed"), "r");
      try { fsyncSync(dirfd); } finally { closeSync(dirfd); }
    } finally { if (existsSync(temp)) unlinkSync(temp); }
  } finally { release(); }
}
export function relevantLearning(cwd: string, prompt: string, agentDir = getAgentDir()): Array<LearningLesson & { reviewedWikiReference?: string }> {
  const clean = redactLearningText(prompt).toLowerCase();
  const words = [...new Set([...(clean.match(/[a-z0-9_]{3,}/g) ?? []), ...[...clean.matchAll(/(?=([\u4e00-\u9fff]{2}))/g)].map(m => m[1])])];
  const decisions = new Map(reviewedState(cwd, agentDir).decisions.map(d => [d.lessonId, d]));
  const originals = readLearningProject(cwd, agentDir).lessons;
  // The verified Wiki owns displayed text; the original title remains a search alias only.
  const originalTitles = new Map(originals.map(l => [l.id, l.title]));
  const lessons = originals.flatMap(l => {
    const decision = decisions.get(l.id);
    if (!decision) return [l];
    if (lessonBinding(l) !== decision.lessonHash) return [];
    const wiki = reviewedWikiText(cwd, decision);
    return [{ ...l, ...(wiki ? { ...wiki, reviewedWikiReference: (decision.wikiLayout === "new" ? ".llm-wiki/wiki/" : "wiki/") + decision.wikiPath }
      : { title: l.title, content: "已核验的 Wiki 记录不可用或已变更；请重新核验，不要依据旧经验操作。" }) }];
  });
  // Until migration is verified, retain legacy recall but quarantine all
  // same-title variants with different content. Preserve every source record.
  const versions = new Map<string, Set<string>>();
  const titleKey = (value: string) => value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
  for (const lesson of lessons) {
    const title = titleKey(lesson.title);
    if (!title) continue;
    const contents = versions.get(title) ?? new Set<string>();
    contents.add(lesson.content.replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim());
    versions.set(title, contents);
  }
  return lessons.filter(l => l.kind === "experience" && l.status === "active"
      && (versions.get(titleKey(l.title))?.size ?? 0) < 2)
    .map(l => ({ l, score: words.filter(w => (l.title + l.content + (originalTitles.get(l.id) ?? "")).toLowerCase().includes(w)).length }))
    .filter(v => v.score > 0).sort((a, b) => b.score - a.score).slice(0, 3).map(v => v.l);
}
export function dismissLearningLesson(cwd: string, id: string, agentDir = getAgentDir()): void {
  update(cwd, data => { const row = data.lessons.find(l => l.id === id); if (!row) throw new Error("经验记录不存在"); row.status = "dismissed"; }, agentDir);
}
export function adoptLearningSkill(cwd: string, id: string, agentDir = getAgentDir()): void {
  if (!/^[a-f0-9]{24}$/.test(id)) throw new Error("技能标识无效");
  update(cwd, data => {
    const row = data.lessons.find(l => l.id === id);
    if (!row || row.kind !== "skill" || row.status === "dismissed") throw new Error("技能建议不存在");
    const project = learningProject(cwd); const pi = join(project, ".pi"); directory(pi);
    const skills = join(pi, "skills"); directory(skills); const name = "pi-web-learned-" + id;
    const target = join(skills, name); directory(target); const file = join(target, "SKILL.md"); regular(file);
    const body = `---\nname: ${name}\ndescription: ${JSON.stringify(row.title)}\n---\n\n# ${row.title}\n\n${row.content}\n`;
    if (existsSync(file)) { if (readFileSync(file, "utf8") !== body) throw new Error("目标技能已有不同内容，已保留原文件"); }
    else writeFileSync(file, body, { flag: "wx", mode: 0o600 });
    row.status = "published"; row.skillPath = file; row.updatedAt = new Date().toISOString();
  }, agentDir);
}
