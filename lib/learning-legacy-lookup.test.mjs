import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join, relative } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

if (hostname() !== "422b2f1e9e57") throw new Error("acceptance test requires the isolated 30140 container");
const root = mkdtempSync(join("/workspace/work/tmp", "pi-learning-legacy-lookup-"));
const agentDir = join(root, "agent");
const project = join(root, "project");
const otherProject = join(root, "other-project");
mkdirSync(project, { recursive: true });
mkdirSync(otherProject, { recursive: true });
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = agentDir;

const jiti = createJiti(import.meta.url);
await jiti.import("./learning-runtime.ts");
const control = globalThis[Symbol.for("pi-web/learning-control/v1")];
const lookupLegacy = control.lookupLegacy;

function lesson(id, title, content, kind = "experience", status = "active") {
  const now = new Date(0).toISOString();
  return { id, title, content, kind, status, createdAt: now, updatedAt: now, occurrences: 1 };
}

function projectFile(cwd, lessons) {
  const canonical = realpathSync(cwd);
  const id = createHash("sha256").update(canonical).digest("hex");
  const dir = join(agentDir, "learning", "projects");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${id}.json`);
  writeFileSync(file, JSON.stringify({ lessons, reviews: [] }));
  return file;
}

const longTitle = `数据库迁移${"补充".repeat(45)}`;
const ownLessons = [
  lesson("1".repeat(24), longTitle, "数据库迁移前应校验回滚点。api_key=legacy-secret-value", "experience", "candidate"),
  lesson("2".repeat(24), "数据库备份", "数据库备份需记录校验和。"),
  ...Array.from({ length: 10 }, (_, index) => lesson((index + 3).toString(16).padStart(24, "0"), "数据库迁移记录", "数据库迁移检查记录。")),
];
const ownStore = projectFile(project, ownLessons);
projectFile(otherProject, [lesson("3".repeat(24), "外部向量索引", "外部向量索引仅属于另一个项目。")]);

function snapshotLearningFiles() {
  const base = join(agentDir, "learning");
  if (!existsSync(base)) return [];
  const files = [];
  const visit = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) visit(path);
      else files.push({
        path: relative(base, path),
        content: readFileSync(path, "utf8"),
        mtimeNs: statSync(path, { bigint: true }).mtimeNs,
      });
    }
  };
  visit(base);
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

test.after(() => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  rmSync(root, { recursive: true, force: true });
});

test("legacy lookup scopes results to the requested project, ranks keywords, redacts and bounds rows without writes", () => {
  const before = snapshotLearningFiles();
  const rows = lookupLegacy(project, "数据库迁移", 10);
  assert.equal(rows.length, 10, "the valid maximum returns at most ten of twelve matches");
  assert.equal(rows[0].id, "1".repeat(24), "the result matching more query keywords ranks first");
  assert.equal(rows[0].status, "candidate");
  assert.equal(rows[0].title.length, 80);
  assert.ok(rows[0].content.length <= 1200);
  assert.ok(!rows[0].content.includes("legacy-secret-value"));
  assert.ok(rows[0].content.includes("api_key=[已移除]"));
  assert.deepEqual(Object.keys(rows[0]).sort(), ["content", "id", "kind", "status", "title"]);
  assert.equal(lookupLegacy(project, "数据库迁移", 1).length, 1);
  assert.deepEqual(lookupLegacy(project, "外部向量索引", 10), []);
  assert.equal(lookupLegacy(otherProject, "外部向量索引", 10)[0].id, "3".repeat(24));
  assert.deepEqual(snapshotLearningFiles(), before, "lookup must not modify or create learning data");
  assert.ok(existsSync(ownStore));
});

test("legacy lookup closes safely on invalid paths, empty or oversized queries, and result limits outside 1..10", () => {
  assert.deepEqual(lookupLegacy("relative/project", "数据库", 1), []);
  assert.deepEqual(lookupLegacy(join(root, "missing"), "数据库", 1), []);
  assert.deepEqual(lookupLegacy(project, "", 1), []);
  assert.deepEqual(lookupLegacy(project, "   ", 1), []);
  assert.deepEqual(lookupLegacy(project, "x".repeat(2001), 1), []);
  assert.deepEqual(lookupLegacy(project, "数据库", 0), []);
  assert.deepEqual(lookupLegacy(project, "数据库", 11), []);
  assert.deepEqual(lookupLegacy(project, "数据库", 1.5), []);
  assert.deepEqual(lookupLegacy(null, "数据库", 1), []);
  assert.deepEqual(lookupLegacy(project, null, 1), []);
  const saved = readFileSync(ownStore);
  try {
    writeFileSync(ownStore, "not-json");
    assert.throws(() => lookupLegacy(project, "数据库", 1), /旧版项目经验暂时不可用/);
  } finally { writeFileSync(ownStore, saved); }
});

test("legacy lookup excludes migrated IDs before applying the result limit", () => {
  assert.equal(control.lookupLegacySupportsExclusions, true);
  const before = snapshotLearningFiles();
  const ranked = lookupLegacy(project, "数据库迁移", 10);
  const remaining = lookupLegacy(project, "数据库迁移", 2, { excludeIds: ranked.map(row => row.id) });
  assert.equal(remaining.length, 2, "matches beyond the first page remain discoverable");
  assert.ok(remaining.every(row => !ranked.some(excluded => excluded.id === row.id)));
  assert.throws(() => lookupLegacy(project, "数据库迁移", 2, { excludeIds: ["invalid"] }), /排除条件无效/);
  assert.deepEqual(snapshotLearningFiles(), before);
});
